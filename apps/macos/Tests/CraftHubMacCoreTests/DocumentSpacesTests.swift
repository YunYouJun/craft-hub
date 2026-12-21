import CraftHubMacCore
import Foundation
import Testing

@Test func localSpaceTargetsAreEncodedAndRespectProjectBoundaries() throws {
  let decoder = JSONDecoder()
  let space = try decoder.decode(
    DocumentSpace.self,
    from: Data(
      """
      {"id":"notes","title":"Notes","kind":"local","rootPath":"/博客/A & B+#","preferences":{"projectId":"site","editor":"cms"}}
      """.utf8))
  #expect(space.vaultURL?.absoluteString == "obsidian://open?path=%2F%E5%8D%9A%E5%AE%A2%2FA%20%26%20B%2B%23")
  #expect(space.siteRoot(in: []) == nil)
  let project = try decoder.decode(
    PaletteProject.self,
    from: Data(
      """
      {"id":"site","name":"Site","path":"/博客","trust":"untrusted"}
      """.utf8))
  #expect(space.siteRoot(in: [project]) == "/博客")
  let plugin = try decoder.decode(
    DocumentSpace.self,
    from: Data(
      """
      {"id":"plugin","title":"Plugin","kind":"plugin","rootPath":"/tmp"}
      """.utf8))
  #expect(plugin.siteRoot(in: [project]) == nil)
  #expect(plugin.vaultURL == nil)
  let old = try decoder.decode(
    DocumentSpace.self,
    from: Data(
      """
      {"id":"old","title":"Blog","kind":"local","rootPath":"/site"}
      """.utf8))
  #expect(old.siteRoot(in: []) == "/site")
}
