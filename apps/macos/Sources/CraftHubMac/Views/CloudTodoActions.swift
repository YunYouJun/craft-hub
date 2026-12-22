import AppKit
import CraftHubMacCore
import SwiftUI

@MainActor enum CloudTodoApp {
  static var app: URL? {
    for id in ["fun.yunle.todo", "fun.yunle.todo.macos"] {
      if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return url }
    }
    return nil
  }
  static var icon: NSImage? { app.map { NSWorkspace.shared.icon(forFile: $0.path) } }

  static func link(for source: WorkItemSourceReference) -> URL? {
    guard source.providerId == "yunlefun-todo", source.kind == "task",
      !source.containerId.hasPrefix("shared:"), UUID(uuidString: source.itemId) != nil
    else { return nil }
    return URL(string: "fun.yunle.todo://open?taskId=\(source.itemId)")
  }

  static func openAll(fallback: @escaping @MainActor () -> Void) {
    Task { await route(source: nil, launch: launch, fallback: fallback) }
  }

  static func openDetails(_ target: WorkItemActionTarget, actions: WorkItemQuickActionsModel) {
    Task {
      guard let source = target.item.sourceRef else { return await actions.open(target) }
      await route(source: source, launch: launch) { await actions.open(target) }
    }
  }

  // A missing detail link must never turn into an app-only launch.
  static func route(
    source: WorkItemSourceReference?, launch: (URL?) async -> Bool, fallback: () async -> Void
  ) async {
    if let source {
      if let url = link(for: source), await launch(url) { return }
    } else if await launch(nil) {
      return
    }
    await fallback()
  }

  private static func launch(_ url: URL?) async -> Bool {
    guard let app else { return false }
    do {
      if let url {
        _ = try await NSWorkspace.shared.open([url], withApplicationAt: app, configuration: .init())
      } else {
        _ = try await NSWorkspace.shared.openApplication(at: app, configuration: .init())
      }
      return true
    } catch {
      return false
    }
  }
}

struct CloudTodoActions: View {
  let target: WorkItemActionTarget
  let actions: WorkItemQuickActionsModel
  private var text: L10n { .text }

  var body: some View {
    if let source = target.item.sourceRef, CloudTodoApp.link(for: source) != nil, CloudTodoApp.app != nil {
      Button(text.copy("在云待办中打开", "Open in YunTodo"), systemImage: "arrow.up.forward.app") {
        CloudTodoApp.openDetails(target, actions: actions)
      }
    }
    Button(text.copy("在 Craft Hub 中查看详情", "View Details in Craft Hub"), systemImage: "doc.text.magnifyingglass") {
      Task { await actions.open(target) }
    }
    if target.canEditSharedTodo {
      Button(text.copy("修改待办标题…", "Rename Task…"), systemImage: "pencil") {
        let alert = NSAlert()
        alert.messageText = text.copy("修改共享待办标题", "Rename Shared Task")
        let field = NSTextField(string: target.item.title)
        field.frame = NSRect(x: 0, y: 0, width: 340, height: 24)
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        alert.addButton(withTitle: text.copy("保存", "Save"))
        alert.addButton(withTitle: text.copy("取消", "Cancel")).keyEquivalent = "\u{1b}"
        let window = NSApp.keyWindow
        Task {
          let response = if let window { await alert.beginSheetModal(for: window) } else { alert.runModal() }
          if response == .alertFirstButtonReturn {
            await actions.completion.renameTask(target, title: field.stringValue)
          }
        }
      }.disabled(actions.pending)
    }
    Button(text.copy("删除待办…", "Delete Task…"), systemImage: "trash", role: .destructive) {
      let alert = NSAlert()
      alert.alertStyle = .warning
      alert.messageText = text.copy("删除「\(target.item.title)」？", "Delete “\(target.item.title)”?")
      alert.informativeText =
        target.canEditSharedTodo
        ? text.copy("所有清单成员都将失去这条待办。", "This removes the task for everyone on this list.")
        : text.copy(
          "此操作会同步删除云端和其他设备上的待办。", "This deletes the task from the cloud and your other devices.")
      alert.addButton(withTitle: text.copy("取消", "Cancel")).keyEquivalent = "\u{1b}"
      alert.addButton(withTitle: text.copy("删除", "Delete")).hasDestructiveAction = true
      alert.window.defaultButtonCell = alert.buttons[0].cell as? NSButtonCell
      alert.buttons[0].keyEquivalentModifierMask = []
      alert.buttons[1].keyEquivalent = ""
      let window = NSApp.keyWindow
      Task {
        let response = if let window { await alert.beginSheetModal(for: window) } else { alert.runModal() }
        if response == .alertSecondButtonReturn { await actions.completion.deleteTask(target) }
      }
    }.disabled(!target.canDeleteCloudTodo || actions.pending)
  }
}
