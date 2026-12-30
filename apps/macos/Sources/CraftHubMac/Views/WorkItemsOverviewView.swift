import CraftHubMacCore
import SwiftUI
import YunleAccountHost

struct WorkItemsOverviewView: View {
  @Environment(YunleAccountPlugin.self) private var account: YunleAccountPlugin?
  let snapshot: TodayFocusSnapshot
  let loading: Bool
  private let today: TodayFocusModel?
  let navigate: (String) -> Void
  let refresh: () -> Void
  let showWorkbench: () -> Void
  let workItemActions: WorkItemQuickActionsModel
  let domainView: String
  private let displayTitles: [String: String]
  private let browserIdentities: Set<WorkSourceBrowserIdentity>
  @Binding private var selectedSourcesByDomain: [String: String]
  private var text: L10n { .text }
  private let groups: [WorkSourcePresentation.Group]
  private var group: WorkSourcePresentation.Group? {
    let preferred = WorkSourcePresentation.preferredSource(
      in: snapshot.sources, selectedKey: selectedSourcesByDomain[domainView])
    return groups.first { group in group.views.contains { $0.key == preferred?.key } }
  }

  private func rememberedView(in group: WorkSourcePresentation.Group) -> TodayFocusSnapshot.Source {
    group.view(remembered: selectedSourcesByDomain[domainView + "/" + group.key])
  }

  private func select(_ source: TodayFocusSnapshot.Source) {
    guard let group = groups.first(where: { group in group.views.contains { $0.key == source.key } }) else { return }
    // Both keys must come from the same binding snapshot so the second write cannot undo the first.
    var selection = selectedSourcesByDomain
    selection[domainView + "/" + group.key] = source.key
    selection[domainView] = source.key
    selectedSourcesByDomain = selection
  }

  private var groupSelection: Binding<String> {
    Binding(
      get: { group?.key ?? "" },
      set: { key in
        if let target = groups.first(where: { $0.key == key }) { select(rememberedView(in: target)) }
      })
  }

  private func subviews(_ group: WorkSourcePresentation.Group) -> some View {
    let titles = WorkSourcePresentation.resolveDisplayTitles(group.views, sections: true)
    let selection = Binding(
      get: { rememberedView(in: group).key },
      set: { select(group.view(remembered: $0)) })
    return Picker(text.copy("子视图", "Subview"), selection: selection) {
      ForEach(group.views) { view in
        Text(titles[view.key] ?? view.title).tag(view.key)
      }
    }.labelsHidden().pickerStyle(.segmented).controlSize(.small)
      .padding(.horizontal, NativePageLayout.horizontalInset).padding(.bottom, 8)
  }

  // Resolve snapshot metadata when Home supplies new inputs, outside the selection update.
  init(
    snapshot: TodayFocusSnapshot, loading: Bool, navigate: @escaping (String) -> Void,
    refresh: @escaping () -> Void, showWorkbench: @escaping () -> Void,
    workItemActions: WorkItemQuickActionsModel, selectedSourcesByDomain: Binding<[String: String]>,
    domainView: String = "all", today: TodayFocusModel? = nil
  ) {
    self.snapshot = snapshot
    self.loading = loading
    self.today = today
    self.navigate = navigate
    self.refresh = refresh
    self.showWorkbench = showWorkbench
    self.workItemActions = workItemActions
    self._selectedSourcesByDomain = selectedSourcesByDomain
    self.domainView = domainView
    groups = WorkSourcePresentation.groups(snapshot.sources)
    displayTitles = WorkSourcePresentation.resolveDisplayTitles(groups.map(\.primary))
    browserIdentities = Set(
      snapshot.sources.compactMap { source in
        source.browser.map { WorkSourceBrowserIdentity(source: source.key, account: $0.accountKey) }
      })
  }

  private func viewAll(_ source: TodayFocusSnapshot.Source) {
    if source.integrationId == "yunlefun-todo" {
      CloudTodoApp.openAll { navigate(source.path) }
    } else {
      navigate(source.path)
    }
  }

