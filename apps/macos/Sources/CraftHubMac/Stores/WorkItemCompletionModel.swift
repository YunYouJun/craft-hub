import CraftHubMacCore
import CryptoKit
import Foundation
import Observation

extension WorkItemActionTarget {
  var isCloudTodo: Bool { item.sourceRef?.providerId == "yunlefun-todo" }
  var canEditSharedTodo: Bool {
    isCloudTodo && !readOnly && item.archived != true && item.sourceRef?.containerId.hasPrefix("shared:") == true
      && item.metadata?["membershipInstanceId"] != nil && item.metadata?["todoVersion"] != nil
      && item.statusUpdateAvailable == true
  }
  var canDeleteCloudTodo: Bool {
    if canEditSharedTodo { return item.metadata?["canDelete"] == .bool(true) }
    return isCloudTodo && !readOnly && item.archived != true
      && item.sourceRef?.containerId.hasPrefix("shared:") == false
      && item.statusUpdateAvailable == true && item.metadata?["todoVersion"] != nil
  }
  var personalCompletion: Bool {
    item.sourceRef?.kind == "todo" && item.metadata?["personalCompletion"] == .bool(true)
  }
  func matchesPersonalCompletion(_ receipt: IntegrationPresentation.Entity) -> Bool {
    receipt.id == item.id && receipt.sourceRef == item.sourceRef && receipt.archived != true
      && !receipt.active && receipt.statusCategory == "done"
  }

  /// A definite rejection needs no readback and must not leave other tasks blocked.
  static func writeRejection(_ error: Error) -> String? {
    guard case RuntimeAPIError.rejected(let code, let message) = error, (400..<500).contains(code), code != 408 else {
      return nil
    }
    return message
  }

  /// A lost write response permits one scoped read, never a second write.
  @MainActor func verifiedPersonalCompletion(
    client: RuntimeAPIClient, get: String?, after failure: Error
  ) async throws -> IntegrationPresentation {
    guard personalCompletion, let ref = item.sourceRef, ref.instanceId == integrationId, let get,
      Self.writeRejection(failure) == nil, !Task.isCancelled, !(failure is CancellationError),
      (failure as? URLError)?.code != .cancelled
    else { throw failure }
    let input: [String: IntegrationValue] = [
      "itemId": .string(ref.itemId), "sourceRef": ref.input, "locale": .string(L10n.text.chinese ? "zh-CN" : "en"),
    ]
    guard
      let result = try? await client.integrationPresentation(
        integration: integrationId, action: get, project: projectId, input: input,
        reviewedAction: ["operation": "work-items.get", "effect": "remote-read"]),
      result.kind == "entity", let current = result.entity, matchesPersonalCompletion(current)
    else { throw failure }
    return result
  }
  var showsCompletion: Bool {
    (isCloudTodo && item.statusUpdateAvailable != false)
      || (personalCompletion && item.active && item.statusUpdateAvailable == true)
  }
  var canCompleteInline: Bool {
    showsCompletion && !readOnly && item.active && item.archived != true && item.statusUpdateAvailable == true
      && !(item.status ?? "").isEmpty
  }
  func replacingItem(_ item: IntegrationPresentation.Entity) -> Self {
    Self(
      integrationId: integrationId, projectId: projectId, item: item, readOnly: readOnly,
      accountKey: accountKey, connectionCacheKey: connectionCacheKey, connectionInput: connectionInput)
  }
}

/// Single-task writes use the runtime's existing confirmation contract. The circle click is the confirmation.
@MainActor @Observable final class WorkItemCompletionModel {
  struct Notice {
    let target: WorkItemActionTarget
    let receipt: IntegrationPresentation.Entity
  }
  private(set) var notice: Notice?
  private(set) var error: String?
  private(set) var processing = false
  private(set) var uncertain = false
  private(set) var activeTarget: WorkItemActionTarget?
  @ObservationIgnored var canStart: () -> Bool = { true }
  @ObservationIgnored var completed: ((WorkItemActionTarget, IntegrationPresentation.Entity, Bool) -> Void)?
  @ObservationIgnored private var client: RuntimeAPIClient?
  @ObservationIgnored private var generation = UUID()
  @ObservationIgnored private var revision = 0
  var pending: Bool { processing || uncertain }

