import Foundation
import IOKit.ps

/// PID alone can refer to a different task by the time a notification is opened.
struct WatchedProcess: Hashable, Sendable {
  let pid: Int32
  let start: UInt64

  func matches(_ identity: HealthIdentity?) -> Bool {
    identity?.pid == pid && identity?.start == start && identity?.owner == getuid()
  }
}

struct HealthAlert: Hashable, Sendable {
  enum Cause: String, Sendable { case loop, cpu }
  let process: WatchedProcess
  let cause: Cause

  var identifier: String { "health.\(process.pid).\(process.start).\(cause.rawValue)" }

  static func parse(_ identifier: String) -> Self? {
    let parts = identifier.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4, parts[0] == "health", let pid = Int32(parts[1]), pid > 1,
      let start = UInt64(parts[2]), start > 0, let cause = Cause(rawValue: String(parts[3]))
    else { return nil }
    return Self(process: WatchedProcess(pid: pid, start: start), cause: cause)
  }
}

struct HealthWatch: Sendable {
  struct Reading: Sendable {
    let name: String
    let elapsed: Double
    let cpuSeconds: Double
    let loop: FFmpegLoopCheck?
  }
  typealias Snapshot = [WatchedProcess: Reading]
  private var previous: Snapshot = [:]
  private var sent = Set<HealthAlert>()

  mutating func consume(_ current: Snapshot) -> [HealthAlert] {
    defer { previous = current }
    sent = sent.filter { current[$0.process] != nil }
    var alerts = [HealthAlert]()
    for (key, reading) in current {
      let cause: HealthAlert.Cause
      if reading.loop == .risk || reading.loop == .review {
        cause = .loop
      } else if let last = previous[key], reading.elapsed >= 600,
        reading.cpuSeconds >= reading.elapsed * 0.5,
        reading.elapsed > last.elapsed,
        reading.cpuSeconds - last.cpuSeconds >= (reading.elapsed - last.elapsed) * 0.5
      {
        cause = .cpu
      } else {
        continue
      }
      let alert = HealthAlert(process: key, cause: cause)
      if sent.insert(alert).inserted { alerts.append(alert) }
    }
    return alerts
  }

  mutating func retry(_ alert: HealthAlert) { sent.remove(alert) }

  // Background checks never launch ps, lsof or a runtime, enumerate directories or parse simulator logs.
  static func sample() async -> (Snapshot?, Int) {
    let battery = IOPSGetProvidingPowerSourceType(nil)?.takeUnretainedValue() as String? == kIOPSBatteryPowerValue
    let delay = battery || ProcessInfo.processInfo.isLowPowerModeEnabled ? 120 : 60
    let bytes = proc_listpids(UInt32(PROC_UID_ONLY), getuid(), nil, 0)
    guard bytes > 0 else { return (nil, delay) }
    var ids = [pid_t](repeating: 0, count: Int(bytes) / MemoryLayout<pid_t>.stride + 128)
    let capacity = Int32(ids.count * MemoryLayout<pid_t>.stride)
    let written = proc_listpids(UInt32(PROC_UID_ONLY), getuid(), &ids, capacity)
    guard written > 0, written < capacity else { return (nil, delay) }
    var base = mach_timebase_info_data_t()
    guard mach_timebase_info(&base) == KERN_SUCCESS, base.denom > 0 else { return (nil, delay) }
    let now = Date().timeIntervalSince1970
    var snapshot = Snapshot()
    for pid in ids.prefix(Int(written) / MemoryLayout<pid_t>.stride) where pid > 1 && pid != getpid() {
      if Task.isCancelled { return (nil, delay) }
      var info = proc_taskallinfo()
      let size = Int32(MemoryLayout.size(ofValue: info))
      guard proc_pidinfo(pid, PROC_PIDTASKALLINFO, 0, &info, size) == size, info.pbsd.pbi_uid == getuid() else {
        continue
      }
      let start = info.pbsd.pbi_start_tvsec * 1_000_000 + info.pbsd.pbi_start_tvusec
      let key = WatchedProcess(pid: pid, start: start)
      let elapsed = now - Double(start) / 1e6
      let name = withUnsafeBytes(of: info.pbsd.pbi_comm) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
      guard elapsed >= 450 || name == "ffmpeg" else { continue }
      let ticks = Double(info.ptinfo.pti_total_user) + Double(info.ptinfo.pti_total_system)
      var loop: FFmpegLoopCheck?
      if name == "ffmpeg", let identity = HealthIdentity.read(pid), key.matches(identity) {
        loop = FFmpegLoopCheck.inspect(identity)
      }
      snapshot[key] = Reading(
        name: name, elapsed: elapsed, cpuSeconds: ticks * Double(base.numer) / Double(base.denom) / 1e9, loop: loop)
    }
    return (snapshot, delay)
  }
}
