import Foundation
import Testing

@testable import CraftHubMacCore

@Test func residencyStartsOnDemandDisposesHiddenWebViewAndDrainsIdleRuntime() {
  var machine = RuntimeResidencyMachine(webDisposeGrace: 10, idleDrainGrace: 60)
  #expect(machine.send(.surfaceOpened) == [.cancelTimers, .startRuntime])
  #expect(machine.phase == .starting)
  #expect(machine.send(.runtimeReady(hasVisibleSurface: true)) == [.cancelTimers])
  #expect(machine.phase == .active)

  #expect(machine.send(.allSurfacesClosed) == [.scheduleWebDispose(10), .scheduleIdleDrain(60)])
  #expect(machine.phase == .idle)

  // Unsaved draft keeps the hidden WebView alive and reschedules disposal.
  #expect(machine.send(.webDisposeGraceElapsed(canDisposeWeb: false)) == [.scheduleWebDispose(10)])
  #expect(machine.phase == .idle)

  // Once clean, hidden WebView disposes without stopping the runtime yet.
  #expect(machine.send(.webDisposeGraceElapsed(canDisposeWeb: true)) == [.disposeWebView])
  #expect(machine.phase == .idle)

  // Busy runtime defers sidecar drain.
  #expect(machine.send(.idleDrainGraceElapsed(canDrainHost: true, runtimeIdle: false)) == [.scheduleIdleDrain(60)])
  #expect(machine.phase == .idle)

  // Idle runtime drains cleanly and settles in stopped.
  #expect(
    machine.send(.idleDrainGraceElapsed(canDrainHost: true, runtimeIdle: true)) == [.cancelTimers, .drainRuntime])
  #expect(machine.phase == .draining)
  #expect(machine.send(.runtimeStopped) == [.cancelTimers])
  #expect(machine.phase == .stopped)
}

@Test func residencyWakesImmediatelyWhenOpenedDuringDrainAndCancelsTimersOnReopen() {
  var machine = RuntimeResidencyMachine(phase: .active, surfaceVisible: true, webDisposeGrace: 15, idleDrainGrace: 90)
  #expect(machine.send(.allSurfacesClosed) == [.scheduleWebDispose(15), .scheduleIdleDrain(90)])
  #expect(machine.send(.surfaceOpened) == [.cancelTimers])
  #expect(machine.phase == .active)

  #expect(machine.send(.allSurfacesClosed) == [.scheduleWebDispose(15), .scheduleIdleDrain(90)])
  #expect(
    machine.send(.idleDrainGraceElapsed(canDrainHost: true, runtimeIdle: true)) == [.cancelTimers, .drainRuntime])
  #expect(machine.phase == .draining)

  // Reopening while draining queues an immediate wake once drain finishes.
  #expect(machine.send(.surfaceOpened) == [.cancelTimers])
  #expect(machine.phase == .draining)
  #expect(machine.send(.runtimeStopped) == [.cancelTimers, .startRuntime])
  #expect(machine.phase == .starting)
}

@Test func residencyMovesDirectlyToIdleIfAllSurfacesClosedBeforeRuntimeReady() {
  var machine = RuntimeResidencyMachine(webDisposeGrace: 12, idleDrainGrace: 45)
  #expect(machine.send(.surfaceOpened) == [.cancelTimers, .startRuntime])
  #expect(machine.send(.allSurfacesClosed) == [])
  #expect(machine.send(.runtimeReady(hasVisibleSurface: false)) == [.scheduleWebDispose(12), .scheduleIdleDrain(45)])
  #expect(machine.phase == .idle)
}
