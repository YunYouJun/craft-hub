import Foundation

/// No raw frames or underlying decoding errors may be displayed or logged by the host.
public enum NativeHostChannelError: LocalizedError {
  case invalidFrame, closed, busy
  public var errorDescription: String? {
    switch self {
    case .invalidFrame: "The runtime returned an invalid private host message."
    case .closed: "The private host connection closed. Refresh before continuing."
    case .busy: "The private host connection has too many pending requests."
    }
  }
}

/// Versioned and strictly bounded child-to-parent messages. This contract is never a web bridge method.
public struct NativeHostRequest: Sendable {
  public enum Operation: Sendable {
    case load, create
    case register(CloudDeviceIdentity, String)
    case clear(CloudDeviceIdentity)
    case yunleAuthStatus
    case yunleAuthToken(forceRefresh: Bool, expectedUID: String, expectedSessionId: String)
    case yunleAuthMarkReauthRequired(expectedUID: String, expectedSessionId: String, message: String?)
    case yunleAuthSignOut(expectedUID: String, expectedSessionId: String)
  }
  public let id: String
  public let operation: Operation

  public init(frame: Data) throws {
    do {
      guard frame.count <= 16 * 1024,
        let object = try JSONSerialization.jsonObject(with: frame) as? [String: Any],
        Set(object.keys) == ["hostBridge", "id", "method", "payload"],
        let version = object["hostBridge"] as? NSNumber,
        CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
        let id = object["id"] as? String, id.count == 36, UUID(uuidString: id) != nil,
        let method = object["method"] as? String, let payload = object["payload"] as? [String: Any]
      else { throw NativeHostChannelError.invalidFrame }
      self.id = id
      switch method {
      case "vault.load", "vault.create":
        guard payload.isEmpty else { throw NativeHostChannelError.invalidFrame }
        operation = method == "vault.load" ? .load : .create
      case "vault.register":
        guard Set(payload.keys) == ["expected", "deviceId"], let deviceId = payload["deviceId"] as? String else {
          throw NativeHostChannelError.invalidFrame
        }
        let identity = try Self.identity(payload["expected"])
        _ = try identity.registered(as: deviceId)
        operation = .register(identity, deviceId)
      case "vault.clear":
        guard Set(payload.keys) == ["expected"] else { throw NativeHostChannelError.invalidFrame }
        operation = .clear(try Self.identity(payload["expected"]))
      case "yunleAuth.status":
        guard payload.isEmpty else { throw NativeHostChannelError.invalidFrame }
        operation = .yunleAuthStatus
      case "yunleAuth.token":
        guard Set(payload.keys).isSubset(of: ["forceRefresh", "expectedUID", "expectedSessionId"]) else {
          throw NativeHostChannelError.invalidFrame
        }
        var forceRefresh = false
        if let rawFlag = payload["forceRefresh"] {
          guard let flag = rawFlag as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else {
            throw NativeHostChannelError.invalidFrame
          }
          forceRefresh = flag.boolValue
        }
        let expectedUID = try Self.requiredText(payload["expectedUID"], maxLength: 128)
        let expectedSessionId = try Self.requiredText(payload["expectedSessionId"], maxLength: 128)
        operation = .yunleAuthToken(
          forceRefresh: forceRefresh, expectedUID: expectedUID, expectedSessionId: expectedSessionId)
      case "yunleAuth.markReauthRequired":
        guard Set(payload.keys).isSubset(of: ["expectedUID", "expectedSessionId", "message"]) else {
          throw NativeHostChannelError.invalidFrame
        }
        let expectedUID = try Self.requiredText(payload["expectedUID"], maxLength: 128)
        let expectedSessionId = try Self.requiredText(payload["expectedSessionId"], maxLength: 128)
        let message = try Self.optionalText(payload["message"], maxLength: 256)
        operation = .yunleAuthMarkReauthRequired(
          expectedUID: expectedUID, expectedSessionId: expectedSessionId, message: message)
      case "yunleAuth.signOut":
        guard Set(payload.keys) == ["expectedUID", "expectedSessionId"] else {
          throw NativeHostChannelError.invalidFrame
        }
        let expectedUID = try Self.requiredText(payload["expectedUID"], maxLength: 128)
        let expectedSessionId = try Self.requiredText(payload["expectedSessionId"], maxLength: 128)
        operation = .yunleAuthSignOut(expectedUID: expectedUID, expectedSessionId: expectedSessionId)
      default: throw NativeHostChannelError.invalidFrame
      }
    } catch { throw NativeHostChannelError.invalidFrame }
  }

