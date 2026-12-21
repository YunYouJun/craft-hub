import SwiftUI
import YunleAccountHost
import YunleAccountUI
import YunleAuth

struct SidebarAccountBar: View {
  @Environment(YunleAccountPlugin.self) private var account: YunleAccountPlugin?
  let open: (SettingsPane) -> Void
  private var text: L10n { .text }

  var body: some View {
    let profile = SidebarProfile(snapshot: account?.snapshot, text: text)
    VStack(spacing: 6) {
      Divider().padding(.horizontal, 6)
      HStack(spacing: 4) {
        Button {
          open(.account)
        } label: {
          HStack(spacing: 8) {
            YunleAccountAvatar(
              urlString: profile.avatar, size: 28, isAuthenticated: profile.signedIn,
              fallbackText: profile.initial
            ).id(profile.avatar)
            Text(profile.title).lineLimit(1).truncationMode(.tail)
          }
          .padding(.horizontal, 5)
          .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
          .contentShape(Rectangle())
        }
        .help(text.copy("账号与个人云", "Account & Cloud"))
        Button {
          open(.general)
        } label: {
          Image(systemName: "gearshape").font(.system(size: 16))
            .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .accessibilityLabel(text.settings)
        .help(text.copy("设置 (⌘,)", "Settings (⌘,)"))
      }
      .buttonStyle(.borderless)
      .foregroundStyle(.primary)
    }
    .padding(.horizontal, 10)
    .padding(.bottom, 8)
  }
}

struct SidebarProfile {
  let title: String
  let avatar: String?
  let initial: String?
  let signedIn: Bool

  init(snapshot: AuthSnapshot?, text: L10n) {
    signedIn = snapshot?.status == .authenticated
    let name = snapshot?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    avatar = signedIn ? snapshot?.avatarURL : nil
    initial = signedIn ? name.first.map { String($0).uppercased() } : nil
    if signedIn {
      title = name.isEmpty ? text.copy("我的账号", "My Account") : name
    } else {
      title = snapshot?.status == .reauthRequired ? text.copy("重新登录", "Sign In Again") : text.copy("未登录", "Signed Out")
    }
  }
}
