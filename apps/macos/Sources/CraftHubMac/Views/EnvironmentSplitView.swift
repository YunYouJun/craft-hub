import SwiftUI

/// Keep the detail in one structural position so switching sections never recreates the shared WebView.
struct EnvironmentSplitView<Detail: View>: View {
  let model: WorkbenchModel
  let environment: EnvironmentModel?
  var text: L10n = .text
  @ViewBuilder let detail: () -> Detail
  @AppStorage("environmentSidebarWidth", store: NativeStorage.defaults) private var savedWidth = 196.0
  @GestureState private var translation = 0.0

  static func width(_ requested: CGFloat, available: CGFloat) -> CGFloat {
    guard available >= 560 else { return 48 }
    return min(max(168, requested), 320, available - 392)
  }

  var body: some View {
    GeometryReader { proxy in
      let width = Self.width(savedWidth, available: proxy.size.width)
      HStack(spacing: 0) {
        if let environment {
          EnvironmentSidebar(model: model, environment: environment, text: text, compact: width == 48)
            .id(model.connectionGeneration)
            .frame(width: Self.width(width + translation, available: proxy.size.width))
            .labelStyle(EnvironmentEntryStyle(compact: width == 48))
          if width > 48 {
            Divider().overlay {
              Color.clear.frame(width: 9).contentShape(Rectangle())
                .onHover { inside in
                  if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
                }
                .gesture(
                  DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .updating($translation) { value, state, _ in state = value.translation.width }
                    .onEnded { savedWidth = Self.width(width + $0.translation.width, available: proxy.size.width) }
                )
                .onTapGesture(count: 2) { savedWidth = 196 }
                .accessibilityLabel(text.copy("开发环境侧栏宽度", "Environment sidebar width"))
                .accessibilityAdjustableAction { direction in
                  savedWidth = Self.width(width + (direction == .increment ? 16 : -16), available: proxy.size.width)
                }
            }.zIndex(1)
          } else {
            Divider()
          }
        }
        detail().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
  }
}

private struct EnvironmentEntryStyle: LabelStyle {
  let compact: Bool

  func makeBody(configuration: Configuration) -> some View {
    if compact { Label(configuration).labelStyle(.iconOnly) } else { Label(configuration).labelStyle(.titleAndIcon) }
  }
}
