import CraftHubMacCore
import Foundation
import Testing

@testable import CraftHubMac

private func todayConnection() throws -> RuntimeConnection {
  let secret = String(repeating: "a", count: 64)
  return try RuntimeConnection(
    handshake: JSONSerialization.data(withJSONObject: [
      "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(secret)",
      "nativeApiToken": secret,
    ]))
}

private actor TodayFixture {
  let scanDeadline: String?
  let pendingDeadline: String?
  init(scanDeadline: String? = nil, pendingDeadline: String? = nil) {
    self.scanDeadline = scanDeadline
    self.pendingDeadline = pendingDeadline
  }
  var calls: [String] = []
  var requestedLocales: [String] = []
  var analysisRequest: CheckedContinuation<Void, Never>?
  var analysisFinished = false
  var pauseRead = false
  var pendingRead: CheckedContinuation<Void, Never>?
  func pauseNextRead() { pauseRead = true }
  func releaseRead(pauseNext: Bool = false) {
    pendingRead?.resume()
    pendingRead = nil
    pauseRead = pauseNext
  }
  func response(_ request: URLRequest) async -> (Data, URLResponse) {
    calls.append("\(request.httpMethod ?? "GET") \(request.url!.path)")
    let json: String
    switch request.url!.path {
    case "/api/integrations/tasks/actions/connect":
      let body = try? JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any]
      #expect(body?["confirmed"] as? Bool == true)
      #expect(body?["reviewedConnection"] as? String == "review")
      if let scanDeadline {
        #expect((body?["input"] as? [String: String])?["method"] == "qr-code")
        json =
          #"{"version":1,"kind":"connection","connection":{"connected":false,"forms":[{"id":"qr-code","fields":[],"title":"Scan","submitLabel":"Scan","challengeExpiresAt":"\#(scanDeadline)","challengeImage":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]}}"#
        break
      }
      #expect((body?["input"] as? [String: String])?["method"] == "oauth")
      json =
        #"{"version":1,"kind":"connection","connection":{"connected":false,"authorizationUrl":"https://example.com/login"}}"#
    case "/api/integrations/tasks/actions/status":
      if let pendingDeadline, calls.count == 2 {
        json =
          #"{"version":1,"kind":"connection","connection":{"connected":false,"forms":[{"id":"qr-code","fields":[],"title":"Scan","submitLabel":"Scan","challengeExpiresAt":"\#(pendingDeadline)"}]}}"#
        break
      }
      json = #"{"version":1,"kind":"connection","connection":{"connected":true}}"#
    case "/api/work-assistant": json = #"{"available":true}"#
    case "/api/work-assistant/focus":
      #expect(request.httpMethod == "POST")
      let body = try? JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any]
      #expect((body?["candidates"] as? [[String: Any]])?.count == 1)
      #expect(body?["localNow"] is String)
      await withCheckedContinuation { analysisRequest = $0 }
      analysisFinished = true
      json = #"{"summary":"Suggestion","items":[{"key":"one","reason":"Important","nextStep":"Review"}]}"#
    default:
      #expect(request.url!.path == "/api/workbench/today")
      requestedLocales.append(
        URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "locale" }?
          .value ?? "")
      let readNumber = requestedLocales.count
      if pauseRead {
        pauseRead = false
        await withCheckedContinuation { pendingRead = $0 }
      }
      json =
        #"{"version":1,"checkedAt":"2026-10-22T00:00:00Z","sourceCount":2,"total":1,"sources":[{"key":"source","title":"Tasks","path":"/integrations/tasks/todos","state":"loaded","complete":false,"cached":true,"count":1},{"key":"other","title":"Other","path":"/integrations/other/todos","state":"disconnected","complete":false,"cached":false,"count":0}],"items":[{"key":"one","title":"Review","sourceTitle":"Tasks","path":"/integrations/tasks/todos","reasons":["Important"]}],"candidates":[{"key":"one","title":"Review","source":"Tasks","reasons":["Important"]}]}"#
        .replacingOccurrences(of: "2026-10-22T00:00:00Z", with: String(format: "2026-10-22T00:00:%02dZ", readNumber))
    }
    return (Data(json.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }
  func releaseAnalysis() {
    analysisRequest?.resume()
    analysisRequest = nil
  }
}

