import AppKit
import CraftHubMacCore
import SwiftUI

@MainActor @Observable final class WorkSessionModel {
  private(set) var snapshot: WorkSessions?
  private(set) var busy = false
  var error: String?
  @ObservationIgnored private var client: RuntimeAPIClient?
  @ObservationIgnored private var generation = UUID()

  func connect(_ client: RuntimeAPIClient?) {
    self.client = client
    generation = UUID()
    snapshot = nil
    error = nil
    busy = false
  }
  func monitor() async {
    while !Task.isCancelled {
      if NSApp.isActive && !busy { await refresh() }
      do { try await Task.sleep(for: .seconds(15)) } catch { return }
    }
  }
  func refresh() async {
    guard let client else { return }
    let token = UUID()
    generation = token
    let result = try? await client.workSessions()
    guard generation == token, !Task.isCancelled else { return }
    if let result {
      if snapshot != result { snapshot = result }
    } else {
      snapshot = snapshot?.withoutLiveSessions()
    }
  }
  func change(_ source: WorkItemSourceReference, title: String, destination: WorkSessions.Destination?) async {
    guard let client, !busy else { return }
    error = nil
    busy = true
    defer { if self.client === client { busy = false } }
    do {
      try await client.changeWorkSession(source: source, title: title, session: destination)
      if self.client === client { await refresh() }
    } catch { if self.client === client { self.error = error.localizedDescription } }
  }
  func open(_ destination: WorkSessions.Destination) async {
    guard let client, !busy else { return }
    error = nil
    busy = true
    defer { if self.client === client { busy = false } }
    do {
      if try await !client.openWorkSession(destination), self.client === client {
        error = L10n.text.copy("仅打开了应用，未能定位会话。", "Opened the app but could not locate the session.")
      }
    } catch { if self.client === client { self.error = error.localizedDescription } }
  }
}

@MainActor
private enum SessionAppIcon {
  // Avoid querying Launch Services for each row on every progress update.
  static let icons: [String: NSImage] = ["codex": "com.openai.codex", "paseo": "sh.paseo.desktop"].compactMapValues {
    id in
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
      let icon = NSWorkspace.shared.icon(forFile: url.path).copy() as? NSImage
    else { return nil }
    icon.size = NSSize(width: 16, height: 16)
    return icon
  }

  static func image(_ target: String) -> Image {
    guard let icon = icons[target] else { return Image(systemName: "arrow.up.forward.app") }
    return Image(nsImage: icon).renderingMode(.original)
  }
}

struct WorkSessionView: View {
  let model: WorkSessionModel
  let source: WorkItemSourceReference
  var title: String?
  private var text: L10n { .text }
  private func label(_ destination: WorkSessions.Destination, _ state: String?) -> String {
    let status =
      switch state {
      case "running": text.copy("执行中", "Running")
      case "waiting": text.copy("待确认", "Waiting")
      case "completed": text.copy("已完成", "Completed")
      case "idle": text.copy("空闲", "Idle")
      case "error": text.copy("异常", "Error")
      case "closed": text.copy("已关闭", "Closed")
      default: text.copy("状态未知", "Unknown")
      }
    return destination.target.capitalized + " · " + status
  }
  var body: some View {
    let current = model.snapshot?.linked(to: source)
    if let current {
      let session = model.snapshot?.sessions.first { $0.destination == current }
      Button {
        Task { await model.open(current) }
      } label: {
        Label {
          Text(label(current, session?.state)).foregroundStyle(Color.accentColor)
        } icon: {
          SessionAppIcon.image(current.target)
        }.labelStyle(.titleAndIcon)
      }.buttonStyle(.borderless).disabled(model.busy)
        .help(text.copy("返回会话", "Return to session") + " · " + (session?.title ?? current.sessionId))
    }
    if let title {
      Menu(current == nil ? text.copy("关联 Agent 会话", "Link Agent Session") : text.copy("更改会话", "Change Session")) {
        if current != nil {
          Button(text.copy("解除关联", "Unlink")) { Task { await model.change(source, title: title, destination: nil) } }
          Divider()
        }
        let choices =
          model.snapshot?.sessions.filter {
            $0.canOpenSession && ["codex", "paseo"].contains($0.harness)
              && model.snapshot?.links.values.contains($0.destination) != true
          } ?? []
        if choices.isEmpty { Text(text.copy("暂无可关联的会话", "No available sessions")) }
        ForEach(choices, id: \.destination) { session in
          Button {
            Task { await model.change(source, title: title, destination: session.destination) }
          } label: {
            Label {
              Text(
                label(session.destination, session.state) + " · " + String(session.title.prefix(50)) + " · "
                  + String(session.id.prefix(12))
              )
            } icon: {
              SessionAppIcon.image(session.harness)
            }
          }
        }
        Divider()
        Button(text.copy("刷新会话", "Refresh Sessions")) { Task { await model.refresh() } }
      }.fixedSize().disabled(model.busy).task { await model.refresh() }

    }
    if let error = model.error, title != nil || current != nil {
      Button {
        model.error = nil
      } label: {
        Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
      }.help(error)
      if title != nil { Text(error).foregroundStyle(.red) }
    }
  }
}
