import CraftHubMacCore
import Foundation
import Testing

@testable import CraftHubMacCore

@Test func repositoryHostNormalizesValidDomainsAndRejectsInvalidOnes() {
  #expect(RepositoryHost.normalizeDomain("GitHub.COM") == "github.com")
  #expect(RepositoryHost.normalizeDomain("git.example.com") == "git.example.com")
  #expect(RepositoryHost.normalizeDomain("code.example.org") == "code.example.org")
  #expect(RepositoryHost.normalizeDomain("sub-1.git.example.co.uk") == "sub-1.git.example.co.uk")

  for invalid in [
    "", "localhost", "127.0.0.1", "v1.0", ".example.com", "example.com.",
    "-bad.example.com", "bad-.example.com", "has space.example.com",
    "bad_host.example.com", "a..b.com", "123.456", "exämple.com",
  ] {
    #expect(RepositoryHost.normalizeDomain(invalid) == nil)
  }
  #expect(RepositoryHost.normalizeDomain("\(String(repeating: "a", count: 64)).example.com") == nil)
  #expect(RepositoryHost.normalizeDomain(String(repeating: "a.", count: 127) + "com") == nil)
}

@Test func repositoryHostFormatsShortLabels() {
  #expect(RepositoryHost.shortLabel(for: "github.com") == "GitHub")
  #expect(RepositoryHost.shortLabel(for: "GitHub.COM") == "GitHub")
  #expect(RepositoryHost.shortLabel(for: "gitlab.com") == "GitLab")
  #expect(RepositoryHost.shortLabel(for: "git.example.com") == "EXAMPLE")
  #expect(RepositoryHost.shortLabel(for: "code.example.org") == "code.example.org")
}

@Test func repositoryHostBuildsFaviconArtworkOnlyForValidNonGitHubDomains() {
  #expect(RepositoryHost.faviconArtwork(for: "github.com") == nil)
  #expect(RepositoryHost.faviconArtwork(for: "GitHub.COM") == nil)
  #expect(RepositoryHost.faviconArtwork(for: "127.0.0.1") == nil)
  #expect(RepositoryHost.faviconArtwork(for: "not a domain") == nil)

  let artwork = RepositoryHost.faviconArtwork(for: "GIT.Example.COM")
  #expect(artwork?.sources.map(\.url.absoluteString) == ["https://git.example.com/favicon.ico"])
}

@Test func repositoryHostExtractsDomainFromCheckoutPaths() {
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/Users/dev/repos/git.example.com/org/app") == "git.example.com"
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/Users/dev/repos/GitHub.com/owner/repo") == "github.com"
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/Users/dev/repos/v1.0/project") == nil
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/Users/dev/repos/git.example.com") == nil
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/Users/dev/code/git.example.com/org/app") == nil
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/custom/git.example.com/org/app", root: "/custom") == "git.example.com"
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/custom/git.example.com", root: "/custom") == nil
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/other/git.example.com/org/app", root: "/custom") == nil
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "/git.example.com/org/app", root: "/") == "git.example.com"
  )
  #expect(
    RepositoryHost.domain(inCheckoutPath: "C:\\repos\\code.example.org\\team\\service") == "code.example.org"
  )
}
