import Foundation
import Testing

@testable import CraftHubMacCore

private func completionSnapshot(sharedTask: Bool = false) throws -> TodayFocusSnapshot {
  func target(_ account: String, _ id: String) -> [String: Any] {
    [
      "integrationId": "todos", "accountKey": account, "connectionCacheKey": account,
      "item": [
        "key": id, "id": id, "title": id, "active": true, "personal": !(sharedTask && id == "task"),
        "status": "inProgress",
        "statusCategory": "active", "statusUpdateAvailable": true,
        "sourceRef": [
          "providerId": "tasks", "instanceId": "todos", "accountId": account, "containerId": "inbox", "kind": "task",
          "itemId": id,
        ],
      ],
    ]
  }
  let shared: String? = sharedTask ? "task" : nil
  let sources: [[String: Any]] = ["owner", "other"].map { account in
    [
      "key": account, "integrationId": "todos", "domain": "personal", "title": account,
      "path": "/integrations/todos/tasks", "state": "loaded", "complete": true,
      "cached": false, "count": sharedTask ? 2 : 3,
      "browser": [
        "accountKey": account, "projectMode": false, "collections": [["key": "inbox", "title": "Tasks"]],
        "items": ["first", "task", "last"].map { id in
          [
            "key": id, "title": id, "collectionKey": "inbox", "url": "https://example.com/tasks/\(id)",
            "sharedOnly": id == shared, "categories": ["important"], "actionTarget": target(account, id),
          ] as [String: Any]
        },
      ],
    ]
  }
  let items: [[String: Any]] = ["first", "task", "last"].filter { $0 != shared }.map { id in
    [
      "key": id, "title": id, "url": "https://example.com/tasks/\(id)", "sourceTitle": "Tasks", "sourceKey": "owner",
      "domain": "personal", "path": "/integrations/todos/tasks",
      "reasons": ["Important"], "actionTarget": target("owner", id),
    ]
  }
  return try JSONDecoder().decode(
    TodayFocusSnapshot.self,
    from: JSONSerialization.data(withJSONObject: [
      "version": 1, "checkedAt": "2026-11-03T00:00:00Z", "sourceCount": 2, "total": sharedTask ? 4 : 6,
      "sources": sources,
      "items": items,
      "candidates": items.map {
        ["key": $0["key"]!, "title": $0["title"]!, "source": "Tasks", "reasons": ["Important"]]
      },
    ]))
}

@Test func completionReceiptsUpdateOnlyTheExactAccountAndUndoRestoresCountsAndRowPosition() throws {
  let original = try completionSnapshot()
  let target = try #require(original.sources[0].browser?.items[1].actionTarget)
  let receipt = IntegrationPresentation.Entity(
    key: "receipt", id: "task", title: "task", active: false, personal: true,
    status: "completed", statusCategory: "done", sourceRef: target.item.sourceRef)
  let completed = original.applyingCompletion(to: target, receipt: receipt)
  #expect(completed.total == 5 && completed.sources.map(\.count) == [2, 3])
  #expect(completed.sources[0].browser?.items.map(\.key) == ["first", "last"])
  #expect(completed.sources[1].browser == original.sources[1].browser)
  #expect(completed.items.map(\.key) == ["first", "last"] && completed.candidates.map(\.key) == ["first", "last"])
  // This also represents a new server snapshot that no longer contains the completed row.
  let restored = completed.applyingCompletion(to: target, receipt: target.item, restoringFrom: original)
  #expect(restored.total == 6 && restored.sources.map(\.count) == [3, 3])
  #expect(restored.sources[0].browser?.items.map(\.key) == ["first", "task", "last"])
  #expect(restored.sources[1].browser == original.sources[1].browser)
  #expect(
    restored.items.map(\.key) == ["first", "task", "last"]
      && restored.candidates.map(\.key) == ["first", "task", "last"])
  #expect(restored.sources[0].browser?.items[1].actionTarget?.item.status == "inProgress")
  #expect(restored.sources[0].integrationId == "todos" && restored.sources[0].domain == "personal")
  #expect(restored.items[1].url == "https://example.com/tasks/task" && restored.items[1].domain == "personal")
  let repeated = restored.applyingCompletion(to: target, receipt: target.item, restoringFrom: original)
  #expect(repeated.total == 6 && repeated.sources[0].browser?.items.count == 3)
}

@Test func completionRestorationCannotInsertOldAccountRowsIntoAnotherAccount() throws {
  let original = try completionSnapshot()
  let target = try #require(original.sources[0].browser?.items[1].actionTarget)
  let otherAccount = TodayFocusSnapshot(
    version: original.version, checkedAt: original.checkedAt, sourceCount: 1, total: 3,
    sources: [original.sources[1]], items: [], candidates: [])
  let restored = otherAccount.applyingCompletion(to: target, receipt: target.item, restoringFrom: original)
  #expect(restored.total == 3 && restored.sources[0].browser == original.sources[1].browser)
  #expect(restored.items.isEmpty && restored.candidates.isEmpty)
}

@Test func sharedOnlyRemovalAndUndoLeavePersonalCountsUntouched() throws {
  let original = try completionSnapshot(sharedTask: true)
  let target = try #require(original.sources[0].browser?.items[1].actionTarget)
  let receipt = IntegrationPresentation.Entity(
    key: "receipt", id: "task", title: "task", active: false, personal: false,
    status: "deleted", statusCategory: "done", sourceRef: target.item.sourceRef)
  let removed = original.applyingCompletion(to: target, receipt: receipt)
  #expect(removed.sources[0].browser?.items.map(\.key) == ["first", "last"])
  #expect(removed.total == 4 && removed.sources[0].count == 2)
  let restored = removed.applyingCompletion(to: target, receipt: target.item, restoringFrom: original)
  #expect(restored.total == 4 && restored.sources[0].count == 2)
  #expect(restored.sources[0].browser?.items[1].sharedOnly == true)
}

@Test func personalTaskAcrossViewsChangesTheTotalOnlyOnce() throws {
  let snapshot = try completionSnapshot()
  let source = snapshot.sources[0]
  let second = TodayFocusSnapshot.Source(
    key: "second", integrationId: source.integrationId, domain: source.domain, title: source.title,
    sectionTitle: "All", path: source.path, state: source.state, complete: true, cached: false, count: 3,
    icon: nil, accountLabel: nil, browser: source.browser)
  let original = TodayFocusSnapshot(
    version: 1, checkedAt: snapshot.checkedAt, sourceCount: 2, total: 3,
    sources: [source, second], items: snapshot.items, candidates: snapshot.candidates)
  let target = try #require(source.browser?.items[1].actionTarget)
  let receipt = IntegrationPresentation.Entity(
    key: "receipt", id: "task", title: "task", active: false, personal: true,
    status: "completed", statusCategory: "done", sourceRef: target.item.sourceRef)
  let completed = original.applyingCompletion(to: target, receipt: receipt)
  #expect(completed.total == 2 && completed.sources.map(\.count) == [2, 2])
  #expect(completed.applyingCompletion(to: target, receipt: receipt).total == 2)
  let restored = completed.applyingCompletion(to: target, receipt: target.item, restoringFrom: original)
  #expect(restored.total == 3 && restored.sources.map(\.count) == [3, 3])
}
