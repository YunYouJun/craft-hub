import CryptoKit
import Foundation
import Security

/// A profile- and cloud-scoped Ed25519 identity. No key material is written into the profile directory.
/// Security calls run on this actor, not the UI actor. Automatic reads never trigger authentication UI.
public actor KeychainDeviceVault {
  private let service: String
  private let keychain: SecKeychain?
  private static let account = "device-v1"

  /// A specific keychain is used only by isolated tests; production uses the user's system keychain.
  public init(profile: URL, endpoint: URL, webOrigin: URL, keychain: SecKeychain? = nil) throws {
    let canonical = try ProfileLockLocation.canonical(profile)
    let origins = try [endpoint, webOrigin].map(Self.origin)
    let scope = String(decoding: try JSONEncoder().encode([canonical.path] + origins), as: UTF8.self)
    service = "dev.craft-hub.macos-prototype.personal-cloud." + ProfileLockLocation.digest(scope)
    self.keychain = keychain
  }

  public func load(interactive: Bool = false) throws -> CloudDeviceIdentity? {
    var query = selector(interactive: interactive)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = try FileKeychainAccess.copyMatching(query, interactive: interactive, result: &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else { throw DeviceVaultError.unavailable }
    guard data.count <= 4096, let identity = try? JSONDecoder().decode(CloudDeviceIdentity.self, from: data) else {
      throw DeviceVaultError.invalidIdentity
    }
    try identity.validate()
    return identity
  }

  /// Called only after an explicit connection action. Missing storage never causes a plaintext fallback.
  public func loadOrCreate() throws -> CloudDeviceIdentity {
    if let identity = try load(interactive: true) { return identity }
    let identity = try CloudDeviceIdentity.create()
    var query = selector(interactive: true)
    query.removeValue(forKey: kSecMatchSearchList as String)
    if let keychain { query[kSecUseKeychain as String] = keychain }
    query[kSecValueData as String] = try JSONEncoder().encode(identity)
    query[kSecAttrLabel as String] = "Craft Hub native personal-cloud device"
    let status = try FileKeychainAccess.perform(interactive: true) { SecItemAdd(query as CFDictionary, nil) }
    if status == errSecDuplicateItem, let current = try load(interactive: true) { return current }
    guard status == errSecSuccess else { throw DeviceVaultError.unavailable }
    return identity
  }

  /// Registration cannot replace a key that another connection changed.
  public func register(expected: CloudDeviceIdentity, deviceId: String) throws -> CloudDeviceIdentity {
    try expected.validate()
    guard let current = try load(interactive: true), current == expected else { throw DeviceVaultError.identityChanged }
    let registered = try current.registered(as: deviceId)
    let status = try FileKeychainAccess.perform(interactive: true) {
      SecItemUpdate(
        selector(interactive: true) as CFDictionary,
        [kSecValueData as String: try JSONEncoder().encode(registered)] as CFDictionary)
    }
    guard status == errSecSuccess else { throw DeviceVaultError.unavailable }
    return registered
  }

  /// Delete only the identity the user disconnected, never an unrelated item.
  public func clear(expected: CloudDeviceIdentity) throws {
    try expected.validate()
    guard let current = try load(interactive: true) else { return }
    guard current == expected else { throw DeviceVaultError.identityChanged }
    let status = try FileKeychainAccess.perform(interactive: true) {
      SecItemDelete(selector(interactive: true) as CFDictionary)
    }
    guard status == errSecSuccess || status == errSecItemNotFound else { throw DeviceVaultError.unavailable }
  }

  private func selector(interactive: Bool) -> [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: Self.account,
      kSecUseAuthenticationUI as String: interactive ? kSecUseAuthenticationUIAllow : kSecUseAuthenticationUIFail,
    ]
    if let keychain { query[kSecMatchSearchList as String] = [keychain] }
    // File-based macOS Keychain supports local/ad-hoc builds. Do not request synchronizable/data-protection items
    // or fabricate access-group entitlements; Developer ID access behavior is a separate release acceptance gate.
    return query
  }

  static func origin(_ url: URL) throws -> String {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let host = components.host, !host.isEmpty,
      let scheme = components.scheme?.lowercased(),
      scheme == "https"
        || (scheme == "http" && ["127.0.0.1", "localhost", "[::1]", "::1"].contains(host.lowercased())),
      components.user == nil, components.password == nil, components.query == nil, components.fragment == nil,
      components.port.map({ (1...65535).contains($0) }) ?? true,
      ["", "/"].contains(components.percentEncodedPath)
    else { throw DeviceVaultError.invalidScope }
    var canonical = components
    canonical.scheme = scheme
    canonical.host = host.lowercased()
    canonical.path = ""
    if (canonical.scheme == "https" && canonical.port == 443) || (canonical.scheme == "http" && canonical.port == 80) {
      canonical.port = nil
    }
    guard let value = canonical.string else { throw DeviceVaultError.invalidScope }
    return value
  }
}
