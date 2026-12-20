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
        switch domain {
        case "github.com": host = "GitHub"
        case "gitlab.com": host = "GitLab"
        default:
          let labels = domain.split(separator: ".")
          host = labels.count > 2 && labels.first == "git" ? labels[1].uppercased() : domain
        }
      } else {
        domain = nil
        host = nil
      }
      owner = parts.isEmpty ? nil : parts.joined(separator: "/")
    }
  }

  // User-provided platform icons remain in the local profile, outside the shared application bundle.
  private static let localIcons = loadIcons(from: NativeStorage.directory.appendingPathComponent("RepositoryIcons"))

  static func loadIcons(from directory: URL) -> [String: NSImage] {
    let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
    var icons: [String: NSImage] = [:]
    for file in files where file.pathExtension.lowercased() == "png" {
      if let image = NSImage(contentsOf: file) {
        icons[file.deletingPathExtension().lastPathComponent.lowercased()] = image
      }
    }
    return icons
  }

  static let github = Bundle.module.url(
    forResource: "github.com", withExtension: "ico", subdirectory: "RepositoryIcons"
  )
  .flatMap { NSImage(contentsOf: $0) }

  var body: some View {
    let parts = Parts(path: path, root: root)
    HStack(spacing: 6) {
      if parts.domain == "github.com", let image = Self.github {
        Image(nsImage: image).renderingMode(.template).resizable().scaledToFit()
          .frame(width: 16, height: 16).foregroundStyle(.primary).fixedSize()
      } else if let domain = parts.domain, let image = Self.localIcons[domain] {
        Image(nsImage: image).renderingMode(.original).resizable().scaledToFit()
          .frame(width: 16, height: 16).fixedSize()
      } else if let host = parts.host {
        let color: Color = host == "GitLab" ? .orange : .teal
        Text(host).font(.caption.weight(.semibold)).foregroundStyle(color)
          .padding(.horizontal, 5).padding(.vertical, 1)
          .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
          .frame(maxWidth: 60)
      }
      if let owner = parts.owner {
        Text(owner).font(.callout).foregroundStyle(.secondary).truncationMode(.middle)
          .frame(maxWidth: 90, alignment: .trailing)
        Text("/").foregroundStyle(.tertiary)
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
