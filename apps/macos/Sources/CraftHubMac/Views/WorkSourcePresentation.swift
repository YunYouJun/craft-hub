import AppKit
import CraftHubMacCore

/// Pure presentation helpers for Home work-source selection, duplicate title disambiguation, and neutral bezels.
@MainActor enum WorkSourcePresentation {
  /// Neutral elevated active segment color matching Light (light gray) and Dark (graphite) appearances.
  static let neutralSelectedSegmentBezelColor = NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      ? NSColor(srgbRed: 0.28, green: 0.28, blue: 0.30, alpha: 1)
      : NSColor(srgbRed: 0.90, green: 0.90, blue: 0.92, alpha: 1)
  }

  /// Disambiguate duplicate source titles using `sectionTitle`, then `accountLabel`, then a stable index.
  static func resolveDisplayTitles(_ sources: [TodayFocusSnapshot.Source]) -> [String: String] {
    var titleCounts: [String: Int] = [:]
    for source in sources { titleCounts[source.title, default: 0] += 1 }

    var candidateTitles: [String: String] = [:]
    for source in sources {
      if titleCounts[source.title, default: 0] > 1,
        let section = source.sectionTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
        !section.isEmpty, section != source.title
      {
        candidateTitles[source.key] = "\(source.title) · \(section)"
      } else {
        candidateTitles[source.key] = source.title
      }
    }

    var candidateCounts: [String: Int] = [:]
    for source in sources {
      let label = candidateTitles[source.key] ?? source.title
      candidateCounts[label, default: 0] += 1
    }

    var withAccount: [String: String] = [:]
    for source in sources {
      let base = candidateTitles[source.key] ?? source.title
      if candidateCounts[base, default: 0] > 1,
        let account = source.accountLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
        !account.isEmpty
      {
        withAccount[source.key] = "\(base) · \(account)"
      } else {
        withAccount[source.key] = base
      }
    }

    var accountCounts: [String: Int] = [:]
    for source in sources {
      let label = withAccount[source.key] ?? source.title
      accountCounts[label, default: 0] += 1
    }

    var seenIndices: [String: Int] = [:]
    var resolved: [String: String] = [:]
    for source in sources {
      let base = withAccount[source.key] ?? source.title
      if accountCounts[base, default: 0] > 1 {
        let index = (seenIndices[base] ?? 0) + 1
        seenIndices[base] = index
        resolved[source.key] = "\(base) (\(index))"
      } else {
        resolved[source.key] = base
      }
    }
    return resolved
  }

  /// Prefer explicit user selection, then live non-cached sources with tasks, then cached sources, then fallbacks.
  static func preferredSource(
    in sources: [TodayFocusSnapshot.Source], selectedKey: String?
  ) -> TodayFocusSnapshot.Source? {
    if let selectedKey, !selectedKey.isEmpty, let match = sources.first(where: { $0.key == selectedKey }) {
      return match
    }
    if let liveWithItems = sources.first(where: {
      $0.state == "loaded" && $0.browser != nil && !$0.cached && $0.count > 0
    }) {
      return liveWithItems
    }
    if let cachedWithItems = sources.first(where: { $0.browser != nil && $0.count > 0 }) {
      return cachedWithItems
    }
    if let liveEmpty = sources.first(where: { $0.state == "loaded" && $0.browser != nil }) {
      return liveEmpty
    }
    if let anyBrowser = sources.first(where: { $0.browser != nil }) {
      return anyBrowser
    }
    return sources.first
  }

  /// Find the best loaded source with items other than `key`, for quick recovery from a disconnected tab.
  static func bestAvailableSource(
    in sources: [TodayFocusSnapshot.Source], excluding key: String
  ) -> TodayFocusSnapshot.Source? {
    let candidates = sources.filter { $0.key != key && $0.browser != nil && $0.count > 0 }
    return candidates.first(where: { $0.state == "loaded" && !$0.cached }) ?? candidates.first
  }
}