@MainActor @Test func periodicTodayRefreshKeepsBrowserVisibleButAccountInvalidationClearsIt() async throws {
  let fixture = TodayFixture()
  var date = Date()
  let model = TodayFocusModel(now: { date })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await model.load()
  date = date.addingTimeInterval(61)
  await fixture.pauseNextRead()
  let refresh = Task { await model.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.loading && model.snapshot?.sources.first?.key == "source")
  model.invalidate()
  #expect(model.snapshot == nil)
  await fixture.releaseRead()
  await refresh.value
  #expect(model.snapshot == nil)
}

@MainActor @Test func configurationSyncHeartbeatKeepsTheTodayBrowserWithoutReadingWorkSources() async throws {
  let fixture = TodayFixture()
  let suite = "craft-hub-today-heartbeat-\(UUID())"
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  let workbench = WorkbenchModel(defaults: defaults)
  workbench.today.connect(
    RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await workbench.today.load()
  let loaded = try #require(workbench.today.snapshot)
  workbench.invalidate([.configurationSync])
  await workbench.today.load()
  #expect(workbench.today.snapshot?.checkedAt == loaded.checkedAt)
  #expect(workbench.today.snapshot?.items.map(\.key) == loaded.items.map(\.key))
  #expect(await fixture.calls.count == 2)
  await fixture.pauseNextRead()
  workbench.invalidate(Set(RuntimeChange.allCases), streamSync: true)
  #expect(workbench.today.snapshot?.checkedAt == loaded.checkedAt)
  let refresh = Task { await workbench.today.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(workbench.today.loading && workbench.today.snapshot?.sources.first?.key == "source")
  workbench.invalidate([.userConfig])
  #expect(workbench.today.snapshot == nil)
  workbench.today.connect(nil)
  await fixture.releaseRead()
  await refresh.value
  #expect(workbench.today.snapshot == nil)
  #expect(await fixture.calls.allSatisfy { ["GET /api/workbench/today", "GET /api/work-assistant"].contains($0) })
}

@MainActor @Test func todayPerformanceRecreatedViewsReuseTheCacheAndTheSamePendingRead() async throws {
  let fixture = TodayFixture()
  var date = Date()
  let model = TodayFocusModel(now: { date }, locale: { "en" })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await fixture.pauseNextRead()
  let firstView = Task { await model.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.loading)
  let reopenedView = Task { await model.load() }
  for _ in 0..<10 { await Task.yield() }
  #expect(await fixture.requestedLocales == ["en"])
  await fixture.releaseRead()
  await firstView.value
  await reopenedView.value
  await model.load()
  #expect(await fixture.calls.count == 2)
  date = date.addingTimeInterval(61)
  await model.load()
  #expect(await fixture.requestedLocales == ["en", "en"])
  await model.refreshWorkItems()
  #expect(await fixture.requestedLocales == ["en", "en", "en"])
}

@MainActor @Test func todayPerformanceLanguageChangesReplaceAnOlderPendingLocaleWithoutWaitingForIt() async throws {
  let fixture = TodayFixture()
  var language = "en"
  let model = TodayFocusModel(locale: { language })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await fixture.pauseNextRead()
  let oldLocale = Task { await model.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.loading && model.snapshot == nil)
  language = "zh-CN"
  let newLocale = Task { await model.load() }
  for _ in 0..<100 {
    if await fixture.requestedLocales.count == 2, model.snapshot != nil, !model.loading { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(await fixture.requestedLocales == ["en", "zh-CN"])
  #expect(model.snapshot != nil && !model.loading)
  await fixture.releaseRead()
  await oldLocale.value
  await newLocale.value
  #expect(model.snapshot != nil && !model.loading && model.error == nil)
  await model.load()
  #expect(await fixture.requestedLocales == ["en", "zh-CN"])
}

@MainActor @Test func todayPerformanceChangesDuringAReadPreserveVisibleRowsAndCoalesceOneFreshFollowup() async throws {
  let fixture = TodayFixture()
  var date = Date()
  let model = TodayFocusModel(now: { date }, locale: { "en" })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await model.load()
  let visible = try #require(model.snapshot?.checkedAt)
  date = date.addingTimeInterval(61)
  await fixture.pauseNextRead()
  let oldRead = Task { await model.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.loading && model.snapshot?.checkedAt == visible)
  for _ in 0..<10 { model.markWorkItemsStale() }
  let joinedRead = Task { await model.load() }
  await fixture.releaseRead(pauseNext: true)
  for _ in 0..<100 {
    if await fixture.requestedLocales.count == 3, await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(await fixture.requestedLocales.count == 3)
  #expect(model.loading && model.snapshot?.checkedAt == visible)
  await fixture.releaseRead()
  await oldRead.value
  await joinedRead.value
  #expect(model.snapshot?.checkedAt == "2026-10-22T00:00:03Z" && !model.loading && model.error == nil)
  await model.load()
  #expect(await fixture.requestedLocales.count == 3)
}

@MainActor @Test func nativeTodayReadsCoverageWithoutAutomaticallyInvokingAIAndRefreshesAfterInvalidation() async throws
{
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await model.load()
  #expect(model.snapshot?.loadedSourceCount == 1 && model.snapshot?.completeSourceCount == 0)
  #expect(model.snapshot?.sources.first?.cached == true)
  #expect(model.assistantAvailable && model.analysis == nil)
  #expect(await fixture.calls.allSatisfy { $0.hasPrefix("GET ") })
  await model.load()
  #expect(await fixture.calls.count == 2)
  model.invalidate()
  #expect(model.snapshot == nil)
  await model.load()
  #expect(await fixture.calls.count == 4)
  model.connect(nil)
  #expect(model.snapshot == nil && !model.assistantAvailable)
}

@MainActor @Test func lateAIRecommendationsCannotRestoreAChangedAccountSnapshot() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await model.load()
  let analysis = Task { await model.analyze() }
  for _ in 0..<100 {
    if await fixture.analysisRequest != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.analyzing)
  model.invalidate()
  await fixture.releaseAnalysis()
  await analysis.value
  #expect(model.analysis == nil && model.snapshot == nil && !model.analyzing)
}

@MainActor @Test func wakingReconnectPreservesCachedTodaySnapshotUntilRefreshed() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  let client = RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) })
  model.connect(client)
  await model.load()
  let initial = try #require(model.snapshot?.checkedAt)
  model.enterStandby()
  #expect(model.snapshot?.checkedAt == initial)
  model.connect(client, preserveCached: true)
  #expect(model.snapshot?.checkedAt == initial && model.assistantAvailable)
  await model.load()
  #expect(model.snapshot?.checkedAt == "2026-10-22T00:00:02Z")
  model.connect(nil)
  #expect(model.snapshot == nil && !model.assistantAvailable)
}

