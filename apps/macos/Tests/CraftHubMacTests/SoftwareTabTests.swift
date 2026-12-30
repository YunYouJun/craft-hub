import AppKit
import CraftHubMacCore
import SwiftUI
import Testing

@testable import CraftHubMac

private actor SoftwareTabFixture {
  var requests: [String] = []

  func respond(_ request: URLRequest) throws -> (Data, URLResponse) {
    let url = try #require(request.url)
    requests.append(url.path + (url.query.map { "?" + $0 } ?? ""))
    let json: String
    switch url.path {
    case "/api/software":
      json = """
        {"version":1,"sources":[{"id":"demo","title":"Demo","canManage":true,"items":[]}],
         "favorites":{"version":1,"revision":"favorites-1","tools":[],"matches":[]}}
        """
    case "/api/software/demo/runs":
      json = #"{"version":1,"runs":[]}"#
    case "/api/software-sources":
      json = #"{"version":1,"revision":"sources-1","localAvailable":true,"sources":[]}"#
    default: throw URLError(.badURL)
    }
    return (Data(json.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }
}

@MainActor @Suite(.serialized) struct SoftwareTabTests {
  private let fixture = SoftwareTabFixture()
  private let suite = "craft-hub-tabs-\(UUID())"

  private func makeMachine(_ defaults: UserDefaults) throws -> MachineModel {
    let token = String(repeating: "a", count: 64)
    let connection = try RuntimeConnection(
      handshake: JSONSerialization.data(withJSONObject: [
        "version": 1, "url": "http://127.0.0.1:43219/__craft_hub_host/bootstrap?token=\(token)",
        "nativeApiToken": token,
      ]))
    let client = RuntimeAPIClient(connection: connection) { [fixture] request in try await fixture.respond(request) }
    return MachineModel(client: client, defaults: defaults)
  }

  @Test func firstTabSetsTheNextDefaultAndOrderSurvivesNewOrObsoleteKeys() throws {
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let machine = try makeMachine(defaults)
    #expect(machine.softwareTabs == [.local, .catalog, .favorites, .installations, .sources])
    #expect(machine.softwareTab == .local)
    machine.saveTabOrder([.favorites, .catalog, .local, .sources, .installations])
    #expect(machine.softwareTab == .local)
    let restarted = try makeMachine(defaults)
    #expect(restarted.softwareTab == .favorites && restarted.softwareTabs == machine.softwareTabs)
    restarted.saveTabOrder(SoftwareTab.allCases)
    #expect(try makeMachine(defaults).softwareTab == .local)
    #expect(
      SoftwareTab.ordered(["removed", "catalog", "catalog", "sources"]) == [
        .catalog, .sources, .local, .favorites, .installations,
      ])
  }

  @Test func switchingReadsOnlyVisibleDataAndReusesHistoryUntilInvalidated() async throws {
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let machine = try makeMachine(defaults)
    defer { machine.disconnect() }
    machine.enterSoftwareTab()
    await machine.loadVisibleSoftware()
    #expect(await fixture.requests.isEmpty)
    machine.softwareTab = .favorites
    await machine.loadVisibleSoftware(entering: true)
    machine.softwareTab = .sources
    await machine.loadVisibleSoftware(entering: true)
    #expect(await fixture.requests == ["/api/software?discovery=none", "/api/software-sources"])
    for _ in 0..<4 {
      machine.softwareTab = .catalog
      await machine.loadVisibleSoftware(entering: true)
      machine.softwareTab = .local
      await machine.loadVisibleSoftware(entering: true)
    }
    #expect(await fixture.requests.count == 4)
    machine.invalidate([.softwareSources])
    await machine.loadVisibleSoftware()
    #expect(await fixture.requests.count == 4)
    machine.softwareTab = .catalog
    await machine.loadVisibleSoftware(entering: true)
    #expect(await fixture.requests.suffix(2) == ["/api/software", "/api/software/demo/runs"])
    #expect(await fixture.requests.count == 6)
    machine.softwareTab = .installations
    await machine.loadVisibleSoftware(entering: true)
    #expect(await fixture.requests.count == 7)
    machine.leaveSoftware()
    await machine.loadVisibleSoftware(force: true)
    #expect(await fixture.requests.count == 7)
  }

  @Test func pagesAreLazyReuseTheirViewsAndNeverCrossSessions() throws {
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let machine = try makeMachine(defaults)
    let container = SoftwarePageContainer(frame: NSRect(x: 0, y: 0, width: 900, height: 600))
    container.show(.local, machine: machine, findRequest: 0)
    let first = try #require(container.activePage)
    #expect(container.subviews.count == 1)
    container.show(.catalog, machine: machine, findRequest: 0)
    let second = try #require(container.activePage)
    #expect(first.isHidden && !second.isHidden && first !== second)
    container.setFrameSize(NSSize(width: 780, height: 500))
    container.show(.local, machine: machine, findRequest: 0)
    #expect(container.activePage === first && first.frame == container.bounds)
    #expect(!first.isHidden && second.isHidden && container.subviews.count == 2)
    let replacement = try makeMachine(defaults)
    container.show(.local, machine: replacement, findRequest: 0)
    #expect(container.activePage !== first && first.superview == nil && second.superview == nil)
    container.removeAllPages()
    #expect(container.subviews.isEmpty && container.activePage == nil)
  }
}
