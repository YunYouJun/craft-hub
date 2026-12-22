import AppKit
import SwiftUI

/// Local vector artwork from the shared technology registry. Regenerate with pnpm icons:environment.
struct EnvironmentToolIcon: View {
  let id: String
  var size: CGFloat = 20

  // Only bundled files can enter the cache. Runtime identifiers never become filesystem paths.
  static let logos: [String: NSImage] = {
    let files = Bundle.module.urls(forResourcesWithExtension: "svg", subdirectory: "EnvironmentIcons") ?? []
    var images: [String: NSImage] = [:]
    for file in files {
      images[file.deletingPathExtension().lastPathComponent] = NSImage(contentsOf: file)
    }
    return images
  }()

  var body: some View {
    Group {
      if let image = Self.logos[id] {
        Image(nsImage: image).renderingMode(.original).resizable().scaledToFit()
      } else {
        Image(systemName: id == "workstation" ? "desktopcomputer" : "terminal")
          .font(.system(size: 16)).foregroundStyle(.secondary)
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
