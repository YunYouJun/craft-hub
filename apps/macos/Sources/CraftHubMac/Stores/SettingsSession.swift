import CraftHubMacCore
import Foundation
import Observation

/// Controls can still read their bindings during window teardown.
@MainActor @Observable final class SettingsDraft {
  var value: WorkbenchSettings
  init(_ value: WorkbenchSettings) { self.value = value }
}

/// One session per runtime connection. No project discovery on window open.
@MainActor @Observable final class SettingsSession {
  let client: RuntimeAPIClient
  private(set) var base: WorkbenchSettings.Snapshot?
  private(set) var editor: SettingsDraft?
  var draft: WorkbenchSettings? { editor?.value }
  private(set) var projects: [PaletteProject]?
  private(set) var agent: AgentConnectionStatus?
  var sharedProjects: Set<String> = []
  var integrationRead = false
  var saving = false
  var loading = false
  var reloading = false
  var error: String?
  var projectID = ""
  var query = ""
  var dirty: Bool { draft != base?.settings }
  init(_ client: RuntimeAPIClient) { self.client = client }

  func load(_ pane: SettingsPane, reload: Bool = false) async {
    guard !saving, !reloading else { return }
    reloading = reload
    error = nil
    loading = true
    defer {
      if !Task.isCancelled {
        loading = false
        reloading = false
      }
    }
    do {
      if pane == .projects || pane == .shortcuts, base == nil || reload {
        let snapshot = try await client.workbenchSettings()
        try Task.checkCancellation()
        apply(snapshot)
      }
      if pane == .agents || pane == .shortcuts, projects == nil || reload {
        let catalog = try await client.projects()
        try Task.checkCancellation()
        projects = catalog
        if !catalog.contains(where: { $0.id == projectID }) { projectID = "" }
      }
      if pane == .agents, agent == nil || reload {
        let status = try await client.agentConnection()
        try Task.checkCancellation()
        apply(status)
      }
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }

  func close() {
    guard !saving, !reloading else { return }
    if !dirty {
      base = nil
      editor = nil
    }
    projects = nil
    agent = nil
    sharedProjects = []
    integrationRead = false
    loading = false
  }

  func save() async {
    guard let base, let draft, dirty, !saving else { return }
    saving = true
    error = nil
    defer { saving = false }
    do {
      // A display change can advance the revision while these panes are open.
      let current = try await client.workbenchSettings()
      guard current.settings == base.settings else {
        error = L10n.text.copy("设置已在其他位置更改。请重新载入后再编辑。", "Settings changed elsewhere. Reload before editing again.")
        return
      }
      apply(try await client.saveWorkbenchSettings(draft, from: current))
    } catch { self.error = error.localizedDescription }
  }

  func authorize(_ enabled: Bool) async {
    guard agent?.available == true, !saving, !loading,
      !enabled || !sharedProjects.isEmpty || integrationRead
    else { return }
    saving = true
    error = nil
    defer { saving = false }
    do {
      apply(
        try await client.setAgentConnection(enabled: enabled, projects: sharedProjects, integrations: integrationRead))
    } catch { self.error = error.localizedDescription }
  }

  private func apply(_ snapshot: WorkbenchSettings.Snapshot) {
    base = snapshot
    if let editor { editor.value = snapshot.settings } else { editor = SettingsDraft(snapshot.settings) }
  }

  private func apply(_ status: AgentConnectionStatus) {
    agent = status
    sharedProjects = Set(status.projectIds)
    integrationRead = status.integrationRead
  }
}
