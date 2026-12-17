import CraftHubMacCore
import CryptoKit
import Foundation
import Testing
import YunleAuth

@testable import CraftHubMac

private final class InMemoryAuthStorage: AuthSessionStorage, @unchecked Sendable {
  private let lock = NSLock()
  private var sessions: [String: PersistedAuthSession] = [:]
  private var flows: [String: [PendingAuthFlow]] = [:]
  var failDelete = false

  func readSession(namespace: String) throws -> PersistedAuthSession? {
    lock.lock()
    defer { lock.unlock() }
    return sessions[namespace]
  }

  func writeSession(_ session: PersistedAuthSession?, namespace: String) throws {
    lock.lock()
    defer { lock.unlock() }
    if session == nil && failDelete {
      throw YunleAuthError.storageUnavailable("Simulated Keychain delete failure")
    }
    if let session {
      sessions[namespace] = session
    } else {
      sessions.removeValue(forKey: namespace)
    }
  }

  func writePendingFlow(_ flow: PendingAuthFlow, namespace: String) throws {
    lock.lock()
    defer { lock.unlock() }
    flows[namespace, default: []].append(flow)
  }

  func consumePendingFlow(state: String, namespace: String) throws -> PendingAuthFlow? {
    lock.lock()
    defer { lock.unlock() }
    guard var list = flows[namespace], let index = list.firstIndex(where: { $0.state == state }) else { return nil }
    let removed = list.remove(at: index)
    flows[namespace] = list
    return removed
  }

  func clearPendingFlow(namespace: String, attemptID: UUID?) throws {
    lock.lock()
    defer { lock.unlock() }
    if let attemptID {
      flows[namespace]?.removeAll { $0.attemptID == attemptID }
    } else {
      flows.removeValue(forKey: namespace)
    }
  }
}

@MainActor @Test func isolatesProfilesPropagatesSignOutFailuresAndPreventsAccountMixing() async throws {
  let storage = InMemoryAuthStorage()
  let prodDir = URL(fileURLWithPath: "/tmp/craft-hub-prod-profile")
  let testDir = URL(fileURLWithPath: "/tmp/craft-hub-test-profile")
  let prodModel = NativeYunleAuthModel(environment: [:], storageDirectory: prodDir, storage: storage)
  let testModel = NativeYunleAuthModel(environment: [:], storageDirectory: testDir, storage: storage)

  try storage.writeSession(
    PersistedAuthSession(
      uid: "uid-prod-1",
      sessionID: "sid-prod-1",
      namespace: prodModel.config.storageNamespace,
      issuer: prodModel.config.issuerURL,
      clientID: prodModel.config.clientID,
      resource: prodModel.config.resource,
      refreshToken: "rt-prod",
      updatedAtMs: 1_785_700_000_000,
      displayName: "Prod User"),
    namespace: prodModel.config.storageNamespace)

  var prodChanges = 0
  var lastInitialRestore: Bool?
  prodModel.onAuthStateChanged = { isInitialRestore, _ in
    prodChanges += 1
    lastInitialRestore = isInitialRestore
  }
  var testChanges = 0
  testModel.onAuthStateChanged = { _, _ in testChanges += 1 }

  prodModel.start()
  testModel.start()
  defer {
    prodModel.stop()
    testModel.stop()
  }

  let prodStatus = await prodModel.makeBridge().status()
  let testStatus = await testModel.makeBridge().status()
  #expect(prodStatus.signedIn)
  #expect(prodStatus.uid == "uid-prod-1")
  #expect(prodStatus.sessionId == "sid-prod-1")
  #expect(!testStatus.signedIn)
  #expect(testChanges == 0)

  // Deterministic synchronization for startup observer restoration (no sleep).
  for _ in 0..<200 where prodChanges == 0 {
    await Task.yield()
  }
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodChanges == 1)
  #expect(lastInitialRestore == true)

  // Mismatched expectedUID or expectedSessionId must fail with .accountChanged across both accessToken and signOut.
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-prod-1", expectedSessionId: "sid-other")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().signOut(expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-other")
  }
  #expect(try storage.readSession(namespace: prodModel.config.storageNamespace) != nil)

  // Keychain deletion failure must surface via both bridge signOut and model signOut, retaining session.
  storage.failDelete = true
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1")
  }
  await prodModel.signOut()
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodModel.errorMessage != nil)
  #expect(try storage.readSession(namespace: prodModel.config.storageNamespace) != nil)
  storage.failDelete = false

  // Session-bound markReauthRequired updates status without affecting another profile.
  try await prodModel.makeBridge().markReauthRequired(
    expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1", message: "Expired")
  let reauthStatus = await prodModel.makeBridge().status()
  #expect(reauthStatus.reauthRequired)

  // Observer restart after session sign-out must reflect the current snapshot instead of a stale init snapshot.
  prodModel.stop()
  try await prodModel.makeBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1")
  let restartCountBefore = prodChanges
  prodModel.start()
  for _ in 0..<200 where prodChanges == restartCountBefore {
    await Task.yield()
  }
  #expect(prodModel.snapshot.status == .guest)

  // Resource mismatch override fails closed.
  let mismatchedModel = NativeYunleAuthModel(
    environment: ["CRAFT_HUB_YUNLE_TODO_RESOURCE": "https://other.example"],
    storageDirectory: prodDir,
    storage: storage)
  #expect(mismatchedModel.errorMessage != nil)
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await mismatchedModel.makeBridge().accessToken(
      forceRefresh: false, expectedUID: nil, expectedSessionId: nil)
  }
}

