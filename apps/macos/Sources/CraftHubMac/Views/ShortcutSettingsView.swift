import AppKit
import CraftHubMacCore
import SwiftUI

struct ShortcutSettingsView: View {
  @Bindable var session: SettingsSession
  @Binding var shortcuts: [String: String]
  @State private var commands: [PaletteCapability] = []
  @State private var recording: String?
  @State private var monitor: Any?
  @State private var loading = false
  private var text: L10n { .text }

  var body: some View {
    Section(text.copy("应用快捷键", "Application Shortcuts")) {
      row(NativeShortcut.paletteID, text.commandPalette)
      LabeledContent(text.copy("设置", "Settings"), value: "⌘,")
      LabeledContent(text.copy("快速记录", "Quick Capture"), value: "⇧⌘Space")
      if recording != nil {
        Text(text.copy("按下快捷键，按 Esc 取消。", "Press a shortcut or Esc to cancel.")).foregroundStyle(.secondary)
      }
    }
    Section(text.copy("项目命令", "Project Commands")) {
      Picker(text.copy("项目", "Project"), selection: $session.projectID) {
        Text(text.copy("选择项目…", "Choose a project…")).tag("")
        ForEach(session.projects ?? []) { Text($0.name).tag($0.id) }
      }
      if loading { ProgressView().controlSize(.small) }
      if !session.projectID.isEmpty && !loading {
        TextField(text.copy("搜索命令", "Search commands"), text: $session.query).textFieldStyle(.roundedBorder)
        let matches = commands.filter {
          session.query.isEmpty || $0.name.localizedCaseInsensitiveContains(session.query)
        }
        if matches.isEmpty { Text(text.copy("没有匹配的命令", "No matching commands")).foregroundStyle(.secondary) }
        ForEach(matches.prefix(100)) { command in
          row("capability:\(session.projectID):\(command.id)", command.name)
        }
        if matches.count > 100 {
          Text(text.copy("仅显示前 100 项，请搜索以缩小范围。", "Showing the first 100. Search to narrow the list."))
        }
      }
    }
    .task(id: session.projectID) {
      stop()
      let id = session.projectID
      commands = []
      loading = !id.isEmpty
      guard !id.isEmpty else { return }
      defer { if !Task.isCancelled { loading = false } }
      do {
        let items = try await session.client.capabilities(projectID: id)
        guard !Task.isCancelled, session.projectID == id else { return }
        commands = items.filter { $0.kind == "command" }
      } catch { if !Task.isCancelled { session.error = error.localizedDescription } }
    }
    .onDisappear { stop() }
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in stop() }
  }

  private func row(_ id: String, _ name: String) -> some View {
    let palette = id == NativeShortcut.paletteID
    let value = shortcuts[id] ?? (palette ? NativeShortcut.defaultPalette : "")
    return LabeledContent(name) {
      Button(
        recording == id
          ? text.copy("录制中…", "Recording…") : value.isEmpty ? text.copy("录制", "Record") : NativeShortcut.display(value)
      ) {
        if recording == id { stop() } else { start(id) }
      }
      .accessibilityLabel(name + " " + NativeShortcut.display(value))
      Button(palette ? text.copy("重置", "Reset") : text.copy("清除", "Clear")) {
        stop()
        if palette { assign(NativeShortcut.defaultPalette, to: id) } else { shortcuts[id] = nil }
      }.disabled(palette ? value == NativeShortcut.defaultPalette : value.isEmpty)
    }
  }

  private func assign(_ value: String, to id: String) {
    if NativeShortcut.conflicts(value, id: id, shortcuts: shortcuts) {
      session.error = text.copy("快捷键已被占用，请换一个。", "This shortcut is already in use.")
      return
    }
    session.error = nil
    shortcuts[id] = value
  }

  private func start(_ id: String) {
    stop()
    recording = id
    session.error = nil
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      guard event.window === NSApp.keyWindow else { return event }
      if event.keyCode == 53 {
        stop()
        return nil
      }
      guard !event.isARepeat, let value = NativeShortcut.record(event) else { return nil }
      stop()
      assign(value, to: id)
      return nil
    }
  }
  private func stop() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
    recording = nil
  }
}

extension NativeShortcut {
  static func display(_ value: String) -> String {
    value.replacingOccurrences(of: "Mod+", with: "⌘").replacingOccurrences(of: "Control+", with: "⌃")
      .replacingOccurrences(of: "Shift+", with: "⇧").replacingOccurrences(of: "Alt+", with: "⌥")
  }
  static func conflicts(_ value: String, id: String, shortcuts: [String: String]) -> Bool {
    var existing = shortcuts
    if existing[paletteID] == nil { existing[paletteID] = defaultPalette }
    existing[id] = nil
    let reserved = [
      "Mod+,", "Mod+Shift+Space", "Mod+R", "Mod+F", "Mod+[", "Mod+]", "Mod+S", "Mod+Q", "Mod+W", "Mod+H", "Mod+M",
      "Mod+C", "Mod+X", "Mod+V", "Mod+Z", "Mod+A",
    ]
    guard let key = parse(value) else { return true }
    return (Array(existing.values) + reserved).contains { parse($0) == key }
  }
  static func record(_ event: NSEvent) -> String? {
    let flags = event.modifierFlags
    var parts: [String] = []
    if flags.contains(.command) { parts.append("Mod") }
    if flags.contains(.control) { parts.append("Control") }
    if flags.contains(.option) { parts.append("Alt") }
    if flags.contains(.shift) { parts.append("Shift") }
    let named: [UInt16: String] = [
      49: "Space", 36: "Enter", 48: "Tab", 51: "Backspace", 117: "Delete", 123: "ArrowLeft", 124: "ArrowRight",
      125: "ArrowDown", 126: "ArrowUp", 115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
    ]
    guard let raw = event.charactersIgnoringModifiers, let scalar = raw.unicodeScalars.first else { return nil }
    let number = Int(scalar.value) - Int(NSF1FunctionKey) + 1
    if (1...35).contains(number) {
      parts.append("F\(number)")
    } else if let name = named[event.keyCode] {
      parts.append(name)
    } else if scalar.isASCII {
      parts.append(raw.uppercased())
    } else {
      return nil
    }
    let value = parts.joined(separator: "+")
    return parse(value) == nil ? nil : value
  }
}
