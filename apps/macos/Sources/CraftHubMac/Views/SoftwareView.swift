import AppKit
import CraftHubMacCore
import SwiftUI

/// Native catalog and reviewed installation workflows, backed by the runtime's trusted management providers.
struct SoftwareView: View {
  @Bindable var machine: MachineModel
  let findRequest: Int
  @State private var editingOrder = false
  private var tab: SoftwareTab { machine.softwareTab }
  let showWorkbench: () -> Void
  private var text: L10n { L10n.text }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Picker(text.copy("软件页面", "Software Page"), selection: $machine.softwareTab) {
        ForEach(machine.softwareTabs) { page in Text(page.title(text)).tag(page) }
      }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: 560, alignment: .leading)
        .padding(.horizontal, NativePageLayout.horizontalInset).padding(.bottom, 16)
      SoftwarePageHost(machine: machine, tab: tab, findRequest: findRequest)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .onChange(of: tab, initial: true) { machine.enterSoftwareTab() }
    .onDisappear { machine.leaveSoftware() }
    .sheet(isPresented: $editingOrder) {
      SoftwareTabOrderView(order: machine.softwareTabs, save: machine.saveTabOrder)
    }
    .sheet(item: $machine.applicationMaintenance) { model in
      ApplicationUninstallGuidanceView(model: model).id(model.id)
    }
    .sheet(
      isPresented: Binding(
        get: { machine.installations.showsPlan }, set: { if !$0 { machine.installations.dismissPlan() } }
      )
    ) { SoftwarePlanView(model: machine.installations) }
  }

  private var header: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        Text(text.copy("软件中心", "Software")).font(.title2.bold())
        Text(
          tab == .local
            ? text.copy("固定应用方便下次打开，不会添加到登录项。", "Pin apps on this Mac for quick access without adding login items.")
            : text.copy("发现好用的软件，管理你的常用工具", "Discover software and manage your favorite tools")
        )
        .font(.caption).foregroundStyle(.secondary)
      }
      Spacer(minLength: 8)
      if machine.installations.planning { ProgressView().controlSize(.small) }
      Menu {
        Button(text.copy("调整标签顺序…", "Reorder Tabs…"), systemImage: "arrow.up.arrow.down") {
          editingOrder = true
        }
        Divider()
        Button(text.copy("完整软件管理…", "Manage Software…"), action: showWorkbench)
      } label: {
        Image(systemName: "ellipsis")
      }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel(text.copy("软件中心更多操作", "More Software Actions"))
    }
    .controlSize(.small).padding(.horizontal, NativePageLayout.horizontalInset).padding(.top, 18).padding(.bottom, 16)
  }
}