  var body: some View {
    let group = self.group
    let source = group.map { rememberedView(in: $0) }
    VStack(alignment: .leading, spacing: 0) {
      if !snapshot.sources.isEmpty {
        HStack(spacing: 12) {
          WorkSourcePicker(groups: groups, displayTitles: displayTitles, selection: groupSelection)
            .padding(.horizontal, 4)
          Spacer(minLength: 0)
          Button(action: refresh) { Image(systemName: "arrow.clockwise") }
            .buttonStyle(.borderless).help(text.copy("刷新待办来源", "Refresh Work Sources")).disabled(loading)
        }.padding(.horizontal, NativePageLayout.horizontalInset).padding(.top, 12).padding(.bottom, 8)
      }
      if let group, group.views.count > 1 { subviews(group) }
      if let source {
        HStack(spacing: 8) {
          // Only the trailing button sets the row height. Status changes must not resize cached pages.
          Color.clear.frame(height: 18)
            .overlay(alignment: .leading) {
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
              }.lineLimit(1)
            }
          Button {
            viewAll(source)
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
          openSource: { viewAll(source) }
        )
        // Empty-state text must not determine the size of the retained browser or the Home stack.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .topLeading) {
          // Keep the table mounted, but only build and observe login controls while needed.
          if source.browser == nil {
            let login = account?.offersLogin(integrationID: source.integrationId, state: source.state) == true
            let canConnect =
              !login && !source.cached && source.state == "disconnected" && source.oauth != nil && today != nil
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
                    login
                      ? text.copy("登录云乐坊账号", "Sign In with YunLeFun")
                      : canConnect
                        ? connectionTitle(source)
                        : source.state == "disconnected"
                          ? text.copy("此来源尚未连接", "Source Not Connected")
                          : text.copy("待办暂不可用", "Tasks Unavailable")
                  )
                  .font(.headline)
                  Text(
                    login
                      ? text.copy(
                        "可使用系统浏览器中已登录的云乐坊账号，授权后自动刷新待办。",
                        "Continue with YunLeFun in your system browser. Tasks refresh after approval.")
                      : canConnect
                        ? connectionInstructions(source)
                        : text.copy("打开来源检查连接，然后重新读取。", "Open the source to check its connection, then reload.")
                  )
                  .font(.callout)
                  .foregroundStyle(.secondary)
                }
              }
              if login, let error = account?.errorMessage {
                NativeErrorView(message: error)
              }
              HStack(spacing: 10) {
                if login, let account {
                  YunleLoginButtons(account: account)
                } else if canConnect, let today {
                  WorkSourceConnectButton(today: today, source: source).id(source.key)
                  Button(text.copy("连接设置", "Connection Settings")) { navigate(source.path) }
                    .buttonStyle(.borderless)
                } else {
                  Button(text.copy("打开来源", "Open Source")) { navigate(source.path) }
                    .buttonStyle(.bordered)
                }
                if let alternative {
                  let altTitle = displayTitles[alternative.key] ?? alternative.title
                  Button(
                    text.copy(
                      "查看 \(altTitle) 的 \(alternative.count) 项待办",
                      "View \(alternative.count) Tasks in \(altTitle)")
                  ) {
                    select(alternative)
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
        Color.clear.frame(height: 18)
          .overlay(alignment: .leading) {
            if let source, source.state == "loaded" {
              HStack(spacing: 8) {
                let count = source.browser?.items.count ?? source.count
                Text(text.copy("已载入 \(count) 条", "\(count) loaded"))
                Text("·")
                Text(
                  source.complete
                    ? text.copy("已完整载入", "Fully Loaded")
                    : text.copy("部分内容，查看全部以继续", "Partial Results — View All for More"))
                if source.cached { Label(text.copy("缓存快照", "Cached Snapshot"), systemImage: "clock") }
              }.lineLimit(1)
            }
          }
        Text(
          text.copy(
            "\(snapshot.loadedSourceCount)/\(snapshot.sourceCount) 个来源 · \(snapshot.total) 项待办",
            "\(snapshot.loadedSourceCount)/\(snapshot.sourceCount) sources · \(snapshot.total) tasks"))
        Button(text.copy("完整工作台…", "Full Workbench…"), action: showWorkbench).buttonStyle(.borderless)
      }.font(.caption).foregroundStyle(.secondary).padding(.horizontal, NativePageLayout.horizontalInset).padding(
        .vertical, 8)
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func connectionTitle(_ source: TodayFocusSnapshot.Source) -> String {
    source.oauth?.reauthorize == true
      ? text.copy("\(source.title)授权已过期", "\(source.title) authorization expired")
      : text.copy("连接 \(source.title) 账号", "Connect your \(source.title) account")
  }

  private func connectionInstructions(_ source: TodayFocusSnapshot.Source) -> String {
    source.oauth?.method == "qr-code"
      ? text.copy("在手机上扫码确认，待办会自动刷新。", "Scan and approve on your phone to refresh tasks automatically.")
      : text.copy("在浏览器中授权后，待办会自动刷新。", "Approve in your browser to refresh tasks automatically.")
  }
}

private struct WorkSourceConnectButton: View {
  let today: TodayFocusModel
  let source: TodayFocusSnapshot.Source
  @State private var waiting = false
  @State private var failed = false
  @State private var scan: ConnectionScan?
  private var text: L10n { .text }

  private var label: String {
    if failed || source.oauth?.reauthorize == true { return text.copy("重新授权", "Reauthorize") }
    if source.oauth?.method == "qr-code" { return text.copy("扫码连接", "Scan to Connect") }
    return text.copy("连接 \(source.title)", "Connect \(source.title)")
  }

  private func stopWaiting() {
    scan = nil
    waiting = false
  }

  var body: some View {
    Button {
      failed = false
      waiting.toggle()
    } label: {
      if waiting {
        Text(text.copy("停止等待授权", "Stop Waiting for Approval"))
      } else {
        Text(label)
      }
    }
    .buttonStyle(.borderedProminent)
    .onDisappear { stopWaiting() }
    .sheet(item: $scan) { challenge in
      VStack(spacing: 16) {
        Text(text.copy("扫码授权\(source.title)", "Authorize \(source.title)")).font(.title3.bold())
        Text(text.copy("请在手机上扫码并确认。授权成功后会自动刷新待办。", "Scan and approve on your phone. Tasks refresh after approval."))
          .multilineTextAlignment(.center)
          .foregroundStyle(.secondary)
        TimelineView(.periodic(from: .now, by: 1)) { context in
          if context.date < challenge.expiresAt {
            Image(nsImage: challenge.image)
              .interpolation(.none)
              .resizable()
              .scaledToFit()
              .frame(width: 240, height: 240)
              .padding(10)
              .background(.white, in: RoundedRectangle(cornerRadius: 12))
              .accessibilityLabel(text.copy("授权二维码", "Authorization QR code"))
            HStack(spacing: 6) {
              Text(text.copy("等待扫码确认", "Waiting for approval"))
              Text(challenge.expiresAt, style: .timer).monospacedDigit().fixedSize()
            }
            .foregroundStyle(.secondary)
          } else {
            Text(text.copy("二维码已过期，请重试。", "QR code expired. Try again."))
          }
        }
        Button(text.copy("停止等待", "Stop Waiting")) { stopWaiting() }.keyboardShortcut(.cancelAction)
      }
      .padding(24)
      .frame(width: 370)
      .interactiveDismissDisabled()
    }
    .task(id: waiting) {
      guard waiting else { return }
      let connected = await today.connectSource(source, showScan: { scan = $0 })
      guard !Task.isCancelled else { return }
      failed = !connected
      waiting = false
    }
    if failed {
      Text(text.copy("未能连接，请重试或检查设置。", "Couldn’t connect. Retry or check settings."))
        .foregroundStyle(.secondary)
    }
  }
}
