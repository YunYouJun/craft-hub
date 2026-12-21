import SwiftUI

struct SystemHealthSection: View {
  let projects: ProjectsModel
  let refresh: Int
  let monitor: HealthMonitor
  @State private var health: SystemHealth?
  @State private var loading = false
  @State private var pending: HealthProcess?
  @State private var stopping = false
  @State private var message = ""
  @State private var filter = ""
  @State private var revision = 0
  private var text: L10n { .text }

  var body: some View {
    Section {
      if let alert = monitor.focus {
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            Label(
              alert.cause == .loop
                ? text.copy("FFmpeg 循环风险", "FFmpeg Loop Risk") : text.copy("长时间高占用", "Sustained CPU Use"),
              systemImage: "bell.fill"
            ).foregroundStyle(.orange)
            Spacer()
            Button(text.copy("关闭定位", "Dismiss")) { monitor.focus = nil }.buttonStyle(.borderless)
          }
          if let rows = health?.processes {
            if let match = rows.first(where: { alert.process.matches($0.identity) }) {
              process(match)
            } else {
              Text("PID " + String(alert.process.pid) + text.copy(" 已退出或身份已变化。", " has exited or changed identity."))
            }
          } else if health != nil {
            Text(text.copy("无法读取进程。", "Process unavailable."))
          } else {
            ProgressView().controlSize(.small)
          }
        }.padding(8).background(.orange.opacity(0.09), in: RoundedRectangle(cornerRadius: 8))
      }
      HealthMonitorToggle(monitor: monitor, showLink: true)
      if let health {
        metric(
          "CPU", "cpu", health.cpu.map { String(format: "%.1f%%", $0) } ?? "—",
          health.cpu.map { $0 >= 90 ? .red : $0 >= 70 ? .orange : .green } ?? .secondary)
        metric(
          text.copy("内存压力", "Memory Pressure"), "memorychip", pressure(health.pressure),
          health.pressure == 1 ? .green : health.pressure == 2 ? .orange : health.pressure == 4 ? .red : .secondary)
        metric("Swap", "arrow.left.arrow.right", bytes(health.swap.map { Int64($0) }), .indigo)
        metric(
          text.copy("磁盘可用 / 总容量", "Disk Free / Total"), "internaldrive",
          "\(bytes(health.free)) / \(bytes(health.total))",
          (health.free ?? 0) < (health.total ?? 0) / 10 ? .orange : .blue)
        if !message.isEmpty { Text(message).font(.callout).textSelection(.enabled) }
        history(health.history)
        if let rows = health.processes {
          processDetails(rows, health)
        } else {
          Text(text.copy("进程采样不可用", "Process sample unavailable"))
        }
      }
    } header: {
      HStack {
        Label(text.copy("系统健康", "System Health"), systemImage: "waveform.path.ecg")
        Spacer()
        if loading { ProgressView().controlSize(.small) }
        if let health { Text(health.date, style: .time) }
      }
    }.alert(
      text.copy("停止这个任务？", "Stop this task?"),
      isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending
    ) { row in
      Button(text.copy("停止任务", "Stop Task"), role: .destructive) {
        guard let identity = row.identity else { return }
        stopping = true
        let label = row.name + " · PID " + String(row.id)
        message = label + text.copy(" 正在停止…", " Stopping…")
        Task {
          let result = await identity.stop()
          let status: String =
            switch result {
            case .changed: text.copy("身份已变化，未发送信号", "Identity changed, no signal sent")
            case .failed: text.copy("无法发送停止信号", "Could not signal process")
            case .running: text.copy("未确认退出，未强制停止", "Exit unconfirmed, no force quit")
            case .stopped: text.copy("已退出", "Exited")
            }
          message = label + " · " + status
          stopping = false
          revision += 1
        }
      }
      Button(text.copy("取消", "Cancel"), role: .cancel) {}
    } message: { row in
      Text(
        row.name + " · PID " + String(row.id) + "\n" + row.source + "\n" + (row.identity?.path ?? "") + "\n"
          + text.copy(
            "未保存的进度可能丢失。只向此进程发送退出信号，随后重新采样。",
            "Unsaved work may be lost. Only this process will be signaled, then sampled again."))
    }.task(id: [refresh, revision]) {
      loading = true
      await projects.load()
      guard !Task.isCancelled else { return }
      let sample = try? await SystemHealth.sample(projects: projects.projects)
      guard !Task.isCancelled else { return }
      health = sample
      loading = false
    }
  }

  @ViewBuilder private func processDetails(_ rows: [HealthProcess], _ health: SystemHealth) -> some View {
    let duplicates = SystemHealth.duplicateServices(rows, listeners: health.listeners ?? [])
    let leftovers = SystemHealth.possibleLeftovers(rows)
    loopChecks(rows.filter { $0.ffmpeg != nil })
    let long = rows.filter(\.longRunning).sorted { $0.cpu > $1.cpu }
    DisclosureGroup {
      Text(
        text.copy(
          "运行至少 10 分钟，当前和全程平均 CPU 均达到单核的 50%。长任务也可能在正常运行。",
          "At least 10 minutes with current and lifetime CPU ≥ 50% of one core. Long tasks may be intentional.")
      ).font(.caption)
      ForEach(long) { row in process(row) }
    } label: {
      Label(text.copy("长时间高占用", "Sustained Load") + " · " + String(long.count), systemImage: "timer").foregroundStyle(
        long.isEmpty ? Color.primary : Color.orange)
    }
    DisclosureGroup(text.copy("高占用进程", "Top Processes")) {
      Text(
        text.copy(
          "按工作目录及父进程匹配项目。单核为 100%，常驻内存可能包含共享页。",
          "Matched by working directory and ancestry. CPU is per core. RSS may include shared pages.")
      ).font(.caption).foregroundStyle(.secondary)
      if projects.error != nil { Text(text.copy("项目列表加载失败", "Could not load projects")) }
      TextField(text.copy("筛选全部进程、PID 或来源", "Filter all processes, PID or source"), text: $filter).textFieldStyle(
        .roundedBorder)
      if !filter.isEmpty {
        ForEach(
          rows.filter {
            $0.name.localizedCaseInsensitiveContains(filter) || String($0.id) == filter
              || $0.source.localizedCaseInsensitiveContains(filter)
          }
        ) { row in process(row) }
      } else {
        Text(text.copy("CPU 前五名", "Top 5 by CPU")).font(.caption.bold())
        ForEach(Array(rows.sorted { $0.cpu > $1.cpu }.prefix(5))) { row in process(row) }
        Text(text.copy("常驻内存前五名", "Top 5 by RSS")).font(.caption.bold())
        ForEach(Array(rows.sorted { $0.bytes > $1.bytes }.prefix(5))) { row in process(row) }
      }
    }
    DisclosureGroup(text.copy("运行中的模拟器", "Running Simulators") + " · \(health.simulators.count)") {
      ForEach(health.simulators) { device in
        LabeledContent(
          device.name,
          value: text.copy("\(device.count) 个进程", "\(device.count) processes") + " · " + usage(device.cpu, device.bytes)
        )
      }
    }.disabled(health.simulators.isEmpty)
    let complete = health.listeners != nil && projects.error == nil
    DisclosureGroup(
      text.copy("疑似重复服务与残留构建", "Possible Duplicate Services and Leftover Builds")
        + (complete ? " · \(duplicates.count + leftovers.count)" : text.copy(" · 部分可用", " · Partial"))
    ) {
      Text(
        text.copy(
          "同一项目目录下同名的 TCP 监听进程，可能是不同服务。",
          "TCP listeners with the same executable name and project directory may serve different purposes.")
      ).font(.caption)
      if health.listeners == nil { Text(text.copy("无法读取监听进程", "Listeners unavailable")) }
      ForEach(duplicates, id: \.first?.id) { group in
        ForEach(group) { row in process(row) }
        Divider()
      }
      Text(
        text.copy(
          "父进程为 launchd、运行至少 10 分钟且 CPU 低于 1% 的构建进程。",
          "Build processes parented by launchd, at least 10 minutes old and below 1% CPU.")
      ).font(.caption)
      ForEach(leftovers) { row in process(row) }
    }
  }

  @ViewBuilder private func loopChecks(_ rows: [HealthProcess]) -> some View {
    let warnings = rows.filter { $0.ffmpeg == .risk || $0.ffmpeg == .review }.count
    let unknown = rows.contains { $0.ffmpeg == .unavailable }
    DisclosureGroup {
      if rows.isEmpty {
        Text(text.copy("当前没有 FFmpeg 进程。", "No FFmpeg processes running."))
      }
      ForEach(rows) { row in
        VStack(alignment: .leading, spacing: 6) {
          process(row)
          switch row.ffmpeg {
          case .risk:
            Label(
              text.copy(
                "检测到无限循环，未识别到每个输出的上限。检查 -t 或帧数限制，单靠 shortest 可能无效。",
                "Unbounded loop detected. Check each output for -t or a frame cap. shortest alone may fail."),
              systemImage: "exclamationmark.triangle.fill"
            ).foregroundStyle(.orange)
          case .review:
            Text(text.copy("循环输入有限，但未识别到每个输出的上限。", "Loop inputs are limited. Check output limits.")).foregroundStyle(
              .orange)
          case .bounded:
            Label(text.copy("检测到循环及输出上限", "Loop and output limit detected"), systemImage: "checkmark.circle")
              .foregroundStyle(.green)
          case .noLoop:
            Text(text.copy("未发现常见循环参数", "No common loop flags detected"))
          default:
            Text(text.copy("无法检查此进程的参数", "Arguments unavailable"))
          }
        }.font(.callout)
      }
      Text(
        text.copy(
          "按参数判断，直播可能有意循环。不会自动停止任务。", "Argument-based check. Live streams may loop intentionally. No automatic stops.")
      ).font(.caption).foregroundStyle(.secondary)
    } label: {
      Label(
        text.copy("FFmpeg 无限循环风险", "FFmpeg Loop Risk") + " · " + String(warnings)
          + (unknown ? text.copy(" · 部分未知", " · Incomplete") : ""),
        systemImage: warnings > 0 ? "exclamationmark.triangle.fill" : "repeat"
      )
      .foregroundStyle(warnings > 0 || unknown ? Color.orange : Color.primary)
    }
  }

  private func process(_ row: HealthProcess) -> some View {
    HealthProcessRow(row: row) { pending = $0 }.disabled(stopping)
  }

  private func metric(_ title: String, _ symbol: String, _ value: String, _ color: Color) -> some View {
    LabeledContent {
      Text(value).fontWeight(.medium).monospacedDigit()
    } label: {
      Label {
        Text(title)
      } icon: {
        Image(systemName: symbol).foregroundStyle(color)
      }
    }
  }

  private func history(_ events: [SimulatorBoot]?) -> some View {
    DisclosureGroup(text.copy("模拟器启动记录", "Simulator Boot History") + " · " + (events.map { String($0.count) } ?? "—")) {
      Text(
        text.copy(
          "按需读取本机日志，最多保留 50 条。显示启动工具及同设备首次匹配的应用，日志缺失时记录可能不完整。",
          "Up to 50 local records, sampled on demand. Shows the boot client and first matched app on that device. Logs may be incomplete."
        )
      ).font(.caption)
      if events == nil { Text(text.copy("无法读取模拟器日志", "Simulator logs unavailable")) }
      ForEach(events ?? []) { event in
        HStack {
          Image(systemName: "iphone").foregroundStyle(.blue)
          VStack(alignment: .leading) {
            Text(event.name).fontWeight(.medium).help(event.device)
            Text(event.launcher + " → " + (event.target ?? text.copy("未知应用", "Unknown app"))).font(.caption)
              .textSelection(.enabled)
          }
          Spacer()
          Text(event.date.formatted(date: .numeric, time: .standard)).font(.caption.monospacedDigit()).foregroundStyle(
            .secondary)
        }
      }
    }
  }

  private func usage(_ cpu: Double, _ rss: Int64) -> String { String(format: "%.1f%% · ", cpu) + bytes(rss) }
  private func bytes(_ value: Int64?) -> String {
    value.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .binary) } ?? "—"
  }
  private func pressure(_ value: Int32?) -> String {
    switch value {
    case 1: text.copy("正常", "Normal")
    case 2: text.copy("偏高", "Elevated")
    case 4: text.copy("严重", "Critical")
    default: "—"
    }
  }
}
