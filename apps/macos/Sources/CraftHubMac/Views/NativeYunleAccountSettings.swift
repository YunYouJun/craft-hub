import SwiftUI
import YunleAccountHost
import YunleAuth

struct YunleAccountManagementLink: View {
  var body: some View {
    Link(destination: URL(string: "https://www.yunle.fun/settings")!) {
      Label(L10n.text.copy("管理云乐坊账号", "Manage YunLeFun Account"), systemImage: "arrow.up.right.square")
    }
  }
}

struct PendingYunleSignOut {
  let uid: String
  let sessionID: String
  let label: String

  init?(_ snapshot: AuthSnapshot) {
    guard let uid = snapshot.uid, !uid.isEmpty,
      let sessionID = snapshot.sessionID, !sessionID.isEmpty
    else { return nil }
    self.uid = uid
    self.sessionID = sessionID
    label = snapshot.displayName ?? uid
  }
}

struct NativeYunleAccountSettings: View {
  @Bindable var model: YunleAccountPlugin
  @State private var pendingSignOut: PendingYunleSignOut?
  private var text: L10n { .text }

  var body: some View {
    Section(text.copy("云乐坊账号", "YunLeFun Account")) {
      LabeledContent(text.copy("登录状态", "Status"), value: statusTitle)
      if let displayName = model.snapshot.displayName, !displayName.isEmpty {
        LabeledContent(text.copy("账号", "Account"), value: displayName).textSelection(.enabled)
      }
      if let uid = model.snapshot.uid, !uid.isEmpty {
        LabeledContent("UID", value: uid).font(.caption.monospaced()).textSelection(.enabled)
      }
      YunleAccountManagementLink()
      LabeledContent("Client ID", value: model.config.clientID).font(.caption.monospaced()).textSelection(.enabled)
      if let error = model.errorMessage, !error.isEmpty {
        NativeErrorView(message: error)
      }
      Text(
        text.copy(
          "通过云乐坊官方 OAuth 2.1 + PKCE 原生授权登录，令牌保存在 macOS 钥匙串中，用于云待办同步与快速记录。",
          "Signs in with YunLeFun OAuth 2.1 + PKCE via system browser session; tokens are stored in macOS Keychain for YunLeFun To-Do sync and Quick Capture."
        )
      )
      .font(.caption)
      .foregroundStyle(.secondary)
      HStack {
        if model.snapshot.status != .guest && (model.isBusy || model.snapshot.busy) {
          ProgressView().controlSize(.small)
        }
        switch model.snapshot.status {
        case .guest:
          YunleLoginButtons(account: model)
        case .reauthRequired:
          Button(text.copy("重新授权云乐坊账号…", "Re-sign in with YunLeFun…")) {
            Task { await model.signIn(mode: .standard) }
          }
          Button(text.copy("退出登录…", "Sign Out…")) {
            pendingSignOut = PendingYunleSignOut(model.snapshot)
          }
        case .authenticated:
          Button(text.copy("切换账号…", "Switch Account…")) {
            Task { await model.signIn(mode: .switchAccount) }
          }
          Button(text.copy("退出登录…", "Sign Out…")) {
            pendingSignOut = PendingYunleSignOut(model.snapshot)
          }
        }
      }
      .disabled(model.isBusy || model.snapshot.busy)
    }
    .modifier(YunleSignOutConfirmation(model: model, pendingSignOut: $pendingSignOut))
  }

  private var statusTitle: String {
    switch model.snapshot.status {
    case .guest:
      return text.copy("未登录", "Signed Out")
    case .authenticated:
      return text.copy("已登录", "Signed In")
    case .reauthRequired:
      return text.copy("需要重新登录", "Re-authentication Required")
    }
  }
}

struct YunleLoginButtons: View {
  let account: YunleAccountPlugin
  private var text: L10n { .text }

  var body: some View {
    HStack {
      Button(text.copy("使用已有账号", "Continue with Existing Account")) {
        Task { await account.signIn() }
      }
      .buttonStyle(.borderedProminent)
      Button(text.copy("登录其他账号…", "Sign In with Another Account…")) {
        Task { await account.signIn(mode: .switchAccount) }
      }
      if account.isBusy || account.snapshot.busy {
        ProgressView().controlSize(.small)
      }
    }
    .disabled(account.isBusy || account.snapshot.busy)
  }
}

struct YunleSignOutConfirmation: ViewModifier {
  let model: YunleAccountPlugin?
  @Binding var pendingSignOut: PendingYunleSignOut?
  private var text: L10n { .text }

  func body(content: Content) -> some View {
    content
      .confirmationDialog(
        text.copy("退出云乐坊账号？", "Sign out of YunLeFun Account?"),
        isPresented: Binding(
          get: { pendingSignOut != nil },
          set: { isPresented in
            if !isPresented { pendingSignOut = nil }
          }),
        titleVisibility: .visible,
        presenting: pendingSignOut
      ) { target in
        Button(text.copy("退出登录", "Sign Out"), role: .destructive) {
          pendingSignOut = nil
          Task { await model?.signOut(expectedUID: target.uid, expectedSessionId: target.sessionID) }
        }
      } message: { target in
        Text(
          text.copy(
            "将清除账号 \(target.label) 在本机钥匙串中的云乐坊授权令牌并断开云待办同步；重新登录后即可恢复。",
            "Clears the YunLeFun OAuth session for \(target.label) from macOS Keychain and disconnects YunLeFun To-Do sync until you sign in again."
          ))
      }
  }
}
