import CraftHubMacCore
import SwiftUI
import UniformTypeIdentifiers

struct RepositoryBrowser: View {
  let projects: ProjectsModel
  @Environment(\.dismiss) private var dismiss
  @State private var root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("repos").path
  @State private var installing = false
  @State private var choosing = false
  @State private var busy = false
  @State private var rows: [LocalRepository] = []
  @State private var selection = Set<String>()
  @State private var filters = RepositoryFilters()
  @State private var authorizeNew = false
  @State private var message = ""
  @State private var results: [String: String] = [:]
  @State private var review: Review?
  @State private var cleanup: RepositoryCleanup?
  private var text: L10n { .text }
  private struct Review: Identifiable {
    let id = UUID()
    let trust: Bool
    let targets: [(LocalRepository, PaletteProject?)]
    var batch = false
    var eligible: [(LocalRepository, PaletteProject?)] {
      targets.filter { !batch || $0.0.canFastForwardBehind }
    }
  }
  private var filtered: [LocalRepository] {
    rows.filter(filters.matches)
  }
  private var filterBar: some View {
    let behind = filtered.filter { $0.states?.contains("behind") == true }
    return HStack {
      Picker(text.copy("平台", "Platform"), selection: $filters.host) {
        Text(text.copy("全部平台", "All platforms")).tag("")
        ForEach(Set(rows.compactMap(\.host)).sorted(), id: \.self) { host in
          Text(RepositoryFilters.name(host)).tag(host)
        }
      }.frame(width: 180)
      Picker(text.copy("状态", "Status"), selection: $filters.status) {
        ForEach(RepositoryFilters.options, id: \.0) { option in
          Text(text.copy(option.1, option.2)).tag(option.0)
        }
      }.frame(width: 190)
      Button(text.copy("只看落后", "Behind only")) { filters.status = "behind" }
      Spacer()
      Button(
        text.copy("更新落后仓库 (\(behind.count))…", "Update behind (\(behind.count))…"), systemImage: "arrow.down.circle"
      ) {
        authorizeNew = false
        let catalog = registered
        review = Review(trust: false, targets: behind.map { ($0, catalog[$0.path]) }, batch: true)
      }.buttonStyle(.borderedProminent).disabled(behind.isEmpty)
        .help(
          text.copy(
            "更新当前筛选范围内所有落后仓库，无需选中行。", "Review all behind repositories matching the filters, regardless of selection."))
    }
  }
  private var selected: [LocalRepository] { filtered.filter { selection.contains($0.path) } }
  private var registered: [String: PaletteProject] {
    Dictionary(projects.projects.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
  }

  var body: some View {
    let catalog = registered
    let targets = selected.compactMap { row in catalog[row.path].map { (row, $0) } }
    let newRows = selected.filter { catalog[$0.path] == nil }
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text(text.copy("Git 仓库", "Git Repositories")).font(.title2.bold())
        Spacer()
        Button(text.copy("安装命令行…", "Install CLI…")) { installing = true }
        TextField(text.copy("搜索路径或分支", "Search paths or branches"), text: $filters.query).frame(width: 230)
      }
      HStack {
        Button(text.copy("选择目录…", "Choose Folder…")) { choosing = true }
        Text(root).lineLimit(1).truncationMode(.middle).help(root)
        Spacer()
        if busy { ProgressView().controlSize(.small) }
        Button(text.copy("扫描", "Scan"), systemImage: "magnifyingglass") { scan() }
      }
      Text(
        text.copy(
          "按需启动内置 Workstation。扫描只读取本地状态，落后数基于本地跟踪分支。",
          "Workstation starts on demand. Scans use local tracking refs without fetching.")
      )
      .font(.caption).foregroundStyle(.secondary)
      filterBar.onChange(of: filters) { selection = [] }
      Table(filtered, selection: $selection) {
        TableColumn(text.copy("仓库", "Repository")) { row in
          RepositoryLabel(path: row.path, root: root)
        }.width(min: 230, ideal: 330)
        TableColumn(text.copy("分支", "Branch")) { row in
          Text(row.branch ?? "—").lineLimit(1).help(row.upstream ?? row.branch ?? "—")
        }.width(min: 68, ideal: 110)
        TableColumn(text.copy("本地状态", "Local Status")) { row in
          RepositoryStatus(row: row)
        }.width(min: 130, ideal: 190)
        TableColumn(text.copy("项目登记", "Project")) { row in
          if let project = catalog[row.path] {
            Text(project.trust == "trusted" ? text.copy("已信任", "Trusted") : text.copy("未信任", "Untrusted"))
          } else {
            Text(text.copy("未登记", "Unregistered")).foregroundStyle(.secondary)
              .help(
                text.copy(
                  "尚未加入 Craft Hub 项目列表，不影响本地 Git 仓库。", "Not in the Craft Hub project list. Local Git is unaffected."))
          }
        }.width(95)
        TableColumn(text.copy("操作结果", "Result")) { row in Text(results[row.path] ?? "—") }.width(95)
      }
      .overlay {
        if filtered.isEmpty && !busy {
          Text(rows.isEmpty ? text.copy("选择目录后点击扫描", "Choose a folder and scan") : text.copy("没有匹配仓库", "No matches"))
            .foregroundStyle(.secondary)
        }
      }
      if !message.isEmpty { Text(message).font(.callout).textSelection(.enabled).lineLimit(3) }
      HStack {
        Text(text.copy("已选 \(selected.count) / \(filtered.count)", "\(selected.count) of \(filtered.count) selected"))
          .foregroundStyle(.secondary)
        Spacer()
        Button(text.copy("清理检查…", "Review Cleanup…"), systemImage: "trash") {
          if let row = selected.first { inspectCleanup(row.path) }
        }.disabled(selected.count != 1)
          .help(text.copy("选中一个仓库，检查本地历史和未提交工作。", "Select one repository to inspect history and pending work."))
        Button(text.copy("添加项目", "Add Projects")) {
          Task {
            await projects.add(newRows.map { URL(fileURLWithPath: $0.path) })
            message = projects.error ?? ""
          }
        }.disabled(newRows.isEmpty || newRows.count > 100)
        Button(text.copy("信任项目…", "Trust Project…")) {
          review = Review(trust: true, targets: targets.map { ($0.0, $0.1) })
        }
        .disabled(selected.count != 1 || targets.count != 1 || targets.first?.1.trust != "untrusted")
        Button(text.copy("拉取更新…", "Pull Updates…")) {
          review = Review(trust: false, targets: targets.map { ($0.0, $0.1) })
        }
        .disabled(
          targets.isEmpty || targets.count != selected.count
            || targets.contains { $0.1.trust != "trusted" || $0.0.upstream == nil || $0.0.branch == nil }
        )
        .help(text.copy("请选择有上游分支的已信任项目", "Select trusted projects with upstream branches"))
        Button(text.copy("完成", "Done")) { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }
    .padding(20).frame(minWidth: 920, idealWidth: 980, minHeight: 470, idealHeight: 560)
    .disabled(busy || projects.adding).interactiveDismissDisabled(busy || projects.adding)
    .alert(text.copy("安装 Workstation 命令行？", "Install Workstation CLI?"), isPresented: $installing) {
      Button(text.copy("取消", "Cancel"), role: .cancel) {}
      Button(text.copy("安装", "Install")) {
        guard let client = projects.client else { return }
        busy = true
        Task {
          defer { busy = false }
          do {
            try await client.installWorkstationLauncher()
            message = text.copy("已安装到 ~/.local/bin/workstation", "Installed at ~/.local/bin/workstation")
          } catch { message = error.localizedDescription }
        }
      }
    } message: {
      Text(
        text.copy(
          "在 ~/.local/bin/workstation 创建指向本应用内置 CLI 的链接，不覆盖已有文件。终端需有 Node.js。应用内扫描和拉取无需安装。",
          "Link ~/.local/bin/workstation to this app’s CLI without overwriting files. Requires Node.js in the terminal. In-app scans and pulls work without this link."
        ))
    }
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
      if let url = try? result.get() {
        root = url.resolvingSymlinksInPath().path
        rows = []
        results = [:]
        selection = []
        message = ""
        filters = RepositoryFilters()
      }
    }
    .sheet(item: $cleanup) { plan in
      RepositoryCleanupReview(plan: plan) { accept in
        cleanup = nil
        guard let review = plan.review else { return }
        inspectCleanup(plan.path, review: review, accept: accept)
      }
    }
    .sheet(item: $review) { pending in
      let needsTrust = pending.eligible.filter { $0.1?.trust != "trusted" }.count
      let count = pending.eligible.count - (authorizeNew ? 0 : needsTrust)
      VStack(alignment: .leading, spacing: 14) {
        Text(pending.trust ? text.copy("信任此项目？", "Trust this project?") : text.copy("确认拉取更新", "Confirm Pull")).font(
          .headline)
        Text(
          pending.trust
            ? text.copy(
              "信任后可运行此项目声明的命令。此操作不会拉取或执行命令。", "Trust allows project commands. This step runs no command or pull.")
            : text.copy(
              "Workstation 将执行 git pull --ff-only，跳过需要处理的仓库。",
              "Workstation will run git pull --ff-only and skip repositories needing attention."))
        if pending.batch {
          Text(
            text.copy(
              "将更新 \(count) 个，跳过 \(pending.targets.count-count) 个。",
              "Update \(count), skip \(pending.targets.count-count)."))
          if needsTrust > 0 {
            Toggle(
              text.copy(
                "登记并永久信任下方标记的 \(needsTrust) 个项目，允许后续运行项目命令",
                "Register and permanently trust the \(needsTrust) marked projects, allowing future project commands"),
              isOn: $authorizeNew)
          }
        }
        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            ForEach(pending.targets.indices, id: \.self) { index in
              let row = pending.targets[index].0
              if pending.batch && !row.canFastForwardBehind {
                Text(text.copy("跳过", "Skip") + " · " + row.details).foregroundStyle(.secondary)
              } else if pending.batch && pending.targets[index].1?.trust != "trusted" {
                Text(text.copy("需新增信任", "Requires trust")).foregroundStyle(.orange)
              }
              Text(row.path).textSelection(.enabled)
              if !pending.trust { Text("\(row.branch ?? "") ← \(row.upstream ?? "")").foregroundStyle(.secondary) }
            }
          }.frame(maxWidth: .infinity, alignment: .leading)
        }.frame(maxHeight: 220)
        HStack {
          Spacer()
          Button(text.copy("取消", "Cancel")) { review = nil }.keyboardShortcut(.cancelAction)
          Button(pending.trust ? text.copy("信任", "Trust") : text.copy("拉取", "Pull")) {
            review = nil
            apply(pending, includeNew: authorizeNew)
          }.disabled(pending.batch && count == 0)
        }
      }.padding(20).frame(width: 540)
    }
  }

  private func inspectCleanup(_ path: String, review: String? = nil, accept: Bool = false) {
    guard !busy, let client = projects.client else { return }
    busy = true
    message = text.copy("正在检查本地仓库…", "Inspecting checkout…")
    Task {
      defer { busy = false }
      do {
        let result = try await client.repositoryCleanup(root: root, path: path, review: review, acceptLocalData: accept)
        guard client === projects.client else { return }
        if result.moved {
          selection = []
          rows.removeAll { $0.path == path }
          results[path] = nil
          message = text.copy("已移到废纸篓，可在访达中恢复。", "Moved to Trash. Restore in Finder. ") + path
        } else {
          message = ""
          cleanup = result
        }
      } catch {
        message = text.copy("无法完成清理检查或移动，请重新扫描。", "Review or move failed. Rescan. ") + error.localizedDescription
      }
    }
  }

  private func scan() {
    guard !busy, let client = projects.client else { return }
    busy = true
    selection = []
    results = [:]
    message = ""
    rows = []
    Task {
      defer { busy = false }
      do {
        let found = try await client.repositories(root: root)
        guard client === projects.client else { return }
        rows = found
        if rows.isEmpty { message = text.copy("此目录下未发现 Git 仓库。", "No Git repositories found.") }
      } catch { message = error.localizedDescription }
    }
  }

  private func apply(_ pending: Review, includeNew: Bool) {
    guard !busy, let client = projects.client else { return }
    busy = true
    message = ""
    results = [:]
    Task {
      defer { busy = false }
      var updated = 0
      var failed = 0
      var lastError = ""
      for (index, target) in pending.targets.enumerated() {
        guard client === projects.client else { return }
        let (row, existing) = target
        if pending.batch && (!row.canFastForwardBehind || (!includeNew && existing?.trust != "trusted")) {
          results[row.path] = text.copy("已跳过", "Skipped")
          continue
        }
        message = "\(index+1)/\(pending.targets.count) · \(row.path)"
        do {
          var project: PaletteProject
          if let existing {
            project = existing
          } else {
            guard pending.batch && includeNew else { throw RuntimeAPIError.invalidResponse }
            project = try await client.addProject(path: row.path)
          }
          guard project.path == row.path else { throw RuntimeAPIError.invalidResponse }
          if pending.trust || (pending.batch && includeNew && project.trust != "trusted") {
            _ = try await client.trustRepository(projectID: project.id)
          }
          if !pending.trust {
            let status = try await client.pullRepository(row, projectID: project.id, behindOnly: pending.batch)
            if status == "updated" { updated += 1 }
            results[row.path] =
              status == "updated"
              ? text.copy("已更新", "Updated")
              : status == "unchanged" ? text.copy("已是最新", "Up to date") : text.copy("已跳过", "Skipped")
          }
        } catch {
          failed += 1
          results[row.path] = text.copy("失败", "Failed")
          lastError = error.localizedDescription
        }
      }
      if pending.trust || (pending.batch && includeNew) { await projects.load(force: true) }
      if pending.trust {
        message = lastError
        return
      }
      message = text.copy("正在刷新本地状态…", "Refreshing local status…")
      do { rows = try await client.repositories(root: root) } catch {
        lastError += text.copy(" 刷新失败，请重新扫描。", " Refresh failed. Rescan.")
      }
      selection = []
      let skipped = pending.targets.count - updated - failed
      message =
        text.copy(
          "更新 \(updated) 个，跳过或已最新 \(skipped) 个，失败 \(failed) 个。",
          "Updated \(updated), skipped or current \(skipped), failed \(failed). ") + lastError
    }
  }
}

