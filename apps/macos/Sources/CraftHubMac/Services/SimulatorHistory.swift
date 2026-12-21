import Foundation

struct SimulatorBoot: Codable, Identifiable, Sendable {
  let date: Date
  let device: String
  let launcher: String
  var target: String?
  var id: String { "\(date.timeIntervalSince1970)-\(device)-\(launcher)" }

  var name: String {
    let url = FileManager.default.homeDirectoryForCurrentUser.appending(
      path: "Library/Developer/CoreSimulator/Devices/\(device)/device.plist")
    struct Device: Decodable { let name: String }
    guard UUID(uuidString: device) != nil else { return device }
    return (try? PropertyListDecoder().decode(Device.self, from: Data(contentsOf: url)))?.name ?? device
  }

  // Join the first launch to its device via the requesting client, never by time alone.
  static func parse(_ log: String, now: Date = Date()) -> [Self] {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy MMM d HH:mm:ss"
    let year = Calendar.current.component(.year, from: now)
    var results = [Self]()
    var clients = [String: (device: String, date: Date)]()
    var active = [String: Int]()
    for line in log.split(separator: "\n") {
      guard
        line.contains("device_boot") || line.contains("Requesting launch of ") || line.contains("Shutdown requested:")
      else { continue }
      guard var date = formatter.date(from: "\(year) " + line.prefix(15)) else { continue }
      if date > now.addingTimeInterval(60) {
        date = Calendar.current.date(byAdding: .year, value: -1, to: date) ?? date
      }
      if let request = line.firstMatch(
        of: #/Received request for device ([A-Fa-f0-9-]+) from peer ([\w.-]+\[\d+\]): (device_boot(?:strap_lookup)?)$/#),
        let device = UUID(uuidString: String(request.1))?.uuidString
      {
        let peer = String(request.2)
        clients[peer] = (device, date)
        if request.3 == "device_boot" {
          active[device] = results.count
          results.append(Self(date: date, device: device, launcher: peer))
        }
      } else if let launch = line.firstMatch(of: #/([\w-]+\[\d+\]) <Info>: Requesting launch of ([\w.-]+) /#),
        let client = clients[String(launch.1)], (0...120).contains(date.timeIntervalSince(client.date)),
        let index = active[client.device], results[index].target == nil, client.date >= results[index].date
      {
        results[index].target = String(launch.2)
      } else if let shutdown = line.firstMatch(of: #/Shutdown requested: .*\(([A-F0-9-]+),/#) {
        active.removeValue(forKey: String(shutdown.1))
      }
    }
    return results
  }
}

actor SimulatorHistory {
  static let shared = SimulatorHistory()
  private let archive = NativeStorage.directory.appending(path: "simulator-boots.json")
  private var updated: Date?
  private var cached: [SimulatorBoot]?

  // Keep large logs and unrelated launch options out of the regex parser.
  static func eventLines(_ data: Data) -> String {
    var bytes = data
    bytes.append(0)
    return bytes.withUnsafeMutableBytes { buffer in
      var cursor: UnsafeMutablePointer<CChar>?
      var line = strtok_r(buffer.bindMemory(to: CChar.self).baseAddress, "\n", &cursor)
      var events = ""
      while let current = line {
        if strstr(current, ": device_boot") != nil || strstr(current, "Requesting launch of ") != nil
          || strstr(current, "Shutdown requested:") != nil
        {
          events += String(cString: current) + "\n"
        }
        line = strtok_r(nil, "\n", &cursor)
      }
      return events
    }
  }

  func read() -> [SimulatorBoot]? {
    let url = FileManager.default.homeDirectoryForCurrentUser.appending(
      path: "Library/Logs/CoreSimulator/CoreSimulator.log")
    let stamp = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
    if let stamp, updated == stamp, let cached { return cached }
    let prior = (try? JSONDecoder().decode([SimulatorBoot].self, from: Data(contentsOf: archive))) ?? []
    do {
      let file = try FileHandle(forReadingFrom: url)
      defer { try? file.close() }
      let end = try file.seekToEnd()
      let limit = min(end, 32 * 1024 * 1024)
      try file.seek(toOffset: end - limit)
      let data = try file.read(upToCount: Int(limit)) ?? Data()
      let recent = SimulatorBoot.parse(Self.eventLines(data))
      let merged = Dictionary(
        (prior + recent).map { ($0.id, $0) }, uniquingKeysWith: { old, new in new.target == nil ? old : new })
      let records = Array(merged.values.sorted { $0.date > $1.date }.prefix(50))
      if !recent.isEmpty {
        try? FileManager.default.createDirectory(at: NativeStorage.directory, withIntermediateDirectories: true)
        try? JSONEncoder().encode(records).write(to: archive, options: .atomic)
      }
      cached = records
      updated = stamp
      return records
    } catch { return prior.isEmpty ? nil : prior }
  }
}
