import CraftHubMacCore
import Foundation
import Testing

@testable import CraftHubMac

struct SystemHealthTests {
  @Test func projectBoundariesAndListeners() throws {
    let projects = try JSONDecoder().decode(
      [PaletteProject].self,
      from: Data(
        """
        [{"id":"a","path":"/repo","name":"A","trust":"untrusted"},
        {"id":"b","path":"/repo/pkg","name":"B","trust":"trusted"}]
        """.utf8))
    var a = try #require(HealthProcess("10 1 0.2 20 01:02 /bin/node"))
    var b = try #require(HealthProcess("11 10 1.2 30 01:00 /bin/node"))
    var child = try #require(HealthProcess("12 11 2.2 10 00:10 /bin/Child Helper"))
    a.directory = "/repo/pkg/src"
    b.directory = a.directory
    child.directory = "/other"
    let rows = SystemHealth.attribute([a, b, child], projects: projects)
    #expect(rows.map { $0.project?.id } == ["b", "b", "b"])
    #expect(rows[2].name == "Child Helper")
    #expect(SystemHealth.duplicateServices(rows, listeners: [10, 11]).count == 1)
    #expect(SystemHealth.duplicateServices(rows, listeners: [10]).isEmpty)
    a.directory = "/repo-other"
    #expect(SystemHealth.attribute([a], projects: projects)[0].project == nil)
    let device = SystemHealth.simulator(a, rows: rows, name: "Fixture")
    #expect(device.count == 3 && device.bytes == 60 * 1024)
    #expect(abs(device.cpu - 3.6) < 0.001)
  }

  @Test func orphanBuildCriteria() {
    let rows = [
      "1 1 0.1 10 01-00:00:02 swiftc", "2 1 0 20 09:59 make", "3 2 0 10 10:01 clang", "4 1 5 10 10:00 rustc",
      "5 1 0 10 10:00 node", "bad",
    ].compactMap { HealthProcess($0[...]) }
    #expect(rows.count == 5)
    #expect(SystemHealth.possibleLeftovers(rows).map(\.id) == [1])
  }
}

extension SystemHealthTests {
  @Test func sustainedLoadRequiresBothReadings() throws {
    #expect(SystemHealth.cpuPercent(ticks: 14_400_000_000, elapsed: 600, timebase: .init(numer: 125, denom: 3)) == 100)
    #expect(SystemHealth.cpuPercent(ticks: 600_000_000_000, elapsed: 600, timebase: .init(numer: 1, denom: 1)) == 100)
    var row = try #require(HealthProcess("23 1 150 1024 10:00 ffmpeg"))
    #expect(!row.longRunning)
    row.averageCPU = 50
    #expect(row.longRunning)
    var parent = try #require(HealthProcess("45 1 0 30 04:00 /bin/worker"))
    parent.identity = HealthIdentity(
      pid: 45, owner: getuid(), start: 1, path: "/Applications/Editor.app/Contents/MacOS/worker")
    let task = try #require(HealthProcess("46 45 100 10 09:59 /bin/node"))
    #expect(SystemHealth.attribute([parent, task], projects: [])[1].source == "Editor")
  }

  @Test func stopRefusesUnexpectedIdentity() async {
    let stale = HealthIdentity(pid: 99_999_999, owner: getuid(), start: 0, path: "/opt/bin/node")
    #expect(await stale.stop() == .changed)
    #expect(!HealthIdentity(pid: 42, owner: 0, start: 1, path: "/opt/bin/node").canStop)
    #expect(!HealthIdentity(pid: 42, owner: getuid(), start: 1, path: "/bin/sh").canStop)
    #expect(!HealthIdentity(pid: getpid(), owner: getuid(), start: 1, path: "/opt/bin/node").canStop)
  }

  @Test func bootMatchesDeviceAndPeerAcrossConcurrentSessions() throws {
    let log = """
      Dec 21 23:00:00 host service: Received request for device 11111111-1111-1111-1111-111111111111 from peer simctl[2]: device_boot
      Dec 21 23:00:01 host service: Received request for device 22222222-2222-2222-2222-222222222222 from peer xcodebuild[3]: device_boot
      Dec 21 23:00:02 host service: Received request for device 11111111-1111-1111-1111-111111111111 from peer simctl[4]: device_bootstrap_lookup
      Dec 21 23:00:03 host com.apple.simctl[4] <Info>: Requesting launch of example.app with options: {
      Dec 21 23:00:04 host service: Shutdown requested: Test (22222222-2222-2222-2222-222222222222, iOS, Booted)
      Dec 21 23:00:05 host com.apple.xcodebuild[3] <Info>: Requesting launch of late.app with options: {
      """
    let boots = SimulatorBoot.parse(SimulatorHistory.eventLines(Data(log.utf8)))
    try #require(boots.count == 2)
    #expect(boots[0].launcher == "simctl[2]")
    #expect(boots[0].target == "example.app")
    #expect(boots[1].target == nil)
  }
}
