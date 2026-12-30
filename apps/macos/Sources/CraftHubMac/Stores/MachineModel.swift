import CraftHubMacCore
import Foundation
import Observation

enum SoftwareTab: String, CaseIterable, Identifiable {
  case local, catalog, favorites, installations, sources

  var id: String { rawValue }
  var usesCatalog: Bool { self == .catalog || self == .installations }

  static func ordered(_ keys: [String]) -> [Self] {
    var seen = Set<Self>()
    return (keys.compactMap(Self.init(rawValue:)) + allCases).filter { seen.insert($0).inserted }
  }
}

/// Cached native page state for one sidecar session. A restart replaces the store and its credentials together.
@MainActor
@Observable
final class MachineModel {
  private let client: RuntimeAPIClient
  let installations: SoftwareInstallationModel
  let environment: EnvironmentModel
  let softwareSources: SoftwareSourcesModel
  let favorites: SoftwareFavoritesModel
  let localApplications: LocalApplicationsModel
  var applicationMaintenance: ApplicationMaintenanceModel? {
    didSet { if oldValue !== applicationMaintenance { oldValue?.disconnect() } }
  }
  private static let tabOrderKey = "softwareTabOrder"
  private let defaults: UserDefaults
  private(set) var softwareTabs: [SoftwareTab]
  var softwareTab: SoftwareTab
  private(set) var software: SoftwareSnapshot?
  private(set) var checkingSoftware = false
  private(set) var softwareError: String?
  private(set) var opening = Set<String>()
  var operationMessage: String?
  var search = ""
  var softwareFilter = "all"
  private var softwareRevision = 0
  private var loadedSoftwareRevision = -1
  @ObservationIgnored private var historyRevision = -1
  @ObservationIgnored private var softwareVisible = false
  @ObservationIgnored private var disconnected = false

  init(client: RuntimeAPIClient, defaults: UserDefaults = NativeStorage.defaults) {
    self.client = client
    self.defaults = defaults
    let tabs = SoftwareTab.ordered(defaults.stringArray(forKey: Self.tabOrderKey) ?? [])
    softwareTabs = tabs
    softwareTab = tabs.first ?? .local
    environment = EnvironmentModel(client: client)
    installations = SoftwareInstallationModel(client: client)
    softwareSources = SoftwareSourcesModel(client: client)
    favorites = SoftwareFavoritesModel(client: client)
    localApplications = LocalApplicationsModel(defaults: defaults)
    favorites.changed = { [weak self] in
      guard let self else { return }
      softwareRevision += 1
      if !favorites.uncertain { Task { await self.favorites.load() } }
    }
    installations.detectionChanged = { [weak self] in await self?.loadSoftware(force: true) }
    softwareSources.changed = { [weak self] in await self?.loadSoftware(force: true) }
  }

  func disconnect() {
    disconnected = true
    leaveSoftware()
    installations.disconnect()
    softwareSources.disconnect()
    favorites.disconnect()
  }

  func saveTabOrder(_ tabs: [SoftwareTab]) {
    softwareTabs = SoftwareTab.ordered(tabs.map(\.rawValue))
    if softwareTabs == SoftwareTab.allCases {
      defaults.removeObject(forKey: Self.tabOrderKey)
    } else {
      defaults.set(softwareTabs.map(\.rawValue), forKey: Self.tabOrderKey)
    }
  }

  func enterSoftwareTab() {
    guard !disconnected else { return }
    softwareVisible = true
    if softwareTab == .local { localApplications.start() } else { localApplications.pause() }
    if softwareTab.usesCatalog { installations.startObserving() } else { installations.stopObserving() }
    guard softwareTab != .local else { return }
    // Let a single in-flight read finish across rapid switches. A cancelled view task could leave the next tab empty.
    Task { [weak self] in await self?.loadVisibleSoftware(entering: true) }
  }

  func leaveSoftware() {
    softwareVisible = false
    localApplications.stop()
    applicationMaintenance = nil
    installations.stopObserving()
    installations.dismissPlan()
    historyRevision = -1
  }

