import AppKit
import AuthenticationServices
import CraftHubMacCore
import Foundation
import Observation
import YunleAuth
import YunleAuthBrowser

private final class WeakModelBox: @unchecked Sendable {
  weak var value: NativeYunleAuthModel?
}

private actor NativeYunleAuthCoordinator {
  let client: YunleAuthClient
  let config: YunleAuthConfig
  let configurationMismatch: Bool

  private var initTask: Task<Void, Never>?
  private var activeCount = 0
  private var isMutating = false
  private var mutationWaiters: [CheckedContinuation<Void, Never>] = []
  private let onActivityChanged: @Sendable (Bool) async -> Void

  init(
    client: YunleAuthClient, config: YunleAuthConfig, configurationMismatch: Bool,
    onActivityChanged: @escaping @Sendable (Bool) async -> Void
  ) {
    self.client = client
    self.config = config
    self.configurationMismatch = configurationMismatch
    self.onActivityChanged = onActivityChanged
  }

  private func acquireMutationLock() async {
    if !isMutating {
      isMutating = true
      return
    }
    await withCheckedContinuation { continuation in
      mutationWaiters.append(continuation)
    }
  }

  private func releaseMutationLock() {
    if let next = mutationWaiters.first {
      mutationWaiters.removeFirst()
      next.resume()
    } else {
      isMutating = false
    }
  }

  func ensureInitialized() async {
    if let initTask {
      await initTask.value
      return
    }
    let client = self.client
    let task = Task<Void, Never> {
      _ = await client.initialize()
    }
    initTask = task
    await task.value
  }

  func snapshots() async -> AsyncStream<AuthSnapshot> {
    await client.snapshots()
  }

  func currentSnapshot() async -> AuthSnapshot {
    await ensureInitialized()
    return await client.currentSnapshot()
  }

  func beginActivity() async {
    activeCount += 1
    if activeCount == 1 {
      await onActivityChanged(true)
    }
  }

  func endActivity() async {
    activeCount = max(0, activeCount - 1)
    if activeCount == 0 {
      await onActivityChanged(false)
    }
  }

  func performCompleteCallback(url: URL, attemptID: UUID?) async -> Result<AuthSnapshot, Error> {
    await acquireMutationLock()
    defer { releaseMutationLock() }
    await ensureInitialized()
    return await client.completeCallback(url: url, attemptID: attemptID)
  }

  func performMarkReauthRequired(expectedUID: String?, expectedSessionId: String?, message: String?) async {
    await acquireMutationLock()
    defer { releaseMutationLock() }
    await ensureInitialized()
    await client.markReauthRequired(
      errorMessage: message,
      expectedUID: expectedUID,
      expectedSessionID: expectedSessionId)
  }

  func performSignOut(expectedUID: String? = nil, expectedSessionId: String? = nil) async throws -> AuthSnapshot {
    await acquireMutationLock()
    defer { releaseMutationLock() }
    await ensureInitialized()
    await beginActivity()
    defer { Task { await self.endActivity() } }
    let current = await client.currentSnapshot()
    if expectedUID != nil || expectedSessionId != nil {
      guard current.status != .guest,
        let currentUID = current.uid, !currentUID.isEmpty,
        let currentSessionID = current.sessionID, !currentSessionID.isEmpty,
        expectedUID == nil || currentUID == expectedUID,
        expectedSessionId == nil || currentSessionID == expectedSessionId
      else {
        throw NativeYunleAuthBridgeError.accountChanged
      }
    }
    guard await client.signOut(revokeRemote: false) else {
      throw NativeYunleAuthBridgeError.unavailable
    }
    return await client.currentSnapshot()
  }
}

private struct NativeYunleAuthBridgeAdapter: NativeYunleAuthProvider {
  let coordinator: NativeYunleAuthCoordinator

