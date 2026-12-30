import AppKit
import SwiftUI

struct LocalApplicationsView: View {
  @Bindable var model: LocalApplicationsModel
  @FocusState.Binding var searchFocused: Bool
  let showGuidance: (LocalApplication?) -> Void
  @State private var pendingQuit: LocalApplicationInstance?
  private var text: L10n { .text }

  var body: some View {
    let sections = model.sections
    let duplicates = Dictionary(grouping: sections.pinned + sections.running, by: \.name).filter { $0.value.count > 1 }
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        SoftwarePageSearch(
          title: text.copy("搜索本机应用", "Search local apps"), query: $model.query, focused: $searchFocused)
        Spacer()
        Button(text.copy("卸载指引…", "Uninstall Guidance…")) { showGuidance(nil) }
      }.padding(.horizontal, NativePageLayout.horizontalInset)
      if let notice = model.notice {
        HStack {
          Text(notice.message).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
          Spacer()
          Button {
            model.notice = nil
          } label: {
            Image(systemName: "xmark.circle.fill")
          }
          .buttonStyle(.plain).accessibilityLabel(text.copy("关闭提示", "Dismiss"))
        }.padding(.horizontal, NativePageLayout.horizontalInset)
      }
      if sections.pinned.isEmpty && sections.running.isEmpty {
        ContentUnavailableView(
          model.query.isEmpty ? text.copy("暂无运行中的应用", "No Running Apps") : text.copy("没有匹配的应用", "No Matching Apps"),
          systemImage: model.query.isEmpty ? "macwindow" : "magnifyingglass"
        ).nativePageContent(.emptyState).frame(maxHeight: .infinity)
      } else {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            if !sections.pinned.isEmpty {
              Label(text.copy("已固定", "Pinned"), systemImage: "pin.fill")
                .font(.subheadline.bold()).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
              ForEach(sections.pinned) { app in row(app, showPath: duplicates[app.name] != nil) }
            }
            if !sections.running.isEmpty {
              Text(text.copy("运行中", "Running"))
                .font(.subheadline.bold()).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
                .padding(.top, sections.pinned.isEmpty ? 0 : 16)
              ForEach(sections.running) { app in row(app, showPath: duplicates[app.name] != nil) }
            }
          }.nativePageContent().padding(.bottom, 12)
        }
      }
    }
    .alert(
      text.copy("退出「\(pendingQuit?.application.name ?? "")」？", "Quit \(pendingQuit?.application.name ?? "")?"),
      isPresented: Binding(get: { pendingQuit != nil }, set: { if !$0 { pendingQuit = nil } }), presenting: pendingQuit
    ) { target in
      Button(text.copy("退出应用", "Quit App"), role: .destructive) { model.quit(target) }
      Button(text.copy("取消", "Cancel"), role: .cancel) {}
    } message: { target in
      Text(
        target.application.id.path + "\n"
          + text.copy("仅请求正常退出，应用可能提示保存更改。", "The app may ask to save changes before quitting normally."))
    }
  }

  private func row(_ app: LocalApplication, showPath: Bool) -> some View {
    let count = model.instances[app.id]?.count ?? 0
    let action = count == 0 ? text.copy("打开", "Open") : text.copy("唤起", "Activate")
    return HStack(spacing: 12) {
      Image(nsImage: NSWorkspace.shared.icon(forFile: app.id.path))
        .resizable().frame(width: 36, height: 36).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(app.name).fontWeight(.medium).lineLimit(1)
        if showPath {
          Text(app.id.path).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
        }
      }.help(app.id.path)
      Spacer()
      HStack(spacing: 6) {
        Circle().fill(count == 0 ? Color.secondary : Color.green).frame(width: 7, height: 7)
        Text(
          count > 1
            ? text.copy("\(count) 个实例", "\(count) instances")
            : count == 0 ? text.copy("未运行", "Not Running") : text.copy("运行中", "Running"))
      }.font(.caption).foregroundStyle(.secondary)
      Button(action) { Task { await model.open(app) } }
        .buttonStyle(.bordered).controlSize(.small)
        .disabled(model.opening != nil)
        .accessibilityLabel(action + " " + app.name)
      Menu {
        actions(app)
      } label: {
        Image(systemName: "ellipsis").frame(width: 24, height: 24)
      }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel(text.copy("管理 ", "Manage ") + app.name)
    }
    .padding(.vertical, 8).contentShape(Rectangle())
    .overlay(alignment: .bottom) { Divider().padding(.leading, 48) }
    .contextMenu { actions(app) }
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private func actions(_ app: LocalApplication) -> some View {
    // A lazy row can move between sections without being recreated.
    let pinned = model.isPinned(app)
    Button(
      pinned ? text.copy("取消固定", "Unpin") : text.copy("固定到顶部", "Pin to Top"),
      systemImage: pinned ? "pin.slash" : "pin"
    ) { model.togglePin(app) }
    Button(text.copy("在 Finder 中显示", "Show in Finder"), systemImage: "folder") { model.reveal(app) }
    Button(text.copy("卸载指引…", "Uninstall Guidance…"), systemImage: "info.circle") { showGuidance(app) }
    if let target = model.quitTarget(for: app) {
      Divider()
      Button(text.copy("退出应用…", "Quit App…"), systemImage: "power", role: .destructive) { pendingQuit = target }
    }
  }
}
