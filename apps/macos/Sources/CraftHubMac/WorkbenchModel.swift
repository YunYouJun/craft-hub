import CraftHubMacCore
import Foundation
import Observation
import WebKit

/// Shared state between the native chrome and the embedded web workbench.
@MainActor
@Observable
final class WorkbenchModel {
  var selection: Destination? = .overview
  private(set) var machine: MachineModel?
  let projects = ProjectsModel()
  let projectDetails = ProjectDetailsModel()
  let projectCommand = ProjectCommandModel()
  let projectTerminal: ProjectTerminalModel
  let today: TodayFocusModel
  let settings = NativeSettingsModel()
  let plugins = PluginsModel()
  let diagnostics = DiagnosticsModel()
  let websiteNavigation = WebsiteNavigationModel()
  let pluginNavigation = PluginNavigationModel()
  private(set) var pluginWorkbenchPath: String?
  var sidebarSelection: SidebarDestination? {
    if let pluginWorkbenchPath { return .pluginWorkbench(pluginWorkbenchPath) }
    return selection.map(SidebarDestination.builtin)
  }
  var navigationTitle: String {
    pluginNavigation.workbenches.first { $0.path == pluginWorkbenchPath }?.title ?? selection?.title ?? "Craft Hub"
  }
  private(set) var toolsPage: ToolsPage
  let cloud = NativeCloudModel()
  let codexActivity = CodexActivityModel()
  private(set) var connectionGeneration = UUID()
  let resourceBridge = ResourceDesktopBridge()
  let connectionBrowser = ConnectionBrowserBridge()
  let workItemActions = WorkItemQuickActionsModel()
  private(set) var recentProjectIDs: [String]
  let observation = RuntimeObservation()
  private(set) var webOperationPending = false
  private(set) var webDraftDirty = false
  private(set) var showsWebContent = false
  /// Created on first web presentation and renewed per generation if disposed during idle residency.
  private(set) var webContentRequested = false
  private(set) var webSessionGeneration = UUID()
  private(set) var activeWebBootstrapURL: URL?
  private var webSessionNeedsRenewal = false
  @ObservationIgnored private var webRenewalTask: Task<Void, Never>?
  var canDisposeWebSession: Bool {
    !webOperationPending && !webDraftDirty && connectionBrowser.request == nil && resourceBridge.importRequest == nil
  }
  private var environmentHistory = EnvironmentHistory()
  var environmentWebPath: String? {
    guard selection == .environment, environmentHistory.current != Destination.environment.path else { return nil }
    return environmentHistory.current
  }
  private var showingEnvironmentPage: Bool { selection == .environment && environmentWebPath != nil }
  var presentsNativeContent: Bool { selection?.isNative == true && !showsWebContent && !showingEnvironmentPage }
  var hasCachedNativeContent: Bool {
    presentsNativeContent
      && ((selection == .overview && today.snapshot != nil)
        || (selection == .projects && !projects.projects.isEmpty && projectDetails.projectID == nil
          && projectCommand.capabilityID == nil))
  }
  private var webCanGoBack = false
  private var webCanGoForward = false
  var canGoBack: Bool {
    selection == .environment ? environmentHistory.canGoBack : !presentsNativeContent && webCanGoBack
  }
  var canGoForward: Bool {
    selection == .environment ? environmentHistory.canGoForward : !presentsNativeContent && webCanGoForward
  }
  var navigationError: String?
  private(set) var findRequest = 0
  /// The route the web workbench last reported; the sidebar follows it without navigating again.
  private(set) var route = "/overview"
  private var routeSection: String?
  private var routeDestination: Destination? {
    route.hasPrefix("/integrations/") && routeSection == "environment"
      ? .environment : Destination.matching(path: route)
  }
  var webView: WKWebView? { retainedWebSession?.webView }
  @ObservationIgnored private var retainedWebSession: WorkbenchWebSession?
  @ObservationIgnored var restartRuntime: (() async throws -> Void)?
  @ObservationIgnored var presentPanel: ((String, String?) -> Void)?
  @ObservationIgnored var presentCapture: ((CaptureSeed?) -> Void)?
  @ObservationIgnored var importProjects: (([URL]) -> Void)?
  @ObservationIgnored var presentSettings: (() -> Void)?
  @ObservationIgnored private var preferencesClient: RuntimeAPIClient?
  @ObservationIgnored private var webReady = false
  @ObservationIgnored private var pendingSelection: String?
  @ObservationIgnored private var desktopLinks = DesktopLinkInbox()
  @ObservationIgnored private var pendingApplicationMaintenance: ApplicationMaintenanceLink?
  @ObservationIgnored private var desktopLinksPending = false
  @ObservationIgnored private var runtimeConnected = false
  @ObservationIgnored private var configurationNavigation = UUID()
  @ObservationIgnored private let defaults: UserDefaults
  private static let lastDestinationKey = "lastDestination"
  private static let toolsPageKey = "toolsPage"

