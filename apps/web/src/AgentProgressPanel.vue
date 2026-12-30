<script setup lang="ts">
import type { AgentHarnessId, AgentLaunchTarget, AgentProgressSession, AgentProgressSnapshot, AgentProgressState, WorkbenchDomainView } from 'craft-hub'
import { computed, onUnmounted, ref, watch } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { Input } from './components/ui/input'
import { Icon } from './icons'
import { useI18n } from './i18n'
import { matchesWorkbenchDomainView } from './personal-workbench'

const props = withDefaults(defineProps<{
  compact?: boolean
  domainView?: WorkbenchDomainView
  refreshKey?: number
  selectedProjectId?: string
}>(), {
  compact: false,
  domainView: 'all',
  refreshKey: 0,
})

const emit = defineEmits<{
  openActivity: []
  openProject: [projectId: string]
  openIntegration: [integrationId: string, viewId: string]
}>()

const { locale } = useI18n()
const copy = (zh: string, en: string): string => locale.value === 'zh-CN' ? zh : en

const snapshot = ref<AgentProgressSnapshot>()
const loading = ref(false)
const loadError = ref('')
const actionNotice = ref('')
const actionError = ref('')
const launchingKey = ref('')
const selectedHarness = ref<'all' | AgentHarnessId>('all')
const activeOnly = ref(false)
const query = ref('')
let requestId = 0

const targetLabelMap: Record<AgentLaunchTarget, string> = {
  paseo: 'Paseo',
  orca: 'Orca',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  vscode: 'VS Code',
  ghostty: 'Ghostty',
  raycast: 'Raycast',
  t3code: 'T3 Code',
}

function stateLabel(state: AgentProgressState): string {
  switch (state) {
    case 'running': return copy('运行中', 'Running')
    case 'waiting': return copy('待确认', 'Waiting')
    case 'idle': return copy('空闲', 'Idle')
    case 'completed': return copy('已完成', 'Done')
    case 'error': return copy('异常', 'Error')
    case 'closed': return copy('已关闭', 'Closed')
  }
}

function harnessBadgeText(harness: AgentProgressSnapshot['harnesses'][number]): string {
  if (harness.waitingCount > 0)
    return copy(`${harness.waitingCount} 待确认`, `${harness.waitingCount} waiting`)
  if (harness.runningCount > 0)
    return copy(`${harness.runningCount} 运行中`, `${harness.runningCount} running`)
  if (harness.state === 'available')
    return copy('就绪', 'Ready')
  if (harness.state === 'offline')
    return copy('未启动', 'Offline')
  if (harness.state === 'missing')
    return copy('未安装', 'Missing')
  return copy('异常', 'Error')
}

function domainLabel(domain: 'work' | 'personal' | 'unclassified'): string {
  if (domain === 'work')
    return copy('工作', 'Work')
  if (domain === 'personal')
    return copy('个人', 'Personal')
  return copy('未归类', 'Unclassified')
}

function formatUpdatedAt(value?: string): string {
  if (!value)
    return ''
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp))
    return ''
  const deltaMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (deltaMinutes < 1)
    return copy('刚刚', 'just now')
  if (deltaMinutes < 60)
    return copy(`${deltaMinutes} 分钟前`, `${deltaMinutes}m ago`)
  const deltaHours = Math.round(deltaMinutes / 60)
  if (deltaHours < 24)
    return copy(`${deltaHours} 小时前`, `${deltaHours}h ago`)
  const deltaDays = Math.round(deltaHours / 24)
  return copy(`${deltaDays} 天前`, `${deltaDays}d ago`)
}

const extraApps = computed(() => snapshot.value?.installedExtraApps ?? [])
const harnesses = computed(() => (snapshot.value?.harnesses ?? []).filter(harness => harness.canLaunchApp))

watch(harnesses, (available) => {
  if (selectedHarness.value !== 'all' && !available.some(harness => harness.id === selectedHarness.value))
    selectedHarness.value = 'all'
})

const domainFilteredSessions = computed(() => (snapshot.value?.sessions ?? []).filter(
  session => matchesWorkbenchDomainView(session.domain, props.domainView),
))

