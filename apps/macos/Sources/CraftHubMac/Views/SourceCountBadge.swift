import AppKit

/// The segment cell owns interaction and accessibility. The foreground never moves with the glass.
@MainActor final class SourceSegmentContent: NSView {
  let icon = NSImageView()
  let title = NSTextField(labelWithString: "")
  let count = NSTextField(labelWithString: "")
  let warning = NSImageView()
  private let spacing: CGFloat = 7
  private let inset: CGFloat = 13

  override init(frame: NSRect) {
    super.init(frame: frame)
    setAccessibilityElement(false)
    setAccessibilityHidden(true)
    title.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .regular)
    count.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    count.textColor = NSColor.labelColor.withAlphaComponent(0.78)
    warning.image = NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: nil)
    warning.contentTintColor = .systemOrange
    for view in [icon, title, count, warning] { addSubview(view) }
  }

  required init?(coder: NSCoder) { nil }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func update(_ item: WorkSourceControl.Item) {
    title.stringValue = item.title
    icon.image = item.image
    count.stringValue = String(item.count)
    warning.isHidden = !item.disconnected || item.count > 0
    count.isHidden = !warning.isHidden
    if #available(macOS 26.0, *) {
      icon.isHidden = item.image == nil
    } else {
      // Earlier systems use the native segment bezel, label and image.
      icon.isHidden = true
      title.isHidden = true
      count.textColor = .labelColor
      count.drawsBackground = true
      count.backgroundColor = .controlBackgroundColor
    }
    needsLayout = true
  }

  var badgeWidth: CGFloat { warning.isHidden ? ceil(count.intrinsicContentSize.width) : 14 }

  var preferredWidth: CGFloat {
    2 * inset + (icon.isHidden ? 0 : 16 + spacing) + ceil(title.intrinsicContentSize.width) + spacing + badgeWidth
  }

  override func layout() {
    super.layout()
    let rtl = userInterfaceLayoutDirection == .rightToLeft
    func place(_ view: NSView, at x: CGFloat, width: CGFloat, height: CGFloat) {
      // NSTextField's intrinsic size excludes the cell's horizontal drawing insets.
      let alignment = NSRect(
        x: rtl ? bounds.width - x - width : x, y: bounds.midY - height / 2,
        width: width, height: height)
      view.frame = view.frame(forAlignmentRect: alignment)
    }
    place(icon, at: inset, width: 16, height: 16)
    let start = inset + (icon.isHidden ? 0 : 16 + spacing)
    let end = bounds.width - inset - badgeWidth
    place(title, at: start, width: max(0, end - start - spacing), height: ceil(title.intrinsicContentSize.height))
    place(warning, at: end, width: 14, height: 14)
    place(count, at: end, width: badgeWidth, height: ceil(count.intrinsicContentSize.height))
  }
}