  func connect(_ client: RuntimeAPIClient?) {
    generation = UUID()
    self.client = client
    notice = nil
    error = nil
    processing = false
    uncertain = false
    activeTarget = nil
  }

  func invalidate() {
    revision += 1
    notice = nil
  }

  func invalidateAccountState() {
    generation = UUID()
    revision += 1
    notice = nil
    error = nil
    processing = false
    uncertain = false
    activeTarget = nil
  }

  func complete(_ target: WorkItemActionTarget) async {
    guard target.canCompleteInline else { return }
    await update(target, undoing: false)
  }

  @ObservationIgnored var refreshAfterChange: (() async -> Void)?

  func renameTask(_ target: WorkItemActionTarget, title: String) async {
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard target.canEditSharedTodo, !name.isEmpty, name != target.item.title else { return }
    await update(target, undoing: false, newTitle: name)
  }

  func deleteTask(_ target: WorkItemActionTarget) async {
    guard target.canDeleteCloudTodo else { return }
    await update(target, undoing: false, deleting: true)
  }

  func undo() async {
    guard let notice, notice.target.isCloudTodo else { return }
    await update(notice.target.replacingItem(notice.receipt), undoing: true)
  }

  private func update(_ target: WorkItemActionTarget, undoing: Bool, deleting: Bool = false, newTitle: String? = nil)
    async
  {
    let operation =
      deleting ? "work-items.delete" : (newTitle == nil ? "work-items.update-status" : "work-items.rename")
    guard let client, !pending, canStart(), !target.readOnly, target.showsCompletion,
      let ref = target.item.sourceRef, let previousStatus = target.item.status,
      !previousStatus.isEmpty, !undoing || notice != nil
    else { return }
    let token = generation
    let epoch = revision
    let original = undoing ? notice!.target : target
    processing = true
    activeTarget = target
    error = nil
    var sent = false
    defer {
      if token == generation {
        processing = false
        if !uncertain { activeTarget = nil }
      }
    }
    do {
      let catalog = try await client.nativeIntegrations()
      try check(token, epoch)
      let actions = try resolve(catalog, integration: target.integrationId, operation: operation)
      let connection = try await client.integrationPresentation(
        integration: target.integrationId, action: actions.connection, project: target.projectId,
        input: target.connectionInput,
        reviewedAction: ["operation": "connection.status", "effect": "remote-read"])
      try check(token, epoch)
      guard connection.kind == "connection", let status = connection.connection, status.connected,
        target.connectionCacheKey == nil || status.session?.cacheKey == target.connectionCacheKey
      else { throw CompletionFailure.accountChanged }
      if let expected = target.accountKey {
        let account = SHA256.hash(data: Data(ref.accountId.utf8)).map { String(format: "%02x", $0) }.joined()
        guard account == expected else { throw CompletionFailure.accountChanged }
      }
      // Re-read declarations after account verification; providers with workflow transitions never use this shortcut.
      let current = try await client.nativeIntegrations()
      try check(token, epoch)
      guard try resolve(current, integration: target.integrationId, operation: operation) == actions else {
        throw CompletionFailure.unavailable
      }
      var input = target.item.workItemInput
      if let newTitle {
        input["newTitle"] = .string(newTitle)
      } else if !deleting {
        input["statusCategory"] = .string(undoing ? "open" : "done")
      }
      input["currentStatus"] = .string(previousStatus)
      input["title"] = .string(target.item.title)
      input["locale"] = .string(L10n.text.chinese ? "zh-CN" : "en")
      if undoing { input["status"] = .string(original.item.status!) }
      sent = true
      let result: IntegrationPresentation
      do {
        result = try await client.integrationPresentation(
          integration: target.integrationId, action: actions.update, project: target.projectId,
          input: input, confirmed: true,
          reviewedAction: ["operation": operation, "effect": "remote-write"])
      } catch {
        try check(token, epoch)
        guard operation == "work-items.update-status", !undoing else { throw error }
        result = try await target.verifiedPersonalCompletion(client: client, get: actions.get, after: error)
      }
      try check(token, epoch)
      guard result.kind == "entity", let receipt = result.entity, receipt.sourceRef == ref,
        target.item.refersToSameWorkItem(as: receipt)
      else { throw RuntimeAPIError.invalidResponse }
      if let newTitle {
        guard receipt.title == newTitle, receipt.status == previousStatus else { throw RuntimeAPIError.invalidResponse }
        notice = nil
        await refreshAfterChange?()
        return
      }
      if deleting {
        guard receipt.archived == true, receipt.status == "deleted", !receipt.active else {
          throw RuntimeAPIError.invalidResponse
        }
        notice = nil
        completed?(target, receipt, false)
        return
      }
      guard
        undoing
          ? receipt.status == original.item.status && receipt.active
          : target.personalCompletion
            ? target.matchesPersonalCompletion(receipt) : !receipt.active && receipt.status == "completed"
      else { throw RuntimeAPIError.invalidResponse }
      let updated = target.item.merging(receipt)
      notice = undoing ? nil : Notice(target: original, receipt: updated)
      completed?(original, updated, undoing)
    } catch {
      guard token == generation else { return }
      // A rejected request has a definite outcome. Transport errors and unverified receipts may have written.
      let rejection = WorkItemActionTarget.writeRejection(error)
      uncertain = sent && rejection == nil
      if uncertain {
        notice = nil
        self.error = L10n.text.copy(
          "结果暂无法确认，请刷新来源并核对待办状态。",
          "The result is uncertain. Refresh the source and check the task status.")
      } else {
        self.error = rejection ?? (error as? CompletionFailure)?.message ?? error.localizedDescription
      }
    }
  }

