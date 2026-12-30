import CraftHubMacCore
import CryptoKit
import Foundation
import Testing

@testable import CraftHubMac

actor CompletionFixture {
  var personal = false
  var detailStatus = "inProgress"
  var readConfirmation = "never"
  func usePersonalProvider(detailStatus: String = "inProgress", readConfirmation: String = "never") {
    personal = true
    self.detailStatus = detailStatus
    self.readConfirmation = readConfirmation
  }
  var requests: [URLRequest] = []
  var account = "session"
  var workflow = false
  var writable = true
  var failWrite = false
  var rejectWrite: Int?
  var wrongReceipt = false
  var status = "inProgress"
  var holdWrite = false
  var waiter: CheckedContinuation<Void, Never>?
  func configure(
    account: String = "session", workflow: Bool = false, writable: Bool = true,
    failWrite: Bool = false, rejectWrite: Int? = nil, wrongReceipt: Bool = false, holdWrite: Bool = false
  ) {
    self.account = account
    self.workflow = workflow
    self.writable = writable
    self.failWrite = failWrite
    self.rejectWrite = rejectWrite
    self.wrongReceipt = wrongReceipt
    self.holdWrite = holdWrite
  }
  func release() {
    waiter?.resume()
    waiter = nil
  }
  func response(_ request: URLRequest) async throws -> (Data, URLResponse) {
    requests.append(request)
    let action = request.url!.lastPathComponent
    var code = 200
    let json: [String: Any]
    if action == "integrations" {
      var actions: [[String: Any]] = [
        [
          "id": "connection", "title": "Connection", "operation": "connection.status", "effect": "remote-read",
          "effectiveConfirmation": "never",
        ],
        [
          "id": "rename", "title": "Rename", "operation": "work-items.rename", "effect": "remote-write",
          "effectiveConfirmation": "always",
        ],
        [
          "id": "delete", "title": "Delete", "operation": "work-items.delete", "effect": "remote-write",
          "effectiveConfirmation": "always",
        ],
        [
          "id": "status", "title": "Complete", "operation": "work-items.update-status", "effect": "remote-write",
          "effectiveConfirmation": writable ? "always" : "never",
        ],
      ]
      if personal {
        actions.append([
          "id": "get", "title": "Read", "operation": "work-items.get", "effect": "remote-read",
          "effectiveConfirmation": readConfirmation,
        ])
      }
      if workflow {
        actions.append([
          "id": "transitions", "title": "Workflow", "operation": "work-items.transitions", "effect": "remote-read",
          "effectiveConfirmation": "never",
        ])
      }
      // The shipped To Do provider has no work-items.get operation.
      json = ["integrations": [["id": "todos", "actions": actions, "views": []]], "diagnostics": []]
    } else if action == "connection" {
      var connection: [String: Any] = ["connected": true]
      if !personal { connection["session"] = ["cacheKey": account] }
      json = ["version": 1, "kind": "connection", "connection": connection]
    } else if action == "rename" {
      var receipt = completionEntity(container: "shared:list")
      receipt["title"] = "Revised"
      json = ["version": 1, "kind": "entity", "entity": receipt]
    } else if action == "delete" {
      var receipt = completionEntity(status: "deleted", container: wrongReceipt ? "other" : "inbox")
      receipt["archived"] = true
      receipt["active"] = false
      json = ["version": 1, "kind": "entity", "entity": receipt]
    } else if action == "get" {
      let verifying = !writes.isEmpty && (failWrite || rejectWrite != nil)
      let state = verifying ? detailStatus : "inProgress"
      var detail = completionEntity(
        status: state == "archived" ? "completed" : state,
        container: wrongReceipt && verifying ? "other" : "inbox", personal: true)
      if state == "archived" { detail["archived"] = true }
      if state == "denied" { code = 403 }
      json = ["version": 1, "kind": "entity", "entity": detail]
    } else if action == "open" {
      json = ["destination": "application"]
    } else {
      if holdWrite { await withCheckedContinuation { waiter = $0 } }
      if failWrite { throw URLError(.timedOut) }
      if let rejectWrite {
        code = rejectWrite
        json = ["error": "Write access is required"]
      } else {
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
        let input = body["input"] as! [String: Any]
        status = input["statusCategory"] as? String == "done" ? "completed" : input["status"] as! String
        json = [
          "version": 1, "kind": "entity",
          "entity": completionEntity(
            status: personal && wrongReceipt ? "inProgress" : status,
            container: !personal && wrongReceipt ? "other-list" : "inbox", personal: personal),
        ]
      }
    }
    return (
      try JSONSerialization.data(withJSONObject: json),
      HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: nil)!
    )
  }
  var writes: [URLRequest] { requests.filter { $0.url!.lastPathComponent == "status" } }
}

