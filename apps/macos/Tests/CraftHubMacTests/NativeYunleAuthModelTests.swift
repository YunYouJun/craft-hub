import CraftHubMacCore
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
  prodModel.onAuthStateChanged = { prodChanges += 1 }
  var testChanges = 0
  testModel.onAuthStateChanged = { testChanges += 1 }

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

  // Give observer stream task a beat to settle; restored session must emit once cleanly.
  try await Task.sleep(for: .milliseconds(50))
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodChanges == 1)

  // Mismatched expectedUID or expectedSessionId must fail with .accountChanged.
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-other", expectedSessionId: "sid-prod-1")
  }
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().accessToken(
      forceRefresh: false, expectedUID: "uid-prod-1", expectedSessionId: "sid-other")
  }

  // Keychain deletion failure must surface via both bridge signOut and model signOut, retaining session.
  storage.failDelete = true
  await #expect(throws: NativeYunleAuthBridgeError.self) {
    try await prodModel.makeBridge().signOut()
  }
  await prodModel.signOut()
  #expect(prodModel.snapshot.status == .authenticated)
  #expect(prodModel.errorMessage != nil)
  #expect(try storage.readSession(namespace: prodModel.config.storageNamespace) != nil)

  // Session-bound markReauthRequired updates status without affecting another profile.
  try await prodModel.makeBridge().markReauthRequired(
    expectedUID: "uid-prod-1", expectedSessionId: "sid-prod-1", message: "Expired")
  let reauthStatus = await prodModel.makeBridge().status()
  #expect(reauthStatus.reauthRequired)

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

@MainActor @Test func quickCaptureInvalidatesAccountStatePreservingDraftAndDeferringReload() throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let store = CaptureDraftStore(url: directory.appendingPathComponent("draft.json"))
  let capture = QuickCaptureModel(store: store)
  capture.document.text = "Keep my draft text"
  capture.document.draft.title = "Keep my title"
  capture.document.draft.listId = "11111111-1111-4111-8111-111111111111"
  capture.invalidateAccountState()
  #expect(capture.document.text == "Keep my draft text")
  #expect(capture.document.draft.title == "Keep my title")
  #expect(capture.document.draft.listId == nil)
  #expect(capture.connection == nil)
  #expect(capture.lists.isEmpty)
}
