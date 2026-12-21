import AppKit
import CraftHubMacCore
import SwiftUI

struct AgentSettingsView: View {
  @Bindable var session: SettingsSession
  @State private var codex = false
  @State private var copied = false
  @State private var confirmRevoke = false
  private var text: L10n { .text }

  var body: some View {
    if let status = session.agent {
      if status.available {
        Section(text.copy("只读连接", "Read-only Connection")) {
          LabeledContent(
            text.copy("状态", "Status"),
            value: status.enabled ? text.copy("已启用", "Enabled") : text.copy("未启用", "Disabled"))
          if let last = status.lastConnectedAt { LabeledContent(text.copy("上次连接", "Last connected"), value: last) }
          Text(
            text.copy(
              "允许读取所选项目的上下文、运行历史和任务输出，不能执行命令。",
              "Allows reading project context, run history and task output. Commands cannot be executed.")
          )
          .foregroundStyle(.secondary)
          HStack {
            Button(status.enabled ? text.copy("替换授权", "Replace Access") : text.copy("启用连接", "Enable Connection")) {
              Task { await session.authorize(true) }
            }.disabled(session.sharedProjects.isEmpty && !session.integrationRead)
            if status.enabled {
              Button(text.copy("撤销授权", "Revoke Access"), role: .destructive) { confirmRevoke = true }
                .confirmationDialog(
                  text.copy("撤销本机 Agent 连接？", "Revoke this local agent connection?"), isPresented: $confirmRevoke
                ) {
                  Button(text.copy("撤销", "Revoke"), role: .destructive) { Task { await session.authorize(false) } }
                }
            }
          }
        }
        Section(text.copy("共享范围", "Shared Access")) {
          Toggle(text.copy("允许读取插件上下文", "Allow reading plugin context"), isOn: $session.integrationRead)
          ForEach(session.projects ?? []) { project in
            Toggle(
              isOn: Binding(
                get: { session.sharedProjects.contains(project.id) },
                set: { selected in
                  if selected {
                    session.sharedProjects.insert(project.id)
                  } else {
                    session.sharedProjects.remove(project.id)
                  }
                })
            ) {
              Text(project.name)
              Text(project.path).lineLimit(1).truncationMode(.middle)
            }
          }
        }
        if let config = status.mcpConfig, let value = Self.configuration(config, codex: codex) {
          Section("MCP") {
            Picker(text.copy("格式", "Format"), selection: $codex) {
              Text("JSON").tag(false)
              Text("Codex · TOML").tag(true)
            }.pickerStyle(.segmented)
            Text(value).font(.caption.monospaced()).textSelection(.enabled)
            Button(copied ? text.copy("已复制", "Copied") : text.copy("复制配置", "Copy Configuration")) {
              NSPasteboard.general.clearContents()
              copied = NSPasteboard.general.setString(value, forType: .string)
            }.onChange(of: value) { copied = false }
            if let check = status.checkCommand {
              DisclosureGroup(text.copy("检查连接", "Check Connection")) {
                Text(check.map { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(separator: " "))
                  .font(.caption.monospaced()).textSelection(.enabled)
              }
            }
          }
        }
      } else {
        Text(text.copy("仅支持本地运行时。", "Requires a local runtime."))
      }
    }
  }

  static func configuration(_ config: AgentConnectionStatus.Configuration, codex: Bool) -> String? {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
    if codex {
      guard let server = config.mcpServers["craft-hub"], let command = try? encoder.encode(server.command),
        let args = try? encoder.encode(server.args)
      else { return nil }
      return
        "[mcp_servers.craft-hub]\ncommand = \(String(decoding: command, as: UTF8.self))\nargs = \(String(decoding: args, as: UTF8.self))"
    }
    encoder.outputFormatting.insert(.prettyPrinted)
    return (try? encoder.encode(config)).map { String(decoding: $0, as: UTF8.self) }
  }
}
