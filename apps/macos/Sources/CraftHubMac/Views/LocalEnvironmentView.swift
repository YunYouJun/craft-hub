import AppKit
import CraftHubMacCore
import SwiftUI

struct LocalEnvironmentView: View {
  let environment: EnvironmentModel
  let findSoftware: (String) -> Void
  var text: L10n = .text

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text(text.copy("本机检测", "Machine Checks")).font(.title2.bold())
        Spacer()
        if environment.checking && environment.snapshot != nil { ProgressView().controlSize(.small) }
        if let snapshot = environment.snapshot {
          let date = SoftwareManagementPresentation.date(snapshot.checkedAt, chinese: text.chinese)
          Text(text.copy("上次检测 ", "Last checked ") + date)
            .font(.caption).foregroundStyle(.secondary)
        }
      }.padding(.horizontal, NativePageLayout.horizontalInset).padding(.vertical, 18)
      if let error = environment.error {
        NativeErrorView(message: error).padding(.horizontal, NativePageLayout.horizontalInset)
        if environment.snapshot != nil {
          Text(text.copy("显示上次检测结果", "Showing previous results")).foregroundStyle(.secondary).padding(.horizontal)
        }
      }
      if let snapshot = environment.snapshot {
        let available = snapshot.tools.filter { $0.status == .available }.count
        let missing = snapshot.tools.filter { $0.status == .missing }.count
        let other = snapshot.tools.count - available - missing
        Form {
          Section {
            ForEach(snapshot.tools) { tool in EnvironmentToolRow(tool: tool, findSoftware: findSoftware, text: text) }
          } header: {
            HStack {
              Text(text.copy("本机工具", "Local Tools"))
              Spacer()
              Text(
                text.copy(
                  "\(available) 可用 · \(missing) 未发现 · \(other) 未完成",
                  "\(available) available · \(missing) missing · \(other) incomplete")
              )
              .foregroundStyle(.secondary).font(.callout)
            }
          }
          Section(text.copy("运行时", "Runtime")) {
            DisclosureGroup {
              EnvironmentPath(path: snapshot.runtime.executablePath)
            } label: {
              LabeledContent {
                Text("\(snapshot.runtime.version) · \(snapshot.runtime.arch)")
              } label: {
                Label {
                  Text("Craft Hub Node.js")
                } icon: {
                  EnvironmentToolIcon(id: "node")
                }
              }
            }
            DisclosureGroup {
              ForEach(snapshot.searchDirectories, id: \.self) { EnvironmentPath(path: $0, directory: true) }
            } label: {
              LabeledContent(text.copy("检索目录", "Search Directories"), value: String(snapshot.searchDirectories.count))
            }
          }
        }.formStyle(.grouped)
      } else if environment.error == nil {
        NativeLoadingView(title: text.copy("正在检测本机工具…", "Checking local tools…"), delayed: true)
      } else {
        Spacer()
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .onAppear { Task { await environment.check() } }
  }
}

private struct EnvironmentToolRow: View {
  let tool: LocalEnvironmentSnapshot.Tool
  let findSoftware: (String) -> Void
  let text: L10n
  private var status: (label: String, icon: String, color: Color) {
    switch tool.status {
    case .available: (text.copy("可用", "Available"), "checkmark.circle.fill", .green)
    case .missing: (text.copy("未发现", "Missing"), "questionmark.circle", .orange)
    case .unsupported: (text.copy("不支持", "Unsupported"), "minus.circle", .secondary)
    case .error: (text.copy("检测失败", "Failed"), "exclamationmark.triangle.fill", .red)
    }
  }

  private var detail: String? {
    switch tool.reason {
    case "not-found": text.copy("未在检索目录中找到此工具。", "Tool not found in the search directories.")
    case "platform-unsupported": text.copy("当前平台不支持此工具。", "Unsupported on this platform.")
    case "shell-shim": text.copy("已跳过 Shell 包装脚本。", "Skipped a shell shim.")
    case "permission-denied": text.copy("没有执行权限。", "Permission denied.")
    case "timeout": text.copy("检测超时。", "Check timed out.")
    case "output-limit": text.copy("输出超出限制。", "Output exceeded the limit.")
    case "version-unrecognized": text.copy("无法识别版本。", "Unrecognized version.")
    case "developer-tools-unavailable": text.copy("开发者工具不可用。", "Developer tools unavailable.")
    case "probe-failed": text.copy("无法读取版本。", "Could not read the version.")
    default: tool.message
    }
  }

