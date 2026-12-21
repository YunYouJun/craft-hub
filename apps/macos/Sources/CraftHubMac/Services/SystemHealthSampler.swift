import CraftHubMacCore
import Darwin
import Foundation

extension SystemHealth {
  // proc_taskinfo reports Mach absolute time, not nanoseconds on Apple silicon.
  static func cpuPercent(ticks: Double, elapsed: Int, timebase: mach_timebase_info_data_t) -> Double {
    guard elapsed > 0, timebase.denom > 0 else { return 0 }
    return ticks * Double(timebase.numer) / Double(timebase.denom) / 1e7 / Double(elapsed)
  }

  static func sample(projects: [PaletteProject]) async throws -> Self {
    let start = ticks()
    try await Task.sleep(for: .milliseconds(500))
    let end = ticks()
    var cpu: Double?
    if let start, let end {
      let busy = Double(end.busy &- start.busy)
      let total = busy + Double(end.idle &- start.idle)
      if total > 0 { cpu = 100 * busy / total }
    }
    var pressure: Int32 = 0
    var swap = xsw_usage()
    var size = MemoryLayout.size(ofValue: pressure)
    let pressureOK = sysctlbyname("kern.memorystatus_vm_pressure_level", &pressure, &size, nil, 0) == 0
    size = MemoryLayout.size(ofValue: swap)
    let swapOK = sysctlbyname("vm.swapusage", &swap, &size, nil, 0) == 0
    let volume = try? FileManager.default.homeDirectoryForCurrentUser.resourceValues(forKeys: [
      .volumeAvailableCapacityKey, .volumeTotalCapacityKey,
    ])
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    let output = run("/bin/ps", ["-Aww", "-o", "pid=,ppid=,%cpu=,rss=,etime=,comm="])
    let rows =
      output?.split(separator: "\n").compactMap { line -> HealthProcess? in
        guard var row = HealthProcess(line) else { return nil }
        row.identity = HealthIdentity.read(row.id)
        if row.name == "ffmpeg" { row.ffmpeg = row.identity.map(FFmpegLoopCheck.inspect) ?? .unavailable }
        if row.seconds >= 600 && row.cpu >= 50 {
          var task = proc_taskinfo()
          let size = Int32(MemoryLayout.size(ofValue: task))
          if proc_pidinfo(row.id, PROC_PIDTASKINFO, 0, &task, size) == size {
            row.averageCPU = cpuPercent(
              ticks: Double(task.pti_total_user) + Double(task.pti_total_system), elapsed: row.seconds,
              timebase: timebase)
          }
        }
        var info = proc_vnodepathinfo()
        let length = Int32(MemoryLayout.size(ofValue: info))
        if proc_pidinfo(row.id, PROC_PIDVNODEPATHINFO, 0, &info, length) == length {
          row.directory = withUnsafeBytes(of: info.pvi_cdir.vip_path) {
            String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
          }
        }
        return row
      } ?? []
    try Task.checkCancellation()
    let listeners = run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fp"]).map { output in
      Set(output.split(separator: "\n").compactMap { $0.first == "p" ? Int32($0.dropFirst()) : nil })
    }
    let devices = rows.filter { $0.name == "launchd_sim" }.map { root in
      simulator(root, rows: rows, name: simulatorName(root.id) ?? "launchd_sim #\(root.id)")
    }
    return Self(
      cpu: cpu, pressure: pressureOK ? pressure : nil, swap: swapOK ? swap.xsu_used : nil,
      free: volume?.volumeAvailableCapacity.map(Int64.init), total: volume?.volumeTotalCapacity.map(Int64.init),
      processes: rows.isEmpty ? nil : attribute(rows, projects: projects), listeners: listeners,
      history: await SimulatorHistory.shared.read(), simulators: devices)
  }

  private static func simulatorName(_ pid: Int32) -> String? {
    guard let command = run("/bin/ps", ["-ww", "-p", String(pid), "-o", "args="]),
      let id = command.components(separatedBy: "/CoreSimulator/Devices/").dropFirst().first?.split(separator: "/")
        .first,
      let uuid = UUID(uuidString: String(id))
    else { return nil }
    let file = FileManager.default.homeDirectoryForCurrentUser.appending(
      path: "Library/Developer/CoreSimulator/Devices/\(uuid.uuidString)/device.plist")
    struct Device: Decodable { let name: String }
    return (try? PropertyListDecoder().decode(Device.self, from: Data(contentsOf: file)))?.name
  }

  private static func ticks() -> (busy: UInt32, idle: UInt32)? {
    var values = [integer_t](repeating: 0, count: Int(CPU_STATE_MAX))
    var count = mach_msg_type_number_t(values.count)
    guard host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, &values, &count) == KERN_SUCCESS else { return nil }
    func tick(_ index: Int32) -> UInt32 { UInt32(bitPattern: values[Int(index)]) }
    return (tick(CPU_STATE_USER) &+ tick(CPU_STATE_SYSTEM) &+ tick(CPU_STATE_NICE), tick(CPU_STATE_IDLE))
  }

  private static func run(_ path: String, _ arguments: [String]) -> String? {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = arguments
    process.environment = ["LC_ALL": "C", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
    process.currentDirectoryURL = URL(fileURLWithPath: "/")
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do {
      try process.run()
      DispatchQueue.global().asyncAfter(deadline: .now() + 5) { if process.isRunning { process.terminate() } }
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      process.waitUntilExit()
      return process.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : nil
    } catch { return nil }
  }
}
