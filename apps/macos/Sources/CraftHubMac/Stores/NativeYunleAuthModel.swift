import AppKit
import AuthenticationServices
import CraftHubMacCore
import Foundation
import Observation
import YunleAuth
import YunleAuthBrowser

private struct NativeYunleAuthBridgeAdapter: NativeYunleAuthProvider {
  let client: YunleAuthClient
  let config: YunleAuthConfig

  func status() async -> NativeYunleAuthStatus {
    let snap = await client.currentSnapshot()
    let label = snap.displayName ?? snap.uid
    return NativeYunleAuthStatus(
      signedIn: snap.status == .authenticated,
      reauthRequired: snap.status == .reauthRequired,
      uid: snap.uid,
      displayName: snap.displayName,
      issuer: config.issuerURL,
      clientId: config.clientID,
      resource: config.resource,
      accountLabel: label)
  }

  func accessToken(forceRefresh: Bool) async throws -> NativeYunleAuthToken {
    let snap = await client.currentSnapshot()
    if snap.status == .guest { throw NativeYunleAuthBridgeError.notAuthenticated }
    if snap.status == .reauthRequired { throw NativeYunleAuthBridgeError.reauthRequired }
    do {
      let token = try await client.getAccessToken(forceRefresh: forceRefresh)
      let current = await client.currentSnapshot()
      return NativeYunleAuthToken(
        accessToken: token,
        tokenType: "Bearer",
        uid: current.uid ?? snap.uid,
        displayName: current.displayName ?? snap.displayName,
        resource: config.resource)
    } catch YunleAuthError.reauthRequired {
      throw NativeYunleAuthBridgeError.reauthRequired
    } catch {
      throw NativeYunleAuthBridgeError.unavailable
    }
  }

  func signOut() async throws {
    _ = await client.signOut(revokeRemote: false)
  }
}

/// Manages the native YunLeFun OAuth 2.1 + PKCE session via `YunleAuth` in the macOS Keychain.
@MainActor
@Observable
final class NativeYunleAuthModel {
  let config: YunleAuthConfig
  private let client: YunleAuthClient
  @ObservationIgnored private let bridge: any NativeYunleAuthProvider
  @ObservationIgnored private let browserSession = YunleWebAuthSession()
  @ObservationIgnored private var observerTask: Task<Void, Never>?
  @ObservationIgnored private var activeAttemptID: UUID?

  @ObservationIgnored var ensurePresentationWindow: (() -> Void)?
  @ObservationIgnored var onAuthStateChanged: (() -> Void)?

  private(set) var snapshot = AuthSnapshot(status: .guest)
  private(set) var isBusy = false
  private(set) var errorMessage: String?

  init(environment: [String: String] = ProcessInfo.processInfo.environment) {
    let issuerURL = environment["CRAFT_HUB_YUNLE_AUTH_ISSUER"]?.trimmingCharacters(in: .whitespacesAndNewlines)
    let clientID = environment["CRAFT_HUB_YUNLE_CLIENT_ID"]?.trimmingCharacters(in: .whitespacesAndNewlines)
    let resource = environment["CRAFT_HUB_YUNLE_TODO_RESOURCE"]?.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedConfig = YunleAuthConfig(
      issuerURL: (issuerURL?.isEmpty == false ? issuerURL! : YunleAuthConfig.defaultIssuerURL),
      clientID: (clientID?.isEmpty == false ? clientID! : "craft-hub-macos"),
      redirect: .customScheme(scheme: "craft-hub", path: "/oauth/callback"),
      resource: (resource?.isEmpty == false ? resource! : "https://todo-api.yunle.fun"),
      scopes: ["openid", "profile", "offline_access", "todos:read", "todos:write"],
      storageNamespace: "craft-hub-todo",
      keychainService: "com.yunyoujun.craft-hub.yunle-auth",
      useDataProtectionKeychain: false)
    self.config = resolvedConfig
    let authClient = YunleAuthClient(config: resolvedConfig, loadOnInit: false)
    self.client = authClient
    self.bridge = NativeYunleAuthBridgeAdapter(client: authClient, config: resolvedConfig)
  }

  func makeBridge() -> any NativeYunleAuthProvider {
    bridge
  }

  func start() {
    guard observerTask == nil else { return }
    observerTask = Task { [weak self] in
      guard let self else { return }
      let stream = await self.client.snapshots()
      let initial = await self.client.initialize()
      self.applySnapshot(initial)
      for await next in stream {
        if Task.isCancelled { break }
        self.applySnapshot(next)
      }
    }
  }

  func stop() {
    observerTask?.cancel()
    observerTask = nil
  }

  func signIn(mode: AuthSignInMode = .standard, anchor: ASPresentationAnchor? = nil) async {
    guard !isBusy else { return }
    isBusy = true
    errorMessage = nil
    defer {
      isBusy = false
      activeAttemptID = nil
    }

    var attemptID: UUID?
    do {
      guard let presentationAnchor = await resolveAnchor(anchor) else {
        errorMessage = L10n.text.copy("无法打开授权窗口，请先打开主窗口后重试。", "No window available for sign-in presentation.")
        return
      }
      let request = try await client.beginSignIn(mode: mode)
      attemptID = request.attemptID
      activeAttemptID = request.attemptID
      let callbackURL = try await browserSession.authenticate(request: request, anchor: presentationAnchor)
      let result = await client.completeCallback(url: callbackURL, attemptID: request.attemptID)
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
      if let attemptID { await client.cancelSignIn(attemptID: attemptID) }
      errorMessage = nil
    } catch {
      if let attemptID { await client.cancelSignIn(attemptID: attemptID) }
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
    _ = await client.signOut(revokeRemote: false)
    let latest = await client.currentSnapshot()
    applySnapshot(latest)
  }

  func handleCallbackURL(_ url: URL) -> Bool {
    guard url.scheme?.lowercased() == "craft-hub", url.path == "/oauth/callback" else { return false }
    let attemptID = activeAttemptID
    Task { @MainActor [weak self] in
      guard let self else { return }
      let result = await self.client.completeCallback(url: url, attemptID: attemptID)
      switch result {
      case .success(let updated):
        self.applySnapshot(updated)
        self.errorMessage = updated.errorMessage
      case .failure(let error):
        if case YunleAuthError.cancelled = error {
          self.errorMessage = nil
        } else {
          self.errorMessage = error.localizedDescription
        }
      }
    }
    return true
  }

  private func applySnapshot(_ next: AuthSnapshot) {
    let previousStatus = snapshot.status
    let previousUID = snapshot.uid
    snapshot = next
    if let snapError = next.errorMessage, !snapError.isEmpty {
      errorMessage = snapError
    }
    if previousStatus != next.status || previousUID != next.uid {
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
