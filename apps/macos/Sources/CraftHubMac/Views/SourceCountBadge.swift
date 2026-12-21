import AppKit

/// Single and double digits form a circle; longer counts grow into a capsule.
@MainActor enum SourceCountBadge {
  private static let font = NSFont.monospacedDigitSystemFont(ofSize: 9, weight: .semibold)
  private static let selectedLightBackground = NSColor(srgbRed: 0.84, green: 0.84, blue: 0.87, alpha: 1)
  private static let selectedLightForeground = NSColor(srgbRed: 0.12, green: 0.12, blue: 0.14, alpha: 1)
  private static let selectedDarkBackground = NSColor(srgbRed: 0.36, green: 0.36, blue: 0.39, alpha: 1)
  private static let selectedDarkForeground = NSColor(srgbRed: 0.96, green: 0.96, blue: 0.98, alpha: 1)
  private static let warningLightBackground = NSColor(srgbRed: 0.98, green: 0.90, blue: 0.78, alpha: 1)
  private static let warningLightForeground = NSColor(srgbRed: 0.56, green: 0.27, blue: 0.0, alpha: 1)
  private static let warningDarkBackground = NSColor(srgbRed: 0.42, green: 0.27, blue: 0.10, alpha: 1)
  private static let warningDarkForeground = NSColor(srgbRed: 1.0, green: 0.86, blue: 0.64, alpha: 1)

  static func size(count: Int, disconnected: Bool = false) -> NSSize {
    let label = disconnected && count == 0 ? "!" : String(count)
    let text = label as NSString
    return NSSize(width: max(17, ceil(text.size(withAttributes: [.font: font]).width) + 4), height: 17)
  }

  static func image(count: Int, selected: Bool, disconnected: Bool = false) -> NSImage {
    let isDark = NSAppearance.currentDrawing().bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    let showWarning = disconnected && count == 0
    let background: NSColor
    let foreground: NSColor
    if showWarning {
      background = isDark ? warningDarkBackground : warningLightBackground
      foreground = isDark ? warningDarkForeground : warningLightForeground
    } else if selected {
      // Opaque neutral pill guarantees >= 4.5:1 contrast over gray, white, dark, and blue bezels.
      background = isDark ? selectedDarkBackground : selectedLightBackground
      foreground = isDark ? selectedDarkForeground : selectedLightForeground
    } else {
      background = NSColor.labelColor.withAlphaComponent(0.08)
      foreground = .secondaryLabelColor
    }
    let label = showWarning ? "!" : String(count)
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: foreground]
    let text = label as NSString
    let textSize = text.size(withAttributes: attributes)
    let size = size(count: count, disconnected: disconnected)
    return NSImage(size: size, flipped: false) { rect in
      background.setFill()
      NSBezierPath(roundedRect: rect, xRadius: size.height / 2, yRadius: size.height / 2).fill()
      text.draw(
        at: NSPoint(x: (rect.width - textSize.width) / 2, y: (rect.height - textSize.height) / 2),
        withAttributes: attributes)
      return true
    }
  }
}
