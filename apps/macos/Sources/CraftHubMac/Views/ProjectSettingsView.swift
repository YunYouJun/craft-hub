import CraftHubMacCore
import SwiftUI

struct ProjectSettingsView: View {
  @Binding var draft: WorkbenchSettings
  @State private var choosing = false
  private var text: L10n { .text }

  var body: some View {
    Section(text.copy("本地仓库根目录", "Local Repositories")) {
      HStack {
        TextField(text.copy("仓库路径", "Repository path"), text: $draft.repositoriesRoot)
          .labelsHidden().textFieldStyle(.roundedBorder)
        Button(text.copy("选择…", "Choose…")) { choosing = true }
      }
      .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
        if let url = try? result.get() { draft.repositoriesRoot = url.path }
      }
      Text(text.copy("仅用于选择项目时的起始位置，不会自动扫描。", "Starting folder for project selection. No automatic scanning."))
        .font(.caption).foregroundStyle(.secondary)
    }
    Section(text.copy("编辑器", "Editor")) {
      Picker(text.copy("默认编辑器", "Default editor"), selection: $draft.editor.default) {
        Text("VS Code").tag("vscode")
        Text("Cursor").tag("cursor")
        Text(text.copy("自定义", "Custom")).tag("custom")
      }
      if draft.editor.default == "custom" {
        let custom = Binding(get: { draft.editor.custom ?? .init() }, set: { draft.editor.custom = $0 })
        TextField(text.copy("名称", "Name"), text: custom.name)
        TextField(text.copy("命令", "Command"), text: custom.command)
        TextField(
          text.copy("参数", "Arguments"),
          text: Binding(
            get: { custom.wrappedValue.args.joined(separator: "\n") },
            set: { custom.wrappedValue.args = $0.components(separatedBy: "\n") }
          ), axis: .vertical
        ).lineLimit(2...6)
        Text(text.copy("每行一个参数，需包含 {path}。", "One argument per line. Include {path}."))
          .font(.caption).foregroundStyle(.secondary)
      }
    }
    Section(text.copy("Codex 任务默认值", "Codex Task Defaults")) {
      TextField(
        text.copy("模型", "Model"),
        text: Binding(
          get: { draft.codex.model ?? "" }, set: { draft.codex.model = $0.isEmpty ? nil : $0 }
        ), prompt: Text(text.copy("使用默认值", "Use default")))
      Picker(text.copy("推理强度", "Reasoning effort"), selection: $draft.codex.reasoningEffort) {
        Text(text.copy("使用默认值", "Use default")).tag(String?.none)
        ForEach(["minimal", "low", "medium", "high", "xhigh", "max", "ultra"], id: \.self) {
          Text($0).tag(Optional($0))
        }
      }
    }
  }
}