@MainActor @Test func todayModelHydratesDiskCacheAsReadOnlyReplacesOnLiveLoadAndClearsOnInvalidate() async throws {
  let dir = FileManager.default.temporaryDirectory
    .appendingPathComponent("craft-hub-today-model-\(UUID())", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  let cache = TodayFocusSnapshotCache(directory: dir, namespace: "test", uid: "one")
  let seed = TodayFocusSnapshot(
    version: 1, checkedAt: "2026-10-21T00:00:00Z", sourceCount: 1, total: 1,
    sources: [
      .init(
        key: "cached-source", title: "Tasks", path: "/integrations/tasks/todos", state: "loaded", complete: true,
        cached: false, count: 1)
    ],
    items: [], candidates: [])
  cache.save(seed, locale: "en")

  let fixture = TodayFixture()
  let other = TodayFocusSnapshotCache(directory: dir, namespace: "test", uid: "two")
  #expect(other.load(locale: "en") == nil)
  #expect(TodayFocusSnapshotCache(directory: dir, namespace: "test").load(locale: "en") == nil)
  let model = TodayFocusModel(locale: { "en" })
  model.reconcileAccount(cache: cache, initial: true)
  model.connect(nil)  // Runtime resolving
  model.connect(nil)  // Runtime starting
  #expect(model.snapshot?.sources.first?.key == "cached-source")
  #expect(model.snapshot?.sources.first?.cached == true)

  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  #expect(model.snapshot?.sources.first?.key == "cached-source")
  await model.load()
  #expect(model.snapshot?.sources.first?.key == "source")
  #expect(cache.load(locale: "en")?.sources.first?.key == "source")

  // A runtime restart is not an account change. Keep the last read-only view and both locales.
  cache.save(seed, locale: "zh-CN")
  model.connect(nil)
  #expect(model.snapshot?.sources.first?.key == "source")
  #expect(cache.load(locale: "zh-CN") != nil)
  model.reconcileAccount(cache: other, initial: false)
  #expect(model.snapshot == nil)
  #expect(cache.load(locale: "en") == nil)
}

private func disconnectedSource(cached: Bool = false, scan: Bool = false) throws -> TodayFocusSnapshot.Source {
  let method = scan ? #","method":"qr-code","reauthorize":true"# : ""
  return try JSONDecoder().decode(
    TodayFocusSnapshot.Source.self,
    from: Data(
      #"{"key":"source","integrationId":"tasks","title":"Tasks","path":"/integrations/tasks/todos","state":"disconnected","complete":false,"cached":\#(cached),"count":0,"oauth":{"action":"connect","status":"status","revision":"review"\#(method)}}"#
        .utf8))
}

@MainActor @Test func workSourceScanShowsOnceAndRefreshesOnlyAfterGrantIsVerified() async throws {
  let deadline = Date().addingTimeInterval(120).ISO8601Format(.init(includingFractionalSeconds: true))
  let fixture = TodayFixture(scanDeadline: deadline, pendingDeadline: deadline)
  let model = TodayFocusModel(locale: { "zh-CN" })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  let source = try disconnectedSource(scan: true)
  #expect(source.oauth?.reauthorize == true)
  #expect(await !model.connectSource(source))
  #expect(await fixture.calls.isEmpty)
  var visible: [Bool] = []
  let connected = await model.connectSource(
    source, pollInterval: .milliseconds(1), showScan: { visible.append($0 != nil) },
    open: { _ in
      Issue.record("A scan must never launch a browser")
      return false
    })
  #expect(connected)
  #expect(visible == [true, false])
  #expect(await fixture.calls.filter { $0.hasSuffix("/status") }.count == 2)
  #expect(await fixture.requestedLocales == ["zh-CN"])
  #expect(model.snapshot?.sources.first?.state == "loaded")
}

@MainActor @Test func workSourceScanDropsExpiredReplacedAndInvalidatedGrants() async throws {
  let source = try disconnectedSource(scan: true)
  let valid = Date().addingTimeInterval(120).ISO8601Format()
  for scenario in ["expired", "replaced", "invalidated"] {
    let fixture = TodayFixture(
      scanDeadline: scenario == "expired" ? Date().addingTimeInterval(-1).ISO8601Format() : valid,
      pendingDeadline: Date().addingTimeInterval(50).ISO8601Format())
    let model = TodayFocusModel()
    model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
    var visible: [Bool] = []
    let connected = await model.connectSource(
      source, pollInterval: .milliseconds(1),
      showScan: { scan in
        visible.append(scan != nil)
        if scenario == "invalidated", scan != nil { model.invalidate() }
      })
    #expect(!connected)
    #expect(visible == (scenario == "expired" ? [] : [true, false]))
    #expect(await fixture.calls.count == (scenario == "replaced" ? 2 : 1))
    #expect(model.snapshot == nil)
  }
}

@MainActor @Test func workSourceOAuthRefreshesTasksAfterBrowserApproval() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel(locale: { "en" })
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  let source = try disconnectedSource()
  var opened: [URL] = []
  let connected = await model.connectSource(
    source, pollInterval: .milliseconds(1),
    open: {
      opened.append($0)
      return true
    })
  #expect(connected)
  #expect(opened.map(\.absoluteString) == ["https://example.com/login"])
  #expect(model.snapshot?.sources.first?.state == "loaded")
  #expect(await fixture.requestedLocales == ["en"])
}

