import Foundation

/// Display-ready title text paired with any safe external HTTPS link embedded in the title.
public struct WorkItemTitlePresentation: Equatable, Sendable {
  public let displayTitle: String
  public let embeddedURL: URL?
  public let rawTitle: String

  public init(displayTitle: String, embeddedURL: URL?, rawTitle: String) {
    self.displayTitle = displayTitle
    self.embeddedURL = embeddedURL
    self.rawTitle = rawTitle
  }
}

/// Render provider descriptions as inert text without invoking a web view or fetching embedded resources.
public enum WorkItemText {
  private static let markdownLinkRegex = try? NSRegularExpression(pattern: #"\[([^\]]*)\]\(([^)\s]+)\)"#)
  private static let bareURLRegex = try? NSRegularExpression(pattern: #"https://[^\s<>"'\)\]]+"#)
  private static let bulletPrefixRegex = try? NSRegularExpression(pattern: #"^[-*•]\s+"#)

  /// Validate a credential-free HTTPS URL without control characters.
  public static func externalURL(_ value: String?) -> URL? {
    guard let text = value?.trimmingCharacters(in: .whitespacesAndNewlines),
      !text.isEmpty,
      !text.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
      let url = URL(string: text),
      url.scheme?.lowercased() == "https",
      url.user == nil,
      url.password == nil,
      let host = url.host, !host.isEmpty
    else { return nil }
    return url
  }

  /// Extract readable text and an optional credential-free HTTPS link from Markdown-formatted task titles.
  public static func titlePresentation(_ rawTitle: String) -> WorkItemTitlePresentation {
    let trimmed = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return WorkItemTitlePresentation(displayTitle: rawTitle, embeddedURL: nil, rawTitle: rawTitle)
    }
    var working = trimmed
    var foundURL: URL?
    var replacedMarkdownLink = false

    if let regex = markdownLinkRegex {
      let matches = regex.matches(in: working, range: NSRange(working.startIndex..., in: working))
      for match in matches.reversed() {
        guard let whole = Range(match.range, in: working),
          let labelRange = Range(match.range(at: 1), in: working),
          let urlRange = Range(match.range(at: 2), in: working)
        else { continue }
        let rawURL = String(working[urlRange])
        guard let validURL = externalURL(rawURL) else { continue }
        let label = String(working[labelRange]).trimmingCharacters(in: .whitespacesAndNewlines)
        let replacement = label.isEmpty ? (validURL.host ?? rawURL) : label
        working.replaceSubrange(whole, with: replacement)
        foundURL = validURL
        replacedMarkdownLink = true
      }
    }

    if replacedMarkdownLink, let bulletRegex = bulletPrefixRegex {
      working = bulletRegex.stringByReplacingMatches(
        in: working, range: NSRange(working.startIndex..., in: working), withTemplate: "")
    }

    if foundURL == nil, let urlRegex = bareURLRegex,
      let match = urlRegex.firstMatch(in: working, range: NSRange(working.startIndex..., in: working)),
      let range = Range(match.range, in: working)
    {
      let candidate = String(working[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?"))
      foundURL = externalURL(candidate)
    }

    let cleaned = working.trimmingCharacters(in: .whitespacesAndNewlines)
    return WorkItemTitlePresentation(
      displayTitle: cleaned.isEmpty ? rawTitle : cleaned,
      embeddedURL: foundURL,
      rawTitle: rawTitle)
  }

  public static func plainDescription(_ html: String) -> String {
    var text = replacing(html, #"(?s)<!--.*?(?:-->|\z)"#, with: "")
    text = replacing(
      text, #"(?is)<(script|style|template|noscript|iframe|object|svg)\b[^>]*>(?:.*?</\1\s*>|.*\z)"#, with: "")
    text = replacing(text, #"(?i)<(?:br\s*/?|/(?:p|div|li|h[1-6]|tr|section))\s*>"#, with: "\n")
    text = replacing(text, #"(?s)<(?:"[^"]*"|'[^']*'|[^'">])*>"#, with: "")
    let entities = [
      "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ",
      "ndash": "–", "mdash": "—", "hellip": "…", "bull": "•", "copy": "©", "reg": "®",
    ]
    if let regex = try? NSRegularExpression(pattern: #"&(#(?:[xX][0-9a-fA-F]+|[0-9]+)|[A-Za-z]+);"#) {
      for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
        guard let whole = Range(match.range, in: text), let nameRange = Range(match.range(at: 1), in: text) else {
          continue
        }
        let name = String(text[nameRange])
        let replacement: String?
        if name.hasPrefix("#") {
          let hex = name.lowercased().hasPrefix("#x")
          let number = UInt32(name.dropFirst(hex ? 2 : 1), radix: hex ? 16 : 10)
          replacement = number.flatMap(Unicode.Scalar.init).map(String.init)
        } else {
          replacement = entities[name]
        }
        if let replacement { text.replaceSubrange(whole, with: replacement) }
      }
    }
    text = replacing(text, #"[\t \u00a0]+\n"#, with: "\n")
    text = replacing(text, #"\n{3,}"#, with: "\n\n")
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func replacing(_ text: String, _ pattern: String, with replacement: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
    return regex.stringByReplacingMatches(
      in: text, range: NSRange(text.startIndex..., in: text), withTemplate: replacement)
  }
}