  func status() async -> NativeYunleAuthStatus {
    let config = coordinator.config
    if coordinator.configurationMismatch {
      return NativeYunleAuthStatus(
        signedIn: false, reauthRequired: false, uid: nil, sessionId: nil, displayName: nil,
        issuer: config.issuerURL, clientId: config.clientID, resource: config.resource, accountLabel: nil)
    }
    let snap = await coordinator.currentSnapshot()
    let label = snap.displayName ?? snap.uid
    return NativeYunleAuthStatus(
      signedIn: snap.status == .authenticated,
      reauthRequired: snap.status == .reauthRequired,
      uid: snap.uid,
      sessionId: snap.sessionID,
      displayName: snap.displayName,
      issuer: config.issuerURL,
      clientId: config.clientID,
      resource: config.resource,
      accountLabel: label)
  }

  func accessToken(forceRefresh: Bool, expectedUID: String?, expectedSessionId: String?) async throws
    -> NativeYunleAuthToken
  {
    guard !coordinator.configurationMismatch else {
      throw NativeYunleAuthBridgeError.unconfigured
    }
    await coordinator.beginActivity()
    defer { Task { await coordinator.endActivity() } }
    let snap = await coordinator.currentSnapshot()
    if snap.status == .guest { throw NativeYunleAuthBridgeError.notAuthenticated }
    if snap.status == .reauthRequired { throw NativeYunleAuthBridgeError.reauthRequired }
    guard let targetUID = snap.uid, !targetUID.isEmpty,
      let targetSessionID = snap.sessionID, !targetSessionID.isEmpty
    else {
      throw NativeYunleAuthBridgeError.notAuthenticated
    }
    if let expectedUID, expectedUID != targetUID {
      throw NativeYunleAuthBridgeError.accountChanged
    }
    if let expectedSessionId, expectedSessionId != targetSessionID {
      throw NativeYunleAuthBridgeError.accountChanged
    }

    do {
      let token = try await coordinator.client.getAccessToken(
        forceRefresh: forceRefresh,
        expectedUID: targetUID,
        expectedSessionID: targetSessionID,
        allowReauthOnFailure: true)
      let current = await coordinator.client.currentSnapshot()
      guard current.status == .authenticated,
        current.uid == targetUID,
        current.sessionID == targetSessionID
      else {
        throw NativeYunleAuthBridgeError.accountChanged
      }
      return NativeYunleAuthToken(
        accessToken: token,
        tokenType: "Bearer",
        uid: targetUID,
        sessionId: targetSessionID,
        displayName: current.displayName ?? snap.displayName,
        resource: coordinator.config.resource)
    } catch let error as NativeYunleAuthBridgeError {
      throw error
    } catch YunleAuthError.sessionSwitched {
      throw NativeYunleAuthBridgeError.accountChanged
    } catch YunleAuthError.reauthRequired {
      throw NativeYunleAuthBridgeError.reauthRequired
    } catch {
      throw NativeYunleAuthBridgeError.unavailable
    }
  }

  func markReauthRequired(expectedUID: String?, expectedSessionId: String?, message: String?) async throws {
    guard !coordinator.configurationMismatch else {
      throw NativeYunleAuthBridgeError.unconfigured
    }
    await coordinator.beginActivity()
    defer { Task { await coordinator.endActivity() } }
    await coordinator.performMarkReauthRequired(
      expectedUID: expectedUID,
      expectedSessionId: expectedSessionId,
      message: message)
  }

  func signOut(expectedUID: String, expectedSessionId: String) async throws {
    guard !coordinator.configurationMismatch else {
      throw NativeYunleAuthBridgeError.unconfigured
    }
    _ = try await coordinator.performSignOut(expectedUID: expectedUID, expectedSessionId: expectedSessionId)
  }
}

