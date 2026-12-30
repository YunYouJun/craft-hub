import AppKit
import Combine
import Observation

/// Native-only presentation state. The runtime's portable website favorites never contain local paths.
@MainActor @Observable
final class LocalApplicationsModel {
  struct Notice: Equatable {
    let message: String
    var quitTarget: LocalApplicationInstance?
  }

  private static let pinsKey = "pinnedLocalApplications"
  private let defaults: UserDefaults
  @ObservationIgnored private var observation: AnyCancellable?
  @ObservationIgnored private var visible = false
  @ObservationIgnored private var stale = true
  private(set) var pins: [LocalApplication]
  private(set) var instances: [LocalApplication.ID: [LocalApplicationInstance]] = [:]
  private(set) var opening: LocalApplication.ID?
  var notice: Notice?
  var query = ""
  private var text: L10n { .text }

  init(defaults: UserDefaults = NativeStorage.defaults) {
    self.defaults = defaults
    let data = defaults.data(forKey: Self.pinsKey) ?? Data()
    let saved = (try? JSONDecoder().decode([LocalApplication].self, from: data)) ?? []
    var seen = Set<LocalApplication.ID>()
    pins = saved.filter { $0.isEligible && seen.insert($0.id).inserted }
  }

  func start() {
    visible = true
    if observation != nil {
      if stale { refresh() }
      return
    }
    let workspace = NSWorkspace.shared
    let center = workspace.notificationCenter
    // Some apps finish registering their identity or change Dock visibility after appearing in the list.
    observation = workspace.publisher(for: \.runningApplications, options: [.new]).map { _ in () }
      .merge(
        with: center.publisher(for: NSWorkspace.didLaunchApplicationNotification).map { _ in () },
        center.publisher(for: NSWorkspace.didActivateApplicationNotification).map { _ in () }
      )
      .throttle(for: .milliseconds(120), scheduler: RunLoop.main, latest: true)
      .sink { [weak self] in
        guard let self else { return }
        if self.visible { self.refresh() } else { self.stale = true }
      }
    refresh()
  }

  func pause() {
    // Keep only the change signal while another Software tab is visible. Reuse unchanged rows on return.
    visible = false
    if notice != nil { notice = nil }
  }

  func stop() {
    pause()
    observation?.cancel()
    observation = nil
    instances = [:]
  }

  func refresh() {
    update(NSWorkspace.shared.runningApplications.compactMap(LocalApplicationInstance.read))
    stale = false
  }

  func update(_ apps: [LocalApplicationInstance]) {
    let next = Dictionary(grouping: apps, by: \.application.id)
    if let target = notice?.quitTarget, next[target.application.id]?.contains(target) != true {
      notice = nil
    }
    if next != instances { instances = next }
  }

  var sections: (pinned: [LocalApplication], running: [LocalApplication]) {
    let filter = query.trimmingCharacters(in: .whitespacesAndNewlines)
    func matches(_ app: LocalApplication) -> Bool {
      filter.isEmpty || [app.name, app.id.bundleID, app.id.path].contains { $0.localizedStandardContains(filter) }
    }
    let pinnedIDs = Set(pins.map(\.id))
    let pinned = pins.map { instances[$0.id]?.first?.application ?? $0 }.filter(matches)
    let running = instances.values.compactMap { $0.first?.application }
      .filter { !pinnedIDs.contains($0.id) && matches($0) }
      .sorted {
        let order = $0.name.localizedStandardCompare($1.name)
        return order == .orderedSame ? $0.id.path < $1.id.path : order == .orderedAscending
      }
    return (pinned, running)
  }

  func isPinned(_ app: LocalApplication) -> Bool { pins.contains { $0.id == app.id } }

  func togglePin(_ app: LocalApplication) {
    if let index = pins.firstIndex(where: { $0.id == app.id }) {
      pins.remove(at: index)
    } else {
      guard let live = instances[app.id]?.first?.application else { return }
      pins.append(live)
    }
    defaults.set(try? JSONEncoder().encode(pins), forKey: Self.pinsKey)
    notice = nil
  }

  func open(_ app: LocalApplication) async {
    guard opening == nil, instances[app.id] != nil || isPinned(app) else { return }
    opening = app.id
    defer { opening = nil }
    notice = nil
    do {
      try await app.open()
    } catch {
      notice = Notice(
        message: text.copy("无法打开 \(app.name)，请检查原安装位置。", "Could not open \(app.name). Check its original location."))
    }
  }

  func reveal(_ app: LocalApplication) {
    guard app.isInstalled else {
      notice = Notice(message: text.copy("原位置已找不到 \(app.name)。", "\(app.name) is no longer at its original location."))
      return
    }
    notice = nil
    NSWorkspace.shared.activateFileViewerSelecting([app.url])
  }

  func quitTarget(for app: LocalApplication) -> LocalApplicationInstance? {
    guard let running = instances[app.id], running.count == 1, let target = running.first, target.canQuit else {
      return nil
    }
    return target
  }

  func quit(_ target: LocalApplicationInstance) {
    let app = target.application
    refresh()
    guard quitTarget(for: app) == target, target.requestQuit() else {
      notice = Notice(
        message: text.copy(
          "应用已变化或无法请求退出，请检查 \(app.name)。",
          "The app changed or the quit request failed. Check \(app.name)."))
      return
    }
    notice = Notice(
      message: text.copy(
        "已请求 \(app.name) 退出，请留意应用的保存提示。",
        "Asked \(app.name) to quit. Check the app for a save prompt."),
      quitTarget: target)
  }
}
