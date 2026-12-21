import Darwin
import Foundation

/// On-demand hints for file transcodes. A live stream may intentionally run without a deadline.
enum FFmpegLoopCheck: Equatable, Sendable {
  case unavailable, noLoop, bounded, review, risk

  static func inspect(_ identity: HealthIdentity) -> Self {
    guard identity.owner == getuid(), identity.path.hasSuffix("/ffmpeg") else { return .unavailable }
    var mib = [CTL_KERN, KERN_PROCARGS2, identity.pid]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4, size <= 4 * 1024 * 1024 else { return .unavailable }
    var bytes = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &bytes, &size, nil, 0) == 0, HealthIdentity.read(identity.pid) == identity,
      let arguments = argv(bytes.prefix(size))
    else { return .unavailable }
    return analyze(arguments)
  }

  // KERN_PROCARGS2 starts with argc and a padded executable path. Stop at argc, before the environment.
  static func argv(_ bytes: ArraySlice<UInt8>) -> [String]? {
    guard bytes.count > 4 else { return nil }
    let count = Int(bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
    guard count > 0, count <= 65536, let end = bytes.dropFirst(4).firstIndex(of: 0) else { return nil }
    var rest = bytes[end...].drop(while: { $0 == 0 })
    var args = [String]()
    for i in 0..<count {
      guard let next = rest.firstIndex(of: 0) else { return nil }
      if i > 0 { args.append(String(decoding: rest[..<next], as: UTF8.self)) }
      rest = rest[(next + 1)...]
    }
    return args
  }

  private static func duration(_ value: String) -> Bool {
    value.wholeMatch(of: #/(?:(?:[0-9]+:)?[0-5]?[0-9]:)?[0-9]+(?:\.[0-9]+)?(?:ms|us|s)?/#) != nil
      && value.contains { "123456789".contains($0) }
  }

  private static func loopFilter(_ value: String) -> Bool {
    value.contains(#/(?:^|[,;\]])\s*a?loop(?:@[\w-]+)?\s*=\s*(?:[^,;\[]*?:)?(?:loop=)?-1(?:[:;,\[]|$)/#)
  }

  static func analyze(_ args: [String]) -> Self {
    var inputLoop = false
    var unboundedInput = false
    var filterLoop = false
    var durationLimit = false
    var frameLimit = false
    var groupLoop = false
    var lavfiInput = false
    var audioLoop = false
    var outputs = [(duration: Bool, frames: Bool)]()
    let switches: Set<String> = [
      "-y", "-n", "-nostdin", "-hide_banner", "-nostats", "-stats", "-re", "-shortest", "-an", "-vn", "-sn", "-dn",
      "-copyts", "-start_at_zero", "-bitexact", "-benchmark", "-report", "-xerror",
    ]
    var i = 0
    while i < args.count {
      let option = args[i]
      i += 1
      if switches.contains(option) { continue }
      if !option.hasPrefix("-") || option == "-" {
        outputs.append((durationLimit, frameLimit))
        durationLimit = false
        frameLimit = false
        continue
      }
      guard i < args.count else { break }
      let value = args[i]
      i += 1
      switch option {
      case "-f": lavfiInput = value == "lavfi"
      case "-i":
        if lavfiInput && loopFilter(value) {
          groupLoop = true
          audioLoop = audioLoop || value.contains("aloop")
        }
        lavfiInput = false
        if groupLoop {
          inputLoop = true
          if !durationLimit { unboundedInput = true }
        }
        groupLoop = false
        durationLimit = false
        frameLimit = false
      case "-loop": groupLoop = groupLoop || value == "1" || value == "true"
      case "-stream_loop": groupLoop = groupLoop || value == "-1"
      case "-t", "-to": durationLimit = duration(value)
      case "-frames:v", "-frames:v:0", "-vframes": frameLimit = (Int(value) ?? 0) > 0
      case "-filter_complex", "-lavfi", "-vf", "-af", "-filter:v", "-filter:a":
        if loopFilter(value) {
          filterLoop = true
          audioLoop = audioLoop || value.contains("aloop")
        }
      default: break
      }
    }
    guard inputLoop || filterLoop else { return .noLoop }
    if !outputs.isEmpty && outputs.allSatisfy({ $0.duration || (!audioLoop && $0.frames) }) { return .bounded }
    return unboundedInput || filterLoop ? .risk : .review
  }
}
