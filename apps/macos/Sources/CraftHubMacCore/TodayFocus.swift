import Foundation

/// Ranked personal work and source coverage supplied by the runtime; native UI does not repeat ranking rules.
public struct TodayFocusSnapshot: Codable, Sendable {
  public struct Source: Codable, Identifiable, Sendable {
    public let key: String
    public let integrationId: String?
    public let domain: String?
    public let title: String
    public let sectionTitle: String?
    public let path: String
    public let state: String
    public let complete: Bool
    public let cached: Bool
    public let count: Int
    public let icon: String?
    public let accountLabel: String?
    public struct OAuth: Codable, Sendable {
      public let action: String
      public let status: String
      public let revision: String
      public let method: String?
      public let reauthorize: Bool?
    }
    public let oauth: OAuth?
    public let browser: TodayWorkBrowser?
    public var id: String { key }
    public init(
      key: String, integrationId: String? = nil, domain: String? = nil, title: String, sectionTitle: String? = nil,
      path: String, state: String, complete: Bool, cached: Bool, count: Int, icon: String? = nil,
      accountLabel: String? = nil, oauth: OAuth? = nil, browser: TodayWorkBrowser? = nil
    ) {
      self.key = key
      self.integrationId = integrationId
      self.domain = domain
      self.title = title
      self.sectionTitle = sectionTitle
      self.path = path
      self.state = state
      self.complete = complete
      self.cached = cached
      self.count = count
      self.icon = icon
      self.accountLabel = accountLabel
      self.oauth = oauth
      self.browser = browser
    }
  }
  public struct Item: Codable, Identifiable, Sendable {
    public let key: String
    public let title: String
    public let url: String?
    public let sourceTitle: String
    public let sourceKey: String?
    public let domain: String?
    public let path: String
    public let reasons: [String]
    public let status: String?
    public let statusCategory: String?
    public let project: String?
    public let actionTarget: WorkItemActionTarget?
    public var id: String { key }
    public init(
      key: String, title: String, url: String? = nil, sourceTitle: String, sourceKey: String? = nil,
      domain: String? = nil, path: String, reasons: [String], status: String? = nil, statusCategory: String? = nil,
      project: String? = nil, actionTarget: WorkItemActionTarget? = nil
    ) {
      self.key = key
      self.title = title
      self.url = url
      self.sourceTitle = sourceTitle
      self.sourceKey = sourceKey
      self.domain = domain
      self.path = path
      self.reasons = reasons
      self.status = status
      self.statusCategory = statusCategory
      self.project = project
      self.actionTarget = actionTarget
    }
  }
  public struct Candidate: Codable, Sendable {
    public let key: String
    public let title: String
    public let source: String
    public let project: String?
    public let status: String?
    public let priority: String?
    public let due: String?
    public let reasons: [String]
    public init(
      key: String, title: String, source: String, project: String? = nil, status: String? = nil,
      priority: String? = nil, due: String? = nil, reasons: [String]
    ) {
      self.key = key
      self.title = title
      self.source = source
      self.project = project
      self.status = status
      self.priority = priority
      self.due = due
      self.reasons = reasons
    }
  }
  public let version: Int
  public let checkedAt: String
  public let sourceCount: Int
  public let total: Int
  public let sources: [Source]
  public let items: [Item]
  public let candidates: [Candidate]
  public let assistantAvailable: Bool?
  public init(
    version: Int, checkedAt: String, sourceCount: Int, total: Int, sources: [Source], items: [Item],
    candidates: [Candidate]
  ) {
    self.version = version
    self.checkedAt = checkedAt
    self.sourceCount = sourceCount
    self.total = total
    self.sources = sources
    self.items = items
    self.candidates = candidates
    self.assistantAvailable = nil
  }

  /// Describe loaded coverage explicitly instead of presenting a bounded page as the whole account.
  public var loadedSourceCount: Int { sources.filter { $0.state == "loaded" }.count }
  public var completeSourceCount: Int { sources.filter { $0.state == "loaded" && $0.complete }.count }

  /// Filter sources, focus items, and AI candidates by an explicit domain view (`all`, `work`, or `personal`).
  public func filtered(by domain: String) -> TodayFocusSnapshot {
    guard domain == "work" || domain == "personal" else { return self }
    let keptSources = sources.filter { $0.domain == domain }
    let keptKeys = Set(keptSources.map(\.key))
    let keptItems = items.filter { item in
      if let itemDomain = item.domain { return itemDomain == domain }
      return item.sourceKey.map { keptKeys.contains($0) } ?? false
    }
    let keptItemKeys = Set(keptItems.map(\.key))
    let keptCandidates = candidates.filter { keptItemKeys.contains($0.key) }
    return TodayFocusSnapshot(
      version: version,
      checkedAt: checkedAt,
      sourceCount: keptSources.count,
      total: keptSources.reduce(0) { $0 + $1.count },
      sources: keptSources,
      items: keptItems,
      candidates: keptCandidates)
  }

