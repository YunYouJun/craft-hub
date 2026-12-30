import AppKit
import CraftHubMacCore
import Foundation
import Observation

@MainActor @Observable
final class TodayFocusModel {
  private(set) var snapshot: TodayFocusSnapshot?
  private(set) var loading = false
  private(set) var analyzing = false
  private(set) var assistantAvailable = false
  private(set) var analysis: TodayFocusAnalysis?
  private(set) var error: String?
  @ObservationIgnored private var client: RuntimeAPIClient?
  @ObservationIgnored private var generation = UUID()
  @ObservationIgnored private var invalidationGeneration = UUID()
  @ObservationIgnored private var readTask: Task<Void, Never>?
  @ObservationIgnored private var analysisTask: Task<Void, Never>?
  @ObservationIgnored private var loadedAt: Date?
  @ObservationIgnored private var loadedLocale: String?
  @ObservationIgnored private var loadingLocale: String?
  @ObservationIgnored private var workItemsRevision = 0
  @ObservationIgnored private var loadingRevision: Int?
  @ObservationIgnored private var completionSnapshot: TodayFocusSnapshot?
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private let currentLocale: @MainActor () -> String
  @ObservationIgnored private var needsStartupPreview = false
  @ObservationIgnored private var cache: TodayFocusSnapshotCache?
  private var locale: String { currentLocale() }

  init(
    now: @escaping () -> Date = Date.init,
    locale: @escaping @MainActor () -> String = { NativePreferences.shared.language.rawValue },
    cache: TodayFocusSnapshotCache? = nil
  ) {
    self.now = now
    currentLocale = locale
    self.cache = cache
    if let cache {
      snapshot = cache.load(locale: locale(), now: now())
    }
  }

  func reconcileAccount(cache: TodayFocusSnapshotCache, initial: Bool) {
    invalidate(clearDiskCache: !initial)
    self.cache = cache
    if initial {
      snapshot = cache.load(locale: locale, now: now())
      needsStartupPreview = snapshot == nil
      if snapshot != nil { PerformanceTrace.mark(.homeCacheLoaded) }
    }
  }

  func connect(_ client: RuntimeAPIClient?, preserveCached: Bool = false) {
    // Resolving and starting both announce nil before the first connection.
    if self.client == nil, loadedLocale == nil {
      self.client = client
      return
    }
    if preserveCached, let client, snapshot != nil {
      generation = UUID()
      invalidationGeneration = UUID()
      readTask?.cancel()
      readTask = nil
      analysisTask?.cancel()
      analysisTask = nil
      self.client = client
      loading = false
      analyzing = false
      loadedAt = nil
      loadingLocale = nil
      loadingRevision = nil
      error = nil
      return
    }
    // A sidecar restart changes transport, not the account or its data permissions.
    invalidate(clearDiskCache: false)
    self.client = client
    assistantAvailable = false
    if let cache {
      snapshot = cache.load(locale: locale, now: now())
    }
  }

  /// Stops active fetches before idle sleep while preserving the cached focus snapshot for menu items.
  func enterStandby() {
    generation = UUID()
    invalidationGeneration = UUID()
    readTask?.cancel()
    readTask = nil
    analysisTask?.cancel()
    analysisTask = nil
    client = nil
    loading = false
    analyzing = false
    loadedAt = nil
    loadingLocale = nil
    loadingRevision = nil
  }

  func invalidate(clearDiskCache: Bool = true) {
    needsStartupPreview = false
    completionSnapshot = nil
    generation = UUID()
    invalidationGeneration = UUID()
    readTask?.cancel()
    readTask = nil
    analysisTask?.cancel()
    analysisTask = nil
    snapshot = nil
    analysis = nil
    loading = false
    analyzing = false
    loadedAt = nil
    loadedLocale = nil
    loadingLocale = nil
    loadingRevision = nil
    workItemsRevision += 1
    error = nil
    if clearDiskCache { cache?.clearAll() }
  }

