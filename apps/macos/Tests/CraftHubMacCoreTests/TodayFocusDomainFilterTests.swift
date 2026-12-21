import CraftHubMacCore
import Foundation
import Testing

@Test func todayFocusSnapshotFiltersByExplicitDomainAndLeavesAllUnchanged() {
  let workSource = TodayFocusSnapshot.Source(
    key: "work", integrationId: "team-issues", domain: "work", title: "Work", path: "/integrations/team-issues/list",
    state: "loaded", complete: true, cached: false, count: 2)
  let personalSource = TodayFocusSnapshot.Source(
    key: "personal", integrationId: "todo", domain: "personal", title: "Personal", path: "/integrations/todo/tasks",
    state: "loaded", complete: true, cached: false, count: 1)
  let unclassifiedSource = TodayFocusSnapshot.Source(
    key: "other", integrationId: "other", domain: "unclassified", title: "Other", path: "/integrations/other/list",
    state: "loaded", complete: true, cached: false, count: 3)

  let snapshot = TodayFocusSnapshot(
    version: 1, checkedAt: "2026-12-21T00:00:00Z", sourceCount: 3, total: 6,
    sources: [workSource, personalSource, unclassifiedSource],
    items: [
      .init(
        key: "w1", title: "Ship API", sourceTitle: "Work", sourceKey: "work", domain: "work",
        path: "/integrations/team-issues/list", reasons: ["Due"]),
      .init(
        key: "p1", title: "Buy milk", sourceTitle: "Personal", sourceKey: "personal", domain: "personal",
        path: "/integrations/todo/tasks", reasons: ["Due"]),
    ],
    candidates: [
      .init(key: "w1", title: "Ship API", source: "Work", reasons: ["Due"]),
      .init(key: "p1", title: "Buy milk", source: "Personal", reasons: ["Due"]),
    ])

  #expect(snapshot.filtered(by: "all").sourceCount == 3)
  let workOnly = snapshot.filtered(by: "work")
  #expect(workOnly.sourceCount == 1)
  #expect(workOnly.total == 2)
  #expect(workOnly.items.map(\.key) == ["w1"])
  #expect(workOnly.candidates.map(\.key) == ["w1"])
  let personalOnly = snapshot.filtered(by: "personal")
  #expect(personalOnly.sourceCount == 1)
  #expect(personalOnly.total == 1)
  #expect(personalOnly.items.map(\.key) == ["p1"])
}