/// Manages the native YunLeFun OAuth 2.1 + PKCE session via `YunleAuth` in the macOS Keychain.
@MainActor
@Observable
final class NativeYunleAuthModel {
  let config: YunleAuthConfig
  private let coordinator: NativeYunleAuthCoordinator
  @ObservationIgnored private let bridge: any NativeYunleAuthProvider
  @ObservationIgnored private let browserSession = YunleWebAuthSession()
  @ObservationIgnored private var observerTask: Task<Void, Never>?
  @ObservationIgnored private var callbackTask: Task<Void, Never>?
  @ObservationIgnored private var activeAttemptID: UUID?
  @ObservationIgnored private var hasInitializedSnapshot = false
  @ObservationIgnored private var bridgeActive = false
  @ObservationIgnored private var suppressStateMismatchCount = 0
  @ObservationIgnored private var sawStateMismatchStreamDuringCallback = false
  @ObservationIgnored private var suppressNextStateMismatchStreamSnapshot = false

  @ObservationIgnored var ensurePresentationWindow: (() -> Void)?
  @ObservationIgnored var onAuthStateChanged: ((_ isInitialRestore: Bool, _ uid: String?) -> Void)?

  private(set) var snapshot = AuthSnapshot(status: .guest)
  private(set) var isBusy = false
  private(set) var errorMessage: String?

