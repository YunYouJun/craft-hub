/// A bounded, window-local history across SwiftUI and embedded environment pages.
/// Never persist scoped plugin URLs or mix in the hidden WebView's unrelated history.
struct EnvironmentHistory {
  private var paths = [Destination.environment.path]
  private var index = 0
  var current: String { paths[index] }
  var canGoBack: Bool { index > 0 }
  var canGoForward: Bool { index + 1 < paths.count }

  mutating func visit(_ path: String) {
    guard current != path else { return }
    paths.removeSubrange((index + 1)..<paths.count)
    paths.append(path)
    if paths.count > 64 { paths.removeFirst() }
    index = paths.count - 1
  }

  mutating func move(forward: Bool) -> String? {
    guard forward ? canGoForward : canGoBack else { return nil }
    index += forward ? 1 : -1
    return current
  }
}