  func load(force: Bool = false) async {
    guard !Task.isCancelled else { return }
    let language = locale
    // An old-language response cannot commit. Keep visible rows read-only until translated data arrives.
    if loadedLocale.map({ $0 != language }) == true || loadingLocale.map({ $0 != language }) == true {
      let fallback = cache?.load(locale: language, now: now()) ?? snapshot?.markingCachedReadOnly()
      invalidate(clearDiskCache: false)
      snapshot = fallback
    } else if force {
      markWorkItemsStale()
    }
    let invalidation = invalidationGeneration
    while invalidation == invalidationGeneration, language == locale, !Task.isCancelled {
      let revision: Int
      let pending: Task<Void, Never>
      if let readTask {
        revision = loadingRevision ?? workItemsRevision
        pending = readTask
      } else {
        guard let client else { return }
        if loadedLocale == language, let loadedAt, now().timeIntervalSince(loadedAt) < 60 { return }
        generation = UUID()
        let attempt = generation
        analysisTask?.cancel()
        analysisTask = nil
        analyzing = false
        analysis = nil
        revision = workItemsRevision
        // Preserve displayed rows until a response includes every invalidation received during the read.
        loading = true
        loadingLocale = language
        loadingRevision = revision
        let preview = needsStartupPreview && snapshot == nil
        needsStartupPreview = false
        pending = Task {
          // A missing native snapshot can still have account-scoped pages in the runtime.
          // Never wait for the preview or let it replace an authoritative response.
          let previewTask =
            preview
            ? Task {
              guard let value = try? await client.todayFocus(locale: language, cacheOnly: true),
                !Task.isCancelled, attempt == generation, revision == workItemsRevision,
                locale == language, snapshot == nil,
                !value.items.isEmpty || value.sources.contains(where: { $0.browser?.items.isEmpty == false })
              else { return }
              snapshot = value.markingCachedReadOnly()
            } : nil
          defer {
            previewTask?.cancel()
            if attempt == generation {
              loading = false
              loadingLocale = nil
              loadingRevision = nil
              readTask = nil
            }
          }
          do {
            let value = try await client.todayFocus(locale: language)
            guard attempt == generation, revision == workItemsRevision, !Task.isCancelled, locale == language else {
              return
            }
            previewTask?.cancel()
            snapshot = value
            PerformanceTrace.mark(.homeLiveLoaded)
            loading = false
            analysis = nil
            error = nil
            loadedAt = now()
            loadedLocale = language
            cache?.save(value, locale: language)
            // Older sidecars omit the flag. Only probe them if analysis could be offered.
            if let available = value.assistantAvailable {
              assistantAvailable = available
              return
            }
            assistantAvailable = false
            guard !value.candidates.isEmpty else { return }
            let availability = (try? await client.assistantStatus())?.available ?? false
            guard attempt == generation, revision == workItemsRevision, !Task.isCancelled, locale == language else {
              return
            }
            assistantAvailable = availability
          } catch {
            if attempt == generation, revision == workItemsRevision { self.error = error.localizedDescription }
          }
        }
        readTask = pending
      }
      await pending.value
      guard revision != workItemsRevision else { return }
    }
  }

  /// Keep the browser's filters and selection while refreshing a confirmed item receipt.
  func markWorkItemsStale(readOnly: Bool = false) {
    if readOnly {
      // Keep the same rows mounted, but don't allow actions against superseded declarations.
      snapshot = snapshot?.markingCachedReadOnly()
      completionSnapshot = nil
      assistantAvailable = false
      analysisTask?.cancel()
      analysis = nil
      analyzing = false
    }
    loadedAt = nil
    workItemsRevision += 1
  }