  var body: some View {
    DisclosureGroup {
      if tool.status == .missing {
        Button {
          findSoftware(tool.name)
        } label: {
          Label(text.copy("在软件中心搜索", "Search Software Center"), systemImage: "magnifyingglass")
        }.buttonStyle(.link)
      }
      if let detail { Text(detail).foregroundStyle(.secondary).textSelection(.enabled) }
      if let path = tool.executablePath {
        LabeledContent(text.copy("可执行路径", "Executable")) { EnvironmentPath(path: path) }
      }
      if let path = tool.resolvedPath, path != tool.executablePath {
        LabeledContent(text.copy("实际文件路径", "Resolved Path")) { EnvironmentPath(path: path) }
      }
      if let source = tool.source {
        LabeledContent(
          text.copy("来源", "Source"), value: source == "path" ? "PATH" : text.copy("常用目录", "Common location"))
      }
    } label: {
      HStack(spacing: 14) {
        Label {
          Text(tool.name).fontWeight(.medium)
        } icon: {
          EnvironmentToolIcon(id: tool.id)
        }
        Spacer()
        if let version = tool.version {
          Text(version).monospacedDigit().foregroundStyle(.secondary).textSelection(.enabled)
        }
        Label {
          Text(status.label)
        } icon: {
          Image(systemName: status.icon).foregroundStyle(status.color)
        }
        .frame(minWidth: text.chinese ? 78 : 106, alignment: .leading)
      }.padding(.vertical, 3)
    }
  }
}

struct EnvironmentPath: View {
  let path: String
  var directory = false
  @State private var failure: String?
  private var text: L10n { .text }

  static func terminalDirectory(path: String, directory: Bool) -> URL? {
    guard path.hasPrefix("/") else { return nil }
    let url = URL(fileURLWithPath: path, isDirectory: directory)
    return directory ? url : url.deletingLastPathComponent()
  }

  private func openTerminal() {
    guard let folder = Self.terminalDirectory(path: path, directory: directory),
      let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal")
    else {
      failure = text.copy("无法打开终端。", "Could not open Terminal.")
      return
    }
    // Open only the directory via Launch Services. Never pass the executable or a shell command.
    NSWorkspace.shared.open([folder], withApplicationAt: terminal, configuration: .init()) { _, error in
      if let error { Task { @MainActor in failure = error.localizedDescription } }
    }
  }

  @ViewBuilder private var actions: some View {
    Button {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(path, forType: .string)
    } label: {
      Label(text.copy("复制路径", "Copy Path"), systemImage: "doc.on.doc")
    }
    .help(text.copy("复制路径", "Copy Path"))
    Button {
      NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    } label: {
      Label(text.copy("在访达中显示", "Reveal in Finder"), systemImage: "magnifyingglass")
    }
    .help(text.copy("在访达中显示", "Reveal in Finder"))
    Button(action: openTerminal) {
      Label(text.copy("在终端中打开目录", "Open Directory in Terminal"), systemImage: "terminal")
    }.help(text.copy("在终端中打开目录", "Open Directory in Terminal"))
  }

  var body: some View {
    HStack {
      Text(path).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
        .lineLimit(2).truncationMode(.middle).help(path)
      HStack { actions }.labelStyle(.iconOnly).buttonStyle(.borderless).fixedSize()
    }
    .contentShape(Rectangle())
    .contextMenu { actions }
    .alert(
      text.copy("无法打开目录", "Cannot Open Directory"),
      isPresented: Binding(
        get: { failure != nil }, set: { if !$0 { failure = nil } }
      )
    ) {
      Button(text.copy("好", "OK")) { failure = nil }
    } message: {
      Text(failure ?? "")
    }
  }
}
