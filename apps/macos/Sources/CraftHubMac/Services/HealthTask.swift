import Darwin
import Foundation

/// An identity captured with the sample, never reconstructed from a user-entered PID.
struct HealthIdentity: Equatable, Sendable {
  let pid: Int32
  let owner: uid_t
  let start: UInt64
  let path: String

  static func read(_ pid: Int32) -> Self? {
    guard pid > 1 else { return nil }
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout.size(ofValue: info))
    var path = [CChar](repeating: 0, count: 4096)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
      proc_pidpath(pid, &path, UInt32(path.count)) > 0
    else { return nil }
    return Self(
      pid: pid, owner: info.pbi_uid, start: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
      path: String(cString: path))
  }

  var canStop: Bool {
    let tool = URL(fileURLWithPath: path).lastPathComponent
    return pid > 1 && pid != getpid() && owner == getuid() && owner != 0
      && (HealthProcess.buildTools.contains(tool)
        || ["ffmpeg", "node", "bun", "deno", "vite", "esbuild", "rollup", "webpack", "tsc"].contains(tool))
  }

  enum Result { case changed, stopped, failed, running }

  func stop() async -> Result {
    guard canStop, Self.read(pid) == self else { return .changed }
    guard Darwin.kill(pid, path.hasSuffix("/ffmpeg") ? SIGINT : SIGTERM) == 0 else { return .failed }
    for _ in 0..<20 {
      try? await Task.sleep(for: .milliseconds(150))
      if Self.read(pid) != self && (Darwin.kill(pid, 0) != 0 && errno == ESRCH) { return .stopped }
    }
    return .running
  }
}

extension HealthProcess {
  static let buildTools: Set<String> = [
    "swift-frontend", "swiftc", "swift-build", "swift-test", "xcodebuild", "clang", "clang++", "make", "cmake", "ninja",
    "cargo", "rustc", "tsc",
  ]
  var longRunning: Bool {
    seconds >= 600 && cpu >= 50 && averageCPU >= 50
  }

  var source: String {
    var parts = [String]()
    if let project {
      parts.append(project.name)
    } else if let directory, directory != "/" {
      parts.append((directory as NSString).abbreviatingWithTildeInPath)
    }
    parts += ancestors
    return parts.joined(separator: " · ")
  }
}
