import Foundation

/// Pure domain parsing, display labels, and favicon artwork resolution for Git repository hosts.
public enum RepositoryHost {
  /// Validate and lowercase an ASCII DNS hostname, rejecting IP literals, version labels, and invalid syntax.
  public static func normalizeDomain(_ raw: String) -> String? {
    let lower = raw.lowercased()
    guard !lower.isEmpty, lower.utf8.count <= 253 else { return nil }
    guard !lower.hasPrefix("."), !lower.hasSuffix(".") else { return nil }
    guard
      lower.utf8.allSatisfy({ byte in
        (byte >= 0x61 && byte <= 0x7A) || (byte >= 0x30 && byte <= 0x39) || byte == 0x2D || byte == 0x2E
      })
    else { return nil }
    let labels = lower.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count >= 2 else { return nil }
    for label in labels {
      guard !label.isEmpty, label.count <= 63, !label.hasPrefix("-"), !label.hasSuffix("-") else { return nil }
    }
    guard let tld = labels.last, tld.count >= 2,
      tld.utf8.allSatisfy({ $0 >= 0x61 && $0 <= 0x7A })
    else { return nil }
    return lower
  }

  /// Derive a concise, vendor-neutral display label for a Git platform domain.
  public static func shortLabel(for domain: String) -> String {
    let normalized = normalizeDomain(domain) ?? domain.lowercased()
    switch normalized {
    case "github.com": return "GitHub"
    case "gitlab.com": return "GitLab"
    default:
      let labels = normalized.split(separator: ".")
      return labels.count > 2 && labels.first == "git" ? labels[1].uppercased() : normalized
    }
  }

  /// Return HTTPS favicon artwork for a valid non-GitHub domain (`github.com` uses its bundled template icon).
  public static func faviconArtwork(for domain: String) -> SoftwareArtwork? {
    guard let normalized = normalizeDomain(domain), normalized != "github.com" else { return nil }
    let artwork = SoftwareArtwork(website: "https://\(normalized)")
    return artwork.sources.isEmpty ? nil : artwork
  }

  /// Extract a validated Git host domain from a checkout path, optionally relative to a scan root.
  public static func domain(inCheckoutPath path: String, root: String? = nil) -> String? {
    if let root {
      let prefix = root == "/" ? root : root + "/"
      guard path.hasPrefix(prefix) else { return nil }
      let relative = String(path.dropFirst(prefix.count))
      let components = relative.split(separator: "/").map(String.init)
      guard components.count >= 2, let first = components.first, !first.hasPrefix(".") else { return nil }
      return normalizeDomain(first)
    }
    let components = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map(String.init)
    guard let index = components.lastIndex(where: { $0.lowercased() == "repos" }) else { return nil }
    let afterRepos = components[(index + 1)...]
    guard afterRepos.count >= 2, let candidate = afterRepos.first, !candidate.hasPrefix(".") else { return nil }
    return normalizeDomain(candidate)
  }
}
