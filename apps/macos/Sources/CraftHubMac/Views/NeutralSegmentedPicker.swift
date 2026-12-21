import AppKit
import SwiftUI

/// Native AppKit segmented control styled with a calm neutral active bezel.
struct NeutralSegmentedPicker: NSViewRepresentable {
  struct Option: Equatable {
    let value: String
    let title: String
  }

  let title: String
  let options: [Option]
  @Binding var selection: String
  var controlSize: NSControl.ControlSize = .small

  func makeNSView(context: Context) -> NeutralSegmentedControl {
    let control = NeutralSegmentedControl()
    control.trackingMode = .selectOne
    control.segmentStyle = .automatic
    control.segmentDistribution = .fillEqually
    control.controlSize = controlSize
    control.selectedSegmentBezelColor = WorkSourcePresentation.neutralSelectedSegmentBezelColor
    return control
  }

  func updateNSView(_ control: NeutralSegmentedControl, context: Context) {
    control.onSelection = { selection = $0 }
    control.controlSize = controlSize
    control.update(title: title, options: options, selection: selection)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: NeutralSegmentedControl, context: Context) -> CGSize? {
    nsView.intrinsicContentSize
  }
}

@MainActor final class NeutralSegmentedControl: NSSegmentedControl {
  private(set) var options: [NeutralSegmentedPicker.Option] = []
  var onSelection: ((String) -> Void)?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    target = self
    action = #selector(handleSelection(_:))
  }

  required init?(coder: NSCoder) { nil }

  func update(title: String, options: [NeutralSegmentedPicker.Option], selection: String) {
    let structureChanged = self.options != options
    self.options = options
    if accessibilityLabel() != title { setAccessibilityLabel(title) }
    if structureChanged {
      segmentCount = options.count
      for (index, option) in options.enumerated() {
        setLabel(option.title, forSegment: index)
      }
      invalidateIntrinsicContentSize()
    }
    let selectedIndex = options.firstIndex { $0.value == selection } ?? -1
    if selectedSegment != selectedIndex { selectedSegment = selectedIndex }
  }

  @objc private func handleSelection(_ sender: NSSegmentedControl) {
    guard options.indices.contains(sender.selectedSegment) else { return }
    onSelection?(options[sender.selectedSegment].value)
  }
}