@MainActor @Test func cachedSourcesAndFailedBrowserLaunchNeverStartPolling() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  let cached = try disconnectedSource(cached: true)
  let source = try disconnectedSource()
  var attempts = 0
  func refuse(_ url: URL) -> Bool {
    attempts += 1
    return false
  }
  #expect(await !model.connectSource(cached, open: refuse))
  #expect(await fixture.calls.isEmpty)
  #expect(await !model.connectSource(source, open: refuse))
  #expect(attempts == 1)
  #expect(await fixture.calls == ["POST /api/integrations/tasks/actions/connect"])
}

@MainActor @Test func rejectedStatusReviewStopsPollingWithoutReloadingTasks() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  model.connect(
    RuntimeAPIClient(connection: try todayConnection()) { request in
      let response = await fixture.response(request)
      if request.url?.path.hasSuffix("/status") == true, await fixture.calls.count == 2 {
        return (Data(), HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
      }
      return response
    })
  let source = try disconnectedSource()
  #expect(await !model.connectSource(source, pollInterval: .milliseconds(1), open: { _ in true }))
  #expect(
    await fixture.calls == [
      "POST /api/integrations/tasks/actions/connect", "POST /api/integrations/tasks/actions/status",
    ])
  #expect(model.snapshot == nil)
}

