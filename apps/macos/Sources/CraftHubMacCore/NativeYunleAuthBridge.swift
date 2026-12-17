import CryptoKit
import Foundation

public struct NativeYunleAuthStatus: Codable, Equatable, Sendable {
  public let signedIn: Bool
  public let reauthRequired: Bool
  public let uid: String?
  public let sessionId: String?
  public let displayName: String?
  public let issuer: String
  public let clientId: String
  public let resource: String
  public let accountLabel: String?

  public init(
    signedIn: Bool, reauthRequired: Bool, uid: String?, sessionId: String? = nil, displayName: String?,
    issuer: String, clientId: String, resource: String, accountLabel: String?
  ) {
    self.signedIn = signedIn
    self.reauthRequired = reauthRequired
    self.uid = uid
    self.sessionId = sessionId
    self.displayName = displayName
    self.issuer = issuer
    self.clientId = clientId
    self.resource = resource
    self.accountLabel = accountLabel
  }
}

public struct NativeYunleAuthToken: Codable, Equatable, Sendable {
  public let accessToken: String
  public let tokenType: String
  public let uid: String
  public let sessionId: String?
  public let displayName: String?
  public let resource: String

  public init(
    accessToken: String, tokenType: String = "Bearer", uid: String, sessionId: String? = nil,
    displayName: String?, resource: String
  ) {
    self.accessToken = accessToken
    self.tokenType = tokenType
    self.uid = uid
    self.sessionId = sessionId
    self.displayName = displayName
    self.resource = resource
  }
}

public enum NativeYunleAuthBridgeError: Error, Sendable {
  case notAuthenticated
  case reauthRequired
  case accountChanged
  case unavailable
  case unconfigured
}

public protocol NativeYunleAuthProvider: Sendable {
  func status() async -> NativeYunleAuthStatus
  func accessToken(forceRefresh: Bool, expectedUID: String?, expectedSessionId: String?) async throws
    -> NativeYunleAuthToken
  func markReauthRequired(expectedUID: String?, expectedSessionId: String?, message: String?) async throws
  func signOut(expectedUID: String, expectedSessionId: String) async throws
}

/// Derives a profile- and configuration-isolated Keychain storage namespace for native YunLeFun auth.
public enum NativeYunleAuthNamespace {
  public static let officialTodoResource = "https://todo-api.yunle.fun"

  public static func normalizeIssuerURL(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return trimmed }
    if var components = URLComponents(string: trimmed) {
      components.scheme = components.scheme?.lowercased()
      components.host = components.host?.lowercased()
      components.path = components.path.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
      if let formatted = components.string {
        return formatted
      }
    }
    return trimmed.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
  }

  public static func derive(directory: URL, issuerURL: String, clientID: String, resource: String) -> String {
    let canonicalPath = directory.standardizedFileURL.resolvingSymlinksInPath().path
    let material = [
      canonicalPath,
      normalizeIssuerURL(issuerURL),
      clientID.trimmingCharacters(in: .whitespacesAndNewlines),
      resource.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
    ].joined(separator: "\n")
    let digest = SHA256.hash(data: Data(material.utf8))
    let prefix = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    return "craft-hub-todo-\(prefix)"
  }
}
