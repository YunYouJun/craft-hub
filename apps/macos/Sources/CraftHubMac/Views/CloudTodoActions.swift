import AppKit
import CraftHubMacCore
import SwiftUI

@MainActor enum CloudTodoApp {
  static let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "fun.yunle.todo")
  static let icon = app.map { NSWorkspace.shared.icon(forFile: $0.path) }

  static func link(for source: WorkItemSourceReference) -> URL? {
    guard source.providerId == "yunlefun-todo", source.kind == "task",
      !source.containerId.hasPrefix("shared:"), UUID(uuidString: source.itemId) != nil
    else { return nil }
    return URL(string: "fun.yunle.todo://open?taskId=\(source.itemId)")
  }

  static func open(_ target: WorkItemActionTarget) {
    guard let app, let source = target.item.sourceRef else { return }
    Task {
      do {
        if let url = link(for: source) {
          _ = try await NSWorkspace.shared.open([url], withApplicationAt: app, configuration: .init())
        } else {
          _ = try await NSWorkspace.shared.openApplication(at: app, configuration: .init())
        }
      } catch {
        NSApp.presentError(error)
      }
    }
  }
}

struct CloudTodoActions: View {
  let target: WorkItemActionTarget
  let actions: WorkItemQuickActionsModel
  private var text: L10n { .text }

  var body: some View {
    Button(text.copy("在云待办中打开", "Open in YunTodo"), systemImage: "arrow.up.forward.app") {
      CloudTodoApp.open(target)
    }.disabled(CloudTodoApp.app == nil)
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
