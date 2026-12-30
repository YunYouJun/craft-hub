import AppKit
import CraftHubMacCore
import Foundation
import Observation
import SwiftUI
import Testing

@testable import CraftHubMac

private func switchingSnapshot(
  firstAccount: String = "fixture-account", includesFirst: Bool = true, collectionCount: Int = 1,
  disconnectedSecond: Bool = false, grouped: Bool = false
) throws
  -> TodayFocusSnapshot
{
  let sources: [[String: Any]] = zip(["first", "second", "third", "fourth"], [320, 26, 0, 4]).compactMap { key, count in
    guard includesFirst || key != "first" else { return nil }
    let items: [[String: Any]] = (0..<count).map { index in
      [
        "key": "\(key)-\(index)", "title": "\(key) task \(index)",
        "collectionKey": "\(key)-list-\(index % collectionCount)", "categories": [],
      ]
    }
    var source: [String: Any] = [
      "key": key, "title": "\(key.capitalized) Source", "count": count,
      "path": "/integrations/fixture/\(key)", "state": "loaded", "complete": true, "cached": false,
      "browser": [
        "accountKey": key == "first" ? firstAccount : "fixture-account", "projectMode": false,
        "collections": (0..<collectionCount).map {
          ["key": "\(key)-list-\($0)", "title": "\(key.capitalized) List \($0)"]
        },
        "items": items,
      ],
    ]
    if grouped && key != "fourth" {
      source["integrationId"] = "fixture"
      source["sectionTitle"] = key
    }
    if disconnectedSecond && key == "second" {
      source["state"] = "disconnected"
      source["count"] = 0
      source.removeValue(forKey: "browser")
    }
    return source
  }
  return try JSONDecoder().decode(
    TodayFocusSnapshot.self,
    from: JSONSerialization.data(withJSONObject: [
      "version": 1, "checkedAt": "2026-10-28T00:00:00Z", "sourceCount": sources.count,
      "total": includesFirst ? 350 : 30, "sources": sources, "items": [], "candidates": [],
    ]))
}

@MainActor @Observable private final class SourceSwitchingFixture {
  var snapshot: TodayFocusSnapshot
  let actions = WorkItemQuickActionsModel()

  init() throws { snapshot = try switchingSnapshot() }
}

@MainActor private struct SourceSwitchingHost: View {
  let fixture: SourceSwitchingFixture
  @State private var selection: [String: String] = [:]

  var body: some View {
    WorkItemsOverviewView(
      snapshot: fixture.snapshot, loading: false, navigate: { _ in }, refresh: {}, showWorkbench: {},
      workItemActions: fixture.actions, selectedSourcesByDomain: $selection)
  }
}

@MainActor private func switchingControls<T: NSView>(_ type: T.Type, in view: NSView) -> [T] {
  guard !view.isHidden else { return [] }
  return (view as? T).map { [$0] } ?? view.subviews.flatMap { switchingControls(type, in: $0) }
}

@MainActor private func switchingSearch(in view: NSView) throws -> NSTextField {
  try #require(
    switchingControls(NSTextField.self, in: view).first {
      $0.placeholderString == "Search Lists and Tasks" || $0.placeholderString == "搜索列表和待办"
    })
}

@MainActor private func settleSwitchingLayout(_ hosting: NSView) async throws {
  try await Task.sleep(for: .milliseconds(30))
  hosting.layoutSubtreeIfNeeded()
}

@MainActor private func withSwitchingOverview(
  _ body: (SourceSwitchingFixture, NSHostingView<SourceSwitchingHost>) async throws -> Void
) async throws {
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 1100, height: 650), styleMask: [.titled, .closable], backing: .buffered,
    defer: false)
  window.isReleasedWhenClosed = false
  defer {
    window.close()
    window.contentView = nil
  }
  let fixture = try SourceSwitchingFixture()
  let hosting = NSHostingView(rootView: SourceSwitchingHost(fixture: fixture))
  window.contentView = hosting
  hosting.layoutSubtreeIfNeeded()
  try await settleSwitchingLayout(hosting)
  try await body(fixture, hosting)
}