  var hasActiveWork: Bool { isBusy || bridgeActive || callbackTask != nil }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }

  private static func makeBearerValidatingTransport(
    wrapping base: AuthHttpTransport? = nil,
    tokenEndpoint: URL?
  ) -> AuthHttpTransport {
    let underlying: AuthHttpTransport =
      base ?? { request in
        try await SharedAuthHttpSession.ephemeral.data(for: request)
      }
    return { request in
      let (data, response) = try await underlying(request)
      if let http = response as? HTTPURLResponse,
        (200..<300).contains(http.statusCode),
        let url = request.url,
        url.absoluteString == tokenEndpoint?.absoluteString || url.path.hasSuffix("/oauth2/token")
      {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let rawType = json["token_type"] as? String,
          rawType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "bearer"
        else {
          throw YunleAuthError.tokenRequestFailed(
            status: 502, code: "unsupported_token_type", message: "Unsupported OAuth token_type")
        }
      }
      return (data, response)
    }
  }

  init(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    storageDirectory: URL = NativeStorage.directory,
    storage: (any AuthSessionStorage)? = nil,
    transport: AuthHttpTransport? = nil
  ) {
    let issuerURL = Self.nonEmpty(environment["CRAFT_HUB_YUNLE_AUTH_ISSUER"]) ?? YunleAuthConfig.defaultIssuerURL
    let clientID = Self.nonEmpty(environment["CRAFT_HUB_YUNLE_CLIENT_ID"]) ?? "craft-hub-macos"
    let requestedResource = Self.nonEmpty(environment["CRAFT_HUB_YUNLE_TODO_RESOURCE"])?
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let pinnedResource = NativeYunleAuthNamespace.officialTodoResource
    let mismatch = requestedResource != nil && requestedResource != pinnedResource
    let namespace = NativeYunleAuthNamespace.derive(
      directory: storageDirectory, issuerURL: issuerURL, clientID: clientID, resource: pinnedResource)
    let resolvedConfig = YunleAuthConfig(
      issuerURL: issuerURL,
      clientID: clientID,
      redirect: .customScheme(scheme: "craft-hub", path: "/oauth/callback"),
      resource: pinnedResource,
      scopes: ["openid", "profile", "offline_access", "todos:read", "todos:write"],
      storageNamespace: namespace,
      keychainService: "com.yunyoujun.craft-hub.yunle-auth",
      useDataProtectionKeychain: false)
    self.config = resolvedConfig
    let tokenEndpoint =
      resolvedConfig.endpointOverrides.tokenEndpoint
      ?? URL(string: "\(NativeYunleAuthNamespace.normalizeIssuerURL(resolvedConfig.issuerURL))/oauth2/token")
    let validatedTransport = Self.makeBearerValidatingTransport(wrapping: transport, tokenEndpoint: tokenEndpoint)
    let authClient = YunleAuthClient(
      config: resolvedConfig, storage: storage, transport: validatedTransport, loadOnInit: false)
    let modelBox = WeakModelBox()
    let authCoordinator = NativeYunleAuthCoordinator(
      client: authClient,
      config: resolvedConfig,
      configurationMismatch: mismatch,
      onActivityChanged: { active in
        await MainActor.run {
          modelBox.value?.bridgeActive = active
        }
      })
    self.coordinator = authCoordinator
    self.bridge = NativeYunleAuthBridgeAdapter(coordinator: authCoordinator)
    modelBox.value = self
    if mismatch {
      self.errorMessage = L10n.text.copy(
        "CRAFT_HUB_YUNLE_TODO_RESOURCE 与受支持的云乐坊待办资源不匹配，已阻止凭据使用。",
        "CRAFT_HUB_YUNLE_TODO_RESOURCE does not match the supported YunLeFun To-Do resource.")
    }
  }

  func makeBridge() -> any NativeYunleAuthProvider {
    bridge
  }

  func start() {
    guard observerTask == nil else { return }
    let coordinator = self.coordinator
    observerTask = Task {
      let stream = await coordinator.snapshots()
      await coordinator.ensureInitialized()
      guard !Task.isCancelled else { return }
      let initial = await coordinator.currentSnapshot()
      guard !Task.isCancelled else { return }
      let aliveAtStart = await MainActor.run { [weak self] () -> Bool in
        guard let self else { return false }
        self.applySnapshot(initial)
        return true
      }
      guard aliveAtStart else { return }
      for await next in stream {
        if Task.isCancelled { break }
        let stillAlive = await MainActor.run { [weak self] () -> Bool in
          guard let self else { return false }
          self.applySnapshot(next)
          return true
        }
        if !stillAlive { break }
      }
    }
  }

  func stop() {
    observerTask?.cancel()
    observerTask = nil
    callbackTask?.cancel()
    callbackTask = nil
  }

  func signIn(mode: AuthSignInMode = .standard, anchor: ASPresentationAnchor? = nil) async {
    guard !isBusy, !coordinator.configurationMismatch else { return }
    isBusy = true
    suppressNextStateMismatchStreamSnapshot = false
    errorMessage = nil
    defer {
      isBusy = false
      activeAttemptID = nil
    }

    var attemptID: UUID?
    do {
      await coordinator.ensureInitialized()
      guard let presentationAnchor = await resolveAnchor(anchor) else {
        errorMessage = L10n.text.copy("无法打开授权窗口，请先打开主窗口后重试。", "No window available for sign-in presentation.")
        return
      }
      let request = try await coordinator.client.beginSignIn(mode: mode)
      attemptID = request.attemptID
      activeAttemptID = request.attemptID
      let callbackURL = try await browserSession.authenticate(request: request, anchor: presentationAnchor)
      let result = await coordinator.performCompleteCallback(url: callbackURL, attemptID: request.attemptID)
      switch result {
      case .success(let updated):
        applySnapshot(updated)
        errorMessage = updated.errorMessage
      case .failure(let error):
        if case YunleAuthError.cancelled = error {
          errorMessage = nil
        } else {
          errorMessage = error.localizedDescription
        }
      }
    } catch YunleAuthError.cancelled {
      if let attemptID { await coordinator.client.cancelSignIn(attemptID: attemptID) }
      errorMessage = nil
    } catch {
      if let attemptID { await coordinator.client.cancelSignIn(attemptID: attemptID) }
      if (error as NSError).domain == ASWebAuthenticationSessionError.errorDomain,
        (error as NSError).code == ASWebAuthenticationSessionError.canceledLogin.rawValue
      {
        errorMessage = nil
      } else {
        errorMessage = error.localizedDescription
      }
    }
  }

  func signOut() async {
    guard !isBusy else { return }
    isBusy = true
    errorMessage = nil
    defer { isBusy = false }
    do {
      let latest = try await coordinator.performSignOut(
        expectedUID: snapshot.uid, expectedSessionId: snapshot.sessionID)
      applySnapshot(latest)
    } catch {
      errorMessage = L10n.text.copy(
        "未能清除本机钥匙串登录态，当前仍保持已登录状态。",
        "Could not remove the Keychain session on this Mac; the account remains signed in.")
      let actual = await coordinator.currentSnapshot()
      applySnapshot(actual)
    }
  }

  func handleCallbackURL(_ url: URL) -> Bool {
    guard url.scheme?.lowercased() == "craft-hub",
      url.host == nil || url.host?.isEmpty == true,
      url.path == "/oauth/callback"
    else { return false }
    // When interactive ASWebAuthenticationSession owns this attempt, avoid launching a competing completion.
    if activeAttemptID != nil {
      return true
    }
    guard callbackTask == nil else { return true }
    let coordinator = self.coordinator
    callbackTask = Task { @MainActor [weak self] in
      guard let self else { return }
      let priorError = self.errorMessage
      self.suppressStateMismatchCount += 1
      self.sawStateMismatchStreamDuringCallback = false
      defer { self.callbackTask = nil }
      let result = await coordinator.performCompleteCallback(url: url, attemptID: nil)
      self.suppressStateMismatchCount = max(0, self.suppressStateMismatchCount - 1)
      switch result {
      case .success(let updated):
        self.applySnapshot(updated)
        self.errorMessage = updated.errorMessage
      case .failure(let error):
        switch error {
        case YunleAuthError.cancelled, YunleAuthError.stateMismatch:
          if case YunleAuthError.stateMismatch = error, !self.sawStateMismatchStreamDuringCallback {
            self.suppressNextStateMismatchStreamSnapshot = true
          }
          if self.errorMessage == YunleAuthError.stateMismatch.localizedDescription {
            self.errorMessage = priorError
          }
        default:
          self.errorMessage = error.localizedDescription
        }
      }
    }
    return true
  }

  private func applySnapshot(_ next: AuthSnapshot) {
    let previousStatus = snapshot.status
    let previousUID = snapshot.uid
    let previousSessionID = snapshot.sessionID
    let firstInitialization = !hasInitializedSnapshot
    hasInitializedSnapshot = true
    snapshot = next
    let stateMismatchText = YunleAuthError.stateMismatch.localizedDescription
    if let snapError = next.errorMessage, !snapError.isEmpty {
      if snapError == stateMismatchText && suppressStateMismatchCount > 0 {
        sawStateMismatchStreamDuringCallback = true
      } else if snapError == stateMismatchText && suppressNextStateMismatchStreamSnapshot {
        suppressNextStateMismatchStreamSnapshot = false
      } else {
        suppressNextStateMismatchStreamSnapshot = false
        errorMessage = snapError
      }
    }
    if previousStatus != next.status || previousUID != next.uid || previousSessionID != next.sessionID
      || (firstInitialization && next.status == .authenticated)
    {
      onAuthStateChanged?(firstInitialization && next.status == .authenticated, next.uid)
    }
  }

  private func resolveAnchor(_ explicit: ASPresentationAnchor?) async -> ASPresentationAnchor? {
    if let explicit { return explicit }
    NSApp.activate(ignoringOtherApps: true)
    if let existing = usableWindow() { return existing }
    ensurePresentationWindow?()
    for _ in 0..<10 {
      if let created = usableWindow() { return created }
      try? await Task.sleep(for: .milliseconds(40))
    }
    return usableWindow()
  }

  private func usableWindow() -> NSWindow? {
    if let key = NSApp.keyWindow, key.isVisible, key.level != .statusBar { return key }
    if let main = NSApp.mainWindow, main.isVisible, main.level != .statusBar { return main }
    return NSApp.windows.first { $0.isVisible && $0.level != .statusBar && $0.canBecomeKey }
  }
}