@MainActor @Test func cancelledBrowserWaitDoesNotRefreshAnOldAccount() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel()
  model.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  let source = try disconnectedSource()
  let pending = Task {
    await model.connectSource(
      source, pollInterval: .milliseconds(1),
      open: { _ in
        model.invalidate()
        return true
      })
  }
  #expect(await !pending.value)
  #expect(await fixture.calls == ["POST /api/integrations/tasks/actions/connect"])
  #expect(model.snapshot == nil)
}

@MainActor @Test func coldHomeShowsLocalPreviewBeforeSlowLiveReadAndKeepsRowsOnReload() async throws {
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let cache = TodayFocusSnapshotCache(directory: dir, namespace: "preview", uid: "one")
  let live = TodayFixture()
  let preview = TodayFixture()
  let model = TodayFocusModel(locale: { "en" })
  model.reconcileAccount(cache: cache, initial: true)
  model.connect(
    RuntimeAPIClient(connection: try todayConnection()) { request in
      if request.url?.query?.contains("cache=only") == true {
        let (data, response) = await preview.response(request)
        return (
          Data(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "Review", with: "Preview").utf8), response
        )
      }
      return await live.response(request)
    })
  await live.pauseNextRead()
  let load = Task { await model.load() }
  for _ in 0..<100 {
    if model.snapshot != nil, await live.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.snapshot?.items.first?.title == "Preview")
  #expect(model.snapshot?.sources.allSatisfy(\.cached) == true)
  #expect(cache.load(locale: "en") == nil)
  await live.releaseRead()
  await load.value
  #expect(model.snapshot?.items.first?.title == "Review")

  await live.pauseNextRead()
  let reload = Task { await model.load(force: true) }
  for _ in 0..<100 {
    if await live.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.snapshot?.items.first?.title == "Review")
  await live.releaseRead()
  await reload.value
  #expect(await preview.calls.count == 1)
}

@MainActor @Test func homeFinishesLoadingBeforeAssistantStatusReturns() async throws {
  let fixture = TodayFixture()
  let model = TodayFocusModel(locale: { "en" })
  let gate = AsyncStream<Void>.makeStream()
  model.connect(
    RuntimeAPIClient(connection: try todayConnection()) { request in
      if request.url?.path == "/api/work-assistant" {
        for await _ in gate.stream { break }
      }
      return await fixture.response(request)
    })
  let load = Task { await model.load() }
  for _ in 0..<100 {
    if model.snapshot != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.snapshot != nil)
  #expect(!model.loading)
  #expect(!model.assistantAvailable)
  gate.continuation.finish()
  await load.value
  #expect(model.assistantAvailable)
}

