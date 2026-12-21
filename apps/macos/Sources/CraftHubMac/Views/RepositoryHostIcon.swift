import AppKit
import CraftHubMacCore
import SwiftUI

/// Reusable Git platform icon supporting local overrides, bundled GitHub mark, cached HTTPS favicons, and safe fallbacks.
struct RepositoryHostIcon: View {
  enum Fallback: Equatable {
    case badge(String?)
    case symbol(String)
  }

  let domain: String
  var size: CGFloat = 16
  var fallback: Fallback = .badge(nil)
  private let cache: SoftwareIconCache?
  private let localIcons: [String: NSImage]?
  @State private var loader: SoftwareIconLoader

  init(
    domain: String,
    size: CGFloat = 16,
    fallback: Fallback = .badge(nil),
    cache: SoftwareIconCache? = nil,
    localIcons: [String: NSImage]? = nil
  ) {
    self.domain = domain
    self.size = size
    self.fallback = fallback
    self.cache = cache
    self.localIcons = localIcons
    _loader = State(initialValue: cache.map(SoftwareIconLoader.init(cache:)) ?? SoftwareIconLoader())
  }

  private var resolvedCache: SoftwareIconCache { cache ?? .shared }

  // User-provided platform icons remain in the local profile, outside the shared application bundle.
  static let defaultLocalIcons = loadIcons(from: NativeStorage.directory.appendingPathComponent("RepositoryIcons"))

  static func loadIcons(from directory: URL) -> [String: NSImage] {
    let files =
      ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [])
      .sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    var icons: [String: NSImage] = [:]
    // Load .ico first so .png takes precedence for the same domain stem.
    for ext in ["ico", "png"] {
      for file in files where file.pathExtension.lowercased() == ext {
        if let image = NSImage(contentsOf: file) {
          icons[file.deletingPathExtension().lastPathComponent.lowercased()] = image
        }
      }
    }
    return icons
  }

  static let github = Bundle.module.url(
    forResource: "github.com", withExtension: "ico", subdirectory: "RepositoryIcons"
  )
  .flatMap { NSImage(contentsOf: $0) }

  var body: some View {
    let normalized = RepositoryHost.normalizeDomain(domain) ?? domain.lowercased()
    let overrideImage = (localIcons ?? Self.defaultLocalIcons)[normalized]
    let bundledGitHub = normalized == "github.com" ? Self.github : nil
    let remoteArtwork =
      (overrideImage == nil && bundledGitHub == nil) ? RepositoryHost.faviconArtwork(for: normalized) : nil
    let cachedRemote = remoteArtwork?.sources.first.flatMap { resolvedCache.cachedImage(for: $0.url) }
    let loadedRemote = loader.loaded.flatMap { loaded in
      remoteArtwork?.sources.contains(loaded.source) == true ? loaded.image : nil
    }
    let remoteImage = cachedRemote ?? loadedRemote

    Group {
      if let overrideImage {
        Image(nsImage: overrideImage).renderingMode(.original).resizable().scaledToFit()
          .frame(width: size, height: size).fixedSize()
      } else if let bundledGitHub {
        Image(nsImage: bundledGitHub).renderingMode(.template).resizable().scaledToFit()
          .frame(width: size, height: size).foregroundStyle(.primary).fixedSize()
      } else if let remoteImage {
        Image(nsImage: remoteImage).renderingMode(.original).resizable().scaledToFit()
          .frame(width: size, height: size).fixedSize()
      } else {
        fallbackView(for: normalized)
      }
    }
    .layoutPriority(2)
    .task(id: remoteArtwork) {
      guard let artwork = remoteArtwork, cachedRemote == nil else { return }
      await loader.load(artwork)
    }
  }

  @ViewBuilder
  private func fallbackView(for normalized: String) -> some View {
    switch fallback {
    case .badge(let explicitLabel):
      let label = explicitLabel ?? RepositoryHost.shortLabel(for: normalized)
      let color: Color = label == "GitLab" ? .orange : .teal
      Text(label)
        .font(.caption.weight(.semibold))
        .foregroundStyle(color)
        .lineLimit(1)
        .truncationMode(.tail)
        .padding(.horizontal, 5)
        .padding(.vertical, 1)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
        .frame(maxWidth: 72)
    case .symbol(let name):
      Image(systemName: name)
        .foregroundStyle(.secondary)
        .frame(width: size, height: size)
        .fixedSize()
    }
  }
}
