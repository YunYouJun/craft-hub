import CraftHubMacCore
import Foundation
import Observation

@MainActor @Observable final class EnvironmentModel {
  struct Configuration: Identifiable {
    let id: String
    let title: String
    let order: Int
  }

  private let client: RuntimeAPIClient
  private(set) var snapshot: LocalEnvironmentSnapshot?
  private(set) var checking = false
  private(set) var error: String?
  private(set) var configurations: [Configuration] = []
  private(set) var catalogError: String?
  private(set) var catalogRevision = 0
  private var loadedRevision = -1
  private var loadedLocale = ""
  private var lastCheck: ContinuousClock.Instant?

  init(client: RuntimeAPIClient) { self.client = client }

  func invalidate(_ changes: Set<RuntimeChange>) {
    if !changes.isDisjoint(with: [.plugins, .integrations, .settings, .configurationSync, .userConfig]) {
      catalogRevision += 1
    }
    if !changes.isDisjoint(with: [.runs, .settings, .configurationSync]) { lastCheck = nil }
  }

  func check(force: Bool = false) async {
    guard !checking else { return }
    if !force, let lastCheck, lastCheck.duration(to: .now) < .seconds(30) { return }
    checking = true
    error = nil
    lastCheck = nil
    defer { checking = false }
    do {
      snapshot = try await client.localEnvironment()
      lastCheck = .now
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }

  func loadConfigurations(locale: String) async {
    let revision = catalogRevision
    guard loadedRevision != revision || loadedLocale != locale else { return }
    do {
      let catalog = try await client.nativeIntegrations()
      guard !Task.isCancelled, revision == catalogRevision else { return }
      configurations = Self.entries(catalog, locale: locale)
      loadedRevision = revision
      loadedLocale = locale
      catalogError = nil
    } catch {
      if !Task.isCancelled { catalogError = error.localizedDescription }
    }
  }

  static func entries(_ catalog: NativeIntegrationCatalog, locale: String) -> [Configuration] {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.!~*'()"))
    var entries: [Configuration] = []
    for integration in catalog.integrations {
      for view in integration.views
      where view.placement == "primary-sidebar"
        && view.blocks.contains(where: { $0.type == "configuration-manager" })
      {
        guard let provider = integration.id.addingPercentEncoding(withAllowedCharacters: allowed),
          let page = view.id.addingPercentEncoding(withAllowedCharacters: allowed)
        else { continue }
        entries.append(
          Configuration(
            id: "/integrations/\(provider)/\(page)",
            title: integration.translations?[locale]?[view.title] ?? view.title, order: view.order ?? 100))
      }
    }
    return entries.sorted {
      $0.order == $1.order ? $0.title.localizedStandardCompare($1.title) == .orderedAscending : $0.order < $1.order
    }
  }
}
