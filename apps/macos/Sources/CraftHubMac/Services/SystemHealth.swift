import CraftHubMacCore
import Foundation

struct HealthProcess: Identifiable, Sendable {
  let id: Int32
  let parent: Int32
  let cpu: Double
  let bytes: Int64
  let seconds: Int
  let name: String
  var identity: HealthIdentity?
  var ancestors: [String] = []
  var ffmpeg: FFmpegLoopCheck?
  var averageCPU = 0.0
  var directory: String?
  var project: PaletteProject?

  init?(_ line: Substring) {
    let fields = line.split(maxSplits: 5, whereSeparator: \.isWhitespace)
    guard fields.count == 6, let pid = Int32(fields[0]), let parent = Int32(fields[1]),
      let cpu = Double(fields[2]), let kb = Int64(fields[3])
    else { return nil }
    id = pid
    self.parent = parent
    self.cpu = cpu
    bytes = kb * 1024
    let time = fields[4].split(whereSeparator: { $0 == ":" || $0 == "-" }).compactMap { Int($0) }.reversed()
    seconds = zip(time, [1, 60, 3600, 86400]).reduce(0) { $0 + $1.0 * $1.1 }
    name = String(fields[5].split(separator: "/").last ?? fields[5])
  }
}

struct SystemHealth: Sendable {
  struct Simulator: Identifiable {
    let id: Int32
    let name: String
    let count: Int
    let cpu: Double
    let bytes: Int64
  }

  let date = Date()
  let cpu: Double?
  let pressure: Int32?
  let swap: UInt64?
  let free: Int64?
  let total: Int64?
  let processes: [HealthProcess]?
  let listeners: Set<Int32>?
  let history: [SimulatorBoot]?
  let simulators: [Simulator]

  static func attribute(_ rows: [HealthProcess], projects: [PaletteProject]) -> [HealthProcess] {
    let roots = projects.sorted { $0.path.count > $1.path.count }
    let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return rows.map { row in
      var result = row
      var current: HealthProcess? = row
      var visited = Set<Int32>()
      while let item = current, visited.insert(item.id).inserted {
        if item.id != row.id && item.id != 1 {
          let app = item.identity?.path.components(separatedBy: ".app/").first
          let label =
            item.identity?.path.contains(".app/") == true
            ? (app as NSString?)?.lastPathComponent ?? item.name : item.name
          if result.ancestors.last != label { result.ancestors.append(label) }
        }
        if result.project == nil, let cwd = item.directory,
          let project = roots.first(where: { cwd == $0.path || cwd.hasPrefix($0.path + "/") })
        {
          result.project = project
        }
        current = byID[item.parent]
      }
      result.ancestors.reverse()
      return result
    }
  }

  static func duplicateServices(_ rows: [HealthProcess], listeners: Set<Int32>) -> [[HealthProcess]] {
    let services = rows.filter { listeners.contains($0.id) && $0.project != nil && $0.directory != nil }
    return Dictionary(grouping: services, by: { [$0.directory, $0.name] }).values
      .filter { $0.count > 1 }.sorted { $0[0].id < $1[0].id }
  }

  static func possibleLeftovers(_ rows: [HealthProcess]) -> [HealthProcess] {
    rows.filter {
      $0.parent == 1 && $0.seconds >= 600 && $0.cpu < 1
        && HealthProcess.buildTools.contains($0.name)
    }
  }

  static func simulator(_ root: HealthProcess, rows: [HealthProcess], name: String) -> Simulator {
    let children = Dictionary(grouping: rows, by: \.parent)
    var queue = [root]
    var seen = Set<Int32>()
    var cpu = 0.0
    var bytes: Int64 = 0
    while let item = queue.popLast() {
      guard seen.insert(item.id).inserted else { continue }
      cpu += item.cpu
      bytes += item.bytes
      queue += children[item.id] ?? []
    }
    return Simulator(id: root.id, name: name, count: seen.count, cpu: cpu, bytes: bytes)
  }
}
