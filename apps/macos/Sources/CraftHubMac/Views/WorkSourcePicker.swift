import AppKit
import CraftHubMacCore
import SwiftUI

/// Source artwork is shared by the segmented picker and its compact menu presentation.
struct WorkSourcePicker: View {
  let groups: [WorkSourcePresentation.Group]
  let displayTitles: [String: String]
  @Binding var selection: String
  let segmented: Bool?
  @State private var images: [String: NSImage] = [:]
  private static let inlineImages: NSCache<NSString, NSImage> = {
    let cache = NSCache<NSString, NSImage>()
    cache.countLimit = 64
    return cache
  }()
  // Local PNG/ICO filenames use the integration ID, independent of localized source titles.
  static let sourceIcons: [String: NSImage] = {
    var icons = RepositoryHostIcon.loadIcons(from: NativeStorage.directory.appendingPathComponent("WorkSourceIcons"))
      .compactMapValues { sizedImage($0) }
    if icons["yunlefun-todo"] == nil {
      let bundled = Bundle.module.url(forResource: "yunlefun-todo", withExtension: "png")
        .flatMap { NSImage(contentsOf: $0) }
      icons["yunlefun-todo"] = sizedImage(CloudTodoApp.icon ?? bundled)
    }
    if icons["github-projects"] == nil {
      let mark = sizedImage(RepositoryHostIcon.github)
      mark?.isTemplate = true
      icons["github-projects"] = mark
    }
    return icons
  }()
  private static let fallbackImage = sizedImage(NSImage(systemSymbolName: "checklist", accessibilityDescription: nil))
  private var title: String { L10n.text.copy("工作来源", "Work Source") }

  init(
    groups: [WorkSourcePresentation.Group], displayTitles: [String: String], selection: Binding<String>,
    segmented: Bool? = nil
  ) {
    self.groups = groups
    self.displayTitles = displayTitles
    _selection = selection
    self.segmented = segmented
  }

  private var bodyContent: some View {
    WorkSourceControl(
      items: groups.map {
        .init(
          key: $0.key, title: displayTitles[$0.primary.key] ?? $0.primary.title, count: $0.count,
          image: image($0.primary),
          disconnected: $0.disconnected)
      },
      selection: $selection, title: title, segmented: segmented
    )
  }

  var body: some View {
    bodyContent.task(id: groups.map(\.primary.icon)) {
      // Keep one sized instance per icon so selection changes preserve AppKit image identity.
      let icons = Set(groups.compactMap(\.primary.icon))
      images = images.filter { icons.contains($0.key) }
      let asyncIcons = icons.subtracting(images.keys).filter {
        if case .inline = PluginArtwork(icon: $0).source { return false }
        return true
      }
      guard !asyncIcons.isEmpty else { return }
      await withTaskGroup(of: (String, NSImage?).self) { group in
        for icon in asyncIcons {
          group.addTask { @MainActor in
            let loaded = await PluginIconCache.shared.image(for: PluginArtwork(icon: icon))
            return (icon, Self.sizedImage(loaded))
          }
        }
        for await (icon, loaded) in group {
          guard !Task.isCancelled else { return }
          images[icon] = loaded
        }
      }
    }
  }

  private func image(_ source: TodayFocusSnapshot.Source) -> NSImage? {
    if let id = source.integrationId, let icon = Self.sourceIcons[id] { return icon }
    guard let icon = source.icon else { return Self.fallbackImage }
    if let cached = images[icon] ?? Self.inlineImages.object(forKey: icon as NSString) { return cached }
    guard case .inline(let value) = PluginArtwork(icon: icon).source,
      let decoded = Self.sizedImage(InlineIconArtwork.image(value))
    else { return Self.fallbackImage }
    Self.inlineImages.setObject(decoded, forKey: icon as NSString)
    return decoded
  }

  private static func sizedImage(_ original: NSImage?) -> NSImage? {
    let image = original?.copy() as? NSImage
    image?.size = NSSize(width: 16, height: 16)
    return image
  }
}
