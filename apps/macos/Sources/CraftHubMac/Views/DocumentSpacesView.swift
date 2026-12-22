import CraftHubMacCore
import SwiftUI

private enum SpaceEditor: String, CaseIterable {
  case builtin, obsidian, cms
  @MainActor var title: String {
    switch self {
    case .builtin: L10n.text.copy("内置编辑器", "Built-in Editor")
    case .obsidian: "Obsidian"
    case .cms: L10n.text.copy("云栈 CMS", "Yunle CMS")
    }
  }
}

struct DocumentSpacesView: View {
  @Bindable var model: WorkbenchModel
  @State private var spaces: [DocumentSpace] = []
  @State private var editing: DocumentSpace?
  @State private var choosing = false
  @State private var busy = false
  @State private var message: String?
  private var text: L10n { L10n.text }
  private var projects: [PaletteProject] { model.projects.projects }
  private var visible: [DocumentSpace] {
    guard let id = model.spaceProjectID else { return spaces }
    return spaces.filter { $0.preferences?.projectId == id }
  }

  var body: some View {
    let names = Dictionary(projects.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
    let rows = visible
    VStack(spacing: 0) {
      HStack {
        Text(text.copy("文档空间", "Document Spaces")).font(.title2)
        if busy { ProgressView().controlSize(.small) }
        Spacer()
        Picker(text.copy("关联项目", "Linked Project"), selection: $model.spaceProjectID) {
          Text(text.copy("全部项目", "All Projects")).tag(String?.none)
          ForEach(projects) { Text($0.name).tag(Optional($0.id)) }
        }.labelsHidden().frame(maxWidth: 210)
        Button(text.reload) { Task { await load() } }
        Button(text.copy("完整工作台", "Full Workbench"), action: model.showWebWorkbench)
        Button(text.copy("添加目录…", "Add Folder…"), systemImage: "folder.badge.plus") { choosing = true }
      }.padding().disabled(busy)
      if let message { NativeErrorView(message: message).padding(.horizontal) }
      List(rows) { space in
        let editor =
          space.localRoot == nil ? .builtin : SpaceEditor(rawValue: space.preferences?.editor ?? "") ?? .builtin
        HStack(spacing: 12) {
          Image(systemName: "folder").font(.title2).foregroundStyle(.secondary)
          VStack(alignment: .leading, spacing: 4) {
            Text(space.title).font(.headline)
            if let root = space.localRoot {
              Text(root).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(root)
            }
          }
          Spacer()
          if let id = space.preferences?.projectId {
            Text(names[id] ?? id).foregroundStyle(.secondary).lineLimit(1)
          }
          Button(text.copy("用\(editor.title)打开", "Open in \(editor.title)")) { open(space, editor) }
          Menu {
            ForEach(SpaceEditor.allCases, id: \.self) { item in
              Button(item.title) { open(space, item) }
            }
            Divider()
            Button(text.copy("空间设置…", "Space Settings…")) { editing = space }
          } label: {
            Label(text.copy("更多操作", "More Actions"), systemImage: "ellipsis.circle").labelStyle(.iconOnly)
          }.menuStyle(.borderlessButton).fixedSize().disabled(space.localRoot == nil)
        }.padding(.vertical, 6)
      }.overlay {
        if rows.isEmpty && !busy {
          ContentUnavailableView(
            text.copy("暂无文档空间", "No Document Spaces"), systemImage: "doc.text",
            description: Text(
              text.copy("添加目录，或在全部项目中为已有空间设置关联项目。", "Add a folder or link an existing space under All Projects.")))
        }
      }
    }
    .task { await load() }
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
      do {
        let url = try result.get()
        Task {
          let path = await Task.detached { url.resolvingSymlinksInPath().path }.value
          if let existing = spaces.first(where: { $0.localRoot == path }) {
            editing = existing
          } else {
            await save(url.path, .init(projectId: model.spaceProjectID, editor: "builtin"))
          }
        }
      } catch { message = error.localizedDescription }
    }
    .sheet(item: $editing) { space in
      SpaceSettings(space: space, projects: projects) { preferences in
        editing = nil
        if let root = space.localRoot { Task { await save(root, preferences) } }
      }
    }
  }

