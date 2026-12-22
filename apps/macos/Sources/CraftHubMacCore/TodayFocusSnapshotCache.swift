import Foundation

/// Bounded, private disk cache for the sanitized Today Focus snapshot so Home renders instantly on launch.
public final class TodayFocusSnapshotCache: Sendable {
  private static let maxAge: TimeInterval = 7 * 24 * 60 * 60
  private static let maxBytes = 8 * 1024 * 1024
  private static let allowedLocales: Set<String> = ["en", "zh-CN"]
  private let directory: URL

  private let scope: String

  public init(directory: URL, namespace: String? = nil, uid: String? = nil) {
    scope =
      namespace.map {
        ProfileLockLocation.digest($0 + "\0" + (uid.map { "user:" + $0 } ?? "guest")) + "-"
      } ?? ""
    self.directory = directory
  }

  private func fileURL(locale: String) -> URL? {
    guard Self.allowedLocales.contains(locale) else { return nil }
    return directory.appendingPathComponent("today-focus-snapshot-\(scope)\(locale).json")
  }

  /// Return the last sanitized snapshot marked cached and read-only, or nil if missing, expired, or invalid.
  public func load(locale: String, now: Date = Date()) -> TodayFocusSnapshot? {
    guard let url = fileURL(locale: locale),
      let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let size = (attrs[.size] as? NSNumber)?.intValue,
      size > 0, size <= Self.maxBytes
    else { return nil }
    if let modified = attrs[.modificationDate] as? Date,
      now.timeIntervalSince(modified) > Self.maxAge || modified.timeIntervalSince(now) > 60 * 60
    {
      try? FileManager.default.removeItem(at: url)
      return nil
    }
    guard let data = try? Data(contentsOf: url),
      let snapshot = try? JSONDecoder().decode(TodayFocusSnapshot.self, from: data),
      snapshot.version == 1
    else { return nil }
    return snapshot.markingCachedReadOnly()
  }

  /// Persist a sanitized snapshot atomically with owner-only (`0o600`) permissions.
  public func save(_ snapshot: TodayFocusSnapshot, locale: String) {
    guard snapshot.version == 1, let url = fileURL(locale: locale),
      let data = try? JSONEncoder().encode(snapshot),
      data.count <= Self.maxBytes
    else { return }
    let manager = FileManager.default
    try? manager.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let temp = url.appendingPathExtension("\(UUID().uuidString).tmp")
    let created = manager.createFile(atPath: temp.path, contents: data, attributes: [.posixPermissions: 0o600])
    guard created else { return }
    if manager.fileExists(atPath: url.path) {
      _ = try? manager.replaceItemAt(url, withItemAt: temp)
    } else {
      do {
        try manager.moveItem(at: temp, to: url)
      } catch {
        try? manager.removeItem(at: temp)
      }
    }
  }

  /// Delete all cached locale snapshots when accounts change, sign out, or declarations invalidate.
  public func clearAll() {
    let manager = FileManager.default
    guard let entries = try? manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return }
    for entry in entries {
      let name = entry.lastPathComponent
      if name.hasPrefix("today-focus-snapshot-") && name.hasSuffix(".json") {
        try? manager.removeItem(at: entry)
      }
    }
  }
}
