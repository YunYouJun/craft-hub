import Foundation

/// Pure state machine for Option 3A lightweight residency: keep the native UI resident, dispose the hidden
/// WKWebView after `webDisposeGrace`, and drain the idle runtime sidecar after `idleDrainGrace`.
public struct RuntimeResidencyMachine: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    case stopped, starting, ready, active, idle, draining
  }

  public enum Event: Equatable, Sendable {
    case surfaceOpened
    case allSurfacesClosed
    case runtimeStarting
    case runtimeReady(hasVisibleSurface: Bool)
    case runtimeStopped
    case webDisposeGraceElapsed(canDisposeWeb: Bool)
    case idleDrainGraceElapsed(canDrainHost: Bool, runtimeIdle: Bool)
  }

  public enum Effect: Equatable, Sendable {
    case startRuntime
    case cancelTimers
    case scheduleWebDispose(TimeInterval)
    case scheduleIdleDrain(TimeInterval)
    case disposeWebView
    case drainRuntime
  }

  public private(set) var phase: Phase
  private var surfaceVisible: Bool
  private var wakePending = false
  public let webDisposeGrace: TimeInterval
  public let idleDrainGrace: TimeInterval

  public init(
    phase: Phase = .stopped,
    surfaceVisible: Bool = true,
    webDisposeGrace: TimeInterval = 15,
    idleDrainGrace: TimeInterval = 90
  ) {
    self.phase = phase
    self.surfaceVisible = surfaceVisible
    self.webDisposeGrace = max(1, webDisposeGrace)
    self.idleDrainGrace = max(2, idleDrainGrace)
  }

  public mutating func send(_ event: Event) -> [Effect] {
    switch event {
    case .surfaceOpened:
      surfaceVisible = true
      switch phase {
      case .stopped:
        phase = .starting
        wakePending = false
        return [.cancelTimers, .startRuntime]
      case .starting:
        wakePending = false
        return [.cancelTimers]
      case .ready, .active, .idle:
        phase = .active
        wakePending = false
        return [.cancelTimers]
      case .draining:
        wakePending = true
        return [.cancelTimers]
      }
    case .allSurfacesClosed:
      surfaceVisible = false
      switch phase {
      case .ready, .active:
        phase = .idle
        return [.scheduleWebDispose(webDisposeGrace), .scheduleIdleDrain(idleDrainGrace)]
      case .starting:
        wakePending = false
        return []
      case .idle, .draining, .stopped:
        wakePending = false
        return []
      }
    case .runtimeStarting:
      wakePending = false
      phase = .starting
      return [.cancelTimers]
    case .runtimeReady(let hasVisibleSurface):
      surfaceVisible = hasVisibleSurface
      wakePending = false
      if hasVisibleSurface {
        phase = .active
        return [.cancelTimers]
      }
      phase = .idle
      return [.scheduleWebDispose(webDisposeGrace), .scheduleIdleDrain(idleDrainGrace)]
    case .runtimeStopped:
      if wakePending {
        wakePending = false
        phase = .starting
        return [.cancelTimers, .startRuntime]
      }
      phase = .stopped
      return [.cancelTimers]
    case .webDisposeGraceElapsed(let canDisposeWeb):
      guard phase == .idle, !surfaceVisible else { return [] }
      if canDisposeWeb { return [.disposeWebView] }
      return [.scheduleWebDispose(webDisposeGrace)]
    case .idleDrainGraceElapsed(let canDrainHost, let runtimeIdle):
      guard phase == .idle, !surfaceVisible else { return [] }
      if canDrainHost && runtimeIdle {
        phase = .draining
        return [.cancelTimers, .drainRuntime]
      }
      return [.scheduleIdleDrain(idleDrainGrace)]
    }
  }
}
