import AppKit
import CraftHubMacCore
import SwiftUI

/// Rows share one window-owned model so a pending write cannot be submitted twice from different surfaces.
struct WorkItemQuickActions: View {
  let target: WorkItemActionTarget
  let model: WorkItemQuickActionsModel
  var showsStatus = true
  private var text: L10n { .text }
  var body: some View {
    HStack(spacing: 8) {
      Button {
        Task { await model.open(target) }
      } label: {
        Label(text.copy("详情", "Details"), systemImage: "doc.text.magnifyingglass")
      }
      .help(text.copy("查看事项详情", "View Item Details"))
      SourceApplicationButton(item: target.item, compact: true)
      if showsStatus, let status = target.item.statusLabel ?? target.item.status {
        Button {
          Task { await model.open(target, mode: .status) }
        } label: {
          HStack(spacing: 4) {
            WorkItemStatusLabel(title: status, category: target.item.statusCategory)
            if !target.readOnly && target.item.statusUpdateAvailable != false {
              Image(systemName: "chevron.down").font(.caption2)
            }
          }
        }
        .help(text.copy("查看或更改状态", "View or Change Status"))
      }
    }.buttonStyle(.borderless).controlSize(.small).disabled(model.pending)
  }
}

/// Open the installed source app only on explicit request. No item data is sent to it.
struct SourceApplicationButton: View {
  let item: IntegrationPresentation.Entity
  var compact = false
  @State private var failed = false
  private var text: L10n { .text }

  var body: some View {
    if case .string(let id) = item.metadata?["sourceAppBundleId"],
      let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
      url.pathExtension == "app"
    {
      let name = url.deletingPathExtension().lastPathComponent
      let label = text.copy("复制标题并打开\(name)", "Copy Title and Open \(name)")
      Button {
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(item.title, forType: .string) else {
          failed = true
          return
        }
        Task {
          do { _ = try await NSWorkspace.shared.openApplication(at: url, configuration: .init()) } catch {
            failed = true
          }
        }
      } label: {
        if compact {
          Image(systemName: "arrow.up.forward.app")
        } else {
          Label(label, systemImage: "arrow.up.forward.app")
        }
      }.help(label).accessibilityLabel(label)
        .alert(text.copy("无法复制标题或打开应用", "Could not copy title or open app"), isPresented: $failed) {
          Button("OK") {}
        }
    }
  }
}
