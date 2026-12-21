import SwiftUI

struct HealthProcessRow: View {
  let row: HealthProcess
  let requestStop: (HealthProcess) -> Void
  private var text: L10n { .text }
  @State private var icon: NSImage?

  var body: some View {
    HStack(spacing: 10) {
      Group {
        if let icon {
          Image(nsImage: icon).resizable()
        } else {
          Image(
            systemName: row.name == "ffmpeg"
              ? "film" : HealthProcess.buildTools.contains(row.name) ? "hammer.fill" : "terminal.fill"
          ).resizable().scaledToFit().foregroundStyle(.indigo)
        }
      }.frame(width: 26, height: 26)
        .task(id: row.identity?.path) {
          icon = nil
          guard let path = row.identity?.path else { return }
          if let app = path.range(of: ".app/") {
            icon = NSWorkspace.shared.icon(forFile: String(path[..<app.lowerBound]) + ".app")
          }
        }
      VStack(alignment: .leading, spacing: 3) {
        HStack {
          Text(row.name).fontWeight(.medium).lineLimit(1)
          Text("PID " + String(row.id)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
        }
        Text(row.source.isEmpty ? text.copy("来源未知", "Unknown origin") : row.source)
          .font(.caption).foregroundStyle(.secondary).lineLimit(2).truncationMode(.middle).help(row.source)
      }
      Spacer()
      if row.longRunning {
        Text(String(format: text.copy("平均 %.0f%%", "Avg %.0f%%"), row.averageCPU)).font(.caption.bold())
          .foregroundStyle(.orange)
      }
      VStack(alignment: .trailing, spacing: 3) {
        Text(String(format: "%.1f%%", row.cpu)).fontWeight(.semibold)
          .foregroundStyle(row.cpu >= 200 ? Color.red : row.cpu >= 80 ? Color.orange : Color.accentColor)
        Text(
          ByteCountFormatter.string(fromByteCount: row.bytes, countStyle: .binary) + " · "
            + String(format: "%d:%02d:%02d", row.seconds / 3600, row.seconds / 60 % 60, row.seconds % 60)
        )
        .font(.caption).foregroundStyle(.secondary)
      }.monospacedDigit().fixedSize()
      if row.identity?.canStop == true, row.identity?.path.hasSuffix("/" + row.name) == true {
        Button {
          requestStop(row)
        } label: {
          Image(systemName: "stop.circle").foregroundStyle(.red)
        }.buttonStyle(.borderless).help(text.copy("停止任务", "Stop Task"))
          .accessibilityLabel(text.copy("停止 ", "Stop ") + row.name + " " + String(row.id))
      }
    }.padding(.vertical, 3)
  }
}