  init(defaults: UserDefaults = NativeStorage.defaults) {
    self.defaults = defaults
    today = TodayFocusModel()
    projectTerminal = ProjectTerminalModel(defaults: defaults)
    selection = defaults.string(forKey: Self.lastDestinationKey).flatMap(Destination.init(rawValue:)) ?? .overview
    toolsPage = defaults.string(forKey: Self.toolsPageKey).flatMap(ToolsPage.init(rawValue:)) ?? .favorites
    recentProjectIDs = defaults.stringArray(forKey: "recentProjects") ?? []
  }

  var recentProjects: [PaletteProject] {
    Array(recentProjectIDs.compactMap { id in projects.projects.first { $0.id == id } }.prefix(8))
  }

  var spaceProjectID: String?

  func showProjectSpaces(_ id: String) {
    select(.spaces)
    if selection == .spaces { spaceProjectID = id }
  }

  func select(_ destination: Destination?, path: String? = nil) {
    guard canLeaveWebOperation() else {
      selection = routeDestination
      return
    }
    guard projectCommand.canChangeContext else {
      selection = .projects
      navigationError = L10n.text.copy("请先核对当前命令操作的结果。", "Review the current command operation before leaving.")
      return
    }
    workItemActions.close()
    configurationNavigation = UUID()
    if destination != .marketplace { plugins.cancelNavigation() }
    guard let destination else { return }
    spaceProjectID = nil
    selection = destination
    resourceBridge.invalidate()
    connectionBrowser.invalidate()
    webView?.evaluateJavaScript("window.dispatchEvent(new Event('craft-hub-conceal'))", completionHandler: nil)
    pluginWorkbenchPath = nil
    projectCommand.close()
    projectDetails.close()
    projectTerminal.select(projectID: nil)
    PerformanceTrace.mark(.pageRequested)
    showsWebContent = false
    pendingSelection = nil
    defaults.set(destination.rawValue, forKey: Self.lastDestinationKey)
    if destination == .environment {
      environmentHistory.visit(path ?? destination.path)
    } else {
      environmentHistory = EnvironmentHistory()
    }
    guard !destination.isNative || showingEnvironmentPage else { return }
    requestWebContent("window.__craftHubNavigate?.(\(Self.jsonString(path ?? destination.path)))")
  }

  func selectSidebar(_ destination: SidebarDestination?) {
    guard canLeaveWebOperation() else { return }
    switch destination {
    case .builtin(let destination):
      selection = destination
      select(destination)
    case .pluginWorkbench(let path):
      guard pluginNavigation.canOpen, pluginNavigation.workbenches.contains(where: { $0.path == path }),
        projectCommand.canChangeContext
      else { return }
      showIntegrationWeb(path)
      pluginWorkbenchPath = path
    case nil: break
    }
  }

  func loadPluginNavigation(locale: String, force: Bool = false) async {
    await pluginNavigation.load(locale: locale, force: force)
    if pluginNavigation.canOpen, let path = pluginWorkbenchPath,
      !pluginNavigation.workbenches.contains(where: { $0.path == path })
    {
      selectSidebar(.builtin(.workbenches))
    }
  }

