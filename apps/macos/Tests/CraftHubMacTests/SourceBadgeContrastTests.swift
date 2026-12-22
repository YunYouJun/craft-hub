import AppKit
import Testing

@testable import CraftHubMac

@Suite(.serialized) @MainActor struct SourceBadgeContrastTests {
  private func luminance(_ color: NSColor) throws -> CGFloat {
    let rgb = try #require(color.usingColorSpace(.deviceRGB))
    func linear(_ value: CGFloat) -> CGFloat {
      value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * linear(rgb.redComponent) + 0.7152 * linear(rgb.greenComponent) + 0.0722 * linear(rgb.blueComponent)
  }

  private func composite(_ foreground: NSColor, over background: NSColor) throws -> NSColor {
    let f = try #require(foreground.usingColorSpace(.deviceRGB))
    let b = try #require(background.usingColorSpace(.deviceRGB))
    let a = f.alphaComponent
    return NSColor(
      deviceRed: f.redComponent * a + b.redComponent * (1 - a),
      green: f.greenComponent * a + b.greenComponent * (1 - a),
      blue: f.blueComponent * a + b.blueComponent * (1 - a), alpha: 1)
  }

  @Test func countRemainsReadableOnNeutralAndTintedSurfaces() throws {
    // Reuse the same labels across appearance changes, as the live strip does.
    let selector = WorkSourceControlView()
    selector.update(
      items: [.init(key: "first", title: "Personal Tasks", count: 320, image: nil)],
      selection: "first", title: "Work Source", segmented: true)
    let content = try #require(selector.subviews.compactMap { $0 as? SourceSegmentContent }.first)
    for name in [NSAppearance.Name.aqua, .darkAqua] {
      let appearance = try #require(NSAppearance(named: name))
      selector.appearance = appearance
      var result: Result<Void, Error>?
      appearance.performAsCurrentDrawingAppearance {
        result = Result {
          let text = try #require(content.count.textColor)
          let neutral = try composite(.quaternaryLabelColor, over: .windowBackgroundColor)
          let hover = try composite(.quaternaryLabelColor, over: neutral)
          for surface in [
            neutral, hover, try composite(NSColor.controlAccentColor.withAlphaComponent(0.12), over: neutral),
          ] {
            let fill = content.count.drawsBackground ? try #require(content.count.backgroundColor) : surface
            let foreground = try luminance(composite(text, over: fill))
            let background = try luminance(fill)
            let contrast = (max(foreground, background) + 0.05) / (min(foreground, background) + 0.05)
            #expect(contrast >= 4.5, "Source badge contrast in \(name.rawValue): \(contrast)")
          }
        }
      }
      try #require(result).get()
    }
  }
}
