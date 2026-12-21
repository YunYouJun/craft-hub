import Foundation
import Testing

@testable import CraftHubMacCore

@Test func todayFocusSnapshotCachePersistsAsCachedReadOnlyAndClearsOnInvalidation() throws {
  let dir = FileManager.default.temporaryDirectory
    .appendingPathComponent("craft-hub-cache-\(UUID())", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: dir) }

  let cache = TodayFocusSnapshotCache(directory: dir)
  let target = WorkItemActionTarget(
    integrationId: "tasks",
    item: .init(
      key: "item-1", id: "1", title: "Ship feature", active: true, personal: true,
      url: "https://example.com/tasks/1"),
    readOnly: false)
  let snapshot = TodayFocusSnapshot(
    version: 1,
    checkedAt: "2026-12-21T00:00:00Z",
    sourceCount: 1,
    total: 1,
    sources: [
      .init(
        key: "src-1", integrationId: "tasks", domain: "work", title: "Tasks",
        path: "/integrations/tasks/list", state: "loaded", complete: true, cached: false, count: 1,
        browser: .init(
          collections: [], projectMode: false,
          items: [
            .init(
              key: "item-1", title: "Ship feature", url: "https://example.com/tasks/1", actionTarget: target)
          ]))
    ],
    items: [
      .init(
        key: "item-1", title: "Ship feature", url: "https://example.com/tasks/1", sourceTitle: "Tasks",
        sourceKey: "src-1", domain: "work", path: "/integrations/tasks/list", reasons: ["Due"],
        actionTarget: target)
    ],
    candidates: [])

  cache.save(snapshot, locale: "zh-CN")
  let loaded = try #require(cache.load(locale: "zh-CN"))
  #expect(loaded.sources.first?.cached == true)
  #expect(loaded.items.first?.actionTarget?.readOnly == true)
  #expect(loaded.items.first?.url == "https://example.com/tasks/1")
  #expect(loaded.sources.first?.browser?.items.first?.actionTarget?.readOnly == true)
  #expect(cache.load(locale: "en") == nil)

  // Corrupt file is ignored safely.
  let corruptFile = dir.appendingPathComponent("today-focus-snapshot-en.json")
  try Data("not-json".utf8).write(to: corruptFile)
  #expect(cache.load(locale: "en") == nil)

  cache.clearAll()
  #expect(cache.load(locale: "zh-CN") == nil)
}
