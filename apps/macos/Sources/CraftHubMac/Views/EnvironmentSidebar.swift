import SwiftUI

struct EnvironmentSidebar: View {
  let model: WorkbenchModel
  let environment: EnvironmentModel
  var text: L10n = .text
  var compact = false
  private var locale: String { text.chinese ? "zh-CN" : "en" }

  private var selectedPath: String {
    model.environmentWebPath?.components(separatedBy: "?").first ?? Destination.environment.path
  }

  private var selection: Binding<String?> {
    Binding {
      selectedPath
    } set: { path in
      if let path, path != selectedPath { model.navigateToWebPath(path) }
    }
  }

  @ViewBuilder private func entry(_ title: String, _ symbol: String, _ path: String) -> some View {
    Label(title, systemImage: symbol).lineLimit(1).help(title).tag(path)
  }

  var body: some View {
    List(selection: selection) {
      entry(text.copy("本机检测", "Machine Checks"), "terminal", "/environment")
      entry(text.copy("我的环境方案", "My Environment Profile"), "slider.horizontal.3", "/environment/setup")
      entry(text.copy("配置源连接", "Source Connections"), "folder", "/environment/sources")
      if !environment.configurations.isEmpty || environment.catalogError != nil {
        Section {
          ForEach(environment.configurations) { item in
            entry(item.title, "gearshape", item.id)
          }
          if let error = environment.catalogError {
            Button {
              Task { await environment.loadConfigurations(locale: locale) }
            } label: {
              Label(text.copy("重试加载配置", "Retry Configuration"), systemImage: "arrow.clockwise")
            }.help(error)
          }
        } header: {
          if !compact { Text(text.copy("插件", "Plug-ins")) }
        }
      }
    }
    .listStyle(.sidebar)
    .task(id: "\(locale)-\(environment.catalogRevision)") { await environment.loadConfigurations(locale: locale) }
  }
}