func completionEntity(status: String = "inProgress", container: String = "inbox", personal: Bool = false) -> [String:
  Any]
{
  [
    "key": "opaque", "id": "task", "title": "Review release", "active": status != "completed", "personal": true,
    "metadata": ["personalCompletion": personal],
    "status": personal && status == "completed" ? "finished" : status,
    "statusCategory": status == "completed" ? "done" : "active", "statusUpdateAvailable": true,
    "sourceRef": [
      "providerId": personal ? "example-task" : "yunlefun-todo", "instanceId": "todos", "accountId": "owner",
      "containerId": container,
      "kind": personal ? "todo" : "task", "itemId": "task",
    ],
  ]
}

func completionTarget(readOnly: Bool = false, writable: Bool = true, sharedDelete: Bool? = nil) throws
  -> WorkItemActionTarget
{
  var json = completionEntity(container: sharedDelete == nil ? "inbox" : "shared:list")
  var metadata: [String: Any] = ["todoVersion": 3]
  if let sharedDelete {
    metadata["membershipInstanceId"] = "current"
    metadata["canDelete"] = sharedDelete
  }
  json["metadata"] = metadata
  json["statusUpdateAvailable"] = writable
  return WorkItemActionTarget(
    integrationId: "todos",
    item: try JSONDecoder().decode(
      IntegrationPresentation.Entity.self, from: JSONSerialization.data(withJSONObject: json)),
    readOnly: readOnly, accountKey: SHA256.hash(data: Data("owner".utf8)).map { String(format: "%02x", $0) }.joined(),
    connectionCacheKey: "session")
}

@MainActor func completionModel(_ fixture: CompletionFixture) throws -> WorkItemQuickActionsModel {
  let token = String(repeating: "a", count: 64)
  let connection = try RuntimeConnection(
    handshake: JSONSerialization.data(withJSONObject: [
      "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(token)", "nativeApiToken": token,
    ]))
  let model = WorkItemQuickActionsModel()
  model.connect(RuntimeAPIClient(connection: connection, transport: { try await fixture.response($0) }))
  return model
}

@MainActor @Test func nativeCompletionWritesOnceWithoutOpeningASheetAndUndoRestoresNativeStatus() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  var receipts: [String?] = []
  model.completed = { _, item, _ in receipts.append(item.status) }
  await model.complete(try completionTarget())
  #expect(actions.target == nil && model.notice?.target.item.status == "inProgress")
  #expect(receipts == ["completed"])
  let write = try #require(await fixture.writes.first)
  let body = try JSONSerialization.jsonObject(with: write.httpBody!) as! [String: Any]
  #expect(body["confirmed"] as? Bool == true)
  #expect(
    body["reviewedAction"] as? [String: String] == ["operation": "work-items.update-status", "effect": "remote-write"])
  #expect(write.url?.path == "/api/integrations/todos/actions/status")
  #expect((body["input"] as? [String: Any])?["statusCategory"] as? String == "done")
  await model.undo()
  #expect(model.notice == nil && receipts == ["completed", "inProgress"])
  #expect(await fixture.writes.count == 2)
  #expect(
    await fixture.requests.allSatisfy {
      !$0.url!.path.contains("workbench/today") && $0.url!.lastPathComponent != "get"
    })
}

