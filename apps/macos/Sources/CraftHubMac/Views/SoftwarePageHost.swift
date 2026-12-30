import AppKit
import SwiftUI

/// Each visited tab owns its search field, scroll position and native controls until Software closes.
struct SoftwarePageHost: NSViewRepresentable {
  let machine: MachineModel
  let tab: SoftwareTab
  let findRequest: Int

  func makeNSView(context: Context) -> SoftwarePageContainer { SoftwarePageContainer() }

  func updateNSView(_ view: SoftwarePageContainer, context: Context) {
    view.show(tab, machine: machine, findRequest: findRequest)
  }

  static func dismantleNSView(_ view: SoftwarePageContainer, coordinator: ()) { view.removeAllPages() }
}

private struct SoftwarePage: View {
  let machine: MachineModel
  let tab: SoftwareTab
  var findRequest = 0
  @FocusState private var searchFocused: Bool

  var body: some View {
    Group {
      switch tab {
      case .local:
        LocalApplicationsView(model: machine.localApplications, searchFocused: $searchFocused) { app in
          machine.showUninstallGuidance(bundleID: app?.id.bundleID, path: app?.id.path)
        }
      case .catalog:
        SoftwareCatalogView(machine: machine, searchFocused: $searchFocused)
      case .favorites:
        SoftwareFavoritesView(model: machine.favorites, findRequest: findRequest)
      case .installations:
        SoftwareInstallationsView(
          model: machine.installations, sources: machine.software?.sources ?? [],
          searchFocused: $searchFocused, showCatalog: { machine.softwareTab = .catalog })
      case .sources:
        SoftwareSourcesView(model: machine.softwareSources, searchFocused: $searchFocused)
      }
    }
    .onChange(of: findRequest) { if tab != .favorites { searchFocused = true } }
  }
}

/// Only the selected host participates in resizing, keyboard interaction and accessibility.
@MainActor final class SoftwarePageContainer: NSView {
  private var pages: [SoftwareTab: NSHostingView<SoftwarePage>] = [:]
  private weak var owner: MachineModel?
  private var lastFindRequest: Int?
  private(set) var activePage: NSView?

  override var isFlipped: Bool { true }
  override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric)
  }

  func show(_ tab: SoftwareTab, machine: MachineModel, findRequest: Int) {
    if owner !== machine {
      removeAllPages()
      owner = machine
    }
    let page: NSHostingView<SoftwarePage>
    if let existing = pages[tab] {
      page = existing
    } else {
      page = NSHostingView(rootView: SoftwarePage(machine: machine, tab: tab))
      page.sizingOptions = []
      page.isHidden = true
      page.wantsLayer = true
      page.frame = bounds
      pages[tab] = page
      addSubview(page)
    }
    if page !== activePage {
      hideActivePage()
      activePage = page
      if page.frame != bounds { page.frame = bounds }
      page.isHidden = false
      page.setAccessibilityHidden(false)
    }
    if let lastFindRequest, lastFindRequest != findRequest { page.rootView.findRequest = findRequest }
    lastFindRequest = findRequest
  }

  override func layout() {
    super.layout()
    if let activePage, activePage.frame != bounds { activePage.frame = bounds }
  }

  private func hideActivePage() {
    guard let activePage else { return }
    if let responder = window?.firstResponder as? NSView, responder.isDescendant(of: activePage) {
      window?.makeFirstResponder(nil)
    }
    activePage.isHidden = true
    activePage.setAccessibilityHidden(true)
  }

  func removeAllPages() {
    hideActivePage()
    activePage = nil
    for page in pages.values { page.removeFromSuperview() }
    pages.removeAll()
    lastFindRequest = nil
    owner = nil
  }
}