  func loadVisibleSoftware(force: Bool = false, entering: Bool = false) async {
    guard softwareVisible, !disconnected else { return }
    switch softwareTab {
    case .local:
      if force { localApplications.refresh() }
    case .favorites: await favorites.load(force: force)
    case .sources: await softwareSources.load(force: force)
    case .catalog, .installations:
      await loadSoftware(force: force)
      guard softwareVisible, softwareTab.usesCatalog, !checkingSoftware, !Task.isCancelled else { return }
      let revision = loadedSoftwareRevision
      let refresh = force || historyRevision != revision
      guard refresh || (entering && needsHistoryCheck) else { return }
      historyRevision = revision
      await installations.loadRuns(refreshIfBusy: refresh)
      if Task.isCancelled, historyRevision == revision { historyRevision = -1 }
    }
  }

  private var needsHistoryCheck: Bool {
    softwareTab == .installations || installations.uncertain != nil
      || !installations.historyErrors.isEmpty || installations.runs.contains(where: \.active)
  }

  func showUninstallGuidance(bundleID: String? = nil, path: String? = nil) {
    applicationMaintenance = ApplicationMaintenanceModel(client: client, bundleId: bundleID, path: path)
  }

  /// Mark observations stale; the visible page refreshes now, other pages refresh when next opened.
  func invalidate(_ changes: Set<RuntimeChange>) {
    environment.invalidate(changes)
    if changes.contains(.settings) { favorites.invalidate() }
    if changes.contains(.softwareSources) || changes.contains(.configurationSync) { softwareSources.invalidate() }
    if !changes.isDisjoint(with: [
      .runs, .settings, .plugins, .userConfig, .configurationSync, .softwareSources, .pluginUpdate,
    ]) {
      softwareRevision += 1
    }
  }

  func loadSoftware(force: Bool = false) async {
    if force {
      softwareRevision += 1
      favorites.invalidate()
    }
    guard !disconnected, !checkingSoftware, software == nil || loadedSoftwareRevision != softwareRevision else {
      return
    }
    checkingSoftware = true
    softwareError = nil
    defer { checkingSoftware = false }
    repeat {
      let revision = softwareRevision
      let favoritesVersion = favorites.readVersion
      do {
        let result = try await client.software()
        guard !disconnected, !Task.isCancelled else { return }
        software = result
        if revision == softwareRevision { favorites.receiveCatalog(result, version: favoritesVersion) }
        installations.updateSources(result.sources)
        loadedSoftwareRevision = revision
        softwareError = nil
      } catch {
        if !disconnected, !Task.isCancelled { softwareError = error.localizedDescription }
      }
      if disconnected || Task.isCancelled || revision == softwareRevision { return }
    } while true
  }

  func visibleItems(_ source: SoftwareSnapshot.Source) -> [SoftwareSnapshot.Item] {
    let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
    return source.items.filter { item in
      (softwareFilter == "all" || item.status == softwareFilter)
        && (query.isEmpty
          || [item.title.en, item.title.zh ?? "", item.group.title.en, item.group.title.zh ?? "", item.id]
            .contains { $0.localizedStandardContains(query) })
    }
  }

  func key(_ source: SoftwareSnapshot.Source, _ item: SoftwareSnapshot.Item) -> String {
    "\(source.id.count):\(source.id)\(item.id)"
  }

  func open(_ item: SoftwareSnapshot.Item, in source: SoftwareSnapshot.Source) async {
    let key = key(source, item)
    guard source.canOpen(item), !opening.contains(key) else { return }
    opening.insert(key)
    operationMessage = nil
    defer { opening.remove(key) }
    do {
      try await client.openApplication(sourceID: source.id, softwareID: item.id)
      operationMessage = L10n.text.copy(
        "已请求打开 \(item.title.localized(chinese: L10n.text.chinese))", "Requested to open \(item.title.en)")
    } catch { operationMessage = error.localizedDescription }
  }
}