@MainActor @Test func nativeCompletionRejectsReadOnlyWorkflowAndChangedAccountBeforeWriting() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  await model.complete(try completionTarget(readOnly: true))
  await model.complete(try completionTarget(writable: false))
  #expect(await fixture.requests.isEmpty)
  for change in ["account", "workflow", "declaration"] {
    await fixture.configure(
      account: change == "account" ? "other" : "session", workflow: change == "workflow",
      writable: change != "declaration")
    await model.complete(try completionTarget())
    #expect(model.error != nil && !model.pending)
  }
  #expect(await fixture.writes.isEmpty)
}

@MainActor @Test func nativeCompletionKeepsFailedTasksAndBlocksAmbiguousRepetition() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  await fixture.configure(rejectWrite: 403)
  await model.complete(try completionTarget())
  #expect(model.error != nil && !model.pending && model.notice == nil)
  await fixture.configure(failWrite: true)
  await model.complete(try completionTarget())
  #expect(model.uncertain && actions.pending && model.notice == nil)
  await model.complete(try completionTarget())
  await model.undo()
  #expect(await fixture.writes.count == 2)
  model.acknowledgeUncertain()
  #expect(!actions.pending)
  await fixture.configure(wrongReceipt: true)
  await model.complete(try completionTarget())
  #expect(model.uncertain && model.notice == nil)
}

@MainActor @Test func nativeCompletionCoalescesClicksAndIgnoresRepliesFromAReplacedRuntime() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  await fixture.configure(holdWrite: true)
  let target = try completionTarget()
  let first = Task { await model.complete(target) }
  for _ in 0..<100 {
    if await fixture.waiter != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  #expect(model.pending && actions.pending)
  await model.complete(target)
  await actions.open(target)
  #expect(await fixture.writes.count == 1 && actions.target == nil)
  actions.connect(nil)
  await fixture.release()
  await first.value
  #expect(model.notice == nil && !model.pending)
}

@MainActor @Test func nativeCompletionRetainsUndoAfterARejectedReopenAndBlocksItAfterAccountChanges() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  await model.complete(try completionTarget())
  await fixture.configure(rejectWrite: 403)
  await model.undo()
  #expect(model.notice != nil && model.error != nil && !model.pending)
  await fixture.configure(account: "other-session")
  await model.undo()
  #expect(model.notice != nil && model.error != nil && !model.pending)
  #expect(await fixture.writes.count == 2)
  await fixture.configure()
  await model.undo()
  #expect(model.notice == nil && model.error == nil)
  #expect(await fixture.status == "inProgress")
}

@MainActor @Test func nativeCompletionInvalidatedDuringAWrittenRequestRequiresSourceReconciliation() async throws {
  let fixture = CompletionFixture()
  let actions = try completionModel(fixture)
  let model = actions.completion
  var received = false
  model.completed = { _, _, _ in received = true }
  await fixture.configure(holdWrite: true)
  let target = try completionTarget()
  let write = Task { await model.complete(target) }
  for _ in 0..<100 {
    if await fixture.waiter != nil { break }
    try await Task.sleep(for: .milliseconds(5))
  }
  actions.invalidate()
  await fixture.release()
  await write.value
  #expect(model.uncertain && model.notice == nil && !received)
  await model.complete(target)
  #expect(await fixture.writes.count == 1)
  model.acknowledgeUncertain()
  await actions.open(try completionTarget(readOnly: true))
  await model.complete(target)
  #expect(await fixture.writes.count == 1)
}

private func personalCompletionTarget() throws -> WorkItemActionTarget {
  let item = try JSONDecoder().decode(
    IntegrationPresentation.Entity.self, from: JSONSerialization.data(withJSONObject: completionEntity(personal: true)))
  return WorkItemActionTarget(integrationId: "todos", item: item, accountKey: try completionTarget().accountKey)
}

@MainActor @Test func personalCompletionRequiresExplicitWriteAvailability() throws {
  for writable: Bool? in [true, false, nil] {
    var json = completionEntity(personal: true)
    json["statusUpdateAvailable"] = writable
    let target = WorkItemActionTarget(
      integrationId: "todos",
      item: try JSONDecoder().decode(
        IntegrationPresentation.Entity.self, from: JSONSerialization.data(withJSONObject: json)),
      accountKey: try completionTarget().accountKey)
    #expect(target.showsCompletion == (writable == true))
    #expect(target.canCompleteInline == (writable == true))
  }
}

