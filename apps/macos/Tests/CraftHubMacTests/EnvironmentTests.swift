import AppKit
import CraftHubMacCore
import SwiftUI
import Testing

@testable import CraftHubMac

private actor EnvironmentFixture {
  private(set) var requests = 0
  func respond(_ request: URLRequest) throws -> (Data, URLResponse) {
    let url = try #require(request.url)
    #expect(request.httpMethod == "GET" && url.query == nil)
    let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil))
    if url.path == "/api/integrations" {
      let catalog = """
        {"diagnostics":[],"integrations":[{"id":"provider","actions":[],"translations":{"zh-CN":{"Config":"环境配置"}},"views":[
        {"id":"config","title":"Config","scope":"global","placement":"primary-sidebar","blocks":[{"id":"x","actionId":"read","type":"configuration-manager"}]},
        {"id":"other","title":"Other","scope":"global","placement":"primary-sidebar","blocks":[]}
        ]}]}
        """
      return (Data(catalog.utf8), response)
    }
    #expect(url.path == "/api/environment")
    requests += 1
    if requests == 3 { throw URLError(.timedOut) }
    let snapshot = """
      {"schemaVersion":1,"checkedAt":"2026-12-22T08:36:11.000Z",
      "runtime":{"version":"26.13.1","arch":"arm64","executablePath":"/runtime/node"},
      "searchDirectories":["/usr/bin","/opt/homebrew/bin"],"tools":[
      {"id":"git","name":"Git","version":"2.56.0","status":"available","executablePath":"/usr/bin/git","source":"path"},
      {"id":"node","name":"Node.js","version":"26.13.1","status":"available","executablePath":"/runtime/node"},
      {"id":"pnpm","name":"pnpm","status":"missing","reason":"not-found"},
      {"id":"fnm","name":"fnm","status":"unsupported","reason":"platform-unsupported"},
      {"id":"homebrew","name":"Homebrew","version":"4.6.0","status":"available"},
      {"id":"workstation","name":"Workstation","status":"missing","reason":"not-found"},
      {"id":"npm","name":"npm","status":"error","reason":"timeout"}]}
      """
    return (Data(snapshot.utf8), response)
  }

  nonisolated func model() throws -> RuntimeAPIClient {
    let secret = String(repeating: "b", count: 64)
    let connection = try RuntimeConnection(
      handshake: JSONSerialization.data(withJSONObject: [
        "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(secret)",
        "nativeApiToken": secret,
      ]))
    return RuntimeAPIClient(connection: connection) { try await self.respond($0) }
  }
}

@MainActor @Test func environmentCachesChecksAndKeepsLastResultOnFailure() async throws {
  let fixture = EnvironmentFixture()
  let environment = EnvironmentModel(client: try fixture.model())
  await environment.loadConfigurations(locale: "zh-CN")
  #expect(environment.configurations.map(\.id) == ["/integrations/provider/config"])
  #expect(environment.configurations.first?.title == "环境配置")
  await environment.check()
  await environment.check()
  #expect(await fixture.requests == 1)
  #expect(environment.snapshot?.tools.count == 7)
  environment.invalidate([.runs])
  await environment.check()
  #expect(await fixture.requests == 2)
  await environment.check(force: true)
  #expect(environment.error != nil && environment.snapshot != nil && !environment.checking)
}

@MainActor @Test func environmentFitsNativeDetailPane() async throws {
  let environment = EnvironmentModel(client: try EnvironmentFixture().model())
  await environment.check()
  let model = WorkbenchModel()
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 920, height: 680), styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  for (width, chinese, dark) in [(920, true, false), (620, false, true), (490, true, true), (500, false, false)] {
    let text = L10n(chinese: chinese)
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    window.setContentSize(NSSize(width: width, height: 680))
    let host = NSHostingView(
      rootView: EnvironmentSplitView(model: model, environment: environment, text: text) {
        LocalEnvironmentView(environment: environment, findSoftware: { _ in }, text: text)
      }.background(Color(nsColor: .windowBackgroundColor)))
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    try await Task.sleep(for: .milliseconds(150))
    host.layoutSubtreeIfNeeded()
    #expect(host.bounds.width <= CGFloat(width) && host.bounds.width > 0)
    if let directory = ProcessInfo.processInfo.environment["CRAFT_HUB_TEST_ENVIRONMENT_SCREENSHOTS"] {
      let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
      host.cacheDisplay(in: host.bounds, to: bitmap)
      let data = try #require(bitmap.representation(using: .png, properties: [:]))
      try data.write(to: URL(fileURLWithPath: directory).appendingPathComponent("environment-\(width).png"))
    }
  }
}

@MainActor @Test func environmentLogosAreBundledFullColorVectors() throws {
  for id in ["git", "node", "npm", "pnpm", "homebrew"] {
    let logo = try #require(EnvironmentToolIcon.logos[id])
    #expect(logo.isValid && !logo.isTemplate)
    #expect(logo.size.width > 0 && logo.size.height > 0)
  }
  #expect(EnvironmentToolIcon.logos["fnm"] == nil)
  #expect(EnvironmentToolIcon.logos["workstation"] == nil)
}

@MainActor @Test func environmentBackForwardPreservesScopeAndDiscardsForwardBranch() {
  let suite = "environment-history-\(UUID())"
  let defaults = UserDefaults(suiteName: suite)!
  defer { defaults.removePersistentDomain(forName: suite) }
  let model = WorkbenchModel(defaults: defaults)
  model.select(.environment)
  model.historyChanged(back: true, forward: true)
  #expect(!model.canGoBack && !model.canGoForward)
  model.navigateToWebPath("/environment/setup?tab=review")
  model.routeChanged("/environment/setup")
  model.navigateToWebPath("/environment/sources")
  model.routeChanged("/environment/sources")
  model.setWebOperationPending(true)
  model.goBack()
  #expect(model.environmentWebPath == "/environment/sources")
  model.setWebOperationPending(false)
  model.goBack()
  #expect(model.environmentWebPath == "/environment/setup?tab=review")
  model.goBack()
  #expect(model.presentsNativeContent && !model.canGoBack && model.canGoForward)
  model.goForward()
  #expect(!model.presentsNativeContent && model.canGoForward)
  model.routeChanged("/integrations/demo/config", section: "environment")
  #expect(!model.canGoForward)
  model.goBack()
  #expect(model.environmentWebPath == "/environment/setup?tab=review")
  model.select(.software)
  model.select(.environment)
  #expect(!model.canGoBack && !model.canGoForward)
}

@MainActor @Test func environmentSidebarBoundsAndDirectoryOnlyTerminalTargets() {
  typealias Split = EnvironmentSplitView<EmptyView>
  #expect(Split.width(280, available: 920) == 280)
  #expect(Split.width(400, available: 920) == 320)
  #expect(Split.width(300, available: 600) == 208)
  #expect(Split.width(190, available: 500) == 48)
  #expect(
    EnvironmentPath.terminalDirectory(path: "/opt/Test folder/bin/tool", directory: false)?.path
      == "/opt/Test folder/bin")
  #expect(EnvironmentPath.terminalDirectory(path: "/opt/bin", directory: true)?.path == "/opt/bin")
  #expect(EnvironmentPath.terminalDirectory(path: "relative", directory: false) == nil)
}
