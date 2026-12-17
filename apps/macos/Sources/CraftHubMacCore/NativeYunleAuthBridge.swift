import Foundation

public struct NativeYunleAuthStatus: Codable, Equatable, Sendable {
  public let signedIn: Bool
  public let reauthRequired: Bool
  public let uid: String?
  public let displayName: String?
  public let issuer: String
  public let clientId: String
  public let resource: String
  public let accountLabel: String?

  public init(
    signedIn: Bool, reauthRequired: Bool, uid: String?, displayName: String?, issuer: String, clientId: String,
    resource: String, accountLabel: String?
  ) {
    self.signedIn = signedIn
    self.reauthRequired = reauthRequired
    self.uid = uid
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
  public let uid: String?
  public let displayName: String?
  public let resource: String

  public init(accessToken: String, tokenType: String = "Bearer", uid: String?, displayName: String?, resource: String) {
    self.accessToken = accessToken
    self.tokenType = tokenType
    self.uid = uid
    self.displayName = displayName
    self.resource = resource
  }
}

public enum NativeYunleAuthBridgeError: Error, Sendable {
  case notAuthenticated
  case reauthRequired
  case unavailable
  case unconfigured
}

public protocol NativeYunleAuthProvider: Sendable {
  func status() async -> NativeYunleAuthStatus
  func accessToken(forceRefresh: Bool) async throws -> NativeYunleAuthToken
  func signOut() async throws
}