  func acknowledgeUncertain() {
    guard uncertain, !processing else { return }
    uncertain = false
    activeTarget = nil
    error = nil
  }

  private struct Actions: Equatable {
    let connection: String
    let update: String
    let get: String?
  }
  private func resolve(_ catalog: NativeIntegrationCatalog, integration: String, operation: String) throws -> Actions {
    guard let contribution = catalog.integrations.first(where: { $0.id == integration }),
      !contribution.actions.contains(where: { $0.operation == "work-items.transitions" }),
      let connection = contribution.actions.first(where: {
        $0.operation == "connection.status" && $0.effect == "remote-read" && $0.effectiveConfirmation == "never"
      }),
      let update = contribution.actions.first(where: {
        $0.operation == operation && $0.effect == "remote-write"
          && $0.effectiveConfirmation == "always"
      })
    else { throw CompletionFailure.unavailable }
    let get = contribution.actions.first {
      $0.operation == "work-items.get" && $0.effect == "remote-read" && $0.effectiveConfirmation == "never"
    }?.id
    return Actions(connection: connection.id, update: update.id, get: get)
  }
  private func check(_ token: UUID, _ epoch: Int) throws {
    guard token == generation, epoch == revision, !Task.isCancelled else { throw CancellationError() }
  }
  private enum CompletionFailure: Error {
    case accountChanged, unavailable
    @MainActor var message: String {
      switch self {
      case .accountChanged:
        L10n.text.copy("来源账号已变化，请刷新后重试。", "The source account changed. Refresh before continuing.")
      case .unavailable:
        L10n.text.copy(
          "当前无法执行此操作，请刷新待办来源。", "This action is unavailable. Refresh the task source.")
      }
    }
  }
}
