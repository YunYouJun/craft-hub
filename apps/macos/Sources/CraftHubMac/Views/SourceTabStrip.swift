import AppKit
import QuartzCore

@MainActor final class SourceTabStripView: NSSegmentedControl {
  private let sizingControl = NSSegmentedControl()
  private let track = NSBox()
  private let hover = NSBox()
  private let capsule = NSView()
  private let material: NSView = {
    if #available(macOS 26.0, *) {
      let glass = NSGlassEffectView()
      glass.tintColor = NSColor.controlAccentColor.withAlphaComponent(0.12)
      return glass
    }
    return NSView()
  }()
  private var segmentFrames: [NSRect] = []
  private var contents: [SourceSegmentContent] = []
  private weak var containerView: NSView?
  private(set) var items: [WorkSourceControl.Item] = []
  var onSelection: ((String) -> Void)?
  var selectedKey: String { items.indices.contains(selectedSegment) ? items[selectedSegment].key : "" }
  override var isEnabled: Bool {
    didSet { refreshContent() }
  }
  override var isHidden: Bool {
    didSet {
      for content in contents { content.isHidden = isHidden }
      if #available(macOS 26.0, *) { track.isHidden = isHidden }
      positionCapsule(animated: false)
    }
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    // Retain native tracking, focus, tooltips and accessibility. Only the artwork changes.
    trackingMode = .selectOne
    segmentDistribution = .fit
    selectedSegmentBezelColor = .controlAccentColor
    target = self
    action = #selector(selectSource(_:))
    sizingControl.segmentCount = 1
    sizingControl.segmentDistribution = .fit
  }

  required init?(coder: NSCoder) { nil }

  func setContentContainer(_ container: NSView) {
    containerView = container
    capsule.wantsLayer = true
    if #available(macOS 26.0, *) {
      track.boxType = .custom
      track.borderWidth = 0
      track.fillColor = .quaternaryLabelColor
      track.setAccessibilityElement(false)
      track.setAccessibilityHidden(true)
      container.addSubview(track, positioned: .below, relativeTo: self)
      hover.boxType = .custom
      hover.borderWidth = 0
      hover.fillColor = NSColor.controlBackgroundColor.withAlphaComponent(0.5)
      hover.isHidden = true
      hover.setAccessibilityElement(false)
      hover.setAccessibilityHidden(true)
      container.addSubview(hover, positioned: .below, relativeTo: self)
      addTrackingArea(
        NSTrackingArea(
          rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    capsule.setAccessibilityElement(false)
    capsule.setAccessibilityHidden(true)
    material.autoresizingMask = [.width, .height]
    capsule.addSubview(material)
    container.addSubview(capsule, positioned: .below, relativeTo: self)
    for content in contents { container.addSubview(content) }
    needsLayout = true
  }

  override func mouseMoved(with event: NSEvent) {
    super.mouseMoved(with: event)
    let point = convert(event.locationInWindow, from: nil)
    guard let containerView, isEnabled, let index = segmentFrames.firstIndex(where: { $0.contains(point) }),
      index != selectedSegment, isEnabled(forSegment: index)
    else {
      hover.isHidden = true
      return
    }
    hover.frame = convert(segmentFrames[index].insetBy(dx: 2, dy: 2), to: containerView)
    hover.cornerRadius = hover.frame.height / 2
    hover.isHidden = false
  }

  override func mouseExited(with event: NSEvent) {
    hover.isHidden = true
    super.mouseExited(with: event)
  }

  override func setEnabled(_ enabled: Bool, forSegment segment: Int) {
    super.setEnabled(enabled, forSegment: segment)
    refreshContent()
  }

  func update(items: [WorkSourceControl.Item], selection: String, title: String) {
    let changedStructure = self.items.map(\.key) != items.map(\.key)
    let changedSize =
      changedStructure || self.items.map(\.title) != items.map(\.title)
      || self.items.map(\.count) != items.map(\.count)
      || self.items.map(\.disconnected) != items.map(\.disconnected)
      || self.items.map { $0.image != nil } != items.map { $0.image != nil }
    self.items = items
    if segmentCount != items.count { segmentCount = items.count }
    if accessibilityLabel() != title { setAccessibilityLabel(title) }
    if changedStructure {
      for content in contents { content.removeFromSuperview() }
      contents = items.map { _ in
        let content = SourceSegmentContent()
        content.isHidden = isHidden
        containerView?.addSubview(content)
        return content
      }
    }
    if changedSize {
      sizingControl.font = font
      sizingControl.controlSize = controlSize
      sizingControl.segmentStyle = segmentStyle
    }
    for (index, item) in items.enumerated() {
      contents[index].update(item)
      if label(forSegment: index) != item.title { setLabel(item.title, forSegment: index) }
      if image(forSegment: index) !== item.image { setImage(item.image, forSegment: index) }
      if imageScaling(forSegment: index) != .scaleProportionallyDown {
        setImageScaling(.scaleProportionallyDown, forSegment: index)
      }
      let alignment: NSTextAlignment = userInterfaceLayoutDirection == .rightToLeft ? .right : .left
      if self.alignment(forSegment: index) != alignment { setAlignment(alignment, forSegment: index) }
      let tip = "\(item.title) (\(item.count))"
      if toolTip(forSegment: index) != tip { setToolTip(tip, forSegment: index) }
      if changedSize {
        if #available(macOS 26.0, *) {
          setWidth(contents[index].preferredWidth, forSegment: index)
          continue
        }
        sizingControl.setLabel(item.title, forSegment: 0)
        sizingControl.setImage(item.image, forSegment: 0)
        sizingControl.setImageScaling(.scaleProportionallyDown, forSegment: 0)
        setWidth(
          ceil(sizingControl.intrinsicContentSize.width)
            + contents[index].badgeWidth + 22,
          forSegment: index)
      }
    }
    let selected = items.firstIndex { $0.key == selection } ?? -1
    if selectedSegment != selected { selectedSegment = selected }
    if changedSize { invalidateIntrinsicContentSize() }
    refreshContent()
    if changedSize { needsLayout = true }
    positionCapsule(animated: !changedSize)
  }

  func select(key: String) {
    let index = items.firstIndex { $0.key == key } ?? -1
    guard selectedSegment != index else { return }
    selectedSegment = index
    positionCapsule(animated: true)
  }

  override func keyDown(with event: NSEvent) {
    let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
    guard modifiers.isEmpty, let key = event.specialKey, key == .leftArrow || key == .rightArrow else {
      super.keyDown(with: event)
      return
    }
    let step = (key == .rightArrow) == (userInterfaceLayoutDirection == .leftToRight) ? 1 : -1
    var next = selectedSegment + step
    while items.indices.contains(next) {
      if isEnabled(forSegment: next) {
        activateSegment(at: next)
        return
      }
      next += step
    }
  }

  /// Exercise the same target/action path as a native segment activation.
  func activateSegment(at index: Int) {
    guard isEnabled, items.indices.contains(index), isEnabled(forSegment: index) else { return }
    selectedSegment = index
    sendAction(action, to: target)
  }

  @objc private func selectSource(_ sender: NSSegmentedControl) {
    guard items.indices.contains(sender.selectedSegment) else { return }
    positionCapsule(animated: true)
    onSelection?(items[sender.selectedSegment].key)
  }

  override func layout() {
    super.layout()
    guard !items.isEmpty else { return }
    let widths = items.indices.map { width(forSegment: $0) }
    let gap = items.count > 1 ? max(0, intrinsicContentSize.width - widths.reduce(0, +)) / CGFloat(items.count - 1) : 0
    segmentFrames.removeAll(keepingCapacity: true)
    var x = bounds.minX
    if #available(macOS 26.0, *), let containerView {
      track.frame = convert(bounds, to: containerView)
      track.cornerRadius = bounds.height / 2
    }
    for index in items.indices {
      let rect = NSRect(x: x, y: bounds.minY, width: widths[index], height: bounds.height)
      segmentFrames.append(rect)
      let converted = containerView.map { convert(rect, to: $0) } ?? rect
      if contents[index].frame != converted { contents[index].frame = converted }
      x += widths[index] + gap
    }
    positionCapsule(animated: false)
  }

  override var intrinsicContentSize: NSSize {
    var size = super.intrinsicContentSize
    if #available(macOS 26.0, *) { size.height = max(32, size.height) }
    return size
  }

  override func draw(_ dirtyRect: NSRect) {
    // On Tahoe the AppKit subviews provide the foreground and the glass replaces the cell bezel.
    if #unavailable(macOS 26.0) { super.draw(dirtyRect) }
  }

  private func positionCapsule(animated: Bool) {
    hover.isHidden = true
    guard #available(macOS 26.0, *), let glass = material as? NSGlassEffectView,
      let containerView, !isHidden, segmentFrames.indices.contains(selectedSegment)
    else {
      capsule.isHidden = true
      return
    }
    let target = convert(segmentFrames[selectedSegment].insetBy(dx: 2, dy: 2), to: containerView)
    let previous = capsule.layer?.presentation()?.frame ?? capsule.frame
    let animate =
      animated && !capsule.isHidden && previous.width > 0 && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    capsule.isHidden = false
    guard capsule.frame != target else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    capsule.frame = target
    glass.frame = capsule.bounds
    glass.cornerRadius = target.height / 2
    capsule.layer?.removeAnimation(forKey: "morph")
    guard animate else { return }

    // Stretch along the direction of travel and settle at the new segment's actual width.
    let distance = previous.midX - target.midX
    let ratio = previous.width / target.width
    let stretch = min(0.16, abs(distance) / target.width * 0.10)
    let animation = CAKeyframeAnimation(keyPath: "transform")
    let anchor = capsule.layer?.anchorPoint ?? .zero
    func transform(_ x: CGFloat, _ y: CGFloat, offset: CGFloat) -> CATransform3D {
      CATransform3DMakeAffineTransform(
        CGAffineTransform(
          a: x, b: 0, c: 0, d: y,
          tx: offset + (0.5 - anchor.x) * target.width * (1 - x),
          ty: (0.5 - anchor.y) * target.height * (1 - y)))
    }
    animation.values = [
      transform(ratio, 1, offset: distance),
      transform((1 + ratio) / 2 + stretch, 0.96, offset: distance * 0.48),
      transform(0.99, 1.01, offset: 0), CATransform3DIdentity,
    ]
    animation.keyTimes = [0, 0.38, 0.78, 1]
    animation.calculationMode = .cubic
    animation.duration = 0.18
    capsule.layer?.add(animation, forKey: "morph")
  }

  private func refreshContent() {
    for index in contents.indices {
      contents[index].alphaValue = isEnabled && isEnabled(forSegment: index) ? 1 : 0.5
    }
  }
}
