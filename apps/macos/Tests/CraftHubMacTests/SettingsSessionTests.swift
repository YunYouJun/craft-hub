import CraftHubMacCore
import Foundation
import Testing

@testable import CraftHubMac

private final class SettingsFixture {
  var requests: [URLRequest] = []
  var root = ""
  @MainActor func makeSession() throws -> SettingsSession {
    let token = String(repeating: "a", count: 64)
    let connection = try RuntimeConnection(
      handshake: JSONSerialization.data(withJSONObject: [
        "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(token)",
        "nativeApiToken": token,
      ]))
    return SettingsSession(
      RuntimeAPIClient(connection: connection) { request in
        self.requests.append(request)
        let response: String
        switch request.url?.path {
        case "/api/settings":
          if request.httpMethod == "PATCH" { self.root = "/repos" }
          response = """
            {"revision":"r1","settings":{"workbench.repositoriesRoot":"\(self.root)","workbench.editor":{"default":"vscode"},
            "workbench.codex":{},"workbench.shortcuts":{},"workbench.sidebar":{"entries":[]}}}
            """
        case "/api/projects": response = #"{"projects":[]}"#
        case "/api/agent-connection":
          response = #"{"available":true,"enabled":false,"projectIds":[],"integrationRead":false}"#
        default: throw RuntimeAPIError.invalidEndpoint
        }
        return (
          Data(response.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        )
      })
  }
}

@MainActor @Test func settingsLoadOnDemandAndPreserveDraftWithoutDiscoveringCommands() async throws {
  let fixture = SettingsFixture()
  let session = try fixture.makeSession()
  for pane in [SettingsPane.general, .system, .advanced, .account, .cloud] { await session.load(pane) }
  #expect(fixture.requests.isEmpty)
  await session.load(.projects)
  session.editor?.value.repositoriesRoot = "/repos"
  await session.load(.shortcuts)
  await session.load(.projects)
  #expect(session.dirty)
  #expect(fixture.requests.map { $0.url!.path } == ["/api/settings", "/api/projects"])
  await session.save()
  #expect(!session.dirty)
  let patch = try #require(fixture.requests.last)
  #expect(patch.httpMethod == "PATCH")
  let body = try #require(try JSONSerialization.jsonObject(with: patch.httpBody!) as? [String: Any])
  #expect(body["settings"] as? [String: String] == ["workbench.repositoriesRoot": "/repos"])
  #expect(body["revision"] as? String == "r1")
  await session.save()
  #expect(fixture.requests.count == 4)
  let closingEditor = try #require(session.editor)
  session.close()
  #expect(session.editor == nil)
  #expect(closingEditor.value.repositoriesRoot == "/repos")
  await session.load(.projects)
  #expect(session.editor !== closingEditor)
  closingEditor.value.repositoriesRoot = "/stale"
  #expect(session.draft?.repositoriesRoot == "/repos")
}

@MainActor @Test func settingsKeepUnsavedChangesWhenAnotherWindowWrites() async throws {
  let fixture = SettingsFixture()
  let session = try fixture.makeSession()
  await session.load(.projects)
  session.editor?.value.editor.default = "cursor"
  fixture.root = "/changed"
  await session.save()
  #expect(session.error != nil && session.dirty)
  #expect(fixture.requests.allSatisfy { $0.httpMethod == "GET" })
  session.close()
  #expect(session.draft?.editor.default == "cursor")
  await session.load(.projects, reload: true)
  #expect(session.draft?.repositoriesRoot == "/changed")
  #expect(!session.dirty)
}

@MainActor @Test func agentSettingsRequireExplicitScopeAndNeverPostOnNavigation() async throws {
  let fixture = SettingsFixture()
  let session = try fixture.makeSession()
  await session.load(.agents)
  await session.authorize(true)
  #expect(fixture.requests.map { $0.httpMethod } == ["GET", "GET"])
  session.integrationRead = true
  await session.load(.general)
  await session.load(.agents)
  #expect(fixture.requests.count == 2)
  await session.authorize(true)
  let post = try #require(fixture.requests.last)
  #expect(post.httpMethod == "POST" && post.url?.path == "/api/agent-connection")
  let body = try #require(try JSONSerialization.jsonObject(with: post.httpBody!) as? [String: Any])
  #expect(body["integrationRead"] as? Bool == true)
  #expect(body["projectIds"] as? [String] == [])
  #expect(body["enabled"] as? Bool == true)
}

@Test func shortcutRecorderProtectsMenusAndEquivalentBindings() {
  let shortcuts = ["capability:demo:test": "Mod+Shift+T"]
  #expect(NativeShortcut.conflicts("Shift+Mod+T", id: "other", shortcuts: shortcuts))
  #expect(NativeShortcut.conflicts("Mod+K", id: "other", shortcuts: shortcuts))
  #expect(NativeShortcut.conflicts("Mod+,", id: "other", shortcuts: shortcuts))
  #expect(!NativeShortcut.conflicts("Mod+K", id: NativeShortcut.paletteID, shortcuts: shortcuts))
}

@Test func settingsNavigationPreservesHistoryAndBranchesFromTheCurrentPane() {
  var navigation = SettingsNavigation()
  navigation.select(.general)
  #expect(navigation.previous.isEmpty)
  navigation.select(.projects)
  navigation.select(.shortcuts)
  navigation.back()
  #expect(navigation.current == .projects)
  navigation.forward()
  #expect(navigation.current == .shortcuts)
  navigation.back()
  navigation.select(.agents)
  #expect(navigation.next.isEmpty)
  navigation.back()
  #expect(navigation.current == .projects)
}

@MainActor @Test func settingsSearchFindsPreferencesInsidePanesWithoutLoadingTheRuntime() {
  #expect(SettingsPane.general.matches("外观"))
  #expect(SettingsPane.projects.matches(" Codex  model "))
  #expect(SettingsPane.agents.matches("mcp"))
  #expect(SettingsPane.advanced.matches("导出"))
  #expect(!SettingsPane.shortcuts.matches("Cloud"))
  #expect(SettingsPane.account.matches("云乐坊 登录"))
  #expect(!SettingsPane.account.matches("同步"))
  #expect(SettingsPane.cloud.matches("设备 同步"))
  #expect(SettingsPane.cloud.matches("remote approval"))
  #expect(!SettingsPane.cloud.matches("登录"))
}
