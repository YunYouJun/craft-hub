import AppKit
import AuthenticationServices
import CraftHubMacCore
import Foundation
import Observation
import YunleAuth
import YunleAuthBrowser

private actor NativeYunleAuthCoordinator {
  let client: YunleAuthClient
  let config: YunleAuthConfig
  let configurationMismatch: Bool

  private var initTask: Task<AuthSnapshot, Never>?
  private var activeCount = 0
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

  func ensureInitialized() async -> AuthSnapshot {
    if let initTask { return await initTask.value }
    let client = self.client
    let task = Task { await client.initialize() }
    initTask = task
    return await task.value
  }

  func snapshots() async -> AsyncStream<AuthSnapshot> {
    await client.snapshots()
  }

  func currentSnapshot() async -> AuthSnapshot {
    _ = await ensureInitialized()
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

  func performSignOut() async throws -> AuthSnapshot {
    _ = await ensureInitialized()
    await beginActivity()
    defer { Task { await self.endActivity() } }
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
    _ = await coordinator.ensureInitialized()
    await coordinator.client.markReauthRequired(
      errorMessage: message,
      expectedUID: expectedUID,
      expectedSessionID: expectedSessionId)
  }

  func signOut() async throws {
    guard !coordinator.configurationMismatch else {
      throw NativeYunleAuthBridgeError.unconfigured
    }
    _ = try await coordinator.performSignOut()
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

  @ObservationIgnored var ensurePresentationWindow: (() -> Void)?
  @ObservationIgnored var onAuthStateChanged: (() -> Void)?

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

  init(
    environment: [String: String] = ProcessInfo.processInfo.environment,
    storageDirectory: URL = NativeStorage.directory,
    storage: (any AuthSessionStorage)? = nil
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
    let authClient = YunleAuthClient(config: resolvedConfig, storage: storage, loadOnInit: false)
    weak var weakSelf: NativeYunleAuthModel?
    let authCoordinator = NativeYunleAuthCoordinator(
      client: authClient,
      config: resolvedConfig,
      configurationMismatch: mismatch,
      onActivityChanged: { active in
        await MainActor.run {
          weakSelf?.bridgeActive = active
        }
      })
    self.coordinator = authCoordinator
    self.bridge = NativeYunleAuthBridgeAdapter(coordinator: authCoordinator)
    weakSelf = self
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
      let initial = await coordinator.ensureInitialized()
      guard !Task.isCancelled else { return }
      let stream = await coordinator.snapshots()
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
    errorMessage = nil
    defer {
      isBusy = false
      activeAttemptID = nil
    }

    var attemptID: UUID?
    do {
      _ = await coordinator.ensureInitialized()
      guard let presentationAnchor = await resolveAnchor(anchor) else {
        errorMessage = L10n.text.copy("无法打开授权窗口，请先打开主窗口后重试。", "No window available for sign-in presentation.")
        return
      }
      let request = try await coordinator.client.beginSignIn(mode: mode)
      attemptID = request.attemptID
      activeAttemptID = request.attemptID
      let callbackURL = try await browserSession.authenticate(request: request, anchor: presentationAnchor)
      let result = await coordinator.client.completeCallback(url: callbackURL, attemptID: request.attemptID)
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
      let latest = try await coordinator.performSignOut()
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
      defer { self?.callbackTask = nil }
      _ = await coordinator.ensureInitialized()
      let result = await coordinator.client.completeCallback(url: url, attemptID: nil)
      guard let self else { return }
      switch result {
      case .success(let updated):
        self.applySnapshot(updated)
        self.errorMessage = updated.errorMessage
      case .failure(let error):
        switch error {
        case YunleAuthError.cancelled, YunleAuthError.stateMismatch:
          break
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
    if let snapError = next.errorMessage, !snapError.isEmpty {
      errorMessage = snapError
    }
    if previousStatus != next.status || previousUID != next.uid || previousSessionID != next.sessionID
      || (firstInitialization && next.status == .authenticated)
    {
      onAuthStateChanged?()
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