@MainActor @Test func startupPluginRefreshNeverRemovesVisibleHomeWhileLiveReadIsPending() async throws {
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let cache = TodayFocusSnapshotCache(directory: dir, namespace: "startup", uid: "one")
  let fixture = TodayFixture()
  let workbench = WorkbenchModel()
  workbench.selection = .overview
  let today = workbench.today
  today.reconcileAccount(cache: cache, initial: true)
  let client = RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) })
  today.connect(client)
  await today.load()
  today.connect(nil)
  today.connect(client)
  let cached = try #require(today.snapshot)
  let locale = NativePreferences.shared.language.rawValue
  await fixture.pauseNextRead()
  workbench.invalidate(Set(RuntimeChange.allCases), streamSync: true)
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(today.loading)
  for changes: Set<RuntimeChange> in [[.pluginUpdate], [.plugins, .pluginUpdate], [.settings, .integrations]] {
    workbench.invalidate(changes)
    #expect(today.snapshot?.checkedAt == cached.checkedAt)
    #expect(today.snapshot?.sources.allSatisfy(\.cached) == true)
    #expect(cache.load(locale: locale)?.checkedAt == cached.checkedAt)
  }
  await fixture.releaseRead()
  await today.load()
  #expect(today.snapshot != nil && today.snapshot?.checkedAt != cached.checkedAt)
  let count = await fixture.calls.count
  workbench.invalidate([.pluginUpdate])
  await today.load()
  #expect(await fixture.calls.count == count)
  workbench.invalidate([.userConfig])
  #expect(today.snapshot == nil)
  today.connect(nil)
}

@MainActor @Test func languageRefreshKeepsRowsReadOnlyUntilReplacementArrives() async throws {
  let fixture = TodayFixture()
  var language = "en"
  let today = TodayFocusModel(locale: { language })
  today.connect(RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  await today.load()
  let visible = try #require(today.snapshot?.checkedAt)
  language = "zh-CN"
  await fixture.pauseNextRead()
  let refresh = Task { await today.load() }
  for _ in 0..<100 {
    if await fixture.pendingRead != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(today.snapshot?.checkedAt == visible)
  #expect(today.snapshot?.sources.allSatisfy(\.cached) == true)
  await fixture.releaseRead()
  await refresh.value
  #expect(await fixture.requestedLocales == ["en", "zh-CN"])
  #expect(today.snapshot != nil && today.snapshot?.checkedAt != visible)
}

@MainActor @Test func hiddenHomeDefersBackgroundChangesUntilReopened() async throws {
  let fixture = TodayFixture()
  let workbench = WorkbenchModel()
  workbench.selection = .projects
  workbench.today.connect(
    RuntimeAPIClient(connection: try todayConnection(), transport: { await fixture.response($0) }))
  workbench.invalidate(Set(RuntimeChange.allCases), streamSync: true)
  for _ in 0..<5 { workbench.invalidate([.integrations]) }
  for _ in 0..<20 { await Task.yield() }
  #expect(await fixture.calls.isEmpty)
  workbench.selection = .overview
  await workbench.loadTodayIfPresented()
  workbench.invalidate([.pluginCatalog, .pluginUpdate])
  await workbench.loadTodayIfPresented()
  #expect(await fixture.requestedLocales.count == 1)
  #expect(workbench.today.snapshot != nil)
}

@MainActor @Test func homeUsesInlineAssistantAvailabilityWithoutAnExtraRequest() async throws {
  let fixture = TodayFixture()
  let today = TodayFocusModel(locale: { "en" })
  today.connect(
    RuntimeAPIClient(connection: try todayConnection()) { request in
      let (data, response) = await fixture.response(request)
      let body = String(decoding: data, as: UTF8.self)
        .replacingOccurrences(of: #""version":1"#, with: #""version":1,"assistantAvailable":false"#)
      return (Data(body.utf8), response)
    })
  await today.load()
  #expect(await fixture.calls == ["GET /api/workbench/today"])
  #expect(!today.assistantAvailable)
}
