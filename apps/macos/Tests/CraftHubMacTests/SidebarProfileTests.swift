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
