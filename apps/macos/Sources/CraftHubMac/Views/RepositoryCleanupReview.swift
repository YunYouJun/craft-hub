import CraftHubMacCore
import SwiftUI

struct RepositoryCleanupReview: View {
  let plan: RepositoryCleanup
  let move: (Bool) -> Void
  @State private var accepted = false
  @Environment(\.dismiss) private var dismiss
  private var text: L10n { .text }

  private func reason(_ key: String) -> String {
    switch key {
    case "changes": text.copy("存在未提交、未跟踪或跳过检查的文件", "Uncommitted, untracked or unchecked files")
    case "stash": text.copy("有未处理的 Git 储藏", "Saved Git stashes")
    case "local-commits":
      text.copy(
        "有 \(plan.localCommits) 个提交不在远端跟踪分支中", "\(plan.localCommits) commits absent from remote-tracking branches")
    case "linked": text.copy("存在关联工作树、嵌套仓库或进行中的 Git 操作", "Linked worktrees, nested repositories or Git operations")
    case "registered": text.copy("请先从项目列表移除此目录下的项目", "Remove registered projects under this path first")
    case "no-upstream": text.copy("没有可核对的上游分支", "No upstream to compare")
    case "in-use": text.copy("应用正在使用此目录", "Directory used by the app")
    default: text.copy("无法确认仓库状态", "Unknown repository state")
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Label(text.copy("清理检查", "Review Cleanup"), systemImage: "trash").font(.title2.bold())
      Text(plan.path).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      Text("\(plan.head.prefix(9)) · \(plan.upstream)").foregroundStyle(.secondary)
      Text(
        text.copy(
          "仅核对本地远端跟踪分支，未联网验证备份。整个目录和 .git 将一起移到废纸篓，不影响远端。",
          "Checks local tracking refs only. Remote backups are unverified. The entire folder including .git moves to Trash. Remotes are unchanged."
        )
      )
      .fixedSize(horizontal: false, vertical: true)
      Text(
        text.copy(
          "未被引用的旧 Git 对象 \(plan.historyObjects) 个 · 忽略项 \(plan.ignored) 个",
          "Unreachable Git objects \(plan.historyObjects) · Ignored entries \(plan.ignored)"))
      if !plan.blockers.isEmpty {
        ForEach(plan.blockers, id: \.self) { key in
          Label(reason(key), systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
        }
      } else if plan.needsAcknowledgment {
        Toggle(
          text.copy(
            "我知道旧历史或忽略项可能只有本地副本，清空废纸篓后可能无法恢复。",
            "I understand local history or ignored files may be lost when Trash is emptied."), isOn: $accepted
        )
        .fixedSize(horizontal: false, vertical: true)
      } else {
        Label(
          text.copy("未发现待提交改动或本地独有提交", "No pending changes or local-only commits found"),
          systemImage: "checkmark.circle")
      }
      HStack {
        Spacer()
        Button(text.copy("取消", "Cancel")) { dismiss() }.keyboardShortcut(.cancelAction)
        Button(text.copy("移到废纸篓", "Move to Trash"), role: .destructive) { move(accepted) }
          .disabled(plan.review == nil || !plan.blockers.isEmpty || (plan.needsAcknowledgment && !accepted))
      }
    }.padding(22).frame(width: 540)
  }
}