  private static func requiredText(_ value: Any?, maxLength: Int) throws -> String {
    guard let text = value as? String, !text.isEmpty, text.count <= maxLength else {
      throw NativeHostChannelError.invalidFrame
    }
    return text
  }

  private static func optionalText(_ value: Any?, maxLength: Int) throws -> String? {
    guard let value, !(value is NSNull) else { return nil }
    guard let text = value as? String, !text.isEmpty, text.count <= maxLength else {
      throw NativeHostChannelError.invalidFrame
    }
    return text
  }

  private static func identity(_ value: Any?) throws -> CloudDeviceIdentity {
    guard let object = value as? [String: Any],
      Set(object.keys)
        == (object["deviceId"] == nil ? ["privateKey", "publicKey"] : ["privateKey", "publicKey", "deviceId"])
    else { throw NativeHostChannelError.invalidFrame }
    let identity = try JSONDecoder().decode(
      CloudDeviceIdentity.self, from: JSONSerialization.data(withJSONObject: object))
    try identity.validate()
    return identity
  }
}

/// Serial pipe decoder. The first line remains the existing v1 handshake; subsequent lines cannot replace it.
public struct NativeHostOutputDecoder: Sendable {
  public enum Message: Sendable {
    case connection(RuntimeConnection)
    case request(NativeHostRequest)
  }
  private var buffer = Data()
  private var receivedHandshake = false
  private var failed = false
  public init() {}

  public mutating func append(_ chunk: Data) throws -> [Message] {
    guard !failed else { throw NativeHostChannelError.closed }
    do {
      var messages: [Message] = []
      var offset = chunk.startIndex
      while offset < chunk.endIndex {
        let newline = chunk[offset...].firstIndex(of: 10)
        let end = newline ?? chunk.endIndex
        guard buffer.count + chunk.distance(from: offset, to: end) <= 16 * 1024 else {
          throw NativeHostChannelError.invalidFrame
        }
        buffer.append(contentsOf: chunk[offset..<end])
        guard let newline else { break }
        guard messages.count < 32 else { throw NativeHostChannelError.busy }
        if receivedHandshake {
          messages.append(.request(try NativeHostRequest(frame: buffer)))
        } else {
          messages.append(.connection(try RuntimeConnection(handshake: buffer)))
          receivedHandshake = true
        }
        buffer.removeAll(keepingCapacity: true)
        offset = chunk.index(after: newline)
      }
      return messages
    } catch {
      failed = true
      buffer.removeAll()
      throw NativeHostChannelError.invalidFrame
    }
  }
}

