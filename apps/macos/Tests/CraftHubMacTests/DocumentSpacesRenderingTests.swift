import CraftHubMacCore
import SwiftUI
import Testing

@testable import CraftHubMac

@MainActor @Test func filteredSpaceListLoadsOnlyCatalogsAndKeepsWebViewCold() async throws {
  let suite = "craft-hub-space-render-\(UUID())"
  let defaults = UserDefaults(suiteName: suite)!
  defer { defaults.removePersistentDomain(forName: suite) }
  let model = WorkbenchModel(defaults: defaults)
  let token = String(repeating: "a", count: 64)
  let connection = try RuntimeConnection(
    handshake: JSONSerialization.data(withJSONObject: [
      "version": 1, "url": "http://127.0.0.1:49218/__craft_hub_host/bootstrap?token=\(token)",
      "nativeApiToken": token,
    ]))
  var requests: [String] = []
  model.projects.connect(
    RuntimeAPIClient(connection: connection) { request in
      let url = try #require(request.url)
      await MainActor.run { requests.append(url.path) }
      let data =
        url.path == "/api/projects"
        ? #"{"projects":[{"id":"site","name":"Blog","path":"/site","trust":"untrusted"}]}"#
        : #"[{"id":"notes","title":"Notes","kind":"local","rootPath":"/site/posts","preferences":{"projectId":"site","editor":"cms"}}]"#
      return (Data(data.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    })
  model.showProjectSpaces("site")
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 760, height: 480), styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer {
    window.contentView = nil
    window.close()
  }
  let host = NSHostingView(rootView: DocumentSpacesView(model: model))
  window.contentView = host
  host.layoutSubtreeIfNeeded()
  for _ in 0..<100 {
    if requests.count >= 2 && !model.projects.projects.isEmpty { break }
    try await Task.sleep(for: .milliseconds(20))
  }
  host.layoutSubtreeIfNeeded()
  #expect(requests.sorted() == ["/api/document-spaces", "/api/projects"])
  #expect(model.projects.projects.first?.id == "site")
  #expect(model.presentsNativeContent && !model.webContentRequested && model.webView == nil)
}
