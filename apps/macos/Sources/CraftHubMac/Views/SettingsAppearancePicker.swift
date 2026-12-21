import CraftHubMacCore
import SwiftUI

struct SettingsAppearancePicker: View {
  let selection: RuntimePreferences.Theme
  let select: (RuntimePreferences.Theme) -> Void
  private var text: L10n { .text }

  var body: some View {
    LabeledContent(text.copy("外观", "Appearance")) {
      HStack(spacing: 20) {
        choice(.light, text.copy("浅色", "Light"))
        choice(.dark, text.copy("深色", "Dark"))
        choice(.system, text.copy("跟随系统", "Auto"))
      }.padding(.vertical, 8)
    }
  }

  private func choice(_ theme: RuntimePreferences.Theme, _ title: String) -> some View {
    let selected = selection == theme
    return Button {
      if !selected { select(theme) }
    } label: {
      VStack(spacing: 8) {
        desktop(dark: theme == .dark)
          .overlay {
            if theme == .system {
              desktop(dark: true).mask {
                HStack(spacing: 0) {
                  Color.clear
                  Color.black
                }
              }
            }
          }
          .frame(width: 78, height: 51)
          .clipShape(RoundedRectangle(cornerRadius: 6))
          .overlay {
            RoundedRectangle(cornerRadius: 9).stroke(selected ? Color.accentColor : .clear, lineWidth: 3).padding(-2)
          }
        Text(title).font(.callout)
      }.contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func desktop(dark: Bool) -> some View {
    ZStack(alignment: .bottom) {
      LinearGradient(
        colors: dark ? [.indigo, .blue, .black] : [.cyan, .blue, .indigo], startPoint: .topTrailing,
        endPoint: .bottomLeading)
      VStack(spacing: 0) {
        HStack(spacing: 2) {
          ForEach([Color.red, .yellow, .green], id: \.self) { Circle().fill($0).frame(width: 3, height: 3) }
          Spacer()
        }.padding(4).background(.gray.opacity(0.18))
        HStack(spacing: 0) {
          Color.gray.opacity(0.24).frame(width: 17)
          VStack(alignment: .leading, spacing: 3) {
            Capsule().fill(.blue).frame(width: 21, height: 3)
            Capsule().fill(.gray.opacity(0.5)).frame(height: 2)
            Capsule().fill(.gray.opacity(0.5)).frame(width: 25, height: 2)
          }.padding(5)
        }
      }
      .background(dark ? Color(white: 0.16) : .white)
      .clipShape(RoundedRectangle(cornerRadius: 4))
      .shadow(color: .black.opacity(0.22), radius: 2, y: 1)
      .padding(.horizontal, 7).padding(.top, 10).padding(.bottom, 5)
    }
  }
}
