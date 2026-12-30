import AppKit
import CraftHubMacCore
import SwiftUI

struct TodayFocusView: View {
  let today: TodayFocusModel
  let connectionGeneration: UUID
  let capture: () -> Void
  let palette: () -> Void
  let recentProjects: [PaletteProject]
  let openProject: (String) -> Void
  let navigate: (String) -> Void
  let showWorkbench: () -> Void
  let workItemActions: WorkItemQuickActionsModel
  @State private var expanded = false
  @State private var showsFocus = true
  // Authentication clears the snapshot while reloading. Keep the selected source mounted here.
  @State private var selectedSourcesByDomain: [String: String] = [:]
  @State private var domainView = "all"
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private var text: L10n { .text }

  var body: some View {
    let displayedSnapshot = today.snapshot?.filtered(by: domainView)
    let sourceByKey = Dictionary(
      (displayedSnapshot?.sources ?? []).map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
    let recommendationByKey = Dictionary(
      (today.analysis?.items ?? []).map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
    let rows: [TodayFocusSnapshot.Item] = {
      guard let snapshot = displayedSnapshot else { return [] }
      if let analysis = today.analysis {
        let itemsByKey = Dictionary(snapshot.items.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        return analysis.items.compactMap { itemsByKey[$0.key] }
      }
      return Array(snapshot.items.prefix(expanded ? 80 : 3))
    }()
    let hasFocusContent = !rows.isEmpty || today.analysis != nil
    let hasMoreFocus = today.analysis == nil && (displayedSnapshot?.items.count ?? 0) > 3

    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        homeActions
          .onAppear { PerformanceTrace.mark(.homeActionsAppeared) }
        focusHeader(hasFocusContent: hasFocusContent)
        if displayedSnapshot != nil, let error = today.error { NativeErrorView(message: error).padding(.bottom, 12) }
        if let snapshot = displayedSnapshot, snapshot.sourceCount > 0 {
          if !hasFocusContent {
            focusEmptyState(snapshot).padding(.vertical, 20)
          } else if showsFocus {
            focusItems(
              rows: rows, sourceByKey: sourceByKey, recommendationByKey: recommendationByKey,
              hasMoreFocus: hasMoreFocus)
          }
        }
      }
      .nativePageContent()
      if let snapshot = displayedSnapshot {
        if snapshot.sourceCount == 0 {
          if domainView != "all", (today.snapshot?.sourceCount ?? 0) > 0 {
            ContentUnavailableView(
              text.copy("当前视图暂无已归类来源", "No Sources in This View"),
              systemImage: "line.3.horizontal.decrease.circle",
              description: Text(
                text.copy(
                  "在完整工作台的归类规则中将来源指定为工作或个人。",
                  "Classify sources as Work or Personal in Domain Rules inside the full workbench."))
            )
            .nativePageContent(.emptyState).frame(maxHeight: .infinity)
          } else {
            GeometryReader { geometry in
              ScrollView {
                focusEmptyState(snapshot)
                  .padding(.top, min(100, max(32, geometry.size.height * 0.16)))
                  .padding(.bottom, 32)
              }
            }
          }
        } else {
          Divider().onAppear { PerformanceTrace.mark(.homeSnapshotAppeared) }
          // Source changes only affect the remaining space below the focus section.
          GeometryReader { _ in
            WorkItemsOverviewView(
              snapshot: snapshot, loading: today.loading, navigate: navigate,
              refresh: { Task { await today.refreshWorkItems() } }, showWorkbench: showWorkbench,
              workItemActions: workItemActions, selectedSourcesByDomain: $selectedSourcesByDomain,
              domainView: domainView, today: today)
          }
        }
      } else {
        if let error = today.error, !today.loading {
          ContentUnavailableView {
            Label(text.copy("暂无法读取待办", "Work Items Unavailable"), systemImage: "exclamationmark.triangle")
          } description: {
            Text(error)
          } actions: {
            Button(text.copy("重新读取", "Reload")) { Task { await today.refreshWorkItems() } }
            Button(text.copy("完整工作台…", "Full Workbench…"), action: showWorkbench)
          }
        } else {
          TodayFocusSkeleton()
            .onAppear { PerformanceTrace.mark(.homeSkeletonAppeared) }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(text.copy("正在同步待办", "Syncing work items"))
        }
      }
    }
    .background(.background)
    .task(id: connectionGeneration) { await workItemActions.sessions.monitor() }
    .task(id: NativePreferences.shared.language) { await today.load() }
  }

  private var homeActions: some View {
    HStack(spacing: 12) {
      Button(text.copy("快速记录", "Quick Capture"), systemImage: "plus", action: capture)
        .buttonStyle(.bordered)
      Button(text.commandPalette, systemImage: "command", action: palette)
        .buttonStyle(.borderless)
      Spacer(minLength: 0)
      if !recentProjects.isEmpty {
        Menu {
          ForEach(recentProjects) { project in
            Button(project.name) { openProject(project.id) }
          }
        } label: {
          Label(text.copy("最近项目", "Recent Projects"), systemImage: "clock.arrow.circlepath")
        }.fixedSize()
      }
    }
    .controlSize(.small)
    .frame(height: 26)
    .padding(.top, 12)
  }

  @ViewBuilder private func focusItems(
    rows: [TodayFocusSnapshot.Item],
    sourceByKey: [String: TodayFocusSnapshot.Source],
    recommendationByKey: [String: TodayFocusAnalysis.Recommendation],
    hasMoreFocus: Bool
  ) -> some View {
    VStack(spacing: 0) {
      let listContent = VStack(alignment: .leading, spacing: 0) {
        if let analysis = today.analysis {
          Text(analysis.summary).textSelection(.enabled)
            .frame(maxWidth: NativePageLayout.ContentWidth.reading.maximum, alignment: .leading)
            .padding(.bottom, 8)
        }
        ForEach(Array(rows.enumerated()), id: \.element.key) { index, item in
          focusRow(
            item, index: index, source: item.sourceKey.flatMap { sourceByKey[$0] },
            recommendation: recommendationByKey[item.key])
          if index < rows.count - 1 { Divider().padding(.leading, 28) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if expanded {
        ScrollView { listContent }
          .frame(maxHeight: 320)
      } else {
        listContent
      }

      if hasMoreFocus || expanded {
        HStack {
          Spacer()
          Button(expanded ? text.copy("收起重点", "Show Less") : text.copy("显示更多重点", "Show More")) {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { expanded.toggle() }
          }
          .buttonStyle(.borderless)
        }.font(.caption).padding(.top, 4).padding(.bottom, 8)
      } else {
        Color.clear.frame(height: 8)
      }
    }
  }

  private func focusEmptyState(_ snapshot: TodayFocusSnapshot) -> some View {
    let needsSources = snapshot.sourceCount == 0
    let finished =
      snapshot.total == 0 && snapshot.completeSourceCount == snapshot.sourceCount && !today.loading
      && !snapshot.sources.contains(where: \.cached) && today.error == nil
    let title =
      needsSources
      ? text.copy("连接你的工作来源", "Connect Your Work Sources")
      : finished
        ? text.copy("今天的事项都处理完了", "You're All Caught Up")
        : text.copy("暂无可展示的重点", "No Focus Items Yet")
    let description =
      needsSources
      ? text.copy(
        "连接工作来源，集中查看待办；也可以先记录一件事。",
        "Bring your tasks together by connecting a work source, or capture a task to get started.")
      : finished
        ? text.copy(
          "暂时没有未完成事项，随时记录下一个想法。", "There are no unfinished tasks. Capture your next idea whenever you're ready.")
        : text.copy("可在下方查看待办与来源状态，或先记录一件事。", "Check your tasks and source status below, or capture a task.")
    return Group {
      if needsSources {
        VStack(spacing: 20) {
          Image(systemName: "tray")
            .font(.system(size: 40, weight: .light)).foregroundStyle(.secondary).accessibilityHidden(true)
          VStack(spacing: 8) {
            Text(title).font(.title2.weight(.semibold)).foregroundStyle(.primary)
            Text(description).font(.body).foregroundStyle(.secondary)
          }.multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
          Button(text.copy("添加工作来源", "Add Work Sources")) { navigate("/marketplace") }
            .buttonStyle(.borderedProminent).controlSize(.large)
        }
        .nativePageContent(.emptyState)
      } else {
        HStack(spacing: 16) {
          Image(systemName: finished ? "checkmark.circle" : "tray")
            .font(.system(size: 24, weight: .light)).foregroundStyle(.secondary).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline).foregroundStyle(.primary)
            Text(description).font(.callout).foregroundStyle(.secondary)
          }.fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 12)
        }
      }
    }
  }

  private func focusHeader(hasFocusContent: Bool) -> some View {
    HStack(spacing: 10) {
      if !hasFocusContent {
        Text(text.copy("今日重点", "Today’s Focus")).font(.title3.weight(.semibold))
      } else {
        Button {
          withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { showsFocus.toggle() }
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "chevron.right").rotationEffect(.degrees(showsFocus ? 90 : 0))
              .font(.caption).foregroundStyle(.secondary)
            Text(text.copy("今日重点", "Today’s Focus")).font(.title3.weight(.semibold))
          }.contentShape(Rectangle())
        }.buttonStyle(.plain)
          .accessibilityLabel(text.copy("今日重点", "Today’s Focus"))
          .accessibilityValue(showsFocus ? text.copy("已展开", "Expanded") : text.copy("已收起", "Collapsed"))
      }
      Text(Date(), format: .dateTime.month().day()).font(.caption).foregroundStyle(.secondary)
      NeutralSegmentedPicker(
        title: text.copy("工作域", "Domain"),
        options: [
          .init(value: "all", title: text.copy("全部", "All")),
          .init(value: "work", title: text.copy("工作", "Work")),
          .init(value: "personal", title: text.copy("个人", "Personal")),
        ],
        selection: $domainView,
        controlSize: .small
      )
      .frame(width: 156, height: 22)
      Spacer(minLength: 8)
      if hasFocusContent {
        Button(
          today.analyzing ? text.copy("分析中…", "Analyzing…") : text.copy("AI 分析", "AI Analysis"), systemImage: "sparkles"
        ) { Task { await today.analyze() } }
        .buttonStyle(.borderless)
        .controlSize(.small)
        .disabled(today.analyzing || !today.assistantAvailable || today.snapshot?.candidates.isEmpty != false)
      }
      Menu {
        Button(text.copy("任务进度", "Activity"), systemImage: "bolt.horizontal.circle") {
          navigate("/activity")
        }
        Divider()
        Text(text.copy("按截止时间与优先级排序", "Sorted by deadlines & priority"))
      } label: {
        Image(systemName: "ellipsis.circle")
          .foregroundStyle(.secondary)
      }
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      .help(text.copy("更多选项", "More Options"))
      .accessibilityLabel(text.copy("更多选项", "More Options"))
    }.padding(.top, 16).padding(.bottom, 10)
  }

  private func focusRow(
    _ item: TodayFocusSnapshot.Item,
    index: Int,
    source: TodayFocusSnapshot.Source?,
    recommendation: TodayFocusAnalysis.Recommendation?
  ) -> some View {
    let titleInfo = WorkItemText.titlePresentation(item.title)
    let itemURL = WorkItemText.externalURL(item.url ?? item.actionTarget?.item.url)
    let primaryExternalURL = titleInfo.embeddedURL ?? itemURL
    let hasDistinctItemURL = itemURL != nil && titleInfo.embeddedURL != nil && itemURL != titleInfo.embeddedURL

    return HStack(alignment: WorkItemRowLayout.titleAlignment, spacing: 10) {
      if let target = item.actionTarget, target.showsCompletion {
        WorkItemCompletionButton(target: target, actions: workItemActions)
      } else {
        Text(index + 1, format: .number).font(.caption.monospacedDigit()).foregroundStyle(.tertiary)
          .frame(width: 18)
      }
      DisclosureGroup {
        VStack(alignment: .leading, spacing: 8) {
          if let recommendation {
            Text(recommendation.reason)
            Text(text.copy("下一步：", "Next: ") + recommendation.nextStep)
          } else {
            Text(item.reasons.joined(separator: " · "))
          }
          HStack(spacing: 12) {
            if let embedded = titleInfo.embeddedURL {
              Link(
                hasDistinctItemURL ? text.copy("打开标题链接", "Open Title Link") : text.copy("打开链接", "Open Link"),
                destination: embedded)
            }
            if let itemURL, hasDistinctItemURL || titleInfo.embeddedURL == nil {
              Link(text.copy("打开原文", "Open Original"), destination: itemURL)
            }
            Button(text.copy("前往来源", "Open Source")) { navigate(item.path) }.buttonStyle(.borderless)
            if let source = item.actionTarget?.item.sourceRef {
              WorkSessionView(model: workItemActions.sessions, source: source)
            }
            if let target = item.actionTarget, !target.isCloudTodo {
              WorkItemQuickActions(target: target, model: workItemActions)
            }
          }
        }.font(.callout).padding(.vertical, 8).textSelection(.enabled)
      } label: {
        HStack(alignment: WorkItemRowLayout.titleAlignment, spacing: 8) {
          VStack(alignment: .leading, spacing: 3) {
            Button {
              if titleInfo.embeddedURL != nil && item.actionTarget == nil, let url = titleInfo.embeddedURL {
                NSWorkspace.shared.open(url)
              } else if let target = item.actionTarget {
                CloudTodoApp.openDetails(target, actions: workItemActions)
              } else if let url = primaryExternalURL {
                NSWorkspace.shared.open(url)
              } else {
                navigate(item.path)
              }
            } label: {
              Text(titleInfo.displayTitle).font(.body).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: NativePageLayout.ContentWidth.reading.maximum, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .alignmentGuide(WorkItemRowLayout.titleAlignment) { WorkItemRowLayout.firstLineCenter(in: $0) }
            }
            .buttonStyle(.plain)
            .help(
              item.actionTarget != nil
                ? text.copy("查看详情", "View Details")
                : primaryExternalURL.map {
                  text.copy("在浏览器中打开 \($0.host ?? $0.absoluteString)", "Open \($0.host ?? $0.absoluteString)")
                } ?? text.copy("前往来源", "Open Source"))
            HStack(spacing: 8) {
              if let target = item.actionTarget, let ref = target.item.sourceRef, CloudTodoApp.link(for: ref) != nil,
                let icon = CloudTodoApp.icon
              {
                Button {
                  CloudTodoApp.openDetails(target, actions: workItemActions)
                } label: {
                  Image(nsImage: icon).renderingMode(.original).resizable().frame(width: 16, height: 16)
                }.buttonStyle(.plain).help(text.copy("在云待办中打开", "Open in YunTodo"))
                  .accessibilityLabel(text.copy("在云待办中打开", "Open in YunTodo"))
              } else {
                PluginIconView(
                  icon: source?.icon ?? "builtin:list",
                  fallbackSymbol: "checklist", size: 14)
              }
              Text(item.project ?? item.sourceTitle).help(item.sourceTitle)
              if let status = item.status, item.actionTarget?.isCloudTodo != true {
                Text("·").accessibilityHidden(true)
                WorkItemStatusLabel(title: status, category: item.statusCategory)
              }
            }.font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }.frame(maxWidth: .infinity, alignment: .leading)

          if let url = primaryExternalURL {
            Link(destination: url) {
              Image(systemName: "arrow.up.right")
                .font(.callout)
                .foregroundStyle(.secondary)
                .frame(width: 24, height: 24)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(text.copy("在浏览器中打开 \(url.host ?? url.absoluteString)", "Open \(url.host ?? url.absoluteString)"))
            .accessibilityLabel(text.copy("打开链接：\(titleInfo.displayTitle)", "Open link: \(titleInfo.displayTitle)"))
          }
        }
      }
      .disclosureGroupStyle(WorkItemDisclosureStyle(title: titleInfo.displayTitle))
    }
    .padding(.vertical, 8)
    .contextMenu {
      if let target = item.actionTarget {
        if target.isCloudTodo {
          CloudTodoActions(target: target, actions: workItemActions)
        } else {
          Button(text.copy("查看详情", "View Details")) {
            Task { await workItemActions.open(target) }
          }
        }
      }
      if let url = primaryExternalURL {
        Link(text.copy("打开链接", "Open Link"), destination: url)
      }
      Button(text.copy("复制标题", "Copy Title")) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(titleInfo.displayTitle, forType: .string)
      }
      if let url = primaryExternalURL {
        Button(text.copy("复制链接", "Copy Link")) {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(url.absoluteString, forType: .string)
        }
      }
      Divider()
      Button(text.copy("前往来源", "Open Source")) { navigate(item.path) }
    }
  }
}