  private func load() async {
    guard let client = model.projects.client else { return }
    busy = true
    message = nil
    defer { busy = false }
    async let catalog: Void = model.projects.load()
    do { spaces = try await client.documentSpaces() } catch { message = error.localizedDescription }
    await catalog
    if let error = model.projects.error { message = error }
  }

  private func save(_ path: String, _ preferences: DocumentSpace.Preferences) async {
    guard let client = model.projects.client else { return }
    busy = true
    message = nil
    defer { busy = false }
    do {
      let saved = try await client.registerSpace(path: path, preferences: preferences)
      if let index = spaces.firstIndex(where: { $0.id == saved.id }) {
        spaces[index] = saved
      } else {
        spaces.append(saved)
      }
    } catch { message = error.localizedDescription }
  }

  private func open(_ space: DocumentSpace, _ editor: SpaceEditor) {
    message = nil
    switch editor {
    case .builtin:
      model.navigateToWebPath("/spaces/\(space.id)")
    case .obsidian:
      guard let url = space.vaultURL, NSWorkspace.shared.urlForApplication(toOpen: url) != nil,
        NSWorkspace.shared.open(url)
      else {
        message = text.copy("请安装 Obsidian 并将目录添加为仓库。", "Install Obsidian and register the folder as a vault.")
        return
      }
    case .cms:
      guard let path = space.siteRoot(in: projects) else {
        message = text.copy("请重新关联站点项目。", "Relink the site project.")
        return
      }
      guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "fun.yunle.cms") else {
        message = text.copy("未找到云栈 CMS，请先安装桌面应用。", "Install the Yunle CMS desktop app first.")
        return
      }
      Task {
        do {
          _ = try await NSWorkspace.shared.open(
            [URL(fileURLWithPath: path, isDirectory: true)], withApplicationAt: app, configuration: .init())
        } catch { message = error.localizedDescription }
      }
    }
  }
}

private struct SpaceSettings: View {
  let space: DocumentSpace
  let projects: [PaletteProject]
  let save: (DocumentSpace.Preferences) -> Void
  @State private var project: String?
  @State private var editor = SpaceEditor.builtin
  @Environment(\.dismiss) private var dismiss
  private var text: L10n { L10n.text }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text(space.title).font(.title2)
      Form {
        Picker(text.copy("关联项目", "Linked Project"), selection: $project) {
          Text(text.copy("无", "None")).tag(String?.none)
          if let project, !projects.contains(where: { $0.id == project }) {
            Text(project).tag(Optional(project))
          }
          ForEach(projects) { Text($0.name).tag(Optional($0.id)).help($0.path) }
        }
        Picker(text.copy("默认编辑器", "Default Editor"), selection: $editor) {
          ForEach(SpaceEditor.allCases, id: \.self) { Text($0.title).tag($0) }
        }
      }
      Text(
        text.copy(
          "Obsidian 需要已登记的仓库。云栈打开关联项目，未关联时打开空间目录。",
          "Obsidian requires a registered vault. CMS opens the linked project or the space folder if unlinked.")
      )
      .font(.caption).foregroundStyle(.secondary)
      HStack {
        Spacer()
        Button(text.copy("取消", "Cancel")) { dismiss() }.keyboardShortcut(.cancelAction)
        Button(text.copy("保存", "Save")) { save(.init(projectId: project, editor: editor.rawValue)) }
          .keyboardShortcut(.defaultAction)
      }
    }.padding(24).frame(width: 420)
      .onAppear {
        project = space.preferences?.projectId
        editor = SpaceEditor(rawValue: space.preferences?.editor ?? "") ?? .builtin
      }
  }
}