@MainActor @Test func personalCompletionReadsScopedDetailOnceAndNeverReopens() async throws {
  let fixture = CompletionFixture()
  await fixture.usePersonalProvider()
  let actions = try completionModel(fixture)
  let target = try personalCompletionTarget()
  await actions.open(target)
  #expect(!actions.stale && actions.canReview)
  #expect(await fixture.requests.map { $0.url!.lastPathComponent } == ["integrations", "get"])
  actions.close()
  await actions.completion.complete(target)
  #expect(actions.completion.notice?.receipt.status == "finished")
  #expect(actions.completion.notice?.receipt.statusCategory == "done")
  await actions.completion.undo()
  #expect(await fixture.writes.count == 1)
  #expect(await fixture.requests.filter { $0.url!.lastPathComponent == "connection" }.count == 1)
}

@MainActor @Test func personalCompletionChecksSourceAfterTimeoutWithoutRepeatingWrite() async throws {
  for (status, mismatch) in [
    ("completed", false), ("inProgress", false), ("completed", true), ("archived", false), ("denied", false),
  ] {
    let verified = status == "completed" && !mismatch
    let fixture = CompletionFixture()
    await fixture.usePersonalProvider(detailStatus: status)
    await fixture.configure(failWrite: true, wrongReceipt: mismatch)
    let model = try completionModel(fixture).completion
    let target = try personalCompletionTarget()
    var applied = 0
    model.completed = { _, _, _ in applied += 1 }
    await model.complete(target)
    #expect(model.uncertain == !verified)
    #expect((model.error == nil) == verified)
    #expect(applied == (verified ? 1 : 0))
    #expect(await fixture.writes.count == 1)
    let read = try #require(await fixture.requests.last)
    #expect(read.url?.lastPathComponent == "get")
    let body = try JSONSerialization.jsonObject(with: read.httpBody!) as! [String: Any]
    #expect(body["confirmed"] as? Bool == false)
    let input = try #require(body["input"] as? [String: Any])
    #expect(Set(input.keys) == ["itemId", "sourceRef", "locale"])
    #expect((input["sourceRef"] as? [String: String])?["accountId"] == "owner")
    #expect(body["reviewedAction"] as? [String: String] == ["operation": "work-items.get", "effect": "remote-read"])
  }
}

@MainActor @Test func personalCompletionSkipsUnreviewedReads() async throws {
  let fixture = CompletionFixture()
  await fixture.usePersonalProvider(detailStatus: "completed", readConfirmation: "always")
  await fixture.configure(failWrite: true)
  let model = try completionModel(fixture).completion
  await model.complete(try personalCompletionTarget())
  #expect(model.uncertain && model.notice == nil)
  #expect(await fixture.writes.count == 1)
  #expect(await fixture.requests.last?.url?.lastPathComponent == "status")
}

@MainActor @Test(arguments: [408, 502]) func personalCompletionVerifiesDetailWithoutRepeatingTheWrite(code: Int)
  async throws
{
  let fixture = CompletionFixture()
  await fixture.usePersonalProvider(detailStatus: "completed")
  await fixture.configure(rejectWrite: code)
  let actions = try completionModel(fixture)
  var applied = 0
  actions.completed = { receipt in
    #expect(receipt.statusCategory == "done")
    applied += 1
  }
  await actions.open(try personalCompletionTarget())
  actions.prepareReview()
  let review = try #require(actions.review)
  await actions.confirm(review)
  await actions.confirm(review)
  #expect(!actions.pending && actions.error == nil && applied == 1)
  #expect(await fixture.writes.count == 1)
  #expect(await fixture.requests.suffix(2).map { $0.url!.lastPathComponent } == ["status", "get"])
}