@MainActor @Test func rejectsNonBearerTokenTypeAndPreservesStateOnDuplicateCallback() async throws {
  let storage = InMemoryAuthStorage()
  let dir = URL(fileURLWithPath: "/tmp/craft-hub-token-type-\(UUID().uuidString)")
  actor TransportMode {
    var tokenType = "DPoP"
    var tokenCalls = 0
    func recordTokenCall() -> String {
      tokenCalls += 1
      return tokenType
    }
  }
  let transportMode = TransportMode()
  let transport: AuthHttpTransport = { request in
    let body: Data
    if request.url?.path.hasSuffix("/oauth2/token") == true {
      let currentType = await transportMode.recordTokenCall()
      body = try JSONSerialization.data(withJSONObject: [
        "access_token": "tok-1",
        "refresh_token": "rt-new",
        "token_type": currentType,
        "expires_in": 300,
      ])
    } else {
      body = Data(#"{"sub":"uid-tok-1"}"#.utf8)
    }
    return (body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }

  let model = NativeYunleAuthModel(environment: [:], storageDirectory: dir, storage: storage, transport: transport)
  model.start()
  defer { model.stop() }
  _ = await model.makeBridge().status()

  // Initial authorization code exchange with token_type="DPoP" must fail without persisting session.
  try storage.writePendingFlow(
    PendingAuthFlow(
      attemptID: UUID(),
      state: "st-dpop",
      nonce: "nonce-1",
      codeVerifier: "verifier-1",
      redirectURI: model.config.redirect.uriString,
      issuer: model.config.issuerURL,
      clientID: model.config.clientID,
      resource: model.config.resource,
      namespace: model.config.storageNamespace,
      createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)),
    namespace: model.config.storageNamespace)
  #expect(
    model.handleCallbackURL(
      URL(string: "craft-hub:/oauth/callback?code=code-1&state=st-dpop&iss=https://auth.yunle.fun/api/auth")!))
  for _ in 0..<200 where model.hasActiveWork {
    await Task.yield()
  }
  #expect(await transportMode.tokenCalls == 1)
  #expect(try storage.readSession(namespace: model.config.storageNamespace) == nil)
  #expect(model.snapshot.status == .guest)

  // Forced refresh with token_type="DPoP" must reject and never issue a token.
  try storage.writeSession(
    PersistedAuthSession(
      uid: "uid-tok-1",
      sessionID: "sid-tok-1",
      namespace: model.config.storageNamespace,
      issuer: model.config.issuerURL,
      clientID: model.config.clientID,
      resource: model.config.resource,
      refreshToken: "rt-1",
      updatedAtMs: 1_785_700_000_000,
      displayName: "Tok User"),
    namespace: model.config.storageNamespace)

  let refreshModel = NativeYunleAuthModel(
    environment: [:], storageDirectory: dir, storage: storage, transport: transport)
  refreshModel.start()
  defer { refreshModel.stop() }
  _ = await refreshModel.makeBridge().status()
  for _ in 0..<200 where refreshModel.snapshot.status != .authenticated {
    await Task.yield()
  }

  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await refreshModel.makeBridge().accessToken(
      forceRefresh: true, expectedUID: "uid-tok-1", expectedSessionId: "sid-tok-1")
  }
  #expect(await transportMode.tokenCalls == 2)

  // Late duplicate callback (.stateMismatch) must not clobber authenticated errorMessage.
  #expect(refreshModel.errorMessage == nil)
  #expect(
    refreshModel.handleCallbackURL(
      URL(string: "craft-hub:/oauth/callback?code=stale&state=missing-state&iss=https://auth.yunle.fun/api/auth")!))
  for _ in 0..<200 where refreshModel.hasActiveWork {
    await Task.yield()
  }
  for _ in 0..<20 { await Task.yield() }
  #expect(refreshModel.snapshot.status == .authenticated)
  #expect(refreshModel.errorMessage == nil)
}

