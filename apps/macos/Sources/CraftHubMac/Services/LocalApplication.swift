import AppKit

/// A pin identifies one installation. Neither a PID nor a launch command belongs in preferences.
struct LocalApplication: Identifiable, Codable, Equatable {
  struct ID: Hashable, Codable {
    let bundleID: String
    let path: String
  }

  let id: ID
  let name: String
  var url: URL { URL(fileURLWithPath: id.path, isDirectory: true) }

  var isEligible: Bool {
    !id.bundleID.isEmpty && id.bundleID != Bundle.main.bundleIdentifier && id.bundleID != "com.apple.finder"
      && id.path.hasPrefix("/") && url.standardized.path == id.path && Self.isAppBundle(url)
  }

  private static func isAppBundle(_ url: URL) -> Bool {
    guard url.pathExtension.lowercased() == "app",
      !url.path.hasPrefix("/System/") || url.path.hasPrefix("/System/Applications/")
        || url.path.hasPrefix("/System/Volumes/Preboot/Cryptexes/App/System/Applications/")
    else { return false }
    return !url.deletingLastPathComponent().pathComponents.contains { component in
      ["app", "appex", "framework", "xpc"].contains((component as NSString).pathExtension.lowercased())
    }
  }

  func isVisible(policy: NSApplication.ActivationPolicy) -> Bool {
    guard isEligible else { return false }
    switch policy {
    case .regular: return true
    case .accessory:
      // Include menu bar apps, but not agents from Library, developer caches or application support folders.
      return id.path.hasPrefix("/Applications/") || id.path.hasPrefix(NSHomeDirectory() + "/Applications/")
    default: return false
    }
  }

  /// Don't substitute a different copy when a pinned application moves or disappears.
  var isInstalled: Bool {
    guard isEligible else { return false }
    let resolved = url.resolvingSymlinksInPath()
    guard Self.isAppBundle(resolved), let info = CFBundleCopyInfoDictionaryForURL(resolved as CFURL) as? [String: Any]
    else { return false }
    return info["CFBundleIdentifier"] as? String == id.bundleID
      && (info["CFBundlePackageType"] == nil || info["CFBundlePackageType"] as? String == "APPL")
  }

  @MainActor func open() async throws {
    guard isInstalled else { throw CocoaError(.fileNoSuchFile) }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.allowsRunningApplicationSubstitution = false
    _ = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
  }
}

/// A transient snapshot for one instance. Re-read it after the user confirms a normal quit.
struct LocalApplicationInstance: Equatable {
  let application: LocalApplication
  let pid: pid_t
  let executable: URL?
  let launched: Date?

  static func read(_ app: NSRunningApplication) -> Self? {
    let policy = app.activationPolicy
    guard !app.isTerminated, app.processIdentifier > 1, app.processIdentifier != getpid(),
      policy == .regular || policy == .accessory,
      let url = app.bundleURL, url.isFileURL, url.pathExtension.lowercased() == "app",
      let bundleID = app.bundleIdentifier
    else { return nil }
    let application = LocalApplication(
      id: .init(bundleID: bundleID, path: url.standardizedFileURL.path),
      name: app.localizedName ?? url.deletingPathExtension().lastPathComponent)
    guard application.isVisible(policy: policy) else { return nil }
    return Self(
      application: application, pid: app.processIdentifier, executable: app.executableURL, launched: app.launchDate)
  }

  var canQuit: Bool { executable != nil && launched != nil && pid > 1 && pid != getpid() && application.isEligible }

  @MainActor func requestQuit() -> Bool {
    guard canQuit, let current = NSRunningApplication(processIdentifier: pid), Self.read(current) == self
    else { return false }
    return current.terminate()
  }
}
