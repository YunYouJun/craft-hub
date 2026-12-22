import SwiftUI

enum SettingsPane: CaseIterable, Identifiable {
  case general, projects, shortcuts, agents, account, cloud, system, advanced
  var id: Self { self }
  @MainActor var title: String {
    let text = L10n.text
    switch self {
    case .general: return text.copy("常规", "General")
    case .projects: return text.copy("项目与编辑器", "Projects & Editor")
    case .shortcuts: return text.copy("快捷方式", "Shortcuts")
    case .agents: return text.copy("Agent 连接", "Agent Connections")
    case .account: return text.copy("账号", "Account")
    case .cloud: return text.copy("个人云", "Personal Cloud")
    case .system: return text.copy("系统与运行时", "System & Runtime")
    case .advanced: return text.copy("高级", "Advanced")
    }
  }
  var symbol: String {
    switch self {
    case .general: "gearshape"
    case .projects: "folder"
    case .shortcuts: "keyboard"
    case .agents: "link"
    case .account: "person.crop.circle"
    case .cloud: "icloud"
    case .system: "desktopcomputer"
    case .advanced: "slider.horizontal.3"
    }
  }
}

extension SettingsPane {
  var tint: Color {
    switch self {
    case .general: .gray
    case .projects: .blue
    case .shortcuts: .purple
    case .agents: .teal
    case .account: .indigo
    case .cloud: .cyan
    case .system: .orange
    case .advanced: .gray
    }
  }

  @MainActor func matches(_ query: String) -> Bool {
    let keywords: String =
      switch self {
      case .general:
        "关于 版本 about version 外观 浅色 深色 主题 语言 通知 软件更新 appearance light dark theme language notifications software update"
      case .projects: "仓库 目录 路径 模型 编辑器 repository folder path editor vscode cursor codex model"
      case .shortcuts: "键盘 快捷键 命令面板 录制 keyboard shortcuts command palette"
      case .agents: "授权 只读 共享 插件 agent mcp access integration"
      case .account: "账号 账户 云乐坊 登录 切换 退出 account yunlefun sign in sign out"
      case .cloud: "个人云 设备 同步 云端 连接 远程 请求 审批 审阅 personal cloud device sync connect remote approval"
      case .system: "链接 协议 运行时 默认 node runtime links"
      case .advanced: "配置文件 历史 导入 导出 帮助 configuration history import export help"
      }
    return query.split(whereSeparator: \.isWhitespace).allSatisfy {
      (title + " " + keywords).localizedCaseInsensitiveContains(String($0))
    }
  }
}

struct SettingsNavigation {
  private(set) var current = SettingsPane.general
  private(set) var previous: [SettingsPane] = []
  private(set) var next: [SettingsPane] = []

  mutating func select(_ pane: SettingsPane) {
    guard current != pane else { return }
    previous.append(current)
    if previous.count > 50 { previous.removeFirst() }
    next.removeAll()
    current = pane
  }
  mutating func back() {
    guard let pane = previous.popLast() else { return }
    next.append(current)
    current = pane
  }
  mutating func forward() {
    guard let pane = next.popLast() else { return }
    previous.append(current)
    current = pane
  }
}

private struct FindSettingsKey: FocusedValueKey {
  typealias Value = () -> Void
}

extension FocusedValues {
  var findSettings: (() -> Void)? {
    get { self[FindSettingsKey.self] }
    set { self[FindSettingsKey.self] = newValue }
  }
}

struct SettingsSidebar: View {
  @Binding var navigation: SettingsNavigation
  @Binding var query: String
  @FocusState.Binding var searchFocused: Bool
  private var text: L10n { .text }
  var body: some View {
    let results = SettingsPane.allCases.filter { $0.matches(query) }
    List(
      selection: Binding<SettingsPane?>(
        get: { navigation.current },
        set: { if let pane = $0 { navigation.select(pane) } }
      )
    ) {
      if query.isEmpty {
        Section(text.copy("应用", "App")) {
          row(.general)
          row(.account)
          row(.cloud)
        }
        Section(text.copy("工作台", "Workbench")) {
          row(.projects)
          row(.shortcuts)
          row(.agents)
        }
        Section(text.copy("系统", "System")) {
          row(.system)
          row(.advanced)
        }
      } else {
        ForEach(results) { pane in row(pane) }
      }
    }
    .listStyle(.sidebar)
    .overlay {
      if results.isEmpty {
        Text(text.copy("没有匹配的设置", "No matching settings")).foregroundStyle(.secondary)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      searchField
    }
  }

  private var searchField: some View {
    let title = text.copy("搜索设置", "Search Settings")
    return HStack(spacing: 6) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
      TextField(title, text: $query)
        .labelsHidden()
        .textFieldStyle(.plain)
        .foregroundStyle(.primary)
        .focused($searchFocused)
        .onSubmit {
          if let first = SettingsPane.allCases.first(where: { $0.matches(query) }), !query.isEmpty {
            navigation.select(first)
            searchFocused = false
          }
        }
        .onExitCommand {
          if query.isEmpty { searchFocused = false } else { query = "" }
        }
      if query.isEmpty {
        Text("⌘F").foregroundStyle(.secondary).accessibilityHidden(true)
      } else {
        Button {
          query = ""
          searchFocused = true
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
        }.buttonStyle(.plain).accessibilityLabel(text.copy("清除搜索", "Clear Search"))
      }
    }
    .padding(.horizontal, 10)
    .frame(height: 30)
    .background(.primary.opacity(0.08), in: Capsule())
    .overlay { Capsule().strokeBorder(searchFocused ? Color.accentColor : .clear, lineWidth: 2) }
    .contentShape(Capsule())
    .onTapGesture { searchFocused = true }
    .padding(.horizontal, 10)
    .padding(.vertical, 5)
  }

  private func row(_ pane: SettingsPane) -> some View {
    HStack(spacing: 8) {
      Image(systemName: pane.symbol)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.white)
        .frame(width: 23, height: 23)
        .background(pane.tint.gradient, in: RoundedRectangle(cornerRadius: 6))
        .accessibilityHidden(true)
      Text(pane.title)
    }.padding(.vertical, 2).tag(pane)
  }
}
