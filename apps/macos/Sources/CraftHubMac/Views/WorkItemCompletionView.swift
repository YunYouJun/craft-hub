import CraftHubMacCore
import SwiftUI

struct WorkItemCompletionButton: View {
  let target: WorkItemActionTarget
  let actions: WorkItemQuickActionsModel
  private var text: L10n { .text }
  private var processing: Bool {
    actions.completion.processing && actions.completion.activeTarget?.item.sourceRef == target.item.sourceRef
  }
  var body: some View {
    Button {
      Task { await actions.completion.complete(target) }
    } label: {
      ZStack {
        Image(systemName: processing && target.personalCompletion ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 18)).opacity(processing && !target.personalCompletion ? 0 : 1)
          .foregroundStyle(processing ? Color.accentColor : Color.secondary)
        if processing && !target.personalCompletion { ProgressView().controlSize(.small).scaleEffect(0.7) }
      }.frame(width: 24, height: 24).contentShape(Rectangle())
    }
    .buttonStyle(.plain).foregroundStyle(.secondary)
    .disabled(actions.pending || !target.canCompleteInline)
    .accessibilityLabel(
      (target.personalCompletion
        ? text.copy("只完成我的部分：", "Complete my part of ") : text.copy("完成：", "Complete: ")) + target.item.title
    )
    .help(
      target.canCompleteInline
        ? (target.personalCompletion
          ? text.copy("只完成我的部分", "Complete My Part Only") : text.copy("标记为已完成", "Mark as Completed"))
        : target.readOnly
          ? text.copy("这是缓存快照，刷新来源后可完成待办。", "Refresh this cached snapshot to complete tasks.")
          : text.copy("完成待办需要写入权限。", "Completion requires write access."))
  }
}

struct WorkItemCompletionBanner: View {
  let model: WorkItemCompletionModel
  private var text: L10n { .text }
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let notice = model.notice {
        HStack(spacing: 12) {
          Label(
            (notice.target.personalCompletion
              ? text.copy("我的部分已完成：", "Completed my part of ") : text.copy("已完成：", "Completed: "))
              + notice.target.item.title, systemImage: "checkmark.circle"
          )
          .lineLimit(2).textSelection(.enabled)
          Spacer(minLength: 8)
          if notice.target.isCloudTodo {
            Button(text.copy("撤销", "Undo")) { Task { await model.undo() } }
              .buttonStyle(.borderless).disabled(model.pending)
          }
        }
      }
      if let error = model.error {
        Text(error).foregroundStyle(.red).textSelection(.enabled)
        if model.uncertain {
          HStack(spacing: 12) {
            Button(text.copy("已核对待办状态", "I Checked the Task")) { model.acknowledgeUncertain() }
              .buttonStyle(.borderless).disabled(model.processing)
          }
        }
      }
    }
    .font(.callout)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, NativePageLayout.horizontalInset)
    .padding(.vertical, model.notice != nil || model.error != nil ? 10 : 0)
    .accessibilityElement(children: .contain)
  }
}