@MainActor @Test func quickCaptureAndCompletionPreserveOrClearStateAcrossAuthTransitions() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let store = CaptureDraftStore(url: directory.appendingPathComponent("draft.json"))
  let secret = String(repeating: "a", count: 64)
  let connection = try RuntimeConnection(
    handshake: JSONSerialization.data(withJSONObject: [
      "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(secret)",
      "nativeApiToken": secret,
    ]))

  // 1. Restart restoring SAME account preserves durable retry identity and destination; different account clears it.
  let captureA = QuickCaptureModel(store: store)
  captureA.document.text = "Retry after restart"
  captureA.document.draft.title = "Retry after restart"
  captureA.document.draft.listId = "list-a"
  let reqID = try captureA.document.prepareAttempt(
    payload: [
      "accountId": SHA256.hash(data: Data("uid-same".utf8)).map { String(format: "%02x", $0) }.joined(),
      "listId": "list-a", "title": "Retry after restart", "notes": "",
    ],
    important: false)
  try store.save(captureA.document)

  let restoredSame = QuickCaptureModel(store: store)
  restoredSame.reconcileRestoredAccount(uid: "uid-same")
  #expect(restoredSame.document.requestID == reqID)
  #expect(restoredSame.document.draft.listId == "list-a")

  restoredSame.reconcileRestoredAccount(uid: "uid-different")
  #expect(restoredSame.document.requestID == nil)
  #expect(restoredSame.document.fingerprint == nil)
  #expect(restoredSame.document.draft.listId == nil)

  // 2. Account switch during suspended QuickCapture.save() discards stale receipt & destination.
  actor CaptureSwitchGate {
    private var parked: CheckedContinuation<Void, Never>?
    var isParked: Bool { parked != nil }
    func park() async { await withCheckedContinuation { parked = $0 } }
    func release() {
      parked?.resume()
      parked = nil
    }
  }
  let gate = CaptureSwitchGate()
  let captureClient = RuntimeAPIClient(connection: connection) { request in
    let json: String
    switch request.url!.lastPathComponent {
    case "connection":
      json = #"{"connected":true,"accountLabel":"A","session":{"cacheKey":"acc-a"},"capabilities":{"create":true}}"#
    case "tasks": json = #"{"collections":[{"id":"list-a","title":"Inbox"}]}"#
    case "work-assistant": json = #"{"available":false}"#
    case "create":
      await gate.park()
      json = #"{"id":"task-a","title":"From Account A"}"#
    default: json = "{}"
    }
    return (Data(json.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }

  let savingModel = QuickCaptureModel(store: store)
  savingModel.connect(captureClient)
  await savingModel.load()
  savingModel.document.text = "Task for A"
  savingModel.document.draft.title = "Task for A"
  savingModel.document.draft.listId = "list-a"
  let saveTask = Task { await savingModel.save() }
  for _ in 0..<200 where await !gate.isParked {
    await Task.yield()
  }
  savingModel.invalidateAccountState()
  #expect(savingModel.document.draft.listId == nil)
  await gate.release()
  await saveTask.value
  #expect(savingModel.document.receipt == nil)
  #expect(savingModel.document.draft.listId == nil)

  // 3. Account transition synchronously clears WorkItemCompletionModel banner, error, and uncertain state.
  let fixture = CompletionFixture()
  let completion = try completionModel(fixture)
  let target = try completionTarget()
  await completion.completion.complete(target)
  #expect(completion.completion.notice != nil)
  completion.completion.invalidateAccountState()
  #expect(completion.completion.notice == nil)
  #expect(completion.completion.error == nil)
  #expect(!completion.completion.uncertain)
  #expect(completion.completion.activeTarget == nil)
}
