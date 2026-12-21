import CraftHubMacCore
import SwiftUI

struct RepositoryLabel: View {
  let path: String
  let root: String

  struct Parts: Equatable {
    let name: String
    let domain: String?
    let host: String?
    let owner: String?

    init(path: String, root: String) {
      let prefix = root == "/" ? root : root + "/"
      let relative =
        path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : URL(fileURLWithPath: path).lastPathComponent
      var parts = relative.split(separator: "/").map(String.init)
      name = parts.popLast() ?? relative
      if let first = parts.first, first.contains("."), !first.hasPrefix(".") {
        let domain = parts.removeFirst().lowercased()
        self.domain = domain
        host = RepositoryHost.shortLabel(for: domain)
      } else {
        domain = nil
        host = nil
      }
      owner = parts.isEmpty ? nil : parts.joined(separator: "/")
    }
  }

  static func loadIcons(from directory: URL) -> [String: NSImage] {
    RepositoryHostIcon.loadIcons(from: directory)
  }

  static var github: NSImage? { RepositoryHostIcon.github }

  var body: some View {
    let parts = Parts(path: path, root: root)
    HStack(spacing: 6) {
      if let domain = parts.domain {
        RepositoryHostIcon(domain: domain, fallback: .badge(parts.host))
          .layoutPriority(2)
      }
      if let owner = parts.owner {
        Text(owner).font(.callout).foregroundStyle(.secondary).truncationMode(.middle)
          .frame(maxWidth: 90, alignment: .trailing)
        Text("/").foregroundStyle(.tertiary).fixedSize()
      }
      Text(parts.name).fontWeight(.medium).truncationMode(.middle).layoutPriority(1)
    }
    .lineLimit(1).help(path).accessibilityElement(children: .ignore).accessibilityLabel(path)
  }
}

struct RepositoryStatus: View {
  let row: LocalRepository
  struct Indicator {
    let icon: String
    let color: Color
    let label: String
    var count: Int?
    var description: String { count.map { "\(label) \($0)" } ?? label }
  }

  var indicators: [Indicator] {
    let text = L10n.text
    guard let state = row.state else { return [] }
    if state.failed {
      return [Indicator(icon: "exclamationmark.triangle.fill", color: .red, label: text.copy("读取失败", "Read failed"))]
    }
    var items: [Indicator] = []
    func add(_ icon: String, _ color: Color, _ zh: String, _ en: String, _ count: Int? = nil) {
      if let count, count <= 0 { return }
      items.append(Indicator(icon: icon, color: color, label: text.copy(zh, en), count: count))
    }
    if !state.hasHead {
      add("circle.dotted", .secondary, "暂无提交", "No commits")
    } else if state.detached {
      add("arrow.triangle.branch", .orange, "分离头指针", "Detached HEAD")
    } else if state.upstreamGone {
      add("exclamationmark.triangle", .red, "上游已删除", "Upstream gone")
    } else if row.upstream == nil {
      add("link.badge.plus", .secondary, "无上游", "No upstream")
    }
    add("plus.square.fill", .green, "已暂存", "Staged", state.staged)
    add("pencil", .orange, "未暂存", "Unstaged", state.unstaged)
    add("questionmark.square", .purple, "未跟踪", "Untracked", state.untracked)
    add("arrow.up", .blue, "领先", "Ahead", state.ahead)
    add("arrow.down", .orange, "落后", "Behind", state.behind)
    add("archivebox", .secondary, "储藏", "Stashes", state.stashes)
    if items.isEmpty { add("checkmark.circle.fill", .green, "干净", "Clean") }
    return items
  }

  var body: some View {
    let items = indicators
    let summary = items.map(\.description).joined(separator: " · ")
    Group {
      if items.isEmpty {
        Text(row.details).lineLimit(1)
      } else {
        ViewThatFits(in: .horizontal) {
          badges(items, limit: items.count)
          badges(items, limit: 2)
          badges(items, limit: 1)
        }
      }
    }
    .help(items.isEmpty ? row.details : summary + "\n" + row.details)
    .accessibilityElement(children: .ignore).accessibilityLabel(items.isEmpty ? row.details : summary)
  }

  private func badges(_ items: [Indicator], limit: Int) -> some View {
    HStack(spacing: 9) {
      ForEach(items.prefix(limit), id: \.icon) { item in
        HStack(spacing: 3) {
          Image(systemName: item.icon).foregroundStyle(item.color)
          if let count = item.count {
            Text(String(count)).monospacedDigit()
          } else if items.count == 1 {
            Text(item.label).foregroundStyle(.secondary)
          }
        }
      }
      if items.count > limit { Text("+\(items.count - limit)").foregroundStyle(.secondary) }
    }.font(.callout).fixedSize()
  }
}