  /// Browser and scan flows share the same reviewed action, status polling and account invalidation.
  func connectSource(
    _ source: TodayFocusSnapshot.Source, pollInterval: Duration = .seconds(3),
    showScan: ((ConnectionScan?) -> Void)? = nil,
    open: (URL) -> Bool = { NSWorkspace.shared.open($0) }
  ) async -> Bool {
    guard !Task.isCancelled, let client, !source.cached, source.state == "disconnected",
      let integration = source.integrationId, let oauth = source.oauth, !oauth.revision.isEmpty
    else { return false }
    let stamp = invalidationGeneration
    let language = IntegrationValue.string(locale)
    let method = oauth.method ?? "oauth"
    guard method == "oauth" || (method == "qr-code" && showScan != nil) else { return false }
    var deadline = ContinuousClock.now + .seconds(600)
    var scan: ConnectionScan?
    defer { if scan != nil { showScan?(nil) } }
    do {
      let result = try await client.integrationPresentation(
        integration: integration, action: oauth.action,
        input: ["method": .string(method), "locale": language], confirmed: true,
        reviewedAction: ["operation": "connection.update", "effect": "local-write"],
        reviewedConnection: oauth.revision)
      guard !Task.isCancelled, stamp == invalidationGeneration, result.kind == "connection",
        let connection = result.connection
      else { return false }
      if connection.connected {
        await refreshWorkItems()
        return true
      }
      if method == "qr-code" {
        let instant = now()
        guard let challenge = ConnectionScan(connection, now: instant) else { return false }
        deadline = ContinuousClock.now + .seconds(challenge.expiresAt.timeIntervalSince(instant))
        scan = challenge
        showScan?(challenge)
      } else {
        guard let url = WorkItemText.externalURL(connection.authorizationUrl), open(url) else { return false }
      }
      while ContinuousClock.now < deadline {
        try await Task.sleep(for: pollInterval)
        guard !Task.isCancelled, stamp == invalidationGeneration, ContinuousClock.now < deadline else { return false }
        let status = try await client.integrationPresentation(
          integration: integration, action: oauth.status, input: ["locale": language],
          reviewedAction: ["operation": "connection.status", "effect": "remote-read"])
        guard !Task.isCancelled, stamp == invalidationGeneration, status.kind == "connection",
          let current = status.connection
        else { return false }
        if current.connected {
          if scan != nil {
            showScan?(nil)
            scan = nil
          }
          await refreshWorkItems()
          return true
        }
        if let scan, !scan.isPending(in: current) { return false }
      }
    } catch { return false }
    return false
  }

  func refreshWorkItems() async {
    markWorkItemsStale()
    await load()
  }

  /// A confirmed single-task receipt updates counts and rows in place; keep the pre-completion row for Undo.
  func applyCompletion(_ target: WorkItemActionTarget, receipt: IntegrationPresentation.Entity, undoing: Bool) {
    guard let snapshot else { return }
    let previous = completionSnapshot
    completionSnapshot = undoing || receipt.archived == true ? nil : snapshot
    let updated = snapshot.applyingCompletion(to: target, receipt: receipt, restoringFrom: undoing ? previous : nil)
    self.snapshot = updated
    if receipt.archived == true, let loadedLocale {
      cache?.save(updated, locale: loadedLocale)
    }
    analysisTask?.cancel()
    analysisTask = nil
    analyzing = false
    analysis = nil
    workItemsRevision += 1
    loadedAt = now()
  }

  func analyze() async {
    guard let client, let snapshot, !snapshot.candidates.isEmpty, assistantAvailable, !analyzing, !loading else {
      return
    }
    let attempt = generation
    let language = locale
    analyzing = true
    error = nil
    analysisTask = Task {
      defer {
        if attempt == generation {
          analyzing = false
          analysisTask = nil
        }
      }
      do {
        let result = try await client.analyzeTodayFocus(snapshot, locale: language)
        guard attempt == generation, !Task.isCancelled, locale == language else { return }
        analysis = result
      } catch {
        if attempt == generation {
          self.error = L10n.text.copy(
            "AI 分析暂不可用，已保留日期和优先级排序。", "AI is unavailable; deadline and priority ordering remains available.")
        }
      }
    }
    await analysisTask?.value
  }
}
