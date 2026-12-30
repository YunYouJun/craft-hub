import SwiftUI

extension SoftwareTab {
  func title(_ text: L10n) -> String {
    switch self {
    case .local: text.copy("本机应用", "Local Apps")
    case .catalog: text.copy("软件目录", "Catalog")
    case .favorites: text.copy("常用工具", "Favorites")
    case .installations: text.copy("安装记录", "Installations")
    case .sources: text.copy("来源", "Sources")
    }
  }
}

struct SoftwareTabOrderView: View {
  @State var order: [SoftwareTab]
  let save: ([SoftwareTab]) -> Void
  @GestureState private var drag: (index: Int, distance: CGFloat)?
  @ScaledMetric private var rowHeight: CGFloat = 38
  @Environment(\.dismiss) private var dismiss
  private var text: L10n { .text }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(text.copy("调整标签顺序", "Reorder Tabs")).font(.headline)
      Text(
        text.copy(
          "拖动标签或使用箭头排序。重启后，软件中心默认打开第一项。",
          "Drag or use the arrows to reorder tabs. Software starts on the first tab after relaunch.")
      )
      .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      VStack(spacing: 0) {
        ForEach(Array(order.enumerated()), id: \.element) { index, tab in
          HStack(spacing: 10) {
            HStack(spacing: 10) {
              Image(systemName: "line.3.horizontal").foregroundStyle(.secondary).accessibilityHidden(true)
              Text(tab.title(text))
              Spacer()
              if index == 0 {
                Text(text.copy("默认", "Default")).font(.caption).foregroundStyle(.secondary)
              }
            }
            .frame(maxHeight: .infinity).contentShape(Rectangle()).gesture(reorder(index))
            moveButton(tab, up: true)
            moveButton(tab, up: false)
          }
          .padding(.horizontal, 12).frame(height: rowHeight)
          .background(drag?.index == index ? Color.accentColor.opacity(0.14) : .clear, in: .rect(cornerRadius: 6))
          .offset(y: displacement(index)).zIndex(drag?.index == index ? 1 : 0)
        }
      }.padding(.vertical, 6).background(.quaternary.opacity(0.45), in: .rect(cornerRadius: 8))
      HStack {
        Button(text.copy("恢复默认顺序", "Restore Defaults")) { order = SoftwareTab.allCases }
          .disabled(order == SoftwareTab.allCases)
        Spacer()
        Button(text.copy("取消", "Cancel")) { dismiss() }.keyboardShortcut(.cancelAction)
        Button(text.copy("完成", "Done")) {
          save(order)
          dismiss()
        }.keyboardShortcut(.defaultAction)
      }
    }.padding(20).frame(width: 420)
  }

  private func target(_ index: Int, _ distance: CGFloat) -> Int {
    min(order.count - 1, max(0, index + Int((distance / rowHeight).rounded())))
  }

  private func displacement(_ index: Int) -> CGFloat {
    guard let drag else { return 0 }
    if index == drag.index {
      return min(CGFloat(order.count - 1 - index) * rowHeight, max(-CGFloat(index) * rowHeight, drag.distance))
    }
    let to = target(drag.index, drag.distance)
    if drag.index < index && index <= to { return -rowHeight }
    if to <= index && index < drag.index { return rowHeight }
    return 0
  }

  private func reorder(_ index: Int) -> some Gesture {
    DragGesture(minimumDistance: 3, coordinateSpace: .global)
      .updating($drag) { value, state, _ in state = (index, value.translation.height) }
      .onEnded { value in
        let to = target(index, value.translation.height)
        guard to != index else { return }
        order.move(fromOffsets: IndexSet(integer: index), toOffset: to > index ? to + 1 : to)
      }
  }

  private func moveButton(_ tab: SoftwareTab, up: Bool) -> some View {
    Button {
      guard let index = order.firstIndex(of: tab) else { return }
      let other = index + (up ? -1 : 1)
      if order.indices.contains(other) { order.swapAt(index, other) }
    } label: {
      Image(systemName: up ? "chevron.up" : "chevron.down").frame(width: 22, height: 22).contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel((up ? text.copy("上移 ", "Move up ") : text.copy("下移 ", "Move down ")) + tab.title(text))
    .disabled(up ? tab == order.first : tab == order.last)
  }
}
