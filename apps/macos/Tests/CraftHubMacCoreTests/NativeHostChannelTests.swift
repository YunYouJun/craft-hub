import Foundation
import Testing

@testable import CraftHubMacCore

private func requestFrame(_ method: String = "vault.load", id: String = UUID().uuidString, payload: [String: Any] = [:])
  throws -> Data
{
  try JSONSerialization.data(withJSONObject: ["hostBridge": 1, "id": id, "method": method, "payload": payload])
}

private func handshakeFrame() throws -> Data {
  try JSONSerialization.data(withJSONObject: [
    "version": 1,
    "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(String(repeating: "a", count: 64))",
    "nativeApiToken": String(repeating: "b", count: 64),
  ])
}

@Suite struct NativeHostChannelTests {
  @Test func decodesFragmentedHandshakeAndCoalescedFramesWithoutReplacingTheConnection() throws {
    var decoder = NativeHostOutputDecoder()
    let handshake = try handshakeFrame()
    #expect(try decoder.append(handshake.prefix(11)).isEmpty)
    let messages = try decoder.append(handshake.dropFirst(11) + Data([10]) + requestFrame() + Data([10]))
    #expect(messages.count == 2)
    guard case .connection(let connection) = messages[0], case .request(let request) = messages[1] else {
      Issue.record("Expected one handshake and one vault request")
      return
    }
    #expect(connection.origin.absoluteString == "http://127.0.0.1:49218")
    if case .load = request.operation {} else { Issue.record("Expected load") }
    #expect(throws: NativeHostChannelError.self) { try decoder.append(handshake + Data([10])) }
    #expect(throws: NativeHostChannelError.self) { try decoder.append(requestFrame() + Data([10])) }
  }

