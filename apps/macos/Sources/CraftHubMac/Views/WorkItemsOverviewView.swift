import CraftHubMacCore
import SwiftUI

struct WorkItemsOverviewView: View {
  let snapshot: TodayFocusSnapshot
  let loading: Bool
  let navigate: (String) -> Void
  let refresh: () -> Void
  let showWorkbench: () -> Void
  let workItemActions: WorkItemQuickActionsModel
  var domainView = "all"
  @State private var selectedSourcesByDomain: [String: String] = [:]
  private var text: L10n { .text }
  private var source: TodayFocusSnapshot.Source? {
    WorkSourcePresentation.preferredSource(in: snapshot.sources, selectedKey: selectedSourcesByDomain[domainView])
  }
  private var sourceSelection: Binding<String> {
    Binding(
      get: { source?.key ?? "" },
      set: { selectedSourcesByDomain[domainView] = $0 })
  }
  private var displayTitles: [String: String] {
    WorkSourcePresentation.resolveDisplayTitles(snapshot.sources)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !snapshot.sources.isEmpty {
        HStack(spacing: 12) {
          sourcePicker
          Spacer(minLength: 0)
          Button(action: refresh) { Image(systemName: "arrow.clockwise") }
            .buttonStyle(.borderless).help(text.copy("刷新待办来源", "Refresh Work Sources")).disabled(loading)
        }.padding(.horizontal, NativePageLayout.horizontalInset).padding(.top, 12).padding(.bottom, 8)
      }
      if let source {
        HStack(spacing: 8) {
          if source.state != "loaded" {
            Label(text.copy("需要检查连接", "Check Connection"), systemImage: "exclamationmark.triangle")
              .foregroundStyle(.orange)
          }
          if let account = source.accountLabel {
            Text(account).foregroundStyle(.secondary).lineLimit(1)
          }
          if source.cached {
            Label(text.copy("缓存快照", "Cached"), systemImage: "clock")
              .foregroundStyle(.secondary)
          }
          Spacer(minLength: 8)
          Button {
            navigate(source.path)
          } label: {
            Label(text.copy("查看全部", "View All"), systemImage: "arrow.up.right")
          }.buttonStyle(.borderless)
        }.font(.callout).padding(.horizontal, NativePageLayout.horizontalInset).padding(.bottom, 10)
        Divider()
        WorkItemCompletionBanner(model: workItemActions.completion)
        WorkSourceBrowserHost(
          identity: source.browser.map { WorkSourceBrowserIdentity(source: source.key, account: $0.accountKey) },
          validIdentities: browserIdentities,
          revision: snapshot.checkedAt + "/" + NativePreferences.shared.language.rawValue,
          browser: source.browser, sourceIcon: source.icon, workItemActions: workItemActions,
          openSource: { navigate(source.path) }
        )
        .allowsHitTesting(source.browser != nil)
        .accessibilityHidden(source.browser == nil)
        // Empty-state text must not determine the size of the retained browser or the Home stack.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .topLeading) {
          if source.browser == nil {
            let alternative = WorkSourcePresentation.bestAvailableSource(in: snapshot.sources, excluding: source.key)
            VStack(alignment: .leading, spacing: 12) {
              HStack(alignment: .top, spacing: 12) {
                Image(
                  systemName: source.state == "disconnected"
                    ? "link" : "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90"
                )
                .font(.system(size: 22, weight: .light))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                  Text(
                    source.state == "disconnected"
                      ? text.copy("此来源尚未连接", "Source Not Connected")
                      : text.copy("待办暂不可用", "Tasks Unavailable")
                  )
                  .font(.headline)
                  Text(text.copy("打开来源检查连接，然后重新读取。", "Open the source to check its connection, then reload."))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                }
              }
              HStack(spacing: 10) {
                Button(text.copy("打开来源", "Open Source")) { navigate(source.path) }
                  .buttonStyle(.bordered)
                if let alternative {
                  let altTitle = displayTitles[alternative.key] ?? alternative.title
                  Button(
                    text.copy(
                      "查看 \(altTitle) 的 \(alternative.count) 项待办",
                      "View \(alternative.count) Tasks in \(altTitle)")
                  ) {
                    selectedSourcesByDomain[domainView] = alternative.key
                  }
                  .buttonStyle(.borderless)
                }
              }
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          }
        }
      } else {
        Spacer()
      }
      Divider()
      HStack(spacing: 8) {
        if let source, source.state == "loaded" {
          Text(text.copy("已载入 \(source.count) 条", "\(source.count) loaded"))
          Text("·")
          Text(
            source.complete
              ? text.copy("已完整载入", "Fully Loaded")
              : text.copy("部分内容，查看全部以继续", "Partial Results — View All for More"))
          if source.cached { Label(text.copy("缓存快照", "Cached Snapshot"), systemImage: "clock") }
        }
        Spacer()
        Text(
          text.copy(
            "\(snapshot.loadedSourceCount)/\(snapshot.sourceCount) 个来源 · \(snapshot.total) 项待办",
            "\(snapshot.loadedSourceCount)/\(snapshot.sourceCount) sources · \(snapshot.total) tasks"))
        Button(text.copy("完整工作台…", "Full Workbench…"), action: showWorkbench).buttonStyle(.borderless)
      }.font(.caption).foregroundStyle(.secondary).padding(.horizontal, NativePageLayout.horizontalInset).padding(
        .vertical, 8)
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  @ViewBuilder private var sourcePicker: some View {
    let picker = WorkSourcePicker(sources: snapshot.sources, selection: sourceSelection)
    if #available(macOS 26.0, *) {
      picker.padding(4).glassEffect(.regular, in: .rect(cornerRadius: 10))
    } else {
      picker
    }
  }

  private var browserIdentities: Set<WorkSourceBrowserIdentity> {
    Set(
      snapshot.sources.compactMap { source in
        source.browser.map { WorkSourceBrowserIdentity(source: source.key, account: $0.accountKey) }
      })
  }

}
