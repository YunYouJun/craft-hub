import SwiftUI

struct HealthMonitorToggle: View {
  let monitor: HealthMonitor
  var showLink = false
  private var text: L10n { .text }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Toggle(isOn: Binding(get: { monitor.enabled }, set: { value in Task { await monitor.setEnabled(value) } })) {
        Label(text.copy("后台监控与通知", "Background Monitoring & Alerts"), systemImage: "bell.badge")
      }.toggleStyle(.switch).disabled(monitor.requesting)
      Text(
        text.copy(
          "关窗后继续检查高 CPU 和 FFmpeg 循环风险，退出应用后停止。接电约 1 分钟一次，电池或低电量模式约 2 分钟一次。",
          "Checks CPU and FFmpeg loop risks with windows closed until quit. About every minute on AC, every two on battery or Low Power Mode."
        )
      ).font(.caption).foregroundStyle(.secondary)
      if monitor.requesting {
        Text(text.copy("请允许系统通知。", "Allow notifications to continue.")).font(.caption)
      } else if monitor.enabled {
        if let date = monitor.lastCheck {
          Text(text.copy("上次检查 ", "Last checked ") + date.formatted(date: .omitted, time: .standard)).font(
            .caption.monospacedDigit()
          ).foregroundStyle(.secondary)
        } else {
          ProgressView().controlSize(.small)
        }
      }
      if showLink, let alert = monitor.latest {
        Button(text.copy("定位最近提醒的进程", "Inspect latest alert") + " · PID " + String(alert.process.pid)) {
          monitor.open(alert)
        }.buttonStyle(.link)
      }
      if let status = monitor.status {
        Text(status).font(.caption).foregroundStyle(.orange)
        Button(text.copy("打开通知设置", "Open Notification Settings")) {
          if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension") {
            NSWorkspace.shared.open(url)
          }
        }.buttonStyle(.link)
      }
    }.padding(.vertical, 3)
  }
}