/// Handles one sidecar generation. Closing it discards pending replies; failed mutations must be re-read.
public actor NativeHostServer {
  private static let maxFrameBytesWithNewline = 16 * 1024 + 1

  private let vault: KeychainDeviceVault?
  private let yunleAuth: (any NativeYunleAuthProvider)?
  private var closed = false
  private var pending = Set<String>()
  private var recent: [String] = []
  private var closeWaiters: [CheckedContinuation<Void, Never>] = []

  public init(vault: KeychainDeviceVault?, yunleAuth: (any NativeYunleAuthProvider)? = nil) {
    self.vault = vault
    self.yunleAuth = yunleAuth
  }

  public func close() async {
    closed = true
    if !pending.isEmpty { await withCheckedContinuation { closeWaiters.append($0) } }
  }

  public func reply(to request: NativeHostRequest) async throws -> Data {
    guard !closed else { throw NativeHostChannelError.closed }
    let key = request.id.lowercased()
    guard !pending.contains(key), !recent.contains(key) else { throw NativeHostChannelError.invalidFrame }
    guard pending.count < 8 else { throw NativeHostChannelError.busy }
    pending.insert(key)
    defer {
      pending.remove(key)
      recent.append(key)
      if recent.count > 256 { recent.removeFirst() }
      if closed && pending.isEmpty {
        for waiter in closeWaiters { waiter.resume() }
        closeWaiters.removeAll()
      }
    }
    var response: [String: Any] = ["hostBridge": 1, "id": request.id]
    var isAuthOperation = false
    switch request.operation {
    case .load, .create, .register, .clear:
      if let vault {
        do {
          let identity: CloudDeviceIdentity?
          switch request.operation {
          case .load: identity = try await vault.load()
          case .create: identity = try await vault.loadOrCreate()
          case .register(let expected, let deviceId):
            identity = try await vault.register(expected: expected, deviceId: deviceId)
          case .clear(let expected):
            try await vault.clear(expected: expected)
            identity = nil
          case .yunleAuthStatus, .yunleAuthToken, .yunleAuthMarkReauthRequired, .yunleAuthSignOut:
            identity = nil
          }
          response["ok"] = true
          response["value"] =
            try identity.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
        } catch {
          response["ok"] = false
          switch error {
          case DeviceVaultError.invalidIdentity: response["error"] = "invalidIdentity"
          case DeviceVaultError.identityChanged: response["error"] = "identityChanged"
          default: response["error"] = "unavailable"
          }
        }
      } else {
        response["ok"] = false
        response["error"] = "unconfigured"
      }
    case .yunleAuthStatus, .yunleAuthToken, .yunleAuthMarkReauthRequired, .yunleAuthSignOut:
      isAuthOperation = true
      if let yunleAuth {
        do {
          switch request.operation {
          case .yunleAuthStatus:
            let status = await yunleAuth.status()
            guard Self.withinStatusLimits(status) else {
              throw NativeYunleAuthBridgeError.unavailable
            }
            response["ok"] = true
            response["value"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(status))
          case .yunleAuthToken(let forceRefresh, let expectedUID, let expectedSessionId):
            let token = try await yunleAuth.accessToken(
              forceRefresh: forceRefresh, expectedUID: expectedUID, expectedSessionId: expectedSessionId)
            guard Self.withinTokenLimits(token) else {
              throw NativeYunleAuthBridgeError.unavailable
            }
            response["ok"] = true
            response["value"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(token))
          case .yunleAuthMarkReauthRequired(let expectedUID, let expectedSessionId, let message):
            try await yunleAuth.markReauthRequired(
              expectedUID: expectedUID, expectedSessionId: expectedSessionId, message: message)
            response["ok"] = true
            response["value"] = NSNull()
          case .yunleAuthSignOut(let expectedUID, let expectedSessionId):
            try await yunleAuth.signOut(expectedUID: expectedUID, expectedSessionId: expectedSessionId)
            response["ok"] = true
            response["value"] = NSNull()
          case .load, .create, .register, .clear:
            break
          }
        } catch {
          response["ok"] = false
          switch error {
          case NativeYunleAuthBridgeError.notAuthenticated: response["error"] = "notAuthenticated"
          case NativeYunleAuthBridgeError.reauthRequired: response["error"] = "reauthRequired"
          case NativeYunleAuthBridgeError.accountChanged: response["error"] = "accountChanged"
          case NativeYunleAuthBridgeError.unconfigured: response["error"] = "unconfigured"
          default: response["error"] = "unavailable"
          }
        }
      } else {
        response["ok"] = false
        response["error"] = "unconfigured"
      }
    }
    guard !closed else { throw NativeHostChannelError.closed }
    let encoded = try JSONSerialization.data(withJSONObject: response, options: [.sortedKeys]) + Data([10])
    if isAuthOperation && encoded.count > Self.maxFrameBytesWithNewline {
      let fallback: [String: Any] = [
        "hostBridge": 1, "id": request.id, "ok": false, "error": "unavailable",
      ]
      return try JSONSerialization.data(withJSONObject: fallback, options: [.sortedKeys]) + Data([10])
    }
    return encoded
  }

  private static func withinStatusLimits(_ status: NativeYunleAuthStatus) -> Bool {
    guard !status.issuer.isEmpty, status.issuer.count <= 512,
      !status.clientId.isEmpty, status.clientId.count <= 128,
      !status.resource.isEmpty, status.resource.count <= 512
    else { return false }
    if status.signedIn {
      guard let uid = status.uid, !uid.isEmpty, let sessionId = status.sessionId, !sessionId.isEmpty else {
        return false
      }
    }
    if let uid = status.uid, uid.count > 128 { return false }
    if let sessionId = status.sessionId, sessionId.count > 128 { return false }
    if let displayName = status.displayName, displayName.count > 256 { return false }
    if let accountLabel = status.accountLabel, accountLabel.count > 256 { return false }
    return true
  }

  private static func withinTokenLimits(_ token: NativeYunleAuthToken) -> Bool {
    guard !token.accessToken.isEmpty, token.accessToken.count <= 8192,
      !token.tokenType.isEmpty, token.tokenType.count <= 64,
      !token.uid.isEmpty, token.uid.count <= 128,
      let sessionId = token.sessionId, !sessionId.isEmpty, sessionId.count <= 128,
      !token.resource.isEmpty, token.resource.count <= 512
    else { return false }
    if let displayName = token.displayName, displayName.count > 256 { return false }
    return true
  }
}
