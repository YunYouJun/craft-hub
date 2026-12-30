import SwiftUI

/// The main window: a native sidebar and toolbar around the web workbench. The sidebar is a system list, so it
/// takes the system's sidebar material on every supported macOS version.
struct ContentView: View {
  @Bindable var model: WorkbenchModel
  let sidecar: RuntimeSidecar
  private var text: L10n { L10n.text }

  var body: some View {
    NavigationSplitView {
      List(
        selection: Binding(
          get: { model.sidebarSelection },
          set: model.selectSidebar)
      ) {
        Section {
          ForEach(Destination.primary) { destination in
            SidebarDestinationLabel(destination: destination)
              .tag(SidebarDestination.builtin(destination))
          }
        }
        if !model.pluginNavigation.workbenches.isEmpty || model.pluginNavigation.error != nil {
          Section(text.copy("插件工作台", "Plugin Workbenches")) {
            ForEach(model.pluginNavigation.workbenches) { workbench in
              Label {
                Text(workbench.title)
              } icon: {
                SidebarPluginIcon(icon: workbench.icon)
              }
              .tag(SidebarDestination.pluginWorkbench(workbench.path))
              .disabled(!model.pluginNavigation.canOpen)
              .help(workbench.description ?? workbench.title)
            }
            if let error = model.pluginNavigation.error {
              Button(text.copy("重新读取插件入口", "Reload Plugin Entries")) {
                Task { await model.loadPluginNavigation(locale: text.chinese ? "zh-CN" : "en", force: true) }
              }.help(error)
            }
          }
        }
        Section(text.manageSection) {
          ForEach(Destination.manage) { destination in
            SidebarDestinationLabel(destination: destination)
              .tag(SidebarDestination.builtin(destination))
          }
        }
      }
      .listStyle(.sidebar)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        SidebarAccountBar(cloud: model.cloud) { pane in
          model.settings.requestedPane = pane
          model.run("settings")
        }
      }
      .navigationSplitViewColumnWidth(min: 180, ideal: 210, max: 280)
      .dropDestination(for: URL.self) { urls, _ in
        guard urls.contains(where: \.isFileURL) else { return false }
        model.importProjects?(urls)
        return true
      }
      .onAppear { PerformanceTrace.mark(.sidebarAppeared) }
      .task(id: "\(model.connectionGeneration)-\(text.chinese)") {
        await model.loadPluginNavigation(locale: text.chinese ? "zh-CN" : "en")
      }
    } detail: {
      detail
        .navigationTitle(model.navigationTitle)
        .toolbar { toolbar }
    }
    .alert(
      text.copy("无法打开链接", "Could Not Open Link"),
      isPresented: Binding(
        get: { model.navigationError != nil }, set: { if !$0 { model.navigationError = nil } }
      )
    ) {
      Button(text.copy("好", "OK")) { model.navigationError = nil }
    } message: {
      Text(model.navigationError ?? "")
    }
    .sheet(
      isPresented: Binding(
        get: { model.workItemActions.target != nil },
        set: { if !$0 { model.workItemActions.close() } })
    ) {
      WorkItemQuickActionsSheet(model: model.workItemActions)
    }
    .sheet(
      item: Binding(
        get: { model.resourceBridge.importRequest }, set: { if $0 == nil { model.resourceBridge.closeImport() } })
    ) { request in
      ResourceBrowserImportView(declaration: request.declaration, vault: request.vault) { metadata in
        await model.resourceBridge.saveImport(request, metadata: metadata)
      }
    }
    .sheet(
      item: Binding(
        get: { model.connectionBrowser.request }, set: { if $0 == nil { model.connectionBrowser.invalidate() } })
    ) { request in
      ConnectionBrowserSignInView(
        request: request,
        save: { cookie in await model.connectionBrowser.save(request, cookie: cookie) },
        cancel: { model.connectionBrowser.invalidate() })
    }
  }

  @ViewBuilder private var detail: some View {
    let home = model.presentsNativeContent && model.selection == .overview
    switch sidecar.state {
    // Keep Home mounted across startup so the first snapshot and user selection survive the handshake.
    case .ready,
      .resolving where home, .starting where home, .sleeping where home && model.hasCachedNativeContent:
      VStack(spacing: 0) {
        if !model.cloud.approvals.isEmpty {
          Button(
            text.copy(
              "有 \(model.cloud.approvals.count) 个个人云远程请求待审阅",
              "\(model.cloud.approvals.count) Personal Cloud Requests Await Review")
          ) {
            model.presentSettings?()
            model.cloud.reviewPresented = true
          }.padding(8)
        }
        if model.observation.state == .reconnecting {
          Text(text.copy("实时更新正在重连，显示的数据可能已过期。", "Reconnecting live updates; displayed data may be stale."))
            .font(.caption).foregroundStyle(.secondary).padding(8)
        }
        if let message = sidecar.nodeSelectionMessage {
          Text(message).font(.caption).foregroundStyle(.secondary).padding(8).textSelection(.enabled)
        }
        if let message = sidecar.recoveryMessage {
          Text(message).font(.caption).foregroundStyle(.secondary).padding(8)
        }
        EnvironmentSplitView(
          model: model, environment: model.selection == .environment ? model.machine?.environment : nil
        ) {
          workbenchContent
        }
      }
    case .resolving:
      if model.hasCachedNativeContent {
        cachedWakingView
      } else {
        StatusView(symbol: "magnifyingglass", title: text.findingNode, showsProgress: true)
      }
    case .starting(let node):
      if model.hasCachedNativeContent {
        cachedWakingView
      } else {
        StatusView(
          symbol: "bolt.horizontal", title: text.starting, message: text.usingNode(node.path, node.version.description),
          showsProgress: true)
      }
    case .missingNode:
      StatusView(
        symbol: "exclamationmark.triangle", title: text.missingNodeTitle,
        message: [
          sidecar.nodeSelectionMessage, text.missingNodeMessage, sidecar.loginPathError,
          text.copy(
            "“读取登录 PATH”会运行一次 zsh/bash 的非交互登录启动文件，最多 5 秒。",
            "Read Login PATH runs your zsh/bash noninteractive login startup files once, for at most 5 seconds."),
        ].compactMap { $0 }.joined(separator: "\n\n")
      ) {
        VStack(spacing: 14) {
          HStack {
            Button(text.chooseNode) { sidecar.chooseNode() }.buttonStyle(.borderedProminent).disabled(
              sidecar.privateNode.busy || sidecar.readingLoginPath)
            Button(text.copy("读取登录 PATH", "Read Login PATH")) { sidecar.readLoginPath() }.disabled(
              sidecar.readingLoginPath || sidecar.privateNode.busy)
            Button(text.retry) { sidecar.start() }.disabled(sidecar.privateNode.busy || sidecar.readingLoginPath)
            if sidecar.readingLoginPath { ProgressView().controlSize(.small) }
          }
          PrivateNodeControls(sidecar: sidecar)
        }.frame(maxWidth: NativePageLayout.ContentWidth.emptyState.maximum)
      }
    case .sleeping:
      if model.hasCachedNativeContent {
        cachedWakingView
          .onAppear { sidecar.ensureStarted() }
      } else {
        StatusView(symbol: "bolt.horizontal", title: text.starting, showsProgress: true)
          .onAppear { sidecar.ensureStarted() }
      }
    case .failed(let message):
      StatusView(symbol: "xmark.octagon", title: text.failedTitle, message: message) {
        VStack(spacing: 14) {
          Button(text.retry) { sidecar.start() }.buttonStyle(.borderedProminent).disabled(sidecar.privateNode.busy)
          PrivateNodeControls(sidecar: sidecar)
        }.frame(maxWidth: NativePageLayout.ContentWidth.emptyState.maximum)
      }
    }
  }

  @ViewBuilder private var cachedWakingView: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(text.copy("正在唤醒 Craft Hub 运行时…", "Waking Craft Hub runtime…"))
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      .padding(8)
      if model.selection == .projects {
        ProjectsView(
          projects: model.projects, findRequest: model.findRequest,
          openProject: { model.selectProject($0, capability: nil) },
          showWorkbench: model.showWebWorkbench)
      }
    }
  }

  private var workbenchContent: some View {
    ZStack {
      // Create on first use, retain until idle grace expires (unless dirty), then renew per generation.
      if model.webContentRequested, let webURL = model.activeWebBootstrapURL {
        WorkbenchWebView(url: webURL, model: model)
          .id(model.webSessionGeneration)
          .opacity(model.presentsNativeContent ? 0 : 1)
          .allowsHitTesting(!model.presentsNativeContent)
          .accessibilityHidden(model.presentsNativeContent)
      } else if !model.presentsNativeContent {
        StatusView(
          symbol: "globe",
          title: text.copy("正在连接工作台视图…", "Connecting workbench view…"),
          showsProgress: true
        )
        .onAppear { model.ensureWebSessionIfNeeded() }
      }
      if model.presentsNativeContent {
        if model.selection == .overview {
          TodayFocusView(
            today: model.today, connectionGeneration: model.connectionGeneration, capture: { model.run("capture") },
            palette: { model.run("palette") }, recentProjects: Array(model.recentProjects.prefix(3)),
            openProject: { model.selectProject($0, capability: nil) }, navigate: model.navigateToWebPath,
            showWorkbench: model.showWebWorkbench, workItemActions: model.workItemActions
          )
          .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if model.selection == .spaces {
          DocumentSpacesView(model: model).id(model.connectionGeneration)
        } else if model.selection == .projects {
          Group {
            if model.projectCommand.capabilityID != nil {
              ProjectCommandView(
                model: model.projectCommand, externalTerminal: model.projectTerminal,
                back: model.closeProjectCommand,
                openWeb: {
                  if let project = model.projectCommand.projectID {
                    model.showProjectWeb(project, capability: model.projectCommand.capabilityID)
                  }
                })
            } else if model.projectDetails.projectID != nil {
              ProjectDetailsView(
                model: model.projectDetails, externalTerminal: model.projectTerminal,
                openSpaces: model.showProjectSpaces,
                findRequest: model.findRequest,
                back: { model.select(.projects) }, openWeb: model.showProjectWeb,
                openCommand: { project, capability in model.showProjectCommand(project, capability: capability) })
            } else {
              ProjectsView(
                projects: model.projects, findRequest: model.findRequest,
                openProject: { model.selectProject($0, capability: nil) },
                showWorkbench: model.showWebWorkbench)
            }
          }
          .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if model.selection == .marketplace {
          PluginsView(
            model: model.plugins, findRequest: model.findRequest,
            restart: {
              guard let restart = model.restartRuntime else { return }
              try await restart()
            }
          ).onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if model.selection == .diagnostics, case .ready(_, let node) = sidecar.state {
          DiagnosticsView(
            model: model.diagnostics, projects: model.projects, findRequest: model.findRequest, node: node,
            openTarget: model.openDiagnostic
          )
          .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if model.selection == .tools, let machine = model.machine {
          ToolsView(
            model: machine.favorites, navigation: model.websiteNavigation, page: model.toolsPage,
            findRequest: model.findRequest, navigate: model.navigateToWebPath,
            showLocalApplications: model.showLocalApplications
          )
          .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if model.selection == .environment, let machine = model.machine {
          LocalEnvironmentView(environment: machine.environment, findSoftware: model.findSoftware)
            .id(model.connectionGeneration)
            .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        } else if let machine = model.machine {
          SoftwareView(machine: machine, findRequest: model.findRequest, showWorkbench: model.showWebWorkbench)
            .id(model.connectionGeneration)
            .onAppear { PerformanceTrace.mark(.nativePageAppeared) }
        }
      }
    }
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .navigation) {
      Button(action: model.goBack) { Label(text.back, systemImage: "chevron.left") }
        .disabled(!model.canGoBack)
      Button(action: model.goForward) { Label(text.forward, systemImage: "chevron.right") }
        .disabled(!model.canGoForward)
    }
    ToolbarItemGroup(placement: .primaryAction) {
      if model.selection?.isNative == true && model.selection != .environment && model.showsWebContent {
        Button {
          model.returnToNativeContent()
        } label: {
          Label(
            model.selection == .projects && model.projectDetails.projectID != nil
              ? text.copy("返回原生项目", "Back to Native Project") : text.copy("返回列表", "Back to List"),
            systemImage: "list.bullet")
        }
      }
      Button {
        model.run("palette")
      } label: {
        Label(text.search, systemImage: "magnifyingglass")
      }
      .help(text.search)
      Button(action: model.reload) { Label(text.reload, systemImage: "arrow.clockwise") }
        .help(text.reload)
        .disabled(
          model.selection == .environment && model.presentsNativeContent && model.machine?.environment.checking == true)
    }
  }
}

/// A native placeholder shown while the runtime starts or when it cannot start, so the window is never blank.
struct StatusView<Actions: View>: View {
  let symbol: String
  let title: String
  var message: String?
  var showsProgress = false
  @ViewBuilder var actions: () -> Actions

  var body: some View {
    VStack(spacing: 14) {
      if showsProgress {
        ProgressView().controlSize(.large)
      } else {
        Image(systemName: symbol).font(.system(size: 34, weight: .regular)).foregroundStyle(.secondary)
      }
      Text(title).font(.title3.weight(.semibold)).multilineTextAlignment(.center)
      if let message {
        Text(message)
          .font(.callout)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .textSelection(.enabled)
      }
      HStack { actions() }.padding(.top, 4)
    }
    .nativePageContent(.emptyState)
    .padding(.vertical, 32)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

extension StatusView where Actions == EmptyView {
  init(symbol: String, title: String, message: String? = nil, showsProgress: Bool = false) {
    self.init(symbol: symbol, title: title, message: message, showsProgress: showsProgress) { EmptyView() }
  }
}
