import SwiftUI

@MainActor
enum DiagnosticStatus {
  case error, warning, passed

  init(severity: String) {
    self = severity == "error" ? .error : .warning
  }

  private var title: String {
    switch self {
    case .error: L10n.text.copy("错误", "Error")
    case .warning: L10n.text.copy("警告", "Warning")
    case .passed: L10n.text.copy("通过", "Passed")
    }
  }

  private var symbol: String {
    switch self {
    case .error: "xmark.circle"
    case .warning: "exclamationmark.triangle"
    case .passed: "checkmark.circle"
    }
  }

  func color(count: Int? = nil) -> Color {
    if count == 0 { return .secondary }
    switch self {
    case .error: return .red
    case .warning: return .orange
    case .passed: return .green
    }
  }

  func icon(count: Int? = nil) -> some View {
    Image(systemName: symbol).foregroundStyle(color(count: count)).accessibilityLabel(title)
  }

  func label(_ message: String? = nil, count: Int? = nil) -> some View {
    Label {
      Text(message ?? title)
    } icon: {
      icon(count: count)
    }
  }

  func countLabel(_ count: Int) -> some View {
    let word =
      switch self {
      case .error: L10n.text.copy("错误", count == 1 ? "error" : "errors")
      case .warning: L10n.text.copy("警告", count == 1 ? "warning" : "warnings")
      case .passed: L10n.text.copy("通过", "passed")
      }
    return label("\(count) \(word)", count: count)
  }
}