@MainActor private func setSwitchingQuery(_ query: String, in hosting: NSView) async throws {
  let field = try switchingSearch(in: hosting)
  field.stringValue = query
  field.delegate?.controlTextDidChange?(
    Notification(name: NSControl.textDidChangeNotification, object: field))
  try await settleSwitchingLayout(hosting)
  #expect(try switchingSearch(in: hosting).stringValue == query)
}

@MainActor private func selectSwitchingSource(_ index: Int, in hosting: NSView) async throws -> Double {
  let control = try #require(switchingControls(SourceTabStripView.self, in: hosting).first)
  let started = ProcessInfo.processInfo.systemUptime
  control.activateSegment(at: index)
  hosting.layoutSubtreeIfNeeded()
  let milliseconds = (ProcessInfo.processInfo.systemUptime - started) * 1000
  try await settleSwitchingLayout(hosting)
  #expect(
    try #require(switchingControls(SourceTabStripView.self, in: hosting).first).selectedKey == control.items[index].key)
  return milliseconds
}

@Suite(.serialized) @MainActor struct WorkSourceSwitchingTests {
  @Test func groupedSourceSwitchesPagesAndRemembersSubview() async throws {
    try await withSwitchingOverview { fixture, hosting in
      fixture.snapshot = try switchingSnapshot(grouped: true)
      try await settleSwitchingLayout(hosting)
      let container = try #require(switchingControls(WorkSourceBrowserContainer.self, in: hosting).first)
      for (index, key) in [(1, "second"), (2, "third"), (0, "first"), (1, "second")] {
        let picker = try #require(
          switchingControls(NSSegmentedControl.self, in: hosting).first { $0.segmentCount == 3 })
        picker.selectedSegment = index
        #expect(picker.sendAction(picker.action, to: picker.target))
        try await settleSwitchingLayout(hosting)
        #expect(container.selectedIdentity?.source == key)
        #expect(picker.selectedSegment == index)
      }
      _ = try await selectSwitchingSource(1, in: hosting)
      _ = try await selectSwitchingSource(0, in: hosting)
      #expect(container.selectedIdentity?.source == "second")
    }
  }

  @Test func overviewSourceSwitchingThroughAnUnconnectedSourcePreservesTheOtherSourcesSearch() async throws {
    try await withSwitchingOverview { fixture, hosting in
      fixture.snapshot = try switchingSnapshot(disconnectedSecond: true)
      try await settleSwitchingLayout(hosting)
      try await setSwitchingQuery("first task 17", in: hosting)
      let container = try #require(switchingControls(WorkSourceBrowserContainer.self, in: hosting).first)
      let firstHost = try #require(container.activeHostingView)
      _ = try await selectSwitchingSource(1, in: hosting)
      #expect(switchingControls(WorkSourceBrowserContainer.self, in: hosting).count == 1)
      #expect(
        switchingControls(NSTextField.self, in: hosting).allSatisfy {
          !["Search Lists and Tasks", "搜索列表和待办"].contains($0.placeholderString ?? "")
        })
      #expect(container.activeHostingView == nil)
      _ = try await selectSwitchingSource(0, in: hosting)
      #expect(try switchingSearch(in: hosting).stringValue == "first task 17")
      #expect(switchingControls(WorkSourceBrowserContainer.self, in: hosting).first === container)
      #expect(container.activeHostingView === firstHost)
    }
  }

  @Test func overviewSourceSwitchingPreservesEachSourcesSearchAndNativeTables() async throws {
    try await withSwitchingOverview { _, hosting in
      let firstTableViews = switchingControls(NSTableView.self, in: hosting)
      #expect(firstTableViews.count == 2)
      try await setSwitchingQuery("first task 17", in: hosting)

      var layoutMilliseconds: [Double] = []
      var queries = [0: "first task 17"]
      var retainedTables = [0: firstTableViews]
      for index in [1, 2, 3, 0, 1, 2, 3, 0] {
        layoutMilliseconds.append(try await selectSwitchingSource(index, in: hosting))
        let currentQuery = try switchingSearch(in: hosting).stringValue
        #expect(currentQuery == (queries[index] ?? ""))
        if queries[index] == nil {
          let query = index == 2 ? "empty source filter" : "\(index == 1 ? "second" : "fourth") task 1"
          try await setSwitchingQuery(query, in: hosting)
          queries[index] = query
        }
        let current = switchingControls(NSTableView.self, in: hosting)
        if let original = retainedTables[index] {
          #expect(Set(current.map(ObjectIdentifier.init)) == Set(original.map(ObjectIdentifier.init)))
        } else {
          retainedTables[index] = current
        }
      }
      // These samples cover action dispatch and immediate layout, not display refresh or screen frame latency.
      print(
        "Source switch action/immediate-layout ms: \(layoutMilliseconds); retained table views: \(firstTableViews.count)"
      )
      let returningQuery = try switchingSearch(in: hosting).stringValue
      #expect(returningQuery == "first task 17")
    }
  }

  @Test func overviewSourceSwitchingAccountClearsThePreviousAccountsSearch() async throws {
    try await withSwitchingOverview { fixture, hosting in
      try await setSwitchingQuery("first task 17", in: hosting)
      fixture.snapshot = try switchingSnapshot(firstAccount: "different-fixture-account")
      try await settleSwitchingLayout(hosting)
      #expect(try switchingSearch(in: hosting).stringValue.isEmpty)
      try await setSwitchingQuery("new account filter", in: hosting)
      fixture.snapshot = try switchingSnapshot()
      try await settleSwitchingLayout(hosting)
      #expect(try switchingSearch(in: hosting).stringValue.isEmpty)
    }
  }

  @Test func overviewSourceSwitchingRemovedSourcesDoNotRecoverStaleSearch() async throws {
    try await withSwitchingOverview { fixture, hosting in
      try await setSwitchingQuery("first task 17", in: hosting)
      fixture.snapshot = try switchingSnapshot(includesFirst: false)
      try await settleSwitchingLayout(hosting)
      #expect(try #require(switchingControls(SourceTabStripView.self, in: hosting).first).items.count == 3)
      #expect(try switchingSearch(in: hosting).stringValue.isEmpty)
      fixture.snapshot = try switchingSnapshot()
      try await settleSwitchingLayout(hosting)
      #expect(try #require(switchingControls(SourceTabStripView.self, in: hosting).first).items.count == 4)
      #expect(try switchingSearch(in: hosting).stringValue.isEmpty)
    }
  }

  @Test func overviewSourceSwitchingNativeCollectionSelectionPersistsAndFiltersRows() async throws {
    try await withSwitchingOverview { fixture, hosting in
      fixture.snapshot = try switchingSnapshot(collectionCount: 3)
      try await settleSwitchingLayout(hosting)
      let tables = switchingControls(NSTableView.self, in: hosting).sorted { $0.frame.width < $1.frame.width }
      #expect(tables.count == 2)
      let sidebar = try #require(tables.first)
      let results = try #require(tables.last)
      let allRow = sidebar.selectedRow
      let initialResultRows = results.numberOfRows
      #expect(allRow >= 0)
      let collectionRow = allRow + 2
      #expect(collectionRow < sidebar.numberOfRows)
      sidebar.selectRowIndexes(IndexSet(integer: collectionRow), byExtendingSelection: false)
      sidebar.delegate?.tableViewSelectionDidChange?(
        Notification(name: NSTableView.selectionDidChangeNotification, object: sidebar))
      let immediateSelectedRow = sidebar.selectedRow
      try await settleSwitchingLayout(hosting)
      let browser = try #require(fixture.snapshot.sources.first?.browser)
      let expectedCollectionItems = browser.items.filter { $0.collectionKey == "first-list-1" }.count
      print(
        "Native collection selection: all row \(allRow), requested \(collectionRow), immediate \(immediateSelectedRow), "
          + "settled \(sidebar.selectedRow); result rows \(initialResultRows) -> \(results.numberOfRows), "
          + "expected \(expectedCollectionItems + 1)")
      #expect(sidebar.selectedRow == collectionRow)
      #expect(results.numberOfRows == expectedCollectionItems + 1)
      for index in [1, 2, 0] {
        _ = try await selectSwitchingSource(index, in: hosting)
        let activeSidebar = try #require(
          switchingControls(NSTableView.self, in: hosting).min { $0.frame.width < $1.frame.width })
        #expect(activeSidebar.selectedRow == (index == 0 ? collectionRow : allRow))
        if index == 0 { #expect(activeSidebar === sidebar) }
      }
      #expect(results.numberOfRows == expectedCollectionItems + 1)
    }
  }

  @Test func preferredSourceSkipsDisconnectedFirstSourceAndPreservesManualSelection() {
    let browser = TodayWorkBrowser(collections: [], projectMode: false, items: [])
    let disconnected = TodayFocusSnapshot.Source(
      key: "a", title: "Tasks", path: "/integrations/a/tasks", state: "disconnected", complete: false, cached: false,
      count: 0)
    let cached = TodayFocusSnapshot.Source(
      key: "b", title: "Board", path: "/integrations/b/board", state: "loaded", complete: true, cached: true,
      count: 5, browser: browser)
    let live = TodayFocusSnapshot.Source(
      key: "c", title: "Issues", path: "/integrations/c/issues", state: "loaded", complete: true, cached: false,
      count: 23, browser: browser)

    #expect(WorkSourcePresentation.preferredSource(in: [disconnected, cached, live], selectedKey: nil)?.key == "c")
    #expect(WorkSourcePresentation.preferredSource(in: [disconnected, cached], selectedKey: nil)?.key == "b")
    #expect(WorkSourcePresentation.preferredSource(in: [disconnected, cached, live], selectedKey: "a")?.key == "a")
    #expect(WorkSourcePresentation.bestAvailableSource(in: [disconnected, cached, live], excluding: "a")?.key == "c")
  }

  @Test func resolveDisplayTitlesDisambiguatesDuplicateSourcesWithSectionAndAccount() {
    let s1 = TodayFocusSnapshot.Source(
      key: "1", title: "Tracker", sectionTitle: "Stories", path: "/integrations/t/s", state: "loaded",
      complete: true, cached: false, count: 0, accountLabel: "alice")
    let s2 = TodayFocusSnapshot.Source(
      key: "2", title: "Tracker", sectionTitle: "Bugs", path: "/integrations/t/b", state: "loaded",
      complete: true, cached: false, count: 0, accountLabel: "alice")
    let s3 = TodayFocusSnapshot.Source(
      key: "3", title: "Unique", sectionTitle: "List", path: "/integrations/u/l", state: "loaded",
      complete: true, cached: false, count: 1)
    let titles = WorkSourcePresentation.resolveDisplayTitles([s1, s2, s3])
    #expect(titles["1"] == "Tracker · Stories")
    #expect(titles["2"] == "Tracker · Bugs")
    #expect(titles["3"] == "Unique")
  }
}