  /// Mark every source and action target as cached and read-only before showing a disk-hydrated snapshot.
  public func markingCachedReadOnly() -> TodayFocusSnapshot {
    func readOnlyTarget(_ target: WorkItemActionTarget?) -> WorkItemActionTarget? {
      guard let target else { return nil }
      return WorkItemActionTarget(
        integrationId: target.integrationId,
        projectId: target.projectId,
        item: target.item,
        readOnly: true,
        accountKey: target.accountKey,
        connectionCacheKey: target.connectionCacheKey,
        connectionInput: target.connectionInput)
    }
    let cachedSources = sources.map { source in
      let cachedBrowser = source.browser.map { browser in
        TodayWorkBrowser(
          collections: browser.collections,
          accountKey: browser.accountKey,
          projectMode: browser.projectMode,
          fetchedAt: browser.fetchedAt,
          items: browser.items.map { item in
            TodayWorkBrowser.Item(
              key: item.key,
              title: item.title,
              collectionKey: item.collectionKey,
              status: item.status,
              type: item.type,
              url: item.url,
              due: item.due,
              actionTarget: readOnlyTarget(item.actionTarget),
              sharedOnly: item.sharedOnly, categories: item.categories)
          })
      }
      return Source(
        key: source.key,
        integrationId: source.integrationId,
        domain: source.domain,
        title: source.title,
        sectionTitle: source.sectionTitle,
        path: source.path,
        state: source.state,
        complete: source.complete,
        cached: true,
        count: source.count,
        icon: source.icon,
        accountLabel: source.accountLabel,
        browser: cachedBrowser)
    }
    let cachedItems = items.map { item in
      Item(
        key: item.key,
        title: item.title,
        url: item.url,
        sourceTitle: item.sourceTitle,
        sourceKey: item.sourceKey,
        domain: item.domain,
        path: item.path,
        reasons: item.reasons,
        status: item.status,
        statusCategory: item.statusCategory,
        project: item.project,
        actionTarget: readOnlyTarget(item.actionTarget))
    }
    return TodayFocusSnapshot(
      version: version,
      checkedAt: checkedAt,
      sourceCount: sourceCount,
      total: total,
      sources: cachedSources,
      items: cachedItems,
      candidates: candidates)
  }
}

/// Read-only presentation of the same personal tasks and classifications used by the web client.
public struct TodayWorkBrowser: Codable, Equatable, Sendable {
  public struct Collection: Codable, Equatable, Identifiable, Sendable {
    public let key: String
    public let title: String
    public var id: String { key }
    public init(key: String, title: String) {
      self.key = key
      self.title = title
    }
  }
  public struct Assignee: Codable, Equatable, Sendable {
    public let key: String
    public let label: String
  }
  public struct Item: Codable, Equatable, Identifiable, Sendable {
    public let key: String
    public let title: String
    public let tags: [String]?
    public let assignees: [Assignee]?
    public let collectionKey: String?
    public let status: String?
    public let type: String?
    public let url: String?
    public let due: String?
    public let actionTarget: WorkItemActionTarget?
    public let sharedOnly: Bool?
    public let categories: [String]
    public var id: String { key }
    public init(
      key: String, title: String, collectionKey: String? = nil, status: String? = nil, type: String? = nil,
      tags: [String]? = nil, assignees: [Assignee]? = nil, url: String? = nil, due: String? = nil,
      actionTarget: WorkItemActionTarget? = nil, sharedOnly: Bool? = nil, categories: [String] = []
    ) {
      self.key = key
      self.title = title
      self.tags = tags
      self.assignees = assignees
      self.collectionKey = collectionKey
      self.status = status
      self.type = type
      self.url = url
      self.due = due
      self.actionTarget = actionTarget
      self.sharedOnly = sharedOnly
      self.categories = categories
    }
  }
  public let collections: [Collection]
  public let accountKey: String?
  public let projectMode: Bool
  public let fetchedAt: String?
  public let items: [Item]
  public init(
    collections: [Collection], accountKey: String? = nil, projectMode: Bool, fetchedAt: String? = nil, items: [Item]
  ) {
    self.collections = collections
    self.accountKey = accountKey
    self.projectMode = projectMode
    self.fetchedAt = fetchedAt
    self.items = items
  }
}

public struct TodayFocusAnalysis: Decodable, Sendable {
  public struct Recommendation: Decodable, Sendable {
    public let key: String
    public let reason: String
    public let nextStep: String
  }
  public let summary: String
  public let items: [Recommendation]
}

extension RuntimeAPIClient {
  /// Read global, unconfirmed work-item sources through the shared projection.
  public func todayFocus(locale: String, cacheOnly: Bool = false) async throws -> TodayFocusSnapshot {
    var query = [URLQueryItem(name: "locale", value: locale)]
    if cacheOnly { query.append(.init(name: "cache", value: "only")) }
    let snapshot: TodayFocusSnapshot = try await fetch(path: "/api/workbench/today", query: query)
    guard snapshot.version == 1 else { throw RuntimeAPIError.incompatibleVersion }
    return snapshot
  }

  /// Analyze the currently reviewed snapshot only after an explicit user request.
  public func analyzeTodayFocus(_ snapshot: TodayFocusSnapshot, locale: String) async throws -> TodayFocusAnalysis {
    struct Input: Encodable {
      let candidates: [TodayFocusSnapshot.Candidate]
      let localNow: String
      let locale: String
      let coverage: String
    }
    let input = Input(
      candidates: snapshot.candidates, localNow: CaptureDates.local(Date()), locale: locale,
      coverage:
        "\(snapshot.loadedSourceCount)/\(snapshot.sourceCount) sources read; \(snapshot.completeSourceCount) complete; \(snapshot.total) personal unfinished items; \(snapshot.candidates.count) candidates supplied."
    )
    return try await fetch(path: "/api/work-assistant/focus", body: JSONEncoder().encode(input), timeout: 100)
  }
}
