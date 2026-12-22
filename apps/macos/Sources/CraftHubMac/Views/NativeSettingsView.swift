import CraftHubMacCore
import SwiftUI

struct NativeSettingsView: View {
  let delegate: AppDelegate
  private var preferences: NativePreferences { .shared }
  private var settings: NativeSettingsModel { delegate.model.settings }
  private var text: L10n { L10n.text }
  @Environment(\.openWindow) private var openWindow

  @State private var navigation = SettingsNavigation()
  @State private var query = ""
  @FocusState private var searchFocused: Bool
  @Environment(\.dismiss) private var dismiss
  private var pane: SettingsPane { navigation.current }
  private var busy: Bool { settings.session?.saving == true || settings.session?.reloading == true }

  var body: some View {
    NavigationSplitView {
      SettingsSidebar(navigation: $navigation, query: $query, searchFocused: $searchFocused)
        .frame(minWidth: 214)
        .navigationSplitViewColumnWidth(min: 214, ideal: 222, max: 270)
        .toolbar(removing: .sidebarToggle)
        .disabled(busy)
    } detail: {
      VStack(spacing: 0) {
        Form {
          switch pane {
          case .general: general
          case .account:
            NativeYunleAccountSettings(model: delegate.yunleAuth)
          case .cloud:
            NativeCloudSettings(model: delegate.model.cloud)
          case .system:
            DefaultLinkSettings(model: delegate.defaultLinks)
            runtime
          case .advanced:
            Section(text.copy("工作台", "Workbench")) {
              advanced(text.copy("配置文件", "Configuration Files"), "doc.text", "configuration")
              advanced(text.copy("运行历史", "Run History"), "clock", "history")
              advanced(text.copy("导入与导出", "Import & Export"), "arrow.left.arrow.right", "transfer")
              advanced(text.copy("帮助", "Help"), "questionmark.circle", "help")
              advanced(text.copy("完整设置", "All Settings"), "gearshape", "settings")
            }
          case .agents, .shortcuts, .projects:
            if let session = settings.session {
              if session.loading { ProgressView().controlSize(.small) }
              if let error = session.error { NativeErrorView(message: error) }
              if pane == .agents {
                AgentSettingsView(session: session)
              } else if let editor = session.editor {
                let draft = Bindable(editor).value
                if pane == .projects {
                  ProjectSettingsView(draft: draft)
                  CodexActivitySettings(model: delegate.model.codexActivity)
                } else {
                  ShortcutSettingsView(session: session, shortcuts: draft.shortcuts)
                }
              }
            } else {
              Text(text.copy("等待运行时连接…", "Waiting for the runtime…")).foregroundStyle(.secondary)
            }
          }
        }
        .formStyle(.grouped)
        .id(pane)
        .disabled(settings.session?.saving == true || settings.session?.loading == true)
        if let session = settings.session, pane == .projects || pane == .shortcuts || pane == .agents {
          SettingsActions(session: session, pane: pane)
        }
      }
      .frame(minWidth: 494, maxWidth: .infinity)
      .navigationTitle(pane.title)
      .toolbar {
        if #available(macOS 26.0, *) {
          ToolbarItem(placement: .navigation) {
            HStack(spacing: 0) {
              navigationButtons
            }
            .labelStyle(.iconOnly)
            .buttonStyle(SettingsNavigationButtonStyle())
            .background(.primary.opacity(0.07), in: Capsule())
          }
          .sharedBackgroundVisibility(.hidden)
        } else {
          ToolbarItemGroup(placement: .navigation) { navigationButtons }
        }
      }
    }
    .navigationSplitViewStyle(.balanced)
    .frame(minWidth: 740, idealWidth: 820, minHeight: 560, idealHeight: 620)
    .focusedSceneValue(\.findSettings, { searchFocused = true })
    .onChange(of: settings.requestedPane, initial: true) {
      guard let target = settings.requestedPane else { return }
      query = ""
      searchFocused = false
      navigation.select(target)
      settings.requestedPane = nil
    }
    .onDisappear { settings.session?.close() }
    .task(id: LoadKey(pane: pane, session: settings.session.map(ObjectIdentifier.init))) {
      await settings.session?.load(pane)
    }
  }

  @ViewBuilder private var navigationButtons: some View {
    Button(text.copy("后退", "Back"), systemImage: "chevron.backward") {
      query = ""
      navigation.back()
    }.disabled(busy || navigation.previous.isEmpty)
    Button(text.copy("前进", "Forward"), systemImage: "chevron.forward") {
      query = ""
      navigation.forward()
    }.disabled(busy || navigation.next.isEmpty)
  }

  private struct SettingsNavigationButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
      configuration.label
        .foregroundStyle(isEnabled ? .primary : .tertiary)
        .frame(width: 34, height: 32)
        .contentShape(Rectangle())
        .background(.primary.opacity(configuration.isPressed ? 0.1 : 0), in: Capsule())
    }
  }

  private func advanced(_ title: String, _ symbol: String, _ command: String) -> some View {
    Button {
      delegate.panels.showMainWindow()
      delegate.model.runWebCommand(command)
      dismiss()
    } label: {
      HStack {
        Label(title, systemImage: symbol)
        Spacer()
        Image(systemName: "arrow.up.forward").foregroundStyle(.secondary)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  private struct LoadKey: Equatable {
    let pane: SettingsPane
    let session: ObjectIdentifier?
  }

  @ViewBuilder private var general: some View {
    Section {
      Button {
        NSApp.orderFrontStandardAboutPanel(nil)
      } label: {
        HStack(spacing: 10) {
          Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 48, height: 48)
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 3) {
            Text("Craft Hub").font(.headline)
            if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
              Text(text.copy("版本 ", "Version ") + version).font(.callout).foregroundStyle(.secondary)
            }
          }
          Spacer()
          Text(text.copy("关于", "About")).foregroundStyle(.secondary)
          Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.secondary)
        }.padding(.vertical, 3).contentShape(Rectangle())
      }.buttonStyle(.plain)
    }
    Section {
      SettingsAppearancePicker(selection: preferences.theme) { theme in
        Task { await settings.update(theme: theme) }
      }
    }.disabled(!settings.available || settings.saving)
    Section {
      Picker(
        selection: Binding(
          get: { preferences.language }, set: { value in Task { await settings.update(language: value) } }
        )
      ) {
        Text("简体中文").tag(RuntimePreferences.Language.chinese)
        Text("English").tag(RuntimePreferences.Language.english)
      } label: {
        Label(text.copy("显示语言", "Language"), systemImage: "globe")
      }.disabled(!settings.available || settings.saving)
      Button {
        openWindow(id: "software-updates")
      } label: {
        HStack {
          Label(text.copy("软件更新", "Software Update"), systemImage: "gear.badge")
          Spacer()
          Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
        }.contentShape(Rectangle())
      }.buttonStyle(.plain)
    }
    if let error = settings.error { NativeErrorView(message: error) }
    Section {
      HealthMonitorToggle(monitor: delegate.model.diagnostics.monitor)
      Toggle(
        isOn: Binding(
          get: { delegate.notifications.enabled },
          set: { value in Task { await delegate.notifications.setEnabled(value) } }
        )
      ) {
        Label(text.copy("后台任务完成时通知", "Notify when background tasks finish"), systemImage: "bell.badge")
      }.disabled(delegate.notifications.requesting)
      if delegate.notifications.requesting {
        HStack {
          ProgressView().controlSize(.small)
          Text(
            text.copy("请在系统提示中选择是否允许通知。", "Respond to the system notification permission prompt.")
          ).font(.caption).foregroundStyle(.secondary)
        }
      }
      if let message = delegate.notifications.statusMessage {
        Text(message).font(.caption).foregroundStyle(.secondary)
      }
    }
  }

  @ViewBuilder private var runtime: some View {
    Section(text.copy("运行时", "Runtime")) {
      if case .ready(_, let node) = delegate.sidecar.state {
        LabeledContent("Node", value: node.version.description)
        Text(node.path).font(.caption).textSelection(.enabled)
      }
      Button(text.chooseNode) { delegate.sidecar.chooseNode(restart: false) }
      if let path = delegate.sidecar.explicitNodePath {
        Text(text.copy("下次启动使用：", "Use on next launch: ") + path).font(.caption).textSelection(.enabled)
      }
      PrivateNodeControls(sidecar: delegate.sidecar)

    }
  }
}

private struct SettingsActions: View {
  let session: SettingsSession
  let pane: SettingsPane
  @State private var confirm = false
  private var text: L10n { .text }
  var body: some View {
    Divider()
    HStack {
      Button(text.copy("重新载入", "Reload")) {
        if pane != .agents && session.dirty { confirm = true } else { reload() }
      }
      .confirmationDialog(text.copy("放弃项目与快捷方式的修改？", "Discard project and shortcut changes?"), isPresented: $confirm) {
        Button(text.copy("放弃修改", "Discard Changes"), role: .destructive) { reload() }
      }
      Spacer()
      if session.saving { ProgressView().controlSize(.small) }
      if pane != .agents {
        if session.dirty {
          Text(text.copy("项目或快捷方式有未保存的修改", "Unsaved project or shortcut changes"))
            .font(.caption).foregroundStyle(.secondary)
        }
        Button(text.copy("保存", "Save")) { Task { await session.save() } }
          .keyboardShortcut("s").buttonStyle(.borderedProminent).disabled(!session.dirty)
      }
    }.padding(14).disabled(session.loading || session.saving)
  }
  private func reload() { Task { await session.load(pane, reload: true) } }
}
