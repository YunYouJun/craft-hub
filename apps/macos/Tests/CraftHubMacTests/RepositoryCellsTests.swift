import AppKit
import CraftHubMacCore
import Foundation
import Testing

@testable import CraftHubMac

@Test func repositoryLabelsKeepTheRepositoryNameWhenTheScanRootChanges() {
  let path = "/repos/github.com/org/team/project.swift"
  let parts = RepositoryLabel.Parts(path: path, root: "/repos")
  #expect(parts.host == "GitHub")
  #expect(parts.owner == "org/team")
  #expect(parts.name == "project.swift")
  #expect(RepositoryLabel.Parts(path: path, root: path).owner == nil)
  #expect(RepositoryLabel.Parts(path: path, root: "/repos/github.com/org/team").name == "project.swift")
  #expect(RepositoryLabel.Parts(path: "/git.example.com/org/code", root: "/").host == "EXAMPLE")
}

@MainActor @Test func repositoryIconsUseCountsInsteadOfLocalizedDetailStrings() throws {
  func icons(_ overrides: [String: Any]) throws -> [RepositoryStatus.Indicator] {
    var state: [String: Any] = [
      "staged": 0, "unstaged": 0, "untracked": 0, "ahead": 0, "behind": 0, "stashes": 0, "hasHead": true,
      "detached": false, "upstreamGone": false, "failed": false,
    ]
    state.merge(overrides) { _, new in new }
    let data = try JSONSerialization.data(withJSONObject: [
      "path": "/repos/test", "details": "clean", "upstream": "origin/main", "state": state,
    ])
    return RepositoryStatus(row: try JSONDecoder().decode(LocalRepository.self, from: data)).indicators
  }
  #expect(try icons([:]).first?.icon == "checkmark.circle.fill")
  #expect(try icons(["failed": true]).first?.icon == "exclamationmark.triangle.fill")
  let mixed = try icons(["staged": 2, "unstaged": 1, "untracked": 3, "ahead": 4, "behind": 5, "stashes": 6])
  #expect(mixed.compactMap(\.count) == [2, 1, 3, 4, 5, 6])
  #expect(Set(mixed.map(\.icon)).count == 6)
}

@MainActor @Test func repositoryLogosResolveByFullHostAndLoadFromLocalResources() throws {
  let parts = RepositoryLabel.Parts(path: "/repos/GitHub.com/owner/project", root: "/repos")
  #expect(parts.domain == "github.com")
  let image = try #require(RepositoryLabel.github)
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: directory) }
  let tiff = try #require(image.tiffRepresentation)
  let bitmap = try #require(NSBitmapImageRep(data: tiff))
  let data = try #require(bitmap.representation(using: .png, properties: [:]))
  try data.write(to: directory.appendingPathComponent("git.example.com.png"))
  let icons = RepositoryLabel.loadIcons(from: directory)
  #expect(icons["git.example.com"] != nil)
  #expect(icons["git.example.org"] == nil)
}

@MainActor @Test func repositoryHostIconsSupportIcoAndPreferPngOverride() throws {
  let icoData = try #require(
    Bundle.module.url(forResource: "github.com", withExtension: "ico", subdirectory: "RepositoryIcons")
      .flatMap { try? Data(contentsOf: $0) }
  )
  let image = try #require(NSImage(data: icoData))
  let tiff = try #require(image.tiffRepresentation)
  let bitmap = try #require(NSBitmapImageRep(data: tiff))
  let pngData = try #require(bitmap.representation(using: .png, properties: [:]))

  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: directory) }

  try icoData.write(to: directory.appendingPathComponent("code.example.org.ico"))
  try icoData.write(to: directory.appendingPathComponent("git.example.com.ico"))
  try pngData.write(to: directory.appendingPathComponent("git.example.com.png"))

  let icons = RepositoryHostIcon.loadIcons(from: directory)
  #expect(icons["code.example.org"] != nil)
  let preferred = try #require(icons["git.example.com"])
  #expect(preferred.representations.count == NSImage(data: pngData)?.representations.count)
  #expect(preferred.size == NSImage(data: pngData)?.size)
}

@MainActor @Test func softwareIconCacheReturnsCachedImageSynchronouslyUntilExpired() async throws {
  let svg = Data(
    #"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="blue"/></svg>"#
      .utf8)
  let url = URL(string: "https://git.example.com/favicon.ico")!
  var now = Date()
  let cache = SoftwareIconCache(
    lifetime: 60, now: { now },
    transport: { request in
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/svg+xml"])!
      return (svg, response)
    })
  #expect(cache.cachedImage(for: url) == nil)
  #expect(await cache.image(for: url)?.isValid == true)
  #expect(cache.cachedImage(for: url)?.isValid == true)
  now = now.addingTimeInterval(61)
  #expect(cache.cachedImage(for: url) == nil)
}

@Test func repositoryFiltersCombinePlatformStatusAndSearch() throws {
  func row(_ states: [String]) throws -> LocalRepository {
    let data = try JSONSerialization.data(withJSONObject: [
      "host": "github.com", "path": "/repos/github.com/org/code", "details": "",
      "branch": "main", "upstream": "origin/main", "states": states,
    ])
    return try JSONDecoder().decode(LocalRepository.self, from: data)
  }
  let filters = RepositoryFilters(query: "main", host: "github.com", status: "behind")
  let dirty = try row(["unstaged", "behind"])
  #expect(filters.matches(dirty))
  #expect(!dirty.canFastForwardBehind)
  #expect(!RepositoryFilters(host: "git.example.com").matches(dirty))
  #expect(!RepositoryFilters(query: "other").matches(dirty))
  #expect(try !filters.matches(row(["clean"])))
  #expect(try row(["behind"]).canFastForwardBehind)
}