struct RepositoryFilters: Equatable {
  var query = ""
  var host = ""
  var status = ""

  func matches(_ row: LocalRepository) -> Bool {
    (host.isEmpty || row.host == host) && (status.isEmpty || row.states?.contains(status) == true)
      && (query.isEmpty || row.path.localizedStandardContains(query)
        || row.branch?.localizedStandardContains(query) == true)
  }

  static let options = [
    ("", "全部状态", "All statuses"), ("behind", "落后远端", "Behind"), ("ahead", "领先远端", "Ahead"),
    ("clean", "干净且同步", "Clean and synced"), ("staged", "已暂存", "Staged"), ("unstaged", "未暂存", "Unstaged"),
    ("untracked", "未跟踪", "Untracked"), ("stashes", "有储藏", "Stashes"), ("no-upstream", "无上游", "No upstream"),
    ("detached", "分离头指针", "Detached HEAD"), ("empty", "无提交", "Empty"), ("failed", "读取失败", "Failed"),
  ]
  private static let names: [String: String] = {
    let url = NativeStorage.directory.appendingPathComponent("RepositoryIcons/hosts.json")
    guard let data = try? Data(contentsOf: url) else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }()
  static func name(_ host: String) -> String { host == "github.com" ? "GitHub" : names[host] ?? host }
}
