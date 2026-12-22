import SwiftUI
import YunleAccountHost
import YunleAccountUI
import YunleAuth

struct SidebarAccountBar: View {
  @Environment(YunleAccountPlugin.self) private var account: YunleAccountPlugin?
  @State private var pendingSignOut: PendingYunleSignOut?
  let cloud: NativeCloudModel
  let open: (SettingsPane) -> Void
  private var text: L10n { .text }

  var body: some View {
    let profile = SidebarProfile(snapshot: account?.snapshot, text: text)
    VStack(spacing: 6) {
      Divider().padding(.horizontal, 6)
      HStack(spacing: 4) {
        SidebarAccountMenu(title: profile.title) {
          YunleAccountAvatar(
            urlString: profile.avatar, size: 28, isAuthenticated: profile.signedIn,
            fallbackText: profile.initial
          ).id(profile.avatar)
        } actions: {
          Button {
            open(.account)
          } label: {
            Label(text.copy("账号设置", "Account Settings"), systemImage: "person.crop.circle")
          }
          YunleAccountManagementLink()
          Divider()
          Button {
            open(.cloud)
          } label: {
            Label("\(SettingsPane.cloud.title) · \(cloud.stateTitle)", systemImage: SettingsPane.cloud.symbol)
          }
          if let account {
            Divider()
            accountActions(account)
              .disabled(account.isBusy || account.snapshot.busy)
          }
        }
        .help(text.copy("账号菜单", "Account Menu"))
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
    .modifier(YunleSignOutConfirmation(model: account, pendingSignOut: $pendingSignOut))
  }

  @ViewBuilder private func accountActions(_ account: YunleAccountPlugin) -> some View {
    let status = account.snapshot.status
    let switching = status == .authenticated
    Button {
      Task {
        await account.signIn(mode: switching ? .switchAccount : .standard)
        if account.errorMessage != nil { open(.account) }
      }
    } label: {
      if switching {
        Label(text.copy("切换账号…", "Switch Account…"), systemImage: "person.2")
      } else if status == .reauthRequired {
        Label(text.copy("重新登录…", "Sign In Again…"), systemImage: "arrow.clockwise")
      } else {
        Label(text.copy("登录云乐坊…", "Sign In with YunLeFun…"), systemImage: "person.badge.plus")
      }
    }
    if status != .guest {
      Button {
        pendingSignOut = PendingYunleSignOut(account.snapshot)
      } label: {
        Label(text.copy("退出登录…", "Sign Out…"), systemImage: "rectangle.portrait.and.arrow.right")
      }
      .disabled(PendingYunleSignOut(account.snapshot) == nil)
    }
  }
}

struct SidebarAccountMenu<Avatar: View, Actions: View>: View {
  let title: String
  @ViewBuilder let avatar: Avatar
  @ViewBuilder let actions: Actions

  var body: some View {
    Menu {
      actions
    } label: {
      HStack(spacing: 8) {
        avatar
        Text(title).lineLimit(1).truncationMode(.tail)
        Spacer(minLength: 0)
        Image(systemName: "chevron.down").font(.caption2.bold()).accessibilityHidden(true)
      }
      .padding(.horizontal, 5)
      .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
      .contentShape(Rectangle())
    }
    // A borderless menu uses the source image size and ignores the avatar's SwiftUI frame.
    .menuStyle(.button)
    .buttonStyle(.plain)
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
