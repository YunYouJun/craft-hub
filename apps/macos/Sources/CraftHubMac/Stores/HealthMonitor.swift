import Foundation
import Observation
import UserNotifications

@MainActor @Observable final class HealthMonitor {
  private(set) var enabled = false
  private(set) var requesting = false
  private(set) var status: String?
  private(set) var lastCheck: Date?
  private(set) var latest: HealthAlert?
  var focus: HealthAlert?
  private(set) var focusRevision = 0
  @ObservationIgnored private var worker: Task<Void, Never>?
  @ObservationIgnored private let defaults: UserDefaults
  @ObservationIgnored private var center: NativeNotificationCenter?
  private static let key = "systemHealthMonitoring"

  @ObservationIgnored private let sample: @Sendable () async -> (HealthWatch.Snapshot?, Int)

  init(
    defaults: UserDefaults = NativeStorage.defaults,
    sample: @escaping @Sendable () async -> (HealthWatch.Snapshot?, Int) = { await HealthWatch.sample() }
  ) {
    self.defaults = defaults
    self.sample = sample
  }

  func start(center: NativeNotificationCenter) {
    self.center = center
    if defaults.bool(forKey: Self.key) { resume() }
  }

  func open(_ alert: HealthAlert) {
    focus = alert
    focusRevision += 1
  }

  func setEnabled(_ value: Bool) async {
    guard let center, !requesting else { return }
    status = nil
    if !value {
      enabled = false
      defaults.set(false, forKey: Self.key)
      stop()
      lastCheck = nil
      latest = nil
      center.clearNotifications(prefix: "health.")
      return
    }
    requesting = true
    defer { requesting = false }
    do {
      guard try await center.requestAuthorization(options: [.alert]) else {
        status = L10n.text.copy(
          "请在系统设置的通知中允许 Craft Hub，再开启监控。", "Allow Craft Hub notifications in System Settings, then enable monitoring.")
        return
      }
      defaults.set(true, forKey: Self.key)
      resume()
    } catch { status = L10n.text.copy("无法请求通知权限，请重试。", "Could not request notification permission. Try again.") }
  }

  func stop() {
    worker?.cancel()
    worker = nil
  }

  private func resume() {
    guard worker == nil, let center else { return }
    enabled = true
    worker = Task(priority: .background) { [weak self, sample] in
      var watch = HealthWatch()
      while !Task.isCancelled {
        let (snapshot, delay) = await sample()
        guard !Task.isCancelled, self != nil else { return }
        if let snapshot {
          self?.lastCheck = Date()
          for alert in watch.consume(snapshot) {
            guard !Task.isCancelled, let reading = snapshot[alert.process] else { return }
            let content = UNMutableNotificationContent()
            content.title =
              alert.cause == .loop
              ? L10n.text.copy("FFmpeg 循环风险", "FFmpeg loop risk") : L10n.text.copy("进程长时间高占用", "Sustained CPU use")
            let reason =
              alert.cause == .loop
              ? L10n.text.copy("请核对输出时长限制。", "Check the output limit.")
              : L10n.text.copy("运行已超过 10 分钟，CPU 占用较高。", "High CPU use after 10 minutes.")
            content.body =
              reading.name + " · PID " + String(alert.process.pid) + "\n" + reason
              + L10n.text.copy("点击查看进程。", " Click to inspect.")
            do {
              try await center.add(UNNotificationRequest(identifier: alert.identifier, content: content, trigger: nil))
              if Task.isCancelled {
                center.removePendingNotificationRequests(withIdentifiers: [alert.identifier])
                center.removeDeliveredNotifications(withIdentifiers: [alert.identifier])
                return
              }
              self?.latest = alert
              self?.status = nil
            } catch {
              guard !Task.isCancelled else { return }
              watch.retry(alert)
              self?.status = L10n.text.copy("未能发送系统通知，请检查通知设置。", "Notification failed. Check notification settings.")
            }
          }
        } else {
          self?.status = L10n.text.copy("采样失败，将自动重试。", "Sampling failed. Retrying automatically.")
        }
        do { try await Task.sleep(for: .seconds(delay), tolerance: .seconds(10), clock: .suspending) } catch { return }
      }
    }
  }
}
