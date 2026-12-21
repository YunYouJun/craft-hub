import CraftHubMacCore
import Observation

/// Native display settings edit the same revisioned runtime preferences as the web settings sheet.
@MainActor @Observable final class NativeSettingsModel {
  private(set) var session: SettingsSession?
  var available: Bool { session != nil }
  private(set) var saving = false
  var error: String?
  var requestedPane: SettingsPane?
  @ObservationIgnored private var client: RuntimeAPIClient?
  func connect(_ client: RuntimeAPIClient?) {
    self.client = client
    session = client.map(SettingsSession.init)
    saving = false
    error = nil
  }
  func update(theme: RuntimePreferences.Theme? = nil, language: RuntimePreferences.Language? = nil) async {
    guard let client, !saving else { return }
    saving = true
    error = nil
    defer { if self.client === client { saving = false } }
    do {
      let result = try await client.updatePreferences(theme: theme, language: language)
      guard self.client === client else { return }
      NativePreferences.shared.apply(result)
    } catch {
      if self.client === client { self.error = error.localizedDescription }
    }
  }
}
