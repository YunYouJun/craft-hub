import CraftHubMacCore
import CryptoKit
import Foundation
import Security
import Testing
import YunleAccountHost
import YunleAuth

@testable import CraftHubMac

@MainActor
private final class AuthSignalWaiter {
  private(set) var events: [(isInitialRestore: Bool, uid: String?)] = []
  private var waiters: [(targetCount: Int, continuation: CheckedContinuation<Void, Never>)] = []

  func record(isInitialRestore: Bool, uid: String?) {
    events.append((isInitialRestore, uid))
    let ready = waiters.filter { events.count >= $0.targetCount }
    waiters.removeAll { events.count >= $0.targetCount }
    for waiter in ready {
      waiter.continuation.resume()
    }
  }

  func wait(forCount targetCount: Int) async {
    while events.count < targetCount {
      await withCheckedContinuation { continuation in
        waiters.append((targetCount, continuation))
      }
    }
  }
}

@MainActor
private func waitForCondition(
  attempts: Int = 200,
  _ condition: @MainActor () -> Bool
) async {
  for _ in 0..<attempts {
    if condition() { return }
    try? await Task.sleep(for: .milliseconds(5))
  }
}

private final class InMemoryAuthStorage: AuthSessionStorage, @unchecked Sendable {
  private let lock = NSLock()
  private var sessions: [String: PersistedAuthSession] = [:]
  private var flows: [String: [PendingAuthFlow]] = [:]
  var failDelete = false
  private let failRead: Bool
  private var lastReadInteraction: Bool?
  private var writeCount = 0
  var readAllowedInteraction: Bool? { lock.withLock { lastReadInteraction } }
  var sessionWrites: Int { lock.withLock { writeCount } }

  init(failRead: Bool = false) {
    self.failRead = failRead
  }

  func readSession(namespace: String) throws -> PersistedAuthSession? {
    lock.lock()
    defer { lock.unlock() }
    var allowed: DarwinBoolean = true
    guard SecKeychainGetUserInteractionAllowed(&allowed) == errSecSuccess else {
      throw YunleAuthError.storageUnavailable("Could not read interaction policy")
    }
    lastReadInteraction = allowed.boolValue
    if failRead { throw YunleAuthError.storageUnavailable("Simulated locked keychain") }
    return sessions[namespace]
  }