const visibleSessions = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase()
  const filtered = domainFilteredSessions.value.filter((session) => {
    if (selectedHarness.value !== 'all' && session.harness !== selectedHarness.value)
      return false
    if (activeOnly.value && !['running', 'waiting', 'error'].includes(session.state))
      return false
    if (keyword) {
      const hay = [session.title, session.provider, session.projectName, session.branch, session.workItem?.title].filter(Boolean).join(' ').toLocaleLowerCase()
      if (!hay.includes(keyword))
        return false
    }
    return true
  })
  if (!props.compact)
    return filtered
  const active = filtered.filter(session => ['running', 'waiting', 'error'].includes(session.state))
  return (active.length ? active : filtered).slice(0, 6)
})

const visibleReceipts = computed(() => (snapshot.value?.receipts ?? []).filter(
  receipt => matchesWorkbenchDomainView(receipt.domain, props.domainView),
))

const runningTotal = computed(() => domainFilteredSessions.value.filter(session => session.state === 'running').length)
const waitingTotal = computed(() => domainFilteredSessions.value.filter(session => session.state === 'waiting').length)

async function load(): Promise<void> {
  const current = ++requestId
  loading.value = true
  loadError.value = ''
  try {
    const result = await api.agentProgress()
    if (current === requestId)
      snapshot.value = result
  }
  catch {
    if (current === requestId)
      loadError.value = copy('暂无法读取 ADE 任务进度。', 'Could not inspect local ADE progress.')
  }
  finally {
    if (current === requestId)
      loading.value = false
  }
}

async function openTarget(target: AgentLaunchTarget, options: { sessionId?: string, projectId?: string } = {}): Promise<void> {
  const key = `${target}:${options.sessionId ?? ''}:${options.projectId ?? ''}`
  if (launchingKey.value)
    return
  launchingKey.value = key
  actionNotice.value = ''
  actionError.value = ''
  try {
    const result = await api.openAgentTarget({
      target,
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
    })
    const label = targetLabelMap[target]
    actionNotice.value = result.mode === 'session'
      ? copy(`已请求在 ${label} 中打开会话。`, `Requested session in ${label}.`)
      : result.mode === 'project'
        ? copy(`已请求在 ${label} 中打开所选项目。`, `Requested project in ${label}.`)
        : copy(`已请求打开 ${label}。`, `Requested ${label}.`)
  }
  catch (caught) {
    actionError.value = caught instanceof Error ? caught.message : copy(`无法打开 ${targetLabelMap[target]}。`, `Could not open ${targetLabelMap[target]}.`)
  }
  finally {
    launchingKey.value = ''
  }
}

function openSession(session: AgentProgressSession): void {
  void openTarget(session.harness, session.canOpenSession ? { sessionId: session.id } : {})
}

function openWorkItem(session: AgentProgressSession): void {
  const item = session.workItem
  if (!item)
    return
  if (item.integrationId && item.viewId) {
    emit('openIntegration', item.integrationId, item.viewId)
    return
  }
  if (item.url)
    window.open(item.url, '_blank', 'noopener,noreferrer')
}

watch(() => props.refreshKey, () => {
  void load()
}, { immediate: true })

onUnmounted(() => { requestId++ })
defineExpose({ refresh: load })
</script>