@MainActor @Test(arguments: [401, 403, 409]) func personalCompletionPermissionDenialDoesNotBlockOtherTasks(code: Int)
  async throws
{
  let fixture = CompletionFixture()
  await fixture.usePersonalProvider()
  await fixture.configure(rejectWrite: code)
  let actions = try completionModel(fixture)
  let target = try personalCompletionTarget()
  await actions.completion.complete(target)
  #expect(!actions.pending && actions.completion.error?.contains("Write access") == true)
  #expect(await fixture.requests.last?.url?.lastPathComponent == "status")
  await actions.open(target)
  actions.prepareReview()
  let review = try #require(actions.review)
  await actions.confirm(review)
  #expect(!actions.pending && actions.error?.contains("Write access") == true)
  #expect(await fixture.requests.last?.url?.lastPathComponent == "status")
}

@MainActor @Test func personalCompletionDetailRejectsAnActiveReceiptAndNeverRetries() async throws {
  let fixture = CompletionFixture()
  await fixture.usePersonalProvider()
  await fixture.configure(wrongReceipt: true)
  let actions = try completionModel(fixture)
  let target = try personalCompletionTarget()
  var applied = 0
  actions.completed = { _ in applied += 1 }
  await actions.open(target)
  actions.prepareReview()
  let review = try #require(actions.review)
  await actions.confirm(review)
  #expect(actions.uncertain && applied == 0)
  await actions.confirm(review)
  #expect(await fixture.writes.count == 1)
}

@MainActor @Test func cloudTodoLinksOnlyTargetPersonalTasks() {
  let id = UUID().uuidString
  func link(_ container: String) -> URL? {
    CloudTodoApp.link(
      for: WorkItemSourceReference(
        providerId: "yunlefun-todo", instanceId: "todos", accountId: "owner", containerId: container,
        kind: "task", itemId: id))
  }
  #expect(link("inbox")?.absoluteString == "fun.yunle.todo://open?taskId=\(id)")
  #expect(link("shared:list") == nil)
}

@MainActor @Test func cloudTodoDeletionAppliesOnlyMatchingReceiptsWithoutRefreshingAllSources() async throws {
  let fixture = CompletionFixture()
  let model = try completionModel(fixture)
  var refreshed = 0
  model.completion.refreshAfterChange = { refreshed += 1 }
  var applied: [String] = []
  model.completion.completed = { target, receipt, undoing in
    #expect(!undoing && !receipt.active && receipt.archived == true)
    #expect(receipt.sourceRef == target.item.sourceRef)
    applied.append(receipt.status ?? "")
  }
  await model.completion.deleteTask(try completionTarget(readOnly: true))
  await model.completion.deleteTask(try completionTarget(writable: false))
  #expect(await fixture.requests.isEmpty)
  await model.completion.deleteTask(try completionTarget())
  #expect(refreshed == 0)
  #expect(applied == ["deleted"])
  #expect(model.completion.notice == nil)
  let request = try #require(await fixture.requests.last)
  #expect(request.url?.lastPathComponent == "delete")
  let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
  #expect(body["confirmed"] as? Bool == true)
  #expect((body["input"] as? [String: Any])?["todoVersion"] as? Int == 3)
  await fixture.configure(wrongReceipt: true)
  await model.completion.deleteTask(try completionTarget())
  #expect(model.completion.uncertain)
  #expect(refreshed == 0)
  #expect(applied == ["deleted"])
}

@MainActor @Test func sharedTaskRenameKeepsMembershipAndDeleteUsesServerPermission() async throws {
  let fixture = CompletionFixture()
  let model = try completionModel(fixture)
  let target = try completionTarget(sharedDelete: false)
  let admin = try completionTarget(sharedDelete: true)
  #expect(admin.canDeleteCloudTodo)
  #expect(!target.canDeleteCloudTodo)
  await model.completion.deleteTask(target)
  #expect(await fixture.requests.isEmpty)
  var refreshed = 0
  model.completion.refreshAfterChange = { refreshed += 1 }
  await model.completion.renameTask(target, title: " Revised ")
  #expect(refreshed == 1)
  let request = try #require(await fixture.requests.last)
  #expect(request.url?.lastPathComponent == "rename")
  let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
  let input = try #require(body["input"] as? [String: Any])
  #expect(input["newTitle"] as? String == "Revised")
  #expect(input["membershipInstanceId"] as? String == "current")
  #expect(input["todoVersion"] as? Int == 3)
}
