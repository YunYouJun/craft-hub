import Foundation
import Testing

@testable import CraftHubMacCore

@Test func workItemTitlePresentationExtractsMarkdownLinksAndValidatesURLs() {
  let markdown = WorkItemText.titlePresentation("- [Example Design](https://example.com/app/abc123)")
  #expect(markdown.displayTitle == "Example Design")
  #expect(markdown.embeddedURL?.absoluteString == "https://example.com/app/abc123")

  let bare = WorkItemText.titlePresentation("Review https://example.com/docs/spec.")
  #expect(bare.displayTitle == "Review https://example.com/docs/spec.")
  #expect(bare.embeddedURL?.absoluteString == "https://example.com/docs/spec")

  let emptyLabel = WorkItemText.titlePresentation("[](https://example.com/path)")
  #expect(emptyLabel.displayTitle == "example.com")
  #expect(emptyLabel.embeddedURL?.absoluteString == "https://example.com/path")

  let unsafe = WorkItemText.titlePresentation("[Bad](http://example.com) and [JS](javascript:alert(1))")
  #expect(unsafe.embeddedURL == nil)
  #expect(unsafe.displayTitle == "[Bad](http://example.com) and [JS](javascript:alert(1))")

  let credentialed = WorkItemText.titlePresentation("[Cred](https://user:pass@example.com/doc)")
  #expect(credentialed.embeddedURL == nil)

  let plain = WorkItemText.titlePresentation("- Normal hyphenated title")
  #expect(plain.displayTitle == "- Normal hyphenated title")
  #expect(plain.embeddedURL == nil)
}