<template>
  <section class="agent-progress-panel" :class="{ 'is-compact': compact }" :aria-label="copy('ADE 与 Harness 任务进度', 'ADE & harness progress')" data-testid="agent-progress-panel">
    <header class="progress-heading">
      <div class="progress-title-group">
        <Icon name="terminal" />
        <h2>{{ copy('ADE 与 Harness 进度', 'ADE & harness progress') }}</h2>
        <span v-if="runningTotal" class="progress-pill is-running">{{ copy(`${runningTotal} 运行中`, `${runningTotal} running`) }}</span>
        <span v-if="waitingTotal" class="progress-pill is-waiting">{{ copy(`${waitingTotal} 待确认`, `${waitingTotal} waiting`) }}</span>
      </div>
      <div class="progress-heading-actions">
        <UiButton v-if="compact" variant="ghost" size="compact" data-testid="open-activity-view" @click="emit('openActivity')">
          {{ copy('全部进度', 'View all') }}<Icon name="arrowRight" />
        </UiButton>
        <UiButton variant="ghost" size="icon" :aria-label="copy('刷新任务进度', 'Refresh progress')" @click="load">
          <Icon :name="loading ? 'loading' : 'refresh'" />
        </UiButton>
      </div>
    </header>

    <div v-if="harnesses.length" class="harness-strip" role="group" :aria-label="copy('快速拉起应用', 'Quick-launch applications')">
      <button
        v-for="harness in harnesses"
        :key="harness.id"
        type="button"
        class="harness-chip"
        :data-state="harness.state"
        :data-testid="`launch-harness-${harness.id}`"
        :title="harness.reason || copy(`打开 ${harness.name}`, `Open ${harness.name}`)"
        :disabled="launchingKey !== ''"
        @click="openTarget(harness.id)"
      >
        <span class="harness-dot" aria-hidden="true" />
        <Icon :name="harness.id" /><strong>{{ harness.name }}</strong>
        <small>{{ harnessBadgeText(harness) }}</small>
      </button>
    </div>

    <div v-if="!compact && extraApps.length" class="extra-launch-strip" role="group" :aria-label="copy('其他工具与编辑器', 'Other editors and apps')">
      <span class="extra-launch-label">{{ copy('拉起其他应用', 'Launch app') }}</span>
      <button
        v-for="app in extraApps"
        :key="app"
        type="button"
        class="app-launch-button"
        :data-testid="`launch-app-${app}`"
        :disabled="launchingKey !== ''"
        @click="openTarget(app, selectedProjectId && ['cursor', 'vscode', 'ghostty'].includes(app) ? { projectId: selectedProjectId } : {})"
      >
        <Icon :name="app" />{{ targetLabelMap[app] }}
      </button>
    </div>

    <div v-if="!compact" class="progress-filters">
      <div v-if="harnesses.length" class="harness-filter-tabs" role="tablist" :aria-label="copy('按工具筛选', 'Filter by harness')">
        <button type="button" role="tab" :aria-selected="selectedHarness === 'all'" :class="{ active: selectedHarness === 'all' }" @click="selectedHarness = 'all'">{{ copy('全部', 'All') }}</button>
        <button v-for="harness in harnesses" :key="harness.id" type="button" role="tab" :aria-selected="selectedHarness === harness.id" :class="{ active: selectedHarness === harness.id }" @click="selectedHarness = harness.id">
          <Icon :name="harness.id" />{{ harness.name }}
        </button>
      </div>
      <label class="progress-active-toggle">
        <input v-model="activeOnly" type="checkbox">
        <span>{{ copy('仅看进行中 / 待确认', 'Active & waiting only') }}</span>
      </label>
      <label class="progress-search">
        <Icon name="search" />
        <Input v-model="query" type="search" :placeholder="copy('筛选会话、项目或分支…', 'Filter sessions, projects, branches…')" :aria-label="copy('筛选会话', 'Filter sessions')" />
      </label>
    </div>

    <p v-if="loadError" class="progress-muted" :role="compact ? 'status' : 'alert'">{{ loadError }}</p>
    <p v-if="actionNotice" class="progress-notice" role="status">{{ actionNotice }}</p>
    <p v-if="actionError" class="progress-error" role="alert">{{ actionError }}</p>

    <div v-if="visibleSessions.length" class="session-list" role="list">
      <article v-for="session in visibleSessions" :key="`${session.harness}:${session.id}`" class="session-row" :data-testid="`session-row-${session.harness}`" role="listitem">
        <div class="session-main">
          <div class="session-title-line">
            <span class="session-state-badge" :data-state="session.state">{{ stateLabel(session.state) }}</span>
            <strong :title="session.title">{{ session.title }}</strong>
          </div>
          <div class="session-meta">
            <span class="session-harness-chip"><Icon :name="session.harness" />{{ targetLabelMap[session.harness] }}</span>
            <span v-if="session.provider" class="session-meta-item">{{ session.provider }}</span>
            <button v-if="session.projectId && session.projectName" type="button" class="session-project-link" @click="emit('openProject', session.projectId)">
              <Icon name="folder" />{{ session.projectName }}
            </button>
            <span v-if="session.branch" class="session-meta-item">{{ session.branch }}</span>
            <span class="session-domain-chip" :data-domain="session.domain">{{ domainLabel(session.domain) }}</span>
            <button v-if="session.workItem" type="button" class="session-work-link" @click="openWorkItem(session)">
              <Icon name="link" />{{ session.workItem.title }}
            </button>
            <time v-if="session.updatedAt" :datetime="session.updatedAt" class="session-time">{{ formatUpdatedAt(session.updatedAt) }}</time>
          </div>
        </div>
        <UiButton v-if="session.canOpenSession || harnesses.some(harness => harness.id === session.harness)" variant="secondary" size="compact" :data-testid="`open-session-${session.harness}`" :disabled="launchingKey !== ''" @click="openSession(session)">
          {{ session.canOpenSession ? copy('打开会话', 'Open session') : copy('打开应用', 'Open app') }}
        </UiButton>
      </article>
    </div>
    <p v-else-if="!loading && !loadError" class="progress-muted">
      {{ domainView === 'all'
        ? copy('当前没有可展示的会话。', 'No local sessions found.')
        : copy('当前视图下暂无已归类会话。切换到「全部」或在首页归类项目。', 'No sessions in this domain view yet. Switch to All or classify projects on Home.') }}
    </p>

    <section v-if="!compact && visibleReceipts.length" class="receipts-section" :aria-label="copy('最近交接记录', 'Recent handoff receipts')">
      <h3>{{ copy('最近交接与派发记录', 'Recent handoff receipts') }}</h3>
      <ul class="receipts-list">
        <li v-for="receipt in visibleReceipts.slice(0, 12)" :key="receipt.id" class="receipt-row">
          <div class="receipt-copy">
            <strong>{{ receipt.workItem?.title || receipt.projectName || targetLabelMap[receipt.target] }}</strong>
            <small>
              <span>{{ targetLabelMap[receipt.target] }}</span>
              <span v-if="receipt.branchName">{{ receipt.branchName }}</span>
              <span v-if="receipt.profileName">{{ receipt.profileName }}</span>
              <span>{{ receipt.contextTransferred ? copy('已传上下文', 'Context sent') : copy('仅拉起应用', 'App opened') }}</span>
              <span v-if="receipt.createdAt">{{ formatUpdatedAt(receipt.createdAt) }}</span>
            </small>
          </div>
          <UiButton v-if="receipt.sessionId || receipt.projectId" variant="ghost" size="compact" @click="openTarget(receipt.target, receipt.sessionId ? { sessionId: receipt.sessionId } : { projectId: receipt.projectId })">
            {{ copy('前往', 'Open') }}
          </UiButton>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.agent-progress-panel { display: grid; gap: 12px; min-width: 0; border: 1px solid var(--border); border-radius: var(--panel-radius); padding: 14px 16px; background: var(--surface); box-shadow: var(--surface-shadow); margin-top: 16px; }