@MainActor @Test func pluginSubviewsKeepDeclarationOrderAndCountUniquePersonalRows() throws {
  func source(_ key: String, _ section: String, _ keys: [String], integration: String = "tracker")
    -> TodayFocusSnapshot.Source
  {
    .init(
      key: key, integrationId: integration, title: key == "light" ? "Collaboration" : "Tracker",
      sectionTitle: section, path: "/integrations/fixture/" + key,
      state: keys.isEmpty ? "disconnected" : "loaded", complete: true, cached: false, count: keys.count,
      browser: keys.isEmpty
        ? nil
        : TodayWorkBrowser(
          collections: [], projectMode: false,
          items: keys.map { .init(key: $0, title: $0, sharedOnly: $0 == "shared") }))
  }
  let sources = [
    source("mine", "My tasks", ["one"]),
    source("other", "My tasks", ["one"], integration: "other"),
    source("project", "Work items", ["one", "two", "shared"]),
    source("light", "Collaboration", []),
  ]
  let groups = WorkSourcePresentation.groups(sources)
  #expect(groups.map(\.primary.key) == ["mine", "other"])
  let group = try #require(groups.first)
  #expect(group.views.map(\.key) == ["mine", "project", "light"])
  #expect(group.count == 2)
  #expect(group.disconnected)
  #expect(group.view(remembered: "project").key == "project")
  #expect(group.view(remembered: "removed").key == "mine")
  let titles = WorkSourcePresentation.resolveDisplayTitles(group.views, sections: true)
  #expect(titles == ["mine": "My tasks", "project": "Work items", "light": "Collaboration"])
}
