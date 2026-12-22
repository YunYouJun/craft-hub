import SwiftUI
import Testing
import YunleAuth

@testable import CraftHubMac

@Test func sidebarProfileOnlyDisplaysAuthenticatedAccountData() {
  let text = L10n(chinese: true)
  var snapshot = AuthSnapshot(status: .authenticated, displayName: "  云游  ", avatarURL: "https://example.org/image.png")
  let profile = SidebarProfile(snapshot: snapshot, text: text)
  #expect(profile.title == "云游")
  #expect(profile.initial == "云")
  #expect(profile.avatar == snapshot.avatarURL)

  snapshot.status = .reauthRequired
  let expired = SidebarProfile(snapshot: snapshot, text: text)
  #expect(expired.title == "重新登录")
  #expect(expired.avatar == nil && expired.initial == nil)

  snapshot.status = .guest
  let guest = SidebarProfile(snapshot: snapshot, text: text)
  #expect(guest.title == "未登录")
  #expect(guest.avatar == nil && guest.initial == nil)
}

@Test func sidebarProfileHasAFallbackForMissingNames() {
  let text = L10n(chinese: false)
  let snapshot = AuthSnapshot(status: .authenticated, displayName: "  ")
  let profile = SidebarProfile(snapshot: snapshot, text: text)
  #expect(profile.title == "My Account" && profile.initial == nil)
  #expect(SidebarProfile(snapshot: nil, text: text).title == "Signed Out")
}

@Test func signOutConfirmationRequiresAndPreservesTheSelectedSession() throws {
  var snapshot = AuthSnapshot(status: .authenticated, uid: "first")
  #expect(PendingYunleSignOut(snapshot) == nil)
  snapshot.sessionID = "original"
  let target = try #require(PendingYunleSignOut(snapshot))
  snapshot.uid = "second"
  snapshot.sessionID = "replacement"
  #expect(target.uid == "first")
  #expect(target.sessionID == "original")
  #expect(target.label == "first")
  snapshot.uid = ""
  #expect(PendingYunleSignOut(snapshot) == nil)
}

@MainActor
@Test func sidebarAccountMenuKeepsLargeAvatarWithinRow() {
  let image = NSImage(size: NSSize(width: 400, height: 400))
  let menu = SidebarAccountMenu(title: "Name") {
    Image(nsImage: image).resizable().scaledToFill().frame(width: 28, height: 28).clipShape(Circle())
  } actions: {
    Button("Settings") {}
  }
  let host = NSHostingView(rootView: menu.frame(width: 150))
  #expect(host.fittingSize.height == 36)
}