  @Test func rejectsInvalidMethodsExtraPayloadFieldsVersionsAndOversizeFrames() throws {
    for frame in [
      try requestFrame("exec"), try requestFrame(payload: ["interactive": true]),
      try requestFrame(id: "invalid"), try requestFrame("vault.clear"),
      Data(#"{"hostBridge":true,"id":"00000000-0000-0000-0000-000000000000","method":"vault.load","payload":{}}"#.utf8),
      Data(#"{"hostBridge":2,"id":"00000000-0000-0000-0000-000000000000","method":"vault.load","payload":{}}"#.utf8),
      Data("private-fixture-invalid".utf8), Data(repeating: 120, count: 16 * 1024 + 1),
    ] {
      #expect(throws: NativeHostChannelError.self) { try NativeHostRequest(frame: frame) }
    }
    var decoder = NativeHostOutputDecoder()
    #expect(throws: NativeHostChannelError.self) { try decoder.append(Data(repeating: 120, count: 16 * 1024 + 1)) }
    var flooding = NativeHostOutputDecoder()
    let frames = try (0..<33).reduce(try handshakeFrame() + Data([10])) { value, _ in
      value + (try requestFrame()) + Data([10])
    }
    #expect(throws: NativeHostChannelError.self) { try flooding.append(frames) }
  }

  @Test func unconfiguredVaultFailsClosedAndRejectsReplayAndClosedGeneration() async throws {
    let server = NativeHostServer(vault: nil)
    let request = try NativeHostRequest(frame: requestFrame("vault.create"))
    let reply = try await server.reply(to: request)
    let value = try #require(JSONSerialization.jsonObject(with: reply) as? [String: Any])
    #expect(value["error"] as? String == "unconfigured")
    #expect(value["ok"] as? Bool == false)
    #expect(value["value"] == nil)
    await #expect(throws: NativeHostChannelError.self) { try await server.reply(to: request) }
    await server.close()
    await #expect(throws: NativeHostChannelError.self) {
      try await server.reply(to: NativeHostRequest(frame: requestFrame()))
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["CRAFT_HUB_TEST_NODE"] != nil))
  func realNodeClientExchangesIdentityOnlyOverPrivatePipesWithAnIsolatedKeychain() async throws {
    let fixture = try FixtureKeychain()
    let profile = fixture.root.appendingPathComponent("profile")
    let vault = try KeychainDeviceVault(
      profile: profile, endpoint: URL(string: "https://api.example.com")!,
      webOrigin: URL(string: "https://cloud.example.com")!, keychain: fixture.keychain)
    let child = Process()
    child.executableURL = URL(fileURLWithPath: try #require(ProcessInfo.processInfo.environment["CRAFT_HUB_TEST_NODE"]))
    let apps = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let module = apps.appendingPathComponent("runtime/src/native-host-channel.ts")
    child.environment = [
      "PATH": "/usr/bin:/bin", "HOME": fixture.root.path,
      "CRAFT_HUB_CHANNEL_FIXTURE_MODULE": module.absoluteString,
      "CRAFT_HUB_CLOUD_FIXTURE_MODULE": apps.appendingPathComponent("runtime/test/fixtures/native-cloud-pipe.ts")
        .absoluteString,
      "CRAFT_HUB_CLOUD_FIXTURE_PROFILE": profile.path,
    ]
    child.arguments = [
      "--input-type=module", "-e",
      """
      import {sign,verify} from 'node:crypto';
      const token='a'.repeat(64);
      process.stdout.write(JSON.stringify({version:1,url:`http://127.0.0.1:43219/__craft_hub_host/bootstrap?token=${token}`,nativeApiToken:token})+'\\n');
      const {NativeHostChannel,NativeDeviceVault}=await import(process.env.CRAFT_HUB_CHANNEL_FIXTURE_MODULE);
      const channel=new NativeHostChannel(process.stdin,process.stdout,5000);
      try {
        const vault=new NativeDeviceVault(channel);
        if(await vault.load()!==undefined)throw Error();
        const identity=await vault.loadOrCreate();
        const data=Buffer.from('native-pipe-fixture');
        if(!verify(null,data,identity.publicKey,sign(null,data,identity.privateKey)))throw Error();
        const registered=await vault.register(identity,'fixture-device');
        if(registered.deviceId!=='fixture-device')throw Error();
        if((await vault.load())?.deviceId!=='fixture-device')throw Error();
        await vault.clear();
        if(await vault.load()!==undefined)throw Error();
        const {existsSync}=await import('node:fs');
        if(existsSync(process.env.CRAFT_HUB_CLOUD_FIXTURE_PROFILE))throw Error();
        const {verifyNativeCloudPipeline}=await import(process.env.CRAFT_HUB_CLOUD_FIXTURE_MODULE);
        await verifyNativeCloudPipeline(vault,process.env.CRAFT_HUB_CLOUD_FIXTURE_PROFILE);
      } catch { process.exitCode=1; }
      finally {channel.close();process.stdin.pause();}
      """,
    ]
    let input = Pipe()
    let output = Pipe()
    child.standardInput = input
    child.standardOutput = output
    child.standardError = FileHandle.nullDevice
    let channel = try NativeRuntimeChannel(input: input.fileHandleForWriting, vault: vault) {
      if child.isRunning { kill(child.processIdentifier, SIGKILL) }
    }
    try child.run()
    let timeout = DispatchWorkItem { if child.isRunning { kill(child.processIdentifier, SIGKILL) } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 15, execute: timeout)
    defer {
      timeout.cancel()
      try? input.fileHandleForWriting.close()
      try? output.fileHandleForReading.close()
      if child.isRunning { kill(child.processIdentifier, SIGKILL) }
      child.waitUntilExit()
    }
    var connections = 0
    while true {
      let bytes = await readFixturePipe(output.fileHandleForReading)
      if bytes.isEmpty { break }
      if try channel.accept(bytes) != nil { connections += 1 }
    }
    try await waitForFixtureProcess(child)
    #expect(child.terminationStatus == 0)
    #expect(connections == 1)
    #expect(try await vault.load() == nil)
    #expect(FileManager.default.fileExists(atPath: profile.appendingPathComponent("runtime/projects.json").path))
    await channel.close()
  }

  @Test func namespacesIsolateProfilesWhileMatchingSymlinks() {
    let profileA = URL(fileURLWithPath: "/tmp/craft-profile-a/sub/../data")
    let profileB = URL(fileURLWithPath: "/tmp/craft-profile-b/data")
    let nsA1 = NativeYunleAuthNamespace.derive(
      directory: profileA,
      issuerURL: "https://auth.yunle.fun/api/auth",
      clientID: "craft-hub-macos",
      resource: "https://todo-api.yunle.fun")
    let nsA2 = NativeYunleAuthNamespace.derive(
      directory: URL(fileURLWithPath: "/tmp/craft-profile-a/data"),
      issuerURL: "  https://auth.yunle.fun/api/auth/  ",
      clientID: "craft-hub-macos",
      resource: "https://todo-api.yunle.fun")
    let nsB = NativeYunleAuthNamespace.derive(
      directory: profileB,
      issuerURL: "https://auth.yunle.fun/api/auth",
      clientID: "craft-hub-macos",
      resource: "https://todo-api.yunle.fun")
    #expect(nsA1 == nsA2)
    #expect(nsA1 != nsB)
  }

  @Test func servesAndValidatesYunleAuthBridgeRequests() async throws {
    actor MockYunleAuthProvider: NativeYunleAuthProvider {
      var signedIn = false
      var reauthRequired = false
      var uid = "uid-1"
      var sessionId = "sid-1"
      var displayName = "Alice"
      var lastForceRefresh = false
      var signOutCount = 0

      func setState(
        signedIn: Bool, reauthRequired: Bool = false, uid: String = "uid-1", sessionId: String = "sid-1",
        displayName: String = "Alice"
      ) {
        self.signedIn = signedIn
        self.reauthRequired = reauthRequired
        self.uid = uid
        self.sessionId = sessionId
        self.displayName = displayName
      }

      func status() async -> NativeYunleAuthStatus {
        NativeYunleAuthStatus(
          signedIn: signedIn,
          reauthRequired: reauthRequired,
          uid: signedIn ? uid : nil,
          sessionId: signedIn ? sessionId : nil,
          displayName: signedIn ? displayName : nil,
          issuer: "https://auth.yunle.fun/api/auth",
          clientId: "craft-hub-macos",
          resource: "https://todo-api.yunle.fun",
          accountLabel: signedIn ? displayName : nil)
      }

      func accessToken(forceRefresh: Bool, expectedUID: String, expectedSessionId: String) async throws
        -> NativeYunleAuthToken
      {
        lastForceRefresh = forceRefresh
        if reauthRequired { throw NativeYunleAuthBridgeError.reauthRequired }
        if !signedIn { throw NativeYunleAuthBridgeError.notAuthenticated }
        if expectedUID != uid { throw NativeYunleAuthBridgeError.accountChanged }
        if expectedSessionId != sessionId { throw NativeYunleAuthBridgeError.accountChanged }
        return NativeYunleAuthToken(
          accessToken: forceRefresh ? "refreshed-token" : "cached-token",
          tokenType: "Bearer",
          uid: uid,
          sessionId: sessionId,
          displayName: displayName,
          resource: "https://todo-api.yunle.fun")
      }

      func markReauthRequired(expectedUID: String, expectedSessionId: String, message: String?) async throws {
        if expectedUID == uid && expectedSessionId == sessionId {
          reauthRequired = true
        }
      }

      func signOut(expectedUID: String, expectedSessionId: String) async throws {
        if expectedUID != uid || expectedSessionId != sessionId {
          throw NativeYunleAuthBridgeError.accountChanged
        }
        signOutCount += 1
        signedIn = false
        reauthRequired = false
      }
    }

    let unconfigured = NativeHostServer(vault: nil, yunleAuth: nil)
    let unconfiguredReply = try await unconfigured.reply(
      to: try NativeHostRequest(frame: requestFrame("yunleAuth.status")))
    let unconfiguredObj = try #require(JSONSerialization.jsonObject(with: unconfiguredReply) as? [String: Any])
    #expect(unconfiguredObj["ok"] as? Bool == false)
    #expect(unconfiguredObj["error"] as? String == "unconfigured")

    for invalid in [
      try requestFrame("yunleAuth.status", payload: ["extra": true]),
      try requestFrame("yunleAuth.signOut"),
      try requestFrame("yunleAuth.signOut", payload: ["expectedUID": "uid-1"]),
      try requestFrame("yunleAuth.signOut", payload: ["expectedUID": "", "expectedSessionId": "sid-1"]),
      try requestFrame(
        "yunleAuth.signOut", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1", "extra": true]),
      try requestFrame("yunleAuth.token"),
      try requestFrame("yunleAuth.token", payload: ["expectedUID": "uid-1"]),
      try requestFrame(
        "yunleAuth.token", payload: ["forceRefresh": 1, "expectedUID": "uid-1", "expectedSessionId": "sid-1"]),
      try requestFrame("yunleAuth.token", payload: ["expectedUID": 123, "expectedSessionId": "sid-1"]),
      try requestFrame(
        "yunleAuth.token", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1", "extra": true]),
      try requestFrame("yunleAuth.markReauthRequired"),
      try requestFrame("yunleAuth.markReauthRequired", payload: ["expectedUID": "uid-1"]),
      try requestFrame(
        "yunleAuth.markReauthRequired", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1", "extra": true]),
    ] {
      #expect(throws: NativeHostChannelError.self) { try NativeHostRequest(frame: invalid) }
    }

    let provider = MockYunleAuthProvider()
    let server = NativeHostServer(vault: nil, yunleAuth: provider)

    let guestTokenReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame("yunleAuth.token", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1"])))
    let guestTokenObj = try #require(JSONSerialization.jsonObject(with: guestTokenReply) as? [String: Any])
    #expect(guestTokenObj["error"] as? String == "notAuthenticated")

    await provider.setState(signedIn: false, reauthRequired: true)
    let reauthReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame("yunleAuth.token", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1"])))
    let reauthObj = try #require(JSONSerialization.jsonObject(with: reauthReply) as? [String: Any])
    #expect(reauthObj["error"] as? String == "reauthRequired")

    await provider.setState(signedIn: true, reauthRequired: false)
    let statusReply = try await server.reply(to: try NativeHostRequest(frame: requestFrame("yunleAuth.status")))
    let statusObj = try #require(JSONSerialization.jsonObject(with: statusReply) as? [String: Any])
    let statusValue = try #require(statusObj["value"] as? [String: Any])
    #expect(statusObj["ok"] as? Bool == true)
    #expect(statusValue["signedIn"] as? Bool == true)
    #expect(statusValue["sessionId"] as? String == "sid-1")
    #expect(statusValue["clientId"] as? String == "craft-hub-macos")

    let switchedTokenReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame(
          "yunleAuth.token", payload: ["forceRefresh": true, "expectedUID": "uid-other", "expectedSessionId": "sid-1"]))
    )
    let switchedObj = try #require(JSONSerialization.jsonObject(with: switchedTokenReply) as? [String: Any])
    #expect(switchedObj["ok"] as? Bool == false)
    #expect(switchedObj["error"] as? String == "accountChanged")

    let tokenReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame(
          "yunleAuth.token", payload: ["forceRefresh": true, "expectedUID": "uid-1", "expectedSessionId": "sid-1"])))
    let tokenObj = try #require(JSONSerialization.jsonObject(with: tokenReply) as? [String: Any])
    let tokenValue = try #require(tokenObj["value"] as? [String: Any])
    #expect(tokenObj["ok"] as? Bool == true)
    #expect(tokenValue["accessToken"] as? String == "refreshed-token")
    #expect(tokenValue["sessionId"] as? String == "sid-1")
    #expect(await provider.lastForceRefresh == true)

    // Oversized multibyte display name returns a bounded unavailable frame and preserves subsequent vault calls.
    await provider.setState(signedIn: true, displayName: String(repeating: "测", count: 300))
    let oversizedReply = try await server.reply(to: try NativeHostRequest(frame: requestFrame("yunleAuth.status")))
    #expect(oversizedReply.count <= 16 * 1024 + 1)
    let oversizedObj = try #require(JSONSerialization.jsonObject(with: oversizedReply) as? [String: Any])
    #expect(oversizedObj["ok"] as? Bool == false)
    #expect(oversizedObj["error"] as? String == "unavailable")
    let vaultAfterOversize = try await server.reply(to: try NativeHostRequest(frame: requestFrame("vault.load")))
    let vaultObj = try #require(JSONSerialization.jsonObject(with: vaultAfterOversize) as? [String: Any])
    #expect(vaultObj["error"] as? String == "unconfigured")

    await provider.setState(signedIn: true, displayName: "Alice")
    _ = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame(
          "yunleAuth.markReauthRequired",
          payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1", "message": "Expired"])))
    #expect(await provider.reauthRequired == true)

    let wrongSignOutReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame("yunleAuth.signOut", payload: ["expectedUID": "uid-other", "expectedSessionId": "sid-1"])))
    let wrongSignOutObj = try #require(JSONSerialization.jsonObject(with: wrongSignOutReply) as? [String: Any])
    #expect(wrongSignOutObj["ok"] as? Bool == false)
    #expect(wrongSignOutObj["error"] as? String == "accountChanged")
    #expect(await provider.signOutCount == 0)

    let signOutReply = try await server.reply(
      to: try NativeHostRequest(
        frame: requestFrame("yunleAuth.signOut", payload: ["expectedUID": "uid-1", "expectedSessionId": "sid-1"])))
    let signOutObj = try #require(JSONSerialization.jsonObject(with: signOutReply) as? [String: Any])
    #expect(signOutObj["ok"] as? Bool == true)
    #expect(await provider.signOutCount == 1)

    // Issuer normalization trims whitespace & trailing slashes while matching SDK OAuthProtocol (preserving case/percent-encoding).
    #expect(
      NativeYunleAuthNamespace.normalizeIssuerURL("  https://Auth.Example.COM/API/%7ETenant///  ")
        == "https://Auth.Example.COM/API/%7ETenant")
    let dir = URL(fileURLWithPath: "/tmp/craft-hub-ns-test")
    let nsTrailing = NativeYunleAuthNamespace.derive(
      directory: dir, issuerURL: "https://Auth.Example.COM/API/%7ETenant/", clientID: "c-1",
      resource: "https://todo-api.yunle.fun")
    let nsCanonical = NativeYunleAuthNamespace.derive(
      directory: dir, issuerURL: "https://Auth.Example.COM/API/%7ETenant", clientID: "c-1",
      resource: "https://todo-api.yunle.fun")
    let nsLowerHost = NativeYunleAuthNamespace.derive(
      directory: dir, issuerURL: "https://auth.example.com/API/%7ETenant", clientID: "c-1",
      resource: "https://todo-api.yunle.fun")
    #expect(nsTrailing == nsCanonical)
    #expect(nsCanonical != nsLowerHost)
  }
}