  func writeSession(_ session: PersistedAuthSession?, namespace: String) throws {
    lock.lock()
    defer { lock.unlock() }
    writeCount += 1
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
  let prodModel = YunleAccountPlugin(environment: [:], storageDirectory: prodDir, storage: storage)
  let testModel = YunleAccountPlugin(environment: [:], storageDirectory: testDir, storage: storage)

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

  let prodSignals = AuthSignalWaiter()
  // Cold-start persisted retry identity for uid-prod-1 must survive observer startup (never wiped by a .guest replay).
  let startupStoreDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: startupStoreDir) }
  let startupStore = CaptureDraftStore(url: startupStoreDir.appendingPathComponent("startup-draft.json"))
  let startupCapture = QuickCaptureModel(store: startupStore)
  startupCapture.document.text = "Retry cold start"
  startupCapture.document.draft.title = "Retry cold start"
  startupCapture.document.draft.listId = "list-cold"
  let coldReqID = try startupCapture.document.prepareAttempt(
    payload: [
      "accountId": SHA256.hash(data: Data("uid-prod-1".utf8)).map { String(format: "%02x", $0) }.joined(),
      "listId": "list-cold", "title": "Retry cold start", "notes": "",
    ],
    important: false)
  try startupStore.save(startupCapture.document)
  let restoredOnStart = QuickCaptureModel(store: startupStore)
  prodModel.onAuthStateChanged = { isInitialRestore, uid in
    prodSignals.record(isInitialRestore: isInitialRestore, uid: uid)
    if isInitialRestore {
      restoredOnStart.reconcileRestoredAccount(uid: uid)
    } else {
      restoredOnStart.invalidateAccountState()
    }
  }

  // Genuine guest cold start must also fire initial restore (uid: nil) and wipe any prior account's capture receipt/list.
  let guestStore = CaptureDraftStore(url: startupStoreDir.appendingPathComponent("guest-draft.json"))
  var staleGuestDoc = CaptureDocument()
  staleGuestDoc.draft.listId = "list-stale-guest"
  staleGuestDoc.receipt = "Stale guest receipt"
  staleGuestDoc.ownerAccountID = "prior-account"
  try guestStore.save(staleGuestDoc)
  let guestRestoredOnStart = QuickCaptureModel(store: guestStore)
  let testSignals = AuthSignalWaiter()
  testModel.onAuthStateChanged = { isInitialRestore, uid in
    testSignals.record(isInitialRestore: isInitialRestore, uid: uid)
    if isInitialRestore {
      guestRestoredOnStart.reconcileRestoredAccount(uid: uid)
    } else {
      guestRestoredOnStart.invalidateAccountState()
    }
  }

  prodModel.start()
  testModel.start()
  defer {
    prodModel.stop()
    testModel.stop()
  }

  await prodSignals.wait(forCount: 1)
  await testSignals.wait(forCount: 1)
  let prodStatus = await prodModel.todoBridge().status()
  let testStatus = await testModel.todoBridge().status()
  #expect(prodStatus.signedIn)
  #expect(prodStatus.uid == "uid-prod-1")
  #expect(prodStatus.sessionId == "sid-prod-1")
  #expect(!testStatus.signedIn)
  #expect(testSignals.events.count == 1)
  #expect(testSignals.events.first?.isInitialRestore == true)
  #expect(testSignals.events.first?.uid == nil)
  #expect(guestRestoredOnStart.document.receipt == nil)
  #expect(guestRestoredOnStart.document.draft.listId == nil)
  #expect(guestRestoredOnStart.visibleReceipt == nil)
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodSignals.events.count == 1)
  #expect(prodSignals.events.first?.isInitialRestore == true)
  #expect(prodSignals.events.first?.uid == "uid-prod-1")
  #expect(restoredOnStart.document.requestID == coldReqID)
  #expect(restoredOnStart.document.draft.listId == "list-cold")

  // Mismatched expectedUID or expectedSessionId must fail with .accountChanged across both bridge and model signOut.
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.todoBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.todoBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-prod-1", expectedSessionId: "sid-other")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.todoBridge().signOut(expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.todoBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-other")
  }
  await prodModel.signOut(expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodModel.errorMessage != nil)
  #expect(try storage.readSession(namespace: prodModel.config.storageNamespace) != nil)

  // Keychain deletion failure must surface via both bridge signOut and model signOut, retaining session.
  storage.failDelete = true
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.todoBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1")
  }
  await prodModel.signOut()
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodModel.errorMessage != nil)
  #expect(try storage.readSession(namespace: prodModel.config.storageNamespace) != nil)
  storage.failDelete = false

  // Session-bound markReauthRequired updates status without affecting another profile.
  try await prodModel.todoBridge().markReauthRequired(
    expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1", message: "Expired")
  let reauthStatus = await prodModel.todoBridge().status()
  #expect(reauthStatus.reauthRequired)

  // Observer restart after session sign-out must reflect the current snapshot instead of a stale init snapshot.
  prodModel.stop()
  try await prodModel.todoBridge().signOut(expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1")
  let restartCountBefore = prodSignals.events.count
  prodModel.start()
  await prodSignals.wait(forCount: restartCountBefore + 1)
  #expect(prodModel.snapshot.status == .guest)

  // Resource mismatch override fails closed.
  let mismatchedModel = YunleAccountPlugin(
    environment: ["CRAFT_HUB_YUNLE_TODO_RESOURCE": "https://other.example"],
    storageDirectory: prodDir,
    storage: storage)
  #expect(mismatchedModel.errorMessage != nil)
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await mismatchedModel.todoBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1")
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

  let model = YunleAccountPlugin(environment: [:], storageDirectory: dir, storage: storage, transport: transport)
  model.start()
  defer { model.stop() }
  _ = await model.todoBridge().status()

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
  await waitForCondition { !model.hasActiveWork }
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

  let refreshModel = YunleAccountPlugin(
    environment: [:], storageDirectory: dir, storage: storage, transport: transport)
  refreshModel.start()
  defer { refreshModel.stop() }
  _ = await refreshModel.todoBridge().status()
  await waitForCondition { refreshModel.snapshot.status == .authenticated }

  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await refreshModel.todoBridge().accessToken(
      forceRefresh: true, expectedUID: "uid-tok-1", expectedSessionId: "sid-tok-1")
  }
  #expect(await transportMode.tokenCalls == 2)

  // Late duplicate callback (.stateMismatch) must not clobber authenticated errorMessage.
  #expect(refreshModel.errorMessage == nil)
  #expect(
    refreshModel.handleCallbackURL(
      URL(string: "craft-hub:/oauth/callback?code=stale&state=missing-state&iss=https://auth.yunle.fun/api/auth")!))
  await waitForCondition { !refreshModel.hasActiveWork }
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

  // 2. Ownerless or foreign-account persisted CaptureDocument receipts are cleared on startup restore & load().
  var legacyDoc = CaptureDocument()
  legacyDoc.draft.listId = "list-legacy"
  legacyDoc.receipt = "Saved under previous account"
  try store.save(legacyDoc)
  let ownerlessModel = QuickCaptureModel(store: store)
  ownerlessModel.reconcileRestoredAccount(uid: "uid-same")
  #expect(ownerlessModel.document.receipt == nil)
  #expect(ownerlessModel.document.draft.listId == nil)

  // 3. Account switch during suspended QuickCapture.save() discards stale receipt & destination.
  actor CaptureSwitchGate {
    private var parked: CheckedContinuation<Void, Never>?
    private var parkWaiter: CheckedContinuation<Void, Never>?
    func park() async {
      await withCheckedContinuation { continuation in
        parked = continuation
        parkWaiter?.resume()
        parkWaiter = nil
      }
    }
    func waitUntilParked() async {
      if parked != nil { return }
      await withCheckedContinuation { parkWaiter = $0 }
    }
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
  await gate.waitUntilParked()
  savingModel.invalidateAccountState()
  #expect(savingModel.document.draft.listId == nil)
  await gate.release()
  await saveTask.value
  #expect(savingModel.document.receipt == nil)
  #expect(savingModel.document.draft.listId == nil)

  // Persisted ownerless receipt stays hidden before load and is cleared by QuickCapture.load() once connected or disconnected.
  var orphanReceipt = CaptureDocument()
  orphanReceipt.draft.listId = "list-orphan"
  orphanReceipt.receipt = "Stale receipt"
  try store.save(orphanReceipt)
  let orphanLoadModel = QuickCaptureModel(store: store)
  #expect(orphanLoadModel.visibleReceipt == nil)
  orphanLoadModel.connect(captureClient)
  await orphanLoadModel.load()
  #expect(orphanLoadModel.document.receipt == nil)
  #expect(orphanLoadModel.visibleReceipt == nil)
  #expect(orphanLoadModel.document.ownerAccountID == "acc-a")

  // Connected save reveals visibleReceipt only for the owning connected account; disconnected load clears it.
  orphanLoadModel.document.text = "Owned item"
  orphanLoadModel.document.draft.title = "Owned item"
  orphanLoadModel.document.draft.listId = "list-a"
  let ownedSaveTask = Task { await orphanLoadModel.save() }
  await gate.waitUntilParked()
  await gate.release()
  await ownedSaveTask.value
  #expect(orphanLoadModel.visibleReceipt != nil)

  let offlineClient = RuntimeAPIClient(connection: connection) { request in
    (
      Data(#"{"connected":false}"#.utf8),
      HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
    )
  }
  orphanLoadModel.connect(offlineClient)
  #expect(orphanLoadModel.visibleReceipt == nil)
  await orphanLoadModel.load()
  #expect(orphanLoadModel.document.receipt == nil)
  #expect(orphanLoadModel.document.draft.listId == nil)
  #expect(orphanLoadModel.visibleReceipt == nil)

  // 4. Account transition synchronously clears both WorkItemCompletionModel and open WorkItemQuickActionsModel sheets.
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let target = try completionTarget()
  await actions.completion.complete(target)
  #expect(actions.completion.notice != nil)
  actions.invalidateAccountState()
  #expect(actions.completion.notice == nil)
  await actions.open(target, mode: .detail)
  #expect(actions.target != nil)
  #expect(actions.item != nil)
  actions.invalidateAccountState()
  #expect(actions.target == nil)
  #expect(actions.item == nil)
  #expect(actions.review == nil)
  #expect(actions.completion.notice == nil)
  #expect(actions.completion.error == nil)
  #expect(!actions.completion.uncertain)
  #expect(actions.completion.activeTarget == nil)
}

@MainActor @Test func todoLoginPublishesOneRefreshAfterValidatedCallback() async throws {
  let storage = InMemoryAuthStorage()
  let account = YunleAccountPlugin(
    environment: [:], storageDirectory: URL(fileURLWithPath: "/tmp/craft-hub-login-test"),
    storage: storage,
    transport: { request in
      let url = try #require(request.url)
      let json =
        url.path.hasSuffix("/oauth2/token")
        ? #"{"access_token":"access","refresh_token":"refresh","token_type":"Bearer","expires_in":300}"#
        : #"{"sub":"user-1"}"#
      return (Data(json.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    })
  let signals = AuthSignalWaiter()
  account.onAuthStateChanged = { signals.record(isInitialRestore: $0, uid: $1) }
  account.start()
  defer { account.stop() }
  await waitForCondition { !signals.events.isEmpty }
  #expect(account.offersLogin(integrationID: "yunlefun-todo", state: "disconnected"))
  #expect(!account.offersLogin(integrationID: "other", state: "disconnected"))
  #expect(!account.offersLogin(integrationID: "yunlefun-todo", state: "error"))
  let config = account.config
  #expect(config.promptPolicy.standard == [.consent])
  #expect(config.promptPolicy.switchAccount.contains(.login))
  #expect(config.redirect.uriString == "craft-hub:/oauth/callback")
  #expect(config.resource == NativeYunleAuthNamespace.officialTodoResource)
  try storage.writePendingFlow(
    PendingAuthFlow(
      attemptID: UUID(), state: "test-state", nonce: "nonce", codeVerifier: "verifier",
      redirectURI: config.redirect.uriString, issuer: config.issuerURL, clientID: config.clientID,
      resource: config.resource, namespace: config.storageNamespace,
      createdAtMs: Int64(Date().timeIntervalSince1970 * 1000)),
    namespace: config.storageNamespace)
  let callback = try #require(
    URL(string: "\(config.redirect.uriString)?code=fixture&state=test-state&iss=\(config.issuerURL)"))
  #expect(account.handleCallbackURL(callback))
  await waitForCondition { !account.hasActiveWork }
  #expect(await account.todoBridge().status().signedIn)
  #expect(!account.offersLogin(integrationID: "yunlefun-todo", state: "disconnected"))
  #expect(signals.events.filter { !$0.isInitialRestore }.compactMap(\.uid) == ["user-1"])
}

@MainActor @Test(arguments: [true, false]) func startupAuthReadSuppressesKeychainInteraction(failRead: Bool)
  async throws
{
  func interactionAllowed() throws -> Bool {
    try FileKeychainAccess.perform(interactive: true) {
      var allowed: DarwinBoolean = false
      try #require(SecKeychainGetUserInteractionAllowed(&allowed) == errSecSuccess)
      return allowed.boolValue
    }
  }
  let before = try interactionAllowed()
  let storage = InMemoryAuthStorage(failRead: failRead)
  let account = YunleAccountPlugin(
    environment: [:], storageDirectory: FileManager.default.temporaryDirectory, storage: storage)
  account.start()
  defer { account.stop() }
  let status = await account.todoBridge().status()
  #expect(!status.signedIn)
  #expect(status.reauthRequired == failRead)
  #expect(storage.readAllowedInteraction == false)
  #expect(storage.sessionWrites == 0)
  #expect(try interactionAllowed() == before)
}