  func connect(_ connection: RuntimeConnection?, preserveCached: Bool = false) {
    if runtimeConnected { pendingSelection = nil }
    runtimeConnected = connection != nil
    connectionGeneration = UUID()
    webSessionGeneration = UUID()
    activeWebBootstrapURL = connection?.bootstrapURL
    webSessionNeedsRenewal = false
    webRenewalTask?.cancel()
    webRenewalTask = nil
    configurationNavigation = UUID()
    webReady = false
    webOperationPending = false
    webDraftDirty = false
    retainedWebSession?.invalidate()
    retainedWebSession = nil
    machine?.disconnect()
    machine = connection.map { MachineModel(client: RuntimeAPIClient(connection: $0)) }
    projects.connect(connection.map { RuntimeAPIClient(connection: $0) }, preserveCached: preserveCached)
    projectDetails.connect(connection.map { RuntimeAPIClient(connection: $0) })
    projectCommand.connect(connection.map { RuntimeAPIClient(connection: $0) })
    projectTerminal.connect(connection.map { RuntimeAPIClient(connection: $0) })
    today.connect(connection.map { RuntimeAPIClient(connection: $0) }, preserveCached: preserveCached)
    preferencesClient = connection.map { RuntimeAPIClient(connection: $0) }
    settings.connect(preferencesClient)
    cloud.connect(preferencesClient)
    codexActivity.connect(preferencesClient)
    plugins.connect(preferencesClient)
    diagnostics.connect(preferencesClient)
    websiteNavigation.connect(preferencesClient)
    pluginNavigation.connect(preferencesClient)
    pluginWorkbenchPath = nil
    resourceBridge.connect(preferencesClient)
    connectionBrowser.connect(preferencesClient)
    workItemActions.connect(preferencesClient)
    workItemActions.handoff = { [weak self] source in
      guard let self, canLeaveWebOperation(), projectCommand.canChangeContext,
        let data = try? JSONEncoder().encode(source)
      else { return }
      workItemActions.close()
      let reference = String(decoding: data, as: UTF8.self)
      requestWebContent("window.dispatchEvent(new CustomEvent('craft-hub-work-handoff', { detail: \(reference) }))")
    }
    workItemActions.completed = { [weak self] _ in
      guard let self else { return }
      await self.today.refreshWorkItems()
    }
    workItemActions.completion.refreshAfterChange = { [weak self] in await self?.today.refreshWorkItems() }
    workItemActions.completion.completed = { [weak self] target, receipt, undoing in
      self?.today.applyCompletion(target, receipt: receipt, undoing: undoing)
    }
    NativePreferences.shared.refresh(preferencesClient)
    observation.connect(connection)
    if connection != nil {
      Task { await projects.load() }
      // Normally the initial subscription starts the read. A stalled event stream must
      // not prevent Home from reaching the independent HTTP endpoint.
      let current = connectionGeneration
      Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(350))
        guard let self, current == connectionGeneration, observation.state != .connected else { return }
        await loadTodayIfPresented()
      }
    }
    if connection != nil, let selection, !selection.isNative || showingEnvironmentPage, pendingSelection == nil,
      !desktopLinksPending
    {
      let path = resumePath(for: selection)
      pendingSelection = "window.__craftHubNavigate?.(\(Self.jsonString(path)))"
    }
    showsWebContent = pendingSelection != nil || desktopLinksPending
    webContentRequested = showsWebContent
    webCanGoBack = false
    webCanGoForward = false
    if let link = pendingApplicationMaintenance { openApplicationMaintenance(link) }
  }

  /// Menu items can use the local snapshot. The Home view joins or starts the live read on entry.
  func loadTodayIfPresented() async {
    guard selection == .overview, presentsNativeContent else { return }
    await today.load()
  }

  func invalidate(_ changes: Set<RuntimeChange>, streamSync: Bool = false) {
    if !changes.isDisjoint(with: [.settings, .plugins, .pluginUpdate, .userConfig, .projects]) {
      workItemActions.invalidate()
    }
    if changes.contains(.settings) { NativePreferences.shared.refresh(preferencesClient) }
    projects.invalidate(changes)
    projectDetails.invalidate(changes)
    projectCommand.invalidate(changes)
    plugins.invalidate(changes)
    diagnostics.invalidate(changes)
    websiteNavigation.invalidate(changes)
    if pluginNavigation.invalidate(changes) {
      Task { await loadPluginNavigation(locale: L10n.text.chinese ? "zh-CN" : "en") }
    }
    // plugin-update only reports that the automatic check finished. Actual mutations
    // emit plugin-change independently. Catalog-only refreshes do not change work sources.
    if !changes.isDisjoint(with: [.settings, .plugins, .userConfig, .integrations]) {
      if !streamSync && changes.contains(.userConfig) {
        today.invalidate()
      } else {
        today.markWorkItemsStale(readOnly: !changes.isDisjoint(with: [.settings, .plugins]))
      }
      Task { await loadTodayIfPresented() }
    }
    Task { await projects.load() }
    guard let machine else { return }
    machine.invalidate(changes)
    guard presentsNativeContent else { return }
    let destination = selection
    Task {
      if destination == .projects, projectDetails.projectID != nil { await projectDetails.load() }
      if destination == .projects, projectCommand.capabilityID != nil { await projectCommand.load() }
      if destination == .marketplace { await plugins.load() }
      if destination == .diagnostics { await diagnostics.load() }
      if destination == .software {
        await machine.loadSoftware()
        await machine.softwareSources.load()
      }
      if destination == .tools {
        if toolsPage == .navigation {
          await websiteNavigation.load(locale: L10n.text.chinese ? "zh-CN" : "en")
        } else {
          await machine.favorites.load()
        }
      }
    }
  }

  private func resumePath(for destination: Destination) -> String {
    if destination == .environment, let environmentWebPath { return environmentWebPath }
    return routeDestination == destination ? route : destination.path
  }

  func showWebWorkbench() {
    if let pluginWorkbenchPath {
      requestWebContent("window.__craftHubNavigate?.(\(Self.jsonString(pluginWorkbenchPath)))")
      return
    }
    // Returning to the same section resumes its current detail/editor rather than navigating away from a draft.
    if let selection, routeDestination != selection {
      let path = selection == .tools ? toolsPage.path : selection.path
      requestWebContent("window.__craftHubNavigate?.(\(Self.jsonString(path)))")
    } else {
      requestWebContent()
    }
  }

  func routeChanged(_ path: String, section: String? = nil) {
    // Ignore the bootstrap route until the requested environment page has been delivered.
    if showingEnvironmentPage, pendingSelection != nil, !webReady, path == "/overview" { return }
    if route != path {
      resourceBridge.invalidate()
      connectionBrowser.invalidate()
    }
    if let section {
      routeSection = section
    } else if route != path {
      routeSection = nil
    }
    route = path
    // The hidden web page may finish an earlier navigation while a native page is already selected.
    guard !presentsNativeContent else { return }
    pluginWorkbenchPath = pluginNavigation.workbenches.first { $0.path == path }?.path
    if let page = ToolsPage(path: path) {
      showTools(page)
      return
    }
    if let plugin = PluginRoute(path: path) {
      openNativePlugin(package: plugin.package, source: plugin.source)
      return
    }
    if path == Destination.environment.path {
      select(.environment)
      return
    }
    let destination = routeDestination
    if destination != .environment {
      environmentHistory = EnvironmentHistory()
    } else if environmentWebPath?.components(separatedBy: "?").first != path {
      environmentHistory.visit(path)
    }
    if destination != selection {
      selection = destination
      if let destination { defaults.set(destination.rawValue, forKey: Self.lastDestinationKey) }
    }
  }

  func historyChanged(back: Bool, forward: Bool) {
    webCanGoBack = back
    webCanGoForward = forward
  }

  func goBack() { navigateHistory(forward: false) }
  func goForward() { navigateHistory(forward: true) }

  private func navigateHistory(forward: Bool) {
    guard canLeaveWebOperation() else { return }
    if selection == .environment {
      guard let path = environmentHistory.move(forward: forward) else { return }
      select(.environment, path: path == Destination.environment.path ? nil : path)
    } else if !presentsNativeContent {
      if forward { webView?.goForward() } else { webView?.goBack() }
    }
  }

  func findSoftware(_ name: String) {
    guard selection == .environment, presentsNativeContent, let machine else { return }
    select(.software)
    guard selection == .software else { return }
    machine.softwareTab = "catalog"
    machine.softwareFilter = "all"
    machine.search = name
  }

  func find() {
    if presentsNativeContent
      && [.projects, .tools, .software, .marketplace, .diagnostics].contains(selection)
    {
      findRequest += 1
    } else {
      run("palette")
    }
  }

  func acceptDesktopLink(_ url: URL) {
    guard canLeaveWebOperation() else { return }
    guard projectCommand.canChangeContext else {
      navigationError = L10n.text.copy("请先核对当前命令操作的结果。", "Review the current command operation before leaving.")
      return
    }
    projectCommand.cancelReview()
    if let link = ApplicationMaintenanceLink(url: url) {
      openApplicationMaintenance(link)
      return
    }
    if url.host?.lowercased() == "cloud" {
      presentSettings?()
      Task { await cloud.adopt(url) }
      return
    }
    guard desktopLinks.accept(url) else {
      navigationError = L10n.text.copy("无法打开此 Craft Hub 链接。", "This Craft Hub link could not be opened.")
      return
    }
    navigationError = nil
    configurationNavigation = UUID()
    desktopLinksPending = true
    webContentRequested = true
    showsWebContent = true
    deliverDesktopLinks()
  }

  private func openApplicationMaintenance(_ link: ApplicationMaintenanceLink) {
    configurationNavigation = UUID()
    showsWebContent = false
    selection = .software
    navigationError = nil
    guard let machine else {
      pendingApplicationMaintenance = link
      return
    }
    pendingApplicationMaintenance = nil
    machine.softwareTab = "uninstall"
    let model = machine.applicationMaintenance
    model.bundleId = link.bundleId
    model.query = ""
    model.selection = nil
    Task {
      await model.load()
      guard self.machine === machine, machine.softwareTab == "uninstall", model.bundleId == link.bundleId else {
        return
      }
      model.selection = model.applications.first?.id
    }
  }

  private func deliverDesktopLinks() {
    guard webReady, let webView else { return }
    let links = desktopLinks.drain()
    desktopLinksPending = false
    guard !links.isEmpty else { return }
    for url in links {
      webView.callAsyncJavaScript(
        "await window.__craftHubDesktopLink(url); return true", arguments: ["url": url], in: nil, in: .page
      ) { [weak self, weak webView] result in
        guard let self, self.webView === webView else { return }
        if case .failure = result {
          self.navigationError = L10n.text.copy(
            "链接无效或此候选版尚不支持该入口。未执行任何操作。",
            "The link is invalid or unsupported by this candidate. No action was performed.")
        }
      }
    }
  }
  func reload() {
    if selection == .environment, presentsNativeContent {
      if let environment = machine?.environment { Task { await environment.check(force: true) } }
      return
    }
    guard canLeaveWebOperation() else { return }
    Task { await loadPluginNavigation(locale: L10n.text.chinese ? "zh-CN" : "en", force: true) }
    if presentsNativeContent {
      Task {
        if selection == .marketplace {
          await plugins.load(force: true)
          if plugins.tab == .hosts { await plugins.hostComponents.load() }
        }
        if selection == .diagnostics { await diagnostics.load(force: true) }
        if selection == .projects {
          if projectCommand.capabilityID != nil { await projectCommand.load(force: true) }
          if projectDetails.projectID != nil {
            await projectDetails.load(force: true)
          } else {
            await projects.load(force: true)
          }
        }
        if selection == .overview { await today.load(force: true) }
        if selection == .software { await machine?.loadSoftware(force: true) }
        if selection == .tools {
          if toolsPage == .navigation {
            await websiteNavigation.load(locale: L10n.text.chinese ? "zh-CN" : "en", force: true)
          } else {
            await machine?.favorites.load(force: true)
          }
        }
      }
    } else {
      webView?.reload()
    }
  }
  func run(_ command: String) {
    if command == "settings", let presentSettings {
      presentSettings()
      return
    }
    if command == "palette" || command == "capture" {
      presentPanel?(command, nil)
      return
    }
    runWebCommand(command)
  }

  func runWebCommand(_ command: String) {
    requestWebContent("window.__craftHubCommand?.(\(Self.jsonString(command)))")
  }

  func selectProject(_ project: String, capability: String?) {
    guard canLeaveWebOperation() else { return }
    if let capability {
      guard preferencesClient != nil else {
        showProjectWeb(project, capability: capability)
        return
      }
      guard projectCommand.canChangeContext else { return }
      select(.projects)
      selection = .projects
      rememberProject(project)
      projectDetails.select(project)
      projectTerminal.select(projectID: project)
      let navigation = UUID()
      configurationNavigation = navigation
      Task {
        await projectDetails.load()
        guard configurationNavigation == navigation, projectDetails.projectID == project else { return }
        if projectDetails.snapshot?.discovery.capabilities.contains(where: {
          $0.id == capability && $0.kind == "command"
        }) == true {
          showProjectCommand(project, capability: capability)
        } else if projectDetails.canReview {
          showProjectWeb(project, capability: capability)
        }
      }
      return
    }
    select(.projects)
    selection = .projects
    rememberProject(project)
    projectDetails.select(project)
    projectTerminal.select(projectID: project)
  }

  /// Choosing a command opens native inspection only; starting it always requires a separate reviewed action.
  func showProjectCommand(_ project: String, capability: String) {
    guard canLeaveWebOperation() else { return }
    guard projectCommand.canChangeContext else { return }
    configurationNavigation = UUID()
    selection = .projects
    showsWebContent = false
    pendingSelection = nil
    rememberProject(project)
    projectDetails.select(project)
    projectCommand.select(project: project, capability: capability)
    projectTerminal.select(projectID: project, capabilityID: capability)
  }

  func closeProjectCommand() {
    guard projectCommand.canChangeContext else { return }
    projectCommand.close()
    projectTerminal.select(projectID: projectDetails.projectID)
  }

  /// Enter the existing review flow only on an explicit user action; native inspection never runs it implicitly.
  func showProjectWeb(_ project: String, capability: String? = nil) {
    guard projectCommand.canChangeContext else { return }
    projectCommand.cancelReview()
    projectTerminal.select(projectID: nil)
    rememberProject(project)
    selection = .projects
    projectDetails.select(project)
    var value = ["projectId": project]
    value["capabilityId"] = capability
    guard let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8)
    else { return }
    requestWebContent("window.__craftHubSelect?.(\(json))")
  }

  func returnToNativeContent() {
    guard canLeaveWebOperation() else { return }
    if selection == .projects, projectDetails.projectID != nil {
      showsWebContent = false
      pendingSelection = nil
      projectTerminal.select(projectID: projectDetails.projectID, capabilityID: projectCommand.capabilityID)
    } else {
      select(selection)
    }
  }

  private func rememberProject(_ project: String) {
    recentProjectIDs = Array(([project] + recentProjectIDs.filter { $0 != project }).prefix(20))
    defaults.set(recentProjectIDs, forKey: "recentProjects")
    defaults.set(Destination.projects.rawValue, forKey: Self.lastDestinationKey)
    projects.selectedID = project
  }

  func openDiagnostic(_ target: DiagnosticSnapshot.Target) {
    switch target.type {
    case "settings": run("settings")
    case "marketplace":
      openNativePlugin(package: target.package, source: target.sourceId)
    case "project":
      if let id = target.projectId, projects.projects.contains(where: { $0.id == id }) {
        selectProject(id, capability: nil)
      } else {
        navigationError = L10n.text.copy("项目已不在登记列表中。", "This project is no longer registered.")
      }
    case "integration":
      guard let id = target.integrationId, let client = preferencesClient else { return }
      Task {
        do {
          let path = try await client.diagnosticIntegrationPath(id)
          guard preferencesClient === client else { return }
          if let path {
            navigateToWebPath(path)
          } else {
            navigationError = L10n.text.copy(
              "此集成暂无可用页面，请检查插件状态。", "This integration has no available view. Review its plugin status.")
          }
        } catch { if preferencesClient === client { navigationError = error.localizedDescription } }
      }
    default: break
    }
  }

  func navigateToWebPath(_ path: String) {
    guard canLeaveWebOperation() else { return }
    configurationNavigation = UUID()
    navigationError = nil
    if pluginNavigation.workbenches.contains(where: { $0.path == path }) {
      selectSidebar(.pluginWorkbench(path))
      return
    }
    if let page = ToolsPage(path: path) {
      showTools(page)
      return
    }
    if let plugin = PluginRoute(path: path) {
      openNativePlugin(package: plugin.package, source: plugin.source)
      return
    }
    if ["/overview", "/marketplace", "/diagnostics", "/tools", "/software"].contains(path),
      let destination = Destination.matching(path: path)
    {
      selection = destination
      select(destination)
      return
    }
    if path.hasPrefix("/integrations/") {
      let parts = URLComponents(string: path)
      let project = parts?.queryItems?.first { $0.name == "project" }?.value ?? ""
      guard project.isEmpty || projects.projects.contains(where: { $0.id == project }) else {
        navigationError = L10n.text.copy("项目已不在登记列表中。", "This project is no longer registered.")
        return
      }
    }
    showIntegrationWeb(path)
  }
  private func showTools(_ page: ToolsPage) {
    toolsPage = page
    defaults.set(page.rawValue, forKey: Self.toolsPageKey)
    pendingSelection = nil
    selection = .tools
    select(.tools)
  }
  private func openNativePlugin(package: String?, source: String?) {
    selection = .marketplace
    select(.marketplace)
    Task {
      await plugins.show(package: package, source: source) {
        self.selection == .marketplace && self.presentsNativeContent
      }
    }
  }
  /// Plugin views share the browser renderer; the URL retains their declared project scope.
  func showIntegrationWeb(_ path: String) {
    guard canLeaveWebOperation() else { return }
    if path.split(separator: "?").first == "/environment" {
      select(.environment)
    } else if path.hasPrefix("/environment/")
      || machine?.environment.configurations.contains(where: { $0.id == path }) == true
    {
      select(.environment, path: path)
    } else if let destination = Destination.matching(path: path), !destination.isNative {
      select(destination, path: path)
    } else {
      requestWebContent("window.__craftHubNavigate?.(\(Self.jsonString(path)))")
    }
    pluginWorkbenchPath = pluginNavigation.workbenches.first { $0.path == path }?.path
  }
  /// Plugin configuration links use the same scoped Web page as workbench and diagnostic entries.
  func openConfiguration(_ path: String) {
    guard canLeaveWebOperation() else { return }
    navigateToWebPath(path)
  }
  /// Called only after the sidecar validates a desktop link. Import links fill a draft without fetching or adding it.
  func openPluginManagement(catalogURL: String?) throws {
    if let catalogURL {
      guard !plugins.busy else {
        throw NSError(
          domain: "CraftHubNavigation", code: 1,
          userInfo: [
            NSLocalizedDescriptionKey: L10n.text.copy(
              "请等待当前插件操作完成，再打开来源链接。", "Wait for the current plugin operation before opening the source link.")
          ])
      }
      plugins.prepareSourceImport(catalogURL)
    }
    selection = .marketplace
    select(.marketplace)
  }
  /// Create only at the first web presentation; window recreation reuses the page and its one-use bootstrap.
  func webSession(url: URL) -> WorkbenchWebSession {
    if let retainedWebSession { return retainedWebSession }
    let session = WorkbenchWebSession(url: url, model: self)
    retainedWebSession = session
    return session
  }
  /// Disposes the hidden WebView when idle without clearing cached menu snapshots or unsaved state.
  @discardableResult
  func disposeWebSessionIfIdle() -> Bool {
    guard canDisposeWebSession else { return false }
    guard retainedWebSession != nil || webContentRequested else { return true }
    retainedWebSession?.invalidate()
    retainedWebSession = nil
    webRenewalTask?.cancel()
    webRenewalTask = nil
    webContentRequested = false
    showsWebContent = false
    webReady = false
    webDraftDirty = false
    activeWebBootstrapURL = nil
    webSessionNeedsRenewal = true
    webSessionGeneration = UUID()
    return true
  }

  /// Prepares the workbench model before draining an idle sidecar, preserving cached menu snapshots.
  func enterStandby() {
    disposeWebSessionIfIdle()
    observation.connect(nil)
    projects.enterStandby()
    today.enterStandby()
    machine?.disconnect()
    machine = nil
    preferencesClient = nil
    projectDetails.connect(nil)
    projectCommand.connect(nil)
    projectTerminal.connect(nil)
    settings.connect(nil)
    cloud.connect(nil)
    codexActivity.connect(nil)
    plugins.connect(nil)
    diagnostics.connect(nil)
    websiteNavigation.connect(nil)
    pluginNavigation.connect(nil)
    resourceBridge.connect(nil)
    connectionBrowser.connect(nil)
    workItemActions.connect(nil)
    webCanGoBack = false
    webCanGoForward = false
  }

  /// Called on UI re-appearance when a web destination is active after its WebView was disposed during idle residency.
  func ensureWebSessionIfNeeded() {
    guard let selection, !selection.isNative || showingEnvironmentPage, !webContentRequested || webSessionNeedsRenewal
    else { return }
    let path = resumePath(for: selection)
    let script = pendingSelection ?? "window.__craftHubNavigate?.(\(Self.jsonString(path)))"
    requestWebContent(script)
  }

  /// The trusted workbench reports only mutation activity, never operation input or credentials.
  func setWebOperationPending(_ pending: Bool) { webOperationPending = pending }

  /// Embedded views report unsaved drafts or conflicts so residency never discards in-memory user edits.
  func setWebDraftDirty(_ dirty: Bool) { webDraftDirty = dirty }

  private func canLeaveWebOperation() -> Bool {
    guard !webOperationPending else {
      navigationError = L10n.text.copy(
        "当前插件正在提交操作，完成后可切换页面。", "A plugin operation is being submitted. Wait before changing pages.")
      return false
    }
    return true
  }

  private func requestWebContent(_ script: String? = nil) {
    guard canLeaveWebOperation() else { return }
    guard projectCommand.canChangeContext else { return }
    projectCommand.cancelReview()
    configurationNavigation = UUID()
    webContentRequested = true
    showsWebContent = true
    pendingSelection = script
    if webSessionNeedsRenewal {
      if pendingSelection == nil, let selection {
        let path = resumePath(for: selection)
        pendingSelection = "window.__craftHubNavigate?.(\(Self.jsonString(path)))"
      }
      renewWebSession()
      return
    }
    deliverSelection()
    if webReady { evaluate("window.dispatchEvent(new Event('craft-hub-resource-resume'))") }
  }

  private func renewWebSession() {
    guard webRenewalTask == nil, let client = preferencesClient else { return }
    let attempt = connectionGeneration
    webRenewalTask = Task {
      defer { if connectionGeneration == attempt { webRenewalTask = nil } }
      do {
        let url = try await client.issueWebSession()
        guard connectionGeneration == attempt else { return }
        activeWebBootstrapURL = url
        webSessionNeedsRenewal = false
        webSessionGeneration = UUID()
      } catch {
        guard connectionGeneration == attempt else { return }
        webContentRequested = false
        showsWebContent = false
        if showingEnvironmentPage {
          environmentHistory.visit(Destination.environment.path)
          pendingSelection = nil
        }
        navigationError = error.localizedDescription
      }
    }
  }
  func webWillLoad() { webReady = false }
  func webBecameReady() {
    PerformanceTrace.mark(.webReady)
    webReady = true
    deliverSelection()
    deliverDesktopLinks()
  }
  private func deliverSelection() {
    guard webReady, webView != nil, let pendingSelection else { return }
    evaluate(pendingSelection)
    self.pendingSelection = nil
  }

  private func evaluate(_ script: String) {
    webView?.evaluateJavaScript(script, completionHandler: nil)
  }

  private static func jsonString(_ value: String) -> String {
    let data = (try? JSONSerialization.data(withJSONObject: [value])) ?? Data("[\"\"]".utf8)
    return String(decoding: data, as: UTF8.self).dropFirst().dropLast().description
  }
}
