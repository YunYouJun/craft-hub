import AppKit
import CraftHubMacCore
import Testing

@testable import CraftHubMac

@MainActor
struct LocalApplicationsTests {
  private let bundleID = "org.example.Editor"

  private func app(_ path: String = "/Applications/Editor.app", identifier: String? = nil) -> LocalApplication {
    LocalApplication(id: .init(bundleID: identifier ?? bundleID, path: path), name: "Editor")
  }

  private func instance(_ app: LocalApplication, pid: pid_t = .max, launch: Date? = .distantPast)
    -> LocalApplicationInstance
  {
    LocalApplicationInstance(
      application: app, pid: pid, executable: app.url.appendingPathComponent("Contents/MacOS/Editor"), launched: launch)
  }

  @Test func discoveryIncludesAccessoryAppsButNotAgentsOrNestedHelpers() {
    #expect(app().isVisible(policy: .regular))
    #expect(app().isVisible(policy: .accessory))
    #expect(app(NSHomeDirectory() + "/Applications/Editor.app").isVisible(policy: .accessory))
    #expect(!app().isVisible(policy: .prohibited))
    #expect(!app(NSHomeDirectory() + "/Library/LoginItems/Editor.app").isVisible(policy: .accessory))
    #expect(!app("/Applications/Editor.app/Contents/Helpers/Renderer.app").isVisible(policy: .regular))
    #expect(!app("/Applications/Editor.app/Contents/Library/LoginItems/Agent.app").isVisible(policy: .accessory))
    #expect(!app("/System/Library/CoreServices/Editor.app").isVisible(policy: .regular))
    #expect(
      app("/System/Volumes/Preboot/Cryptexes/App/System/Applications/Editor.app").isVisible(policy: .regular))
    #expect(!app("/Applications/Service.xpc").isVisible(policy: .regular))
    #expect(!app(identifier: "com.apple.finder").isVisible(policy: .regular))
    #expect(!app(identifier: "").isVisible(policy: .regular))
    #expect(!app("/Applications/../Editor.app").isEligible)
    #expect(!app("Editor.app").isEligible)
    #expect(LocalApplicationInstance.read(.current) == nil)
  }

  @Test func pinsAreLocalSurviveQuitAndKeepSeparateCopiesDistinct() throws {
    let suite = "craft-hub-local-pins-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let first = app()
    let other = app("/Applications/Other/Editor.app")
    let model = LocalApplicationsModel(defaults: defaults)
    model.togglePin(first)
    #expect(model.pins.isEmpty)
    model.update([instance(other, pid: 888_888), instance(first)])
    model.togglePin(first)
    #expect(model.isPinned(first) && !model.isPinned(other))
    #expect(model.sections.pinned == [first])
    #expect(model.sections.running == [other])
    model.query = "  OTHER/  "
    #expect(model.sections.pinned.isEmpty && model.sections.running == [other])
    model.query = "org.example"
    #expect(model.sections.pinned == [first])
    model.update([])
    #expect(model.sections.pinned == [first] && model.sections.running.isEmpty)
    #expect(model.quitTarget(for: first) == nil)
    let restored = LocalApplicationsModel(defaults: defaults)
    #expect(restored.sections.pinned == [first])
    #expect(restored.instances.isEmpty)
    restored.update([instance(first, pid: 888_889)])
    #expect(restored.sections.pinned == [first] && restored.sections.running.isEmpty)
    restored.togglePin(first)
    #expect(!restored.isPinned(first))
    #expect(restored.sections.running == [first])
    #expect(LocalApplicationsModel(defaults: defaults).pins.isEmpty)
  }

  @Test func quittingRequiresOneIdentifiableUnchangedInstance() throws {
    let suite = "craft-hub-quit-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let model = LocalApplicationsModel(defaults: defaults)
    let app = app()
    let original = instance(app)
    model.update([original, instance(app, pid: 888_888)])
    #expect(model.sections.running == [app])
    #expect(model.quitTarget(for: app) == nil)
    model.update([instance(app, launch: nil)])
    #expect(model.quitTarget(for: app) == nil)
    #expect(!instance(app, pid: getpid()).canQuit)
    #expect(!LocalApplicationInstance(application: app, pid: .max, executable: nil, launched: Date()).canQuit)
    model.update([original])
    let inspected = try #require(model.quitTarget(for: app))
    model.update([instance(app, launch: .now)])
    #expect(model.quitTarget(for: app) != inspected)
    #expect(!inspected.requestQuit())
    model.quit(inspected)
    #expect(model.notice != nil)
    model.stop()
    #expect(model.instances.isEmpty)
  }

  @Test func saveReminderFollowsOnlyTheOriginalInstance() throws {
    let suite = "craft-hub-quit-notice-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let model = LocalApplicationsModel(defaults: defaults)
    let target = instance(app())
    model.update([target])
    model.notice = .init(message: "Save", quitTarget: target)
    model.update([target, instance(app("/Applications/Other/Editor.app"), pid: 888_888)])
    #expect(model.notice?.quitTarget == target)
    model.update([instance(app(), launch: .now)])
    #expect(model.notice == nil)
    model.notice = .init(message: "Save", quitTarget: target)
    model.update([])
    #expect(model.notice == nil)
    model.notice = .init(message: "Location missing")
    model.update([])
    #expect(model.notice?.message == "Location missing")
  }

  @Test func aReplacedOrMissingPinCannotBeOpenedAsAnotherApp() async throws {
    let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(
      UUID().uuidString)
    let bundle = root.appendingPathComponent("Editor.app")
    let contents = bundle.appendingPathComponent("Contents")
    try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let pinned = app(bundle.path)
    func writeInfo(_ identifier: String, type: String? = "APPL") throws {
      var info = ["CFBundleIdentifier": identifier]
      info["CFBundlePackageType"] = type
      try PropertyListEncoder().encode(info).write(to: contents.appendingPathComponent("Info.plist"))
    }
    try writeInfo(bundleID)
    #expect(pinned.isInstalled)
    let linked = root.appendingPathComponent("Linked.app")
    try FileManager.default.createSymbolicLink(at: linked, withDestinationURL: bundle)
    #expect(app(linked.path).isInstalled)
    if bundle.path.hasPrefix("/var/") {
      #expect(app("/private" + bundle.path).isInstalled)
    }
    try writeInfo(bundleID, type: "XPC!")
    #expect(!pinned.isInstalled)
    try writeInfo(bundleID, type: nil)
    #expect(pinned.isInstalled)
    try writeInfo("org.example.Other")
    #expect(!pinned.isInstalled)
    #expect(!app(linked.path).isInstalled)
    await #expect(throws: CocoaError.self) { try await pinned.open() }
    try FileManager.default.removeItem(at: bundle)
    #expect(!pinned.isInstalled)
  }

  private func connection() throws -> RuntimeConnection {
    let token = String(repeating: "a", count: 64)
    return try RuntimeConnection(
      handshake: JSONSerialization.data(withJSONObject: [
        "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(token)",
        "nativeApiToken": token,
      ]))
  }

  @Test func uninstallGuidanceTargetsOnlyTheChosenCopyAndKeepsTheAllAppsEntry() async throws {
    let first = app()
    let second = app("/Applications/Other/Editor.app")
    let snapshot = try JSONSerialization.data(withJSONObject: [
      "version": 1, "supported": true, "incomplete": false,
      "applications": [first, second].enumerated().map { index, app in
        ["id": "\(index)", "bundleId": app.id.bundleID, "name": app.name, "path": app.id.path]
      },
    ])
    let client = RuntimeAPIClient(connection: try connection()) { request in
      #expect(request.url?.path == "/api/application-maintenance" && request.httpBody == nil)
      return (snapshot, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    let model = ApplicationMaintenanceModel(client: client, bundleId: bundleID, path: second.id.path)
    await model.load()
    #expect(model.applications.map(\.path) == [second.id.path])
    #expect(model.selection == "1")
    model.showAll()
    #expect(model.applications.count == 2 && model.selection == "0")
    let absent = ApplicationMaintenanceModel(client: client, bundleId: bundleID, path: "/Volumes/Other/Editor.app")
    await absent.load()
    #expect(absent.applications.isEmpty && absent.selection == nil)
  }

  @Test func toolsShortcutAndExistingUninstallLinksStayNative() throws {
    let suite = "craft-hub-app-navigation-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let model = WorkbenchModel(defaults: defaults)
    defer { model.connect(nil) }
    model.acceptDesktopLink(try #require(URL(string: "craft-hub://software?v=1&bundleId=org.example.Editor")))
    model.connect(try connection())
    let machine = try #require(model.machine)
    #expect(model.selection == .software && machine.softwareTab == .local)
    #expect(machine.applicationMaintenance?.bundleId == bundleID)
    #expect(machine.applicationMaintenance?.path == nil)
    machine.applicationMaintenance = nil
    model.navigateToWebPath("/tools")
    model.showLocalApplications()
    #expect(model.selection == .software && machine.softwareTab == .local)
    #expect(model.presentsNativeContent && !model.webContentRequested && machine.applicationMaintenance == nil)
    model.navigateToWebPath("/tools")
    model.navigateToWebPath("/software")
    #expect(model.selection == .software && machine.softwareTab == .catalog)
    model.acceptDesktopLink(try #require(URL(string: "craft-hub-native://software?v=1")))
    #expect(machine.applicationMaintenance != nil && machine.applicationMaintenance?.bundleId == nil)
    #expect(machine.localApplications.instances.isEmpty)
    model.connect(nil)
    model.acceptDesktopLink(try #require(URL(string: "craft-hub-native://software?v=1")))
    model.select(.tools)
    model.connect(try connection())
    #expect(model.selection == .tools && model.machine?.applicationMaintenance == nil)
  }
}