.agent-progress-panel:not(.is-compact) { margin-top: 0; }
.progress-heading, .progress-title-group, .progress-heading-actions { display: flex; align-items: center; gap: 8px; min-width: 0; }
.progress-heading { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
.progress-title-group > .app-icon { width: 16px; height: 16px; color: var(--muted); flex: none; }
.progress-title-group h2 { margin: 0; font-size: 14px; font-weight: 600; white-space: nowrap; }
.progress-pill { padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.progress-pill.is-running { background: var(--accent-soft); color: var(--accent); }
.progress-pill.is-waiting { background: color-mix(in srgb, var(--warning) 16%, transparent); color: var(--warning); }
.harness-strip { display: flex; flex-wrap: wrap; gap: 8px; }
.harness-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-subtle); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; transition: border-color .12s ease, background-color .12s ease; }
.harness-chip:hover:not(:disabled) { border-color: var(--border-strong); background: var(--surface-hover); }
.harness-chip:disabled { opacity: .6; cursor: default; }
.harness-chip strong { font-weight: 600; }
.harness-chip small { color: var(--muted); font-size: 11px; }
.harness-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex: none; }
.harness-chip[data-state='available'] .harness-dot { background: var(--success); }
.harness-chip[data-state='offline'] .harness-dot { background: var(--warning); }
.harness-chip[data-state='error'] .harness-dot { background: var(--danger); }
.extra-launch-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.extra-launch-label { color: var(--muted); font-size: 12px; margin-right: 2px; }
.app-launch-button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border: 1px solid var(--border); border-radius: var(--control-radius); background: var(--surface); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.app-launch-button:hover:not(:disabled) { border-color: var(--border-strong); background: var(--surface-hover); color: var(--accent); }
.progress-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.harness-filter-tabs { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 2px; border: 1px solid var(--border); border-radius: var(--control-radius); background: var(--surface-subtle); }
.harness-filter-tabs button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border: 0; border-radius: calc(var(--control-radius) - 2px); background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
.harness-filter-tabs button.active { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: var(--control-shadow); }
.progress-active-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-secondary); cursor: pointer; }
.progress-search { display: flex; align-items: center; gap: 6px; flex: 1 1 200px; min-width: 160px; }
.progress-search > .app-icon { width: 14px; height: 14px; color: var(--muted); flex: none; }
.session-list { display: grid; }
.session-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border); min-width: 0; }
.session-row:first-child { border-top: 0; padding-top: 4px; }
.session-main { display: grid; gap: 4px; min-width: 0; flex: 1; }
.session-title-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.session-title-line strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-state-badge { flex: none; padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 600; background: var(--surface-muted); color: var(--text-secondary); }
.session-state-badge[data-state='running'] { background: var(--accent-soft); color: var(--accent); }
.session-state-badge[data-state='waiting'] { background: color-mix(in srgb, var(--warning) 16%, transparent); color: var(--warning); }
.session-state-badge[data-state='error'] { background: var(--danger-soft); color: var(--danger); }
.session-state-badge[data-state='completed'] { background: color-mix(in srgb, var(--success) 16%, transparent); color: var(--success); }
.session-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 12px; color: var(--muted); min-width: 0; }
.harness-chip .app-icon, .app-launch-button .app-icon, .harness-filter-tabs .app-icon, .session-harness-chip .app-icon { width: 15px; height: 15px; }
.session-harness-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 4px; background: var(--surface-muted); color: var(--text-secondary); font-size: 11px; }
.session-domain-chip { padding: 1px 6px; border-radius: 4px; font-size: 11px; background: var(--surface-subtle); color: var(--text-secondary); }
.session-domain-chip[data-domain='work'] { color: var(--accent); background: var(--accent-soft); }
.session-domain-chip[data-domain='personal'] { color: var(--success); background: color-mix(in srgb, var(--success) 14%, transparent); }
.session-project-link, .session-work-link { display: inline-flex; align-items: center; gap: 4px; border: 0; padding: 0; background: none; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
.session-project-link .app-icon, .session-work-link .app-icon { width: 12px; height: 12px; }
.session-project-link:hover, .session-work-link:hover { text-decoration: underline; }
.session-time { font-variant-numeric: tabular-nums; }
.progress-muted, .progress-notice, .progress-error { margin: 0; font-size: 12px; line-height: 1.5; }
.progress-muted, .progress-notice { color: var(--muted); }
.progress-error { color: var(--danger); }
.receipts-section { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border); }
.receipts-section h3 { margin: 0; font-size: 13px; font-weight: 600; }
.receipts-list { list-style: none; margin: 0; padding: 0; display: grid; }
.receipt-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid var(--border); }
.receipt-row:first-child { border-top: 0; }
.receipt-copy { min-width: 0; display: grid; gap: 2px; }
.receipt-copy strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.receipt-copy small { display: flex; flex-wrap: wrap; gap: 4px 10px; color: var(--muted); font-size: 12px; }
@media (max-width: 600px) {
  .session-row { flex-wrap: wrap; }
}
</style>
