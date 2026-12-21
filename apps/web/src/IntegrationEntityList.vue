<script setup lang="ts">
import type { AgentProgressSession, HandoffReceipt, IntegrationEntity, IntegrationEntityPage } from 'craft-hub'
import type { HomeWorkSource } from './personal-workbench'
import { isActiveWorkItem, isPersonalWorkItem, workItemIdentityKey, workItemSourceKey, workItemSourceRefSchema } from 'craft-hub/work-items'
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { Input } from './components/ui/input'
import { FormSelect } from './components/ui/select'
import { useHomeWorkDataStore } from './home-work-data'
import { useI18n } from './i18n'
import { Icon } from './icons'
import IntegrationConfigurationToggle from './IntegrationConfigurationToggle.vue'
import IntegrationEntityMetadata from './IntegrationEntityMetadata.vue'
import IntegrationEntityStatus from './IntegrationEntityStatus.vue'
import IntegrationStatusTransitionControl from './IntegrationStatusTransitionControl.vue'
import IntegrationWorkItemDetail from './IntegrationWorkItemDetail.vue'
import { useWorkbenchStore } from './store'
import { useWorkItemTagFilter } from './work-item-tag-filter'
import VisualIcon from './VisualIcon.vue'
import WorkHandoffDialog from './WorkHandoffDialog.vue'

interface IntegrationStatusActions {
  integrationId: string
  projectId?: string
  transitionsActionId: string
  updateActionId: string
}

/** A one-step status provider: clicking the circle completes an item, Undo reopens it. */
interface IntegrationCompletionActions {
  integrationId: string
  projectId?: string
}

const props = defineProps<{ readOnly?: boolean, filterState?: { query: string, status: string, assignee: string }, items: IntegrationEntity[], collections?: IntegrationEntityPage['collections'], defaultViewMode?: 'list' | 'board', statusFilter?: 'active' | 'all', assigneeFilter?: 'current-user' | 'all', currentUser?: IntegrationEntityPage['currentUser'], selectable?: boolean, workItemActions?: { integrationId: string, projectId?: string, detailActionId?: string }, configurationActionId?: string, loading?: boolean, statusActions?: IntegrationStatusActions, completionActions?: IntegrationCompletionActions, sourceContext?: { integrationId: string, actionId: string, projectId?: string } }>()
const emit = defineEmits<{ filtersChanged: [filters: { query: string, status: string, assignee: string }], selected: [entity: IntegrationEntity], updated: [entity: IntegrationEntity], configurationUpdated: [page: IntegrationEntityPage] }>()
const store = useWorkbenchStore()
const { t, locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en
const handoffOpen = ref(false)
const handoffWork = ref<{ source: HomeWorkSource, item: IntegrationEntity }>()
const agentSessionsBySourceKey = ref(new Map<string, AgentProgressSession>())
const handoffReceiptsBySourceKey = ref(new Map<string, HandoffReceipt>())

async function loadAgentStatuses(): Promise<void> {
  if (props.configurationActionId || props.readOnly || !handoffSource.value)
    return
  try {
    const progress = await api.agentProgress()
    const sessions = new Map<string, AgentProgressSession>()
    for (const session of progress.sessions) {
      const key = session.workItem?.sourceKey
      if (key && !sessions.has(key))
        sessions.set(key, session)
    }
    const receipts = new Map<string, HandoffReceipt>()
    for (const receipt of progress.receipts) {
      const key = receipt.workItem?.sourceKey
      if (key && !receipts.has(key))
        receipts.set(key, receipt)
    }
    agentSessionsBySourceKey.value = sessions
    handoffReceiptsBySourceKey.value = receipts
  }
  catch { /* Status badges are optional enrichment. */ }
}

function itemAgentBadge(item: IntegrationEntity): { label: string, state: string, target: AgentProgressSession['harness'] | HandoffReceipt['target'], sessionId?: string } | undefined {
  if (!workItemSourceRefSchema.safeParse(item.sourceRef).success || !item.sourceRef)
    return undefined
  const key = workItemSourceKey(item.sourceRef)
  const session = agentSessionsBySourceKey.value.get(key)
  if (session) {
    const stateText = session.state === 'running'
      ? copy('运行中', 'Running')
      : session.state === 'waiting'
        ? copy('待确认', 'Waiting')
        : session.state === 'error'
          ? copy('异常', 'Error')
          : copy('空闲', 'Idle')
    const harnessName = { paseo: 'Paseo', orca: 'Orca', codex: 'Codex', antigravity: 'Antigravity' }[session.harness]
    return {
      label: `${harnessName} · ${stateText}`,
      state: session.state,
      target: session.harness,
      ...(session.canOpenSession ? { sessionId: session.id } : {}),
    }
  }
  const receipt = handoffReceiptsBySourceKey.value.get(key)
  if (receipt && receipt.mode === 'dispatch') {
    return {
      label: receipt.branchName ? `${copy('已派发', 'Dispatched')} · ${receipt.branchName}` : copy('已派发', 'Dispatched'),
      state: 'dispatched',
      target: receipt.target,
      ...(receipt.sessionId ? { sessionId: receipt.sessionId } : {}),
    }
  }
  return undefined
}

async function openItemAgent(item: IntegrationEntity): Promise<void> {
  const badge = itemAgentBadge(item)
  if (!badge)
    return
  try {
    await api.openAgentTarget({ target: badge.target, ...(badge.sessionId ? { sessionId: badge.sessionId } : {}) })
  }
  catch { /* Keep card interactive without disturbing list state. */ }
}

onMounted(() => {
  void loadAgentStatuses()
})
watch(handoffOpen, (open, wasOpen) => {
  if (wasOpen && !open)
    void loadAgentStatuses()
})
const handoffSource = computed<HomeWorkSource | undefined>(() => {
  const context = props.sourceContext
  if (!context || props.configurationActionId || props.readOnly)
    return undefined
  const contribution = store.integrationContributions.find(candidate => candidate.id === context.integrationId)
  const action = contribution?.actions.find(candidate => candidate.id === context.actionId)
  if (!contribution || !action || !['work-items.get', 'work-items.list', 'work-items.search'].includes(action.operation))
    return undefined
  for (const view of contribution.views) {
    if (context.projectId ? view.scope === 'global' : view.scope === 'project')
      continue
    const block = view.blocks.find(candidate => candidate.actionId === action.id && ['entity-list', 'entity-search'].includes(candidate.type))
    if (!block)
      continue
    const input = { ...block.input, ...(contribution.translations ? { locale: locale.value } : {}) }
    const sectionTitle = block.title ?? action.title
    return {
      key: JSON.stringify([contribution.provider.id, contribution.id, action.id, Object.entries(input).sort(([left], [right]) => left.localeCompare(right))]),
      integrationId: contribution.id,
      viewId: view.id,
      title: contribution.translations?.[locale.value]?.[view.title] ?? view.title,
      sectionTitle: contribution.translations?.[locale.value]?.[sectionTitle] ?? sectionTitle,
      actionId: action.id,
      input,
    }
  }
  return undefined
})

function canPrepareHandoff(item: IntegrationEntity): boolean {
  const source = handoffSource.value
  return Boolean(source && workItemSourceRefSchema.safeParse(item.sourceRef).success && item.sourceRef?.instanceId === source.integrationId)
}

function prepareHandoff(item: IntegrationEntity): void {
  if (!handoffSource.value || !canPrepareHandoff(item))
    return
  handoffWork.value = { source: handoffSource.value, item }
  handoffOpen.value = true
}

watch([() => props.sourceContext?.integrationId, () => props.sourceContext?.actionId, () => props.sourceContext?.projectId, () => props.currentUser?.id], () => {
  handoffOpen.value = false
  handoffWork.value = undefined
})
const query = ref('')
const statusSelection = ref<string>(props.statusFilter ?? 'all')
const projectSelection = ref<string>('all')
const viewMode = ref<'list' | 'board'>(props.defaultViewMode ?? 'list')
const statusFilterId = useId()
const tagFilterId = useId()
const { tagSelection, tagOptions, matchesTag } = useWorkItemTagFilter(() => props.items)
const projectFilterId = useId()
const assigneeFilterId = useId()
const identityHintId = useId()
const priorityColumnId = useId()
const updatedColumnId = useId()
const assigneeSelection = ref('all')
watch([() => props.assigneeFilter, () => props.currentUser?.id], () => {
  if (props.filterState)
    return
  assigneeSelection.value = props.assigneeFilter === 'current-user' && props.currentUser ? 'current-user' : 'all'
}, { immediate: true })
watch(() => props.statusFilter, (value) => {
  if (!props.filterState)
    statusSelection.value = value ?? 'all'
})
watch(() => props.defaultViewMode, (value) => {
  viewMode.value = value ?? 'list'
})
watch(() => props.filterState, (value) => {
  if (!value)
    return
  query.value = value.query
  statusSelection.value = value.status
  assigneeSelection.value = value.assignee
}, { immediate: true, deep: true })
watch([query, statusSelection, assigneeSelection], () => emit('filtersChanged', { query: query.value, status: statusSelection.value, assignee: assigneeSelection.value }))
const sourceError = ref('')
const openingSource = ref(false)
const desktopSource = Boolean(window.craftHubDesktop?.openIntegrationSource)

function sourceUrl(path: string | undefined): string | undefined {
  if (!path || !(/^(?:\/|[a-z]:[\\/])/i.test(path)) || /[\r\n\0]/.test(path))
    return undefined
  const normalized = path.replaceAll('\\', '/')
  return `vscode://file${(normalized.startsWith('/') ? normalized : `/${normalized}`).split('/').map(encodeURIComponent).join('/')}`
}

async function openSource(event: MouseEvent, entityId: string, detailIndex: number): Promise<void> {
  if (!desktopSource || !props.sourceContext)
    return
  event.preventDefault()
  if (openingSource.value)
    return
  openingSource.value = true
  sourceError.value = ''
  try {
    const { integrationId, actionId, projectId } = props.sourceContext
    await window.craftHubDesktop!.openIntegrationSource!(integrationId, actionId, entityId, detailIndex, projectId)
  }
  catch {
    sourceError.value = t('integrationSourceOpenFailed')
  }
  finally {
    openingSource.value = false
  }
}

const workData = useHomeWorkDataStore()
const completing = ref(new Set<string>())
const completion = ref<{ previous: IntegrationEntity, undoing?: boolean }>()
const completionError = ref('')
let completionTimer: ReturnType<typeof setTimeout> | undefined
onUnmounted(() => clearTimeout(completionTimer))
function canComplete(item: IntegrationEntity): boolean {
  return Boolean(props.completionActions && !props.readOnly && item.statusUpdateAvailable === true && isActiveWorkItem(item))
}
function completionFailure(title: string, caught: unknown): void {
  const reason = caught instanceof Error ? caught.message : String(caught)
  completionError.value = `${copy(`未能更新「${title}」`, `Could not update “${title}”`)}: ${reason}`
}
async function setCompletion(item: IntegrationEntity, done: boolean): Promise<void> {
  const { integrationId, projectId } = props.completionActions!
  const result = await workData.setCompletion({ integrationId }, item, done, projectId)
  emit('updated', { ...item, ...result, metadata: result.metadata ?? item.metadata })
}
/** Clicking the circle is the explicit confirmation for this single, reversible task write. */
async function complete(item: IntegrationEntity): Promise<void> {
  const key = entityKey(item)
  if (completing.value.has(key) || !props.completionActions)
    return
  completing.value.add(key)
  completionError.value = ''
  try {
    await setCompletion(item, true)
    clearTimeout(completionTimer)
    completion.value = { previous: item }
    completionTimer = setTimeout(() => {
      completion.value = undefined
    }, 8000)
  }
  catch (caught) { completionFailure(item.title, caught) }
  finally { completing.value.delete(key) }
}
async function undoCompletion(): Promise<void> {
  const current = completion.value
  if (!current || current.undoing || !props.completionActions)
    return
  clearTimeout(completionTimer)
  completion.value = { ...current, undoing: true }
  completionError.value = ''
  try {
    await setCompletion(current.previous, false)
    completion.value = undefined
  }
  catch (caught) {
    completion.value = current
    completionFailure(current.previous.title, caught)
  }
}
function statusKey(item: IntegrationEntity): string {
  if (item.archived)
    return 'archived'
  // One native code may have different meanings in different providers or workspaces.
  return `status:${JSON.stringify([item.status ?? '', item.statusLabel ?? item.status ?? ''])}`
}
const statusOptions = computed(() => {
  const counts = new Map<string, { label: string, count: number }>()
  for (const item of props.items) {
    const key = statusKey(item)
    const entry = counts.get(key) ?? { label: item.archived ? t('integrationArchivedStatus') : item.statusLabel || item.status || t('integrationUnknownStatus'), count: 0 }
    entry.count++
    counts.set(key, entry)
  }
  return [
    { value: 'active', label: t('integrationActiveStatuses') },
    { value: 'all', label: t('integrationAllStatuses') },
    ...[...counts].map(([value, entry]) => ({ value, label: `${entry.label} (${entry.count})` })),
  ]
})
function unassignedItem(item: IntegrationEntity): boolean {
  return !item.assignees?.length && item.personalMembership?.relation !== 'owned'
}
const assigneeOptions = computed(() => {
  const accounts = new Map<string, { label: string, count: number }>()
  let unassigned = 0
  for (const item of props.items) {
    if (unassignedItem(item))
      unassigned++
    for (const id of new Set(item.assignees?.map(account => account.id) ?? [])) {
      const account = item.assignees!.find(account => account.id === id)!
      const entry = accounts.get(id) ?? { label: account.label || id, count: 0 }
      entry.count++
      accounts.set(id, entry)
    }
  }
  return [
    { value: 'all', label: t('integrationAllAssignees') },
    ...(props.currentUser ? [{ value: 'current-user', label: t('integrationCurrentAssignee', { user: props.currentUser.id }) }] : []),
    { value: 'unassigned', label: `${t('integrationUnassigned')} (${unassigned})` },
    ...[...accounts].sort((a, b) => a[1].label.localeCompare(b[1].label)).map(([id, entry]) => ({ value: `account:${id}`, label: `${entry.label} (${entry.count})` })),
  ]
})
const projectEntries = computed(() => {
  const map = new Map<string, string>()
  for (const collection of props.collections ?? [])
    map.set(collection.id, collection.title)
  for (const item of props.items) {
    if (item.project)
      map.set(item.project.id, item.project.title)
  }
  return [...map.entries()].map(([id, title]) => ({ id, title }))
})
const hasProjectFilter = computed(() => !props.configurationActionId && projectEntries.value.length > 0 && (props.items.some(item => item.project) || props.collections?.some(list => list.shared)))
const projectOptions = computed(() => [
  { value: 'all', label: copy('全部项目', 'All projects') },
  ...projectEntries.value.map(entry => ({ value: entry.id, label: entry.title })),
])
watch(projectEntries, (entries) => {
  if (projectSelection.value !== 'all' && !entries.some(entry => entry.id === projectSelection.value))
    projectSelection.value = 'all'
})
const canToggleBoard = computed(() => !props.configurationActionId && (props.defaultViewMode === 'board' || props.items.some(item => item.status || item.statusLabel)))
const visibleItems = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase()
  return props.items.filter((item) => {
    if (!matchesTag(item))
      return false
    if (hasProjectFilter.value && projectSelection.value !== 'all' && (item.project?.id ?? item.sourceRef?.containerId) !== projectSelection.value)
      return false
    if (props.statusFilter && statusSelection.value === 'active' && !isActiveWorkItem(item))
      return false
    if (props.statusFilter && statusSelection.value === 'archived' && !item.archived)
      return false
    if (props.statusFilter && statusSelection.value.startsWith('status:') && statusKey(item) !== statusSelection.value)
      return false
    if (props.assigneeFilter) {
      const accountId = assigneeSelection.value === 'current-user'
        ? props.currentUser?.id
        : assigneeSelection.value.startsWith('account:') ? assigneeSelection.value.slice(8) : undefined
      if (assigneeSelection.value === 'current-user' && !isPersonalWorkItem(item, props.currentUser))
        return false
      if (assigneeSelection.value !== 'current-user' && accountId && !item.assignees?.some(account => account.id === accountId))
        return false
      if (assigneeSelection.value === 'unassigned' && !unassignedItem(item))
        return false
    }
    return !keyword || searchableValues(item).some(value => value.toLocaleLowerCase().includes(keyword))
  })
})

interface StatusOrderEntry { id: string, name: string }
interface BoardColumn { key: string, title: string, items: IntegrationEntity[] }

function parseStatusOrder(item: IntegrationEntity): StatusOrderEntry[] {
  const raw = item.metadata?.statusOrder
  if (typeof raw !== 'string' || !raw.trim())
    return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed))
      return []
    return parsed.filter((entry): entry is StatusOrderEntry => Boolean(entry && typeof entry === 'object' && typeof (entry as StatusOrderEntry).id === 'string' && typeof (entry as StatusOrderEntry).name === 'string'))
  }
  catch { return [] }
}

const isTerminalCategory = (category: IntegrationEntity['statusCategory']): boolean => Boolean(category && ['resolved', 'done', 'closed', 'cancelled'].includes(category))
const showProjectBadgeOnCard = computed(() => projectSelection.value === 'all' && new Set(visibleItems.value.map(item => item.project?.id).filter(Boolean)).size > 1)

const boardColumns = computed<BoardColumn[]>(() => {
  const scopeItems = projectSelection.value === 'all'
    ? props.items
    : props.items.filter(item => item.project?.id === projectSelection.value)
  const scopedProjectIds = new Set(scopeItems.map(item => item.project?.id).filter(Boolean))
  const singleProject = projectSelection.value !== 'all' || scopedProjectIds.size === 1
  if (singleProject) {
    const seed = scopeItems.map(parseStatusOrder).find(entries => entries.length > 0) ?? []
    if (seed.length > 0) {
      const columns = new Map<string, BoardColumn>()
      for (const option of seed)
        columns.set(option.id, { key: option.id, title: option.name, items: [] })
      const nameToId = new Map(seed.map(option => [option.name.trim().toLowerCase(), option.id]))
      const unset: IntegrationEntity[] = []
      for (const item of visibleItems.value) {
        const directKey = item.status && columns.has(item.status) ? item.status : undefined
        const fallbackKey = !directKey && item.statusLabel ? nameToId.get(item.statusLabel.trim().toLowerCase()) : undefined
        const targetKey = directKey ?? fallbackKey
        if (targetKey)
          columns.get(targetKey)!.items.push(item)
        else
          unset.push(item)
      }
      const result = [...columns.values()]
      if (unset.length)
        result.push({ key: '__none__', title: copy('未设状态', 'No Status'), items: unset })
      return result
    }
  }
  // Multi-project board: order columns by earliest appearance in any project's statusOrder, keeping terminal columns last.
  const labelRanks = new Map<string, { label: string, rank: number, terminal: boolean }>()
  for (const item of scopeItems) {
    for (const [index, option] of parseStatusOrder(item).entries()) {
      const normalized = option.name.trim().toLowerCase()
      const existing = labelRanks.get(normalized)
      if (!existing || index < existing.rank)
        labelRanks.set(normalized, { label: option.name, rank: index, terminal: existing?.terminal ?? false })
    }
  }
  const columns = new Map<string, { column: BoardColumn, rank: number, terminal: boolean }>()
  for (const item of visibleItems.value) {
    const label = item.statusLabel || item.status || t('integrationUnknownStatus')
    const normalized = label.trim().toLowerCase()
    const isUnset = item.status === '__none__'
    let entry = columns.get(normalized)
    if (!entry) {
      const rankInfo = labelRanks.get(normalized)
      entry = {
        column: { key: isUnset ? '__none__' : normalized, title: label, items: [] },
        rank: isUnset ? 10_000 : (rankInfo?.rank ?? 5_000),
        terminal: isTerminalCategory(item.statusCategory),
      }
      columns.set(normalized, entry)
    }
    else if (isTerminalCategory(item.statusCategory)) {
      entry.terminal = true
    }
    entry.column.items.push(item)
  }
  return [...columns.values()]
    .sort((a, b) => Number(a.terminal) - Number(b.terminal) || a.rank - b.rank || a.column.title.localeCompare(b.column.title))
    .map(entry => entry.column)
})

function entityKey(item: IntegrationEntity): string {
  return workItemIdentityKey(item)
}

const collapsedKeys = ref(new Set<string>())
// A new search or filter should reveal its matches, even inside a collapsed branch.
watch([query, statusSelection, assigneeSelection, tagSelection], () => collapsedKeys.value = new Set())
function toggleBranch(key: string): void {
  const next = new Set(collapsedKeys.value)
  if (next.has(key))
    next.delete(key)
  else
    next.add(key)
  collapsedKeys.value = next
}
function entityPriority(item: IntegrationEntity): IntegrationEntity['priority'] {
  if (item.priority?.label)
    return item.priority
  const label = String(item.metadata?.priority ?? '').trim()
  return label && label !== '-' ? { label } : undefined
}
const showPriority = computed(() => Boolean(props.workItemActions) || props.items.some(item => entityPriority(item)))
const showUpdatedAt = computed(() => Boolean(props.workItemActions) || props.items.some(item => item.metadata?.updatedAt))
const showColumns = computed(() => showPriority.value || showUpdatedAt.value)
const hierarchyRows = computed(() => {
  interface Branch { item: IntegrationEntity, context: boolean, children: Map<string, Branch> }
  const matches = new Map(visibleItems.value.map(item => [entityKey(item), item]))
  const roots = new Map<string, Branch>()
  for (const item of visibleItems.value) {
    let siblings = roots
    const chain = new Set<string>()
    for (const entry of [...(item.ancestors ?? []).slice(-32), item]) {
      const key = entityKey(entry)
      if (chain.has(key))
        continue
      chain.add(key)
      let branch = siblings.get(key)
      if (!branch) {
        branch = { item: matches.get(key) ?? entry, context: !matches.has(key), children: new Map() }
        siblings.set(key, branch)
      }
      siblings = branch.children
    }
  }
  const rows: Array<{ item: IntegrationEntity, context: boolean, depth: number, key: string, childCount: number, expanded: boolean }> = []
  const rendered = new Set<string>()
  const visit = (branches: Map<string, Branch>, depth: number): void => {
    for (const [key, branch] of branches) {
      if (!rendered.has(key)) {
        rendered.add(key)
        rows.push({ item: branch.item, context: branch.context, depth, key, childCount: branch.children.size, expanded: !collapsedKeys.value.has(key) })
      }
      if (!collapsedKeys.value.has(key))
        visit(branch.children, depth + 1)
    }
  }
  visit(roots, 0)
  return rows
})

function searchableValues(item: IntegrationEntity): string[] {
  return [
    item.id,
    item.title,
    item.status,
    item.statusLabel,
    item.priority?.label,
    ...(item.ancestors ?? []).flatMap(parent => [parent.id, parent.title]),
    item.archived ? t('integrationArchivedStatus') : undefined,
    item.description ? descriptionText(item.description) : undefined,
    ...Object.values(item.metadata ?? {}),
    ...(item.assignees ?? []).flatMap(account => [account.id, account.label]),
    ...(item.details ?? []).flatMap(detail => [detail.label, detail.value]),
  ].filter((value): value is string | number | boolean => value !== null && value !== undefined).map(String)
}

function descriptionText(value: string): string {
  const document = new DOMParser().parseFromString(value, 'text/html')
  document.querySelectorAll('script, style, template').forEach(element => element.remove())
  return document.body.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}

function updatedTime(item: IntegrationEntity): { date: string, time: string, raw: string } | undefined {
  const value = item.metadata?.updatedAt
  if (typeof value !== 'string' || !value.trim())
    return undefined
  const raw = value.trim()
  const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(raw)
  // Preserve the provider's timezone, including its explicit offset if supplied.
  return { date: parts?.[1] ?? raw, time: parts ? `${parts[2]}${parts[3] ? ` ${parts[3]}` : ''}` : '', raw }
}
</script>

<template>
  <div class="integration-entity-browser">
    <header v-if="items.length" class="integration-entity-toolbar">
      <label>
        <Icon name="search" />
        <Input v-model="query" type="search" :placeholder="t('integrationFilterItems')" :aria-label="t('integrationFilterItems')" />
      </label>
      <div v-if="tagOptions.length > 1" class="integration-project-filter">
        <label :for="tagFilterId">{{ copy('标签', 'Tag') }}</label>
        <FormSelect :id="tagFilterId" v-model="tagSelection" :options="tagOptions" />
      </div>
      <div v-if="hasProjectFilter" class="integration-project-filter">
        <label :for="projectFilterId">{{ copy('项目', 'Project') }}</label>
        <FormSelect :id="projectFilterId" v-model="projectSelection" :options="projectOptions" data-testid="project-filter" />
      </div>
      <div v-if="statusFilter" class="integration-status-filter">
        <label :for="statusFilterId">{{ t('integrationStatusFilter') }}</label>
        <FormSelect :id="statusFilterId" v-model="statusSelection" :options="statusOptions" />
      </div>
      <div v-if="assigneeFilter" class="integration-assignee-filter" role="group" :aria-describedby="!currentUser ? identityHintId : undefined">
        <label :for="assigneeFilterId" :title="currentUser?.label">{{ t('integrationAssigneeFilter') }}</label>
        <FormSelect :id="assigneeFilterId" v-model="assigneeSelection" :options="assigneeOptions" />
      </div>
      <div v-if="canToggleBoard" class="integration-view-toggle" role="group" :aria-label="copy('视图切换', 'View mode')">
        <button type="button" :aria-pressed="viewMode === 'list'" :class="{ active: viewMode === 'list' }" data-testid="view-mode-list" @click="viewMode = 'list'">
          <Icon name="list" />{{ copy('列表', 'List') }}
        </button>
        <button type="button" :aria-pressed="viewMode === 'board'" :class="{ active: viewMode === 'board' }" data-testid="view-mode-board" @click="viewMode = 'board'">
          <Icon name="collection" />{{ copy('看板', 'Board') }}
        </button>
      </div>
      <span aria-live="polite">{{ t('integrationItemCount', { visible: String(visibleItems.length), total: String(items.length) }) }}</span>
    </header>

    <p v-if="assigneeFilter && items.length && !currentUser" :id="identityHintId" class="integration-filter-hint" role="status">
      {{ t('integrationCurrentUserUnavailable') }}
    </p>
    <p v-if="sourceError" class="integration-inline-error" role="alert">
      {{ sourceError }}
    </p>
    <div v-if="completion" class="integration-completion" role="status">
      <span><Icon name="check" />{{ copy(`已完成「${completion.previous.title}」`, `Completed “${completion.previous.title}”`) }}</span>
      <UiButton v-if="completion.previous.metadata?.personalCompletion !== true" variant="ghost" size="compact" :disabled="completion.undoing" @click="undoCompletion">
        {{ completion.undoing ? copy('正在撤销…', 'Undoing…') : copy('撤销', 'Undo') }}
      </UiButton>
    </div>
    <p v-if="completionError" class="integration-inline-error" role="alert">
      {{ completionError }}
    </p>
    <p v-if="!items.length" class="integration-empty-copy">
      {{ t('integrationNoResults') }}
    </p>
    <p v-else-if="!visibleItems.length" class="integration-empty-copy">
      {{ t('integrationNoFilteredResults') }}
    </p>
    <div v-else-if="viewMode === 'board'" class="integration-board" data-testid="integration-board">
      <section v-for="column in boardColumns" :key="column.key" class="integration-board-column" :data-column-key="column.key">
        <header class="integration-board-column-header">
          <strong>{{ column.title }}</strong>
          <span class="integration-board-column-count">{{ column.items.length }}</span>
        </header>
        <div v-if="column.items.length" class="integration-board-cards" role="list">
          <article v-for="item in column.items" :key="entityKey(item)" class="integration-board-card" role="listitem">
            <div class="integration-board-card-meta">
              <span v-if="item.metadata?.type" class="integration-type-badge" :data-type="String(item.metadata.type).toLowerCase()">{{ String(item.metadata.type).toUpperCase() }}</span>
              <span v-if="showProjectBadgeOnCard && item.project" class="integration-board-project-badge" :title="item.project.title">{{ item.project.title }}</span>
              <span v-if="item.metadata?.repository" class="integration-board-repo" :title="String(item.metadata.repository)">
                {{ item.metadata.repository }}<template v-if="item.metadata?.number">#{{ item.metadata.number }}</template>
              </span>
              <span v-if="entityPriority(item)" class="integration-priority-badge" :data-tone="entityPriority(item)!.tone ?? 'neutral'" :title="entityPriority(item)!.label">{{ entityPriority(item)!.label }}</span>
              <button v-if="itemAgentBadge(item)" type="button" class="integration-agent-badge" :data-state="itemAgentBadge(item)!.state" :data-testid="`item-agent-badge`" @click.stop="openItemAgent(item)">
                {{ itemAgentBadge(item)!.label }}
              </button>
            </div>
            <component
              :is="selectable ? 'button' : item.url ? 'a' : 'div'"
              class="integration-board-card-title"
              :href="selectable ? undefined : item.url"
              :type="selectable ? 'button' : undefined"
              :target="item.url ? '_blank' : undefined"
              :rel="item.url ? 'noreferrer' : undefined"
              @click="selectable && emit('selected', item)"
            >
              {{ item.title }}
            </component>
            <IntegrationEntityMetadata :entity="item" />
            <footer class="integration-board-card-footer">
              <div class="integration-board-card-status">
                <IntegrationStatusTransitionControl
                  v-if="!readOnly && !item.archived && statusActions && item.status && item.statusUpdateAvailable !== false"
                  :entity="item" trigger="status"
                  :integration-id="statusActions.integrationId"
                  :project-id="statusActions.projectId"
                  :transitions-action-id="statusActions.transitionsActionId"
                  :update-action-id="statusActions.updateActionId"
                  @updated="emit('updated', $event)"
                />
                <IntegrationEntityStatus v-else-if="item.archived || item.status" :entity="item" />
              </div>
              <div class="integration-board-card-actions">
                <a v-if="item.url" class="integration-original-link" :href="item.url" target="_blank" rel="noopener noreferrer" :aria-label="t('integrationOpenOriginal', { title: item.title })" :title="t('integrationOpenOriginal', { title: item.title })"><Icon name="externalLink" /></a>
                <UiButton v-if="canPrepareHandoff(item)" variant="ghost" size="compact" class="integration-handoff-trigger" :aria-label="`${copy('准备交接', 'Prepare handoff')} ${item.title}`" @click="prepareHandoff(item)">
                  <Icon name="copy" />{{ copy('准备交接', 'Prepare handoff') }}
                </UiButton>
                <IntegrationWorkItemDetail
                  v-if="!readOnly && workItemActions"
                  :entity="item" :integration-id="workItemActions.integrationId"
                  :project-id="workItemActions.projectId" :detail-action-id="workItemActions.detailActionId"
                />
              </div>
            </footer>
          </article>
        </div>
        <p v-else class="integration-board-empty">
          {{ copy('暂无事项', 'No items') }}
        </p>
      </section>
    </div>
    <div v-else class="integration-entities" :class="{ 'has-updated-column': showUpdatedAt, 'has-priority-column': showPriority, 'integration-configuration-list': configurationActionId }">
      <div v-if="showColumns" class="integration-entity-columns">
        <span class="integration-item-column">{{ t('integrationItemColumn') }}</span>
        <span v-if="showPriority" :id="priorityColumnId">{{ t('integrationPriority') }}</span>
        <span v-if="showUpdatedAt" :id="updatedColumnId">{{ t('integrationUpdatedAt') }}</span>
        <span>{{ t('integrationStatusFilter') }}</span>
        <span class="integration-actions-column">{{ t('integrationActionsColumn') }}</span>
      </div>
      <div class="integration-entity-rows" role="list">
        <div
          v-for="{ item, context, depth, key, childCount, expanded } in hierarchyRows"
          :key="key"
          class="integration-entity"
          :class="{ 'integration-hierarchy-context': context, 'integration-hierarchy-child': depth > 0, 'is-completing': completing.has(key) }"
          :style="{ '--hierarchy-depth': Math.min(depth, 4) }"
          :aria-level="depth + 1"
          role="listitem"
        >
          <div class="integration-entity-main">
            <div v-if="(!configurationActionId && (context || !canComplete(item))) || childCount || depth > 0" class="integration-hierarchy-control">
              <button v-if="childCount" type="button" class="integration-hierarchy-toggle" :aria-expanded="expanded" :aria-label="t(expanded ? 'integrationCollapseChildren' : 'integrationExpandChildren', { title: item.title })" @click="toggleBranch(key)">
                <span class="app-icon" :class="expanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" aria-hidden="true" />
              </button>
              <span v-else-if="depth > 0" class="integration-hierarchy-branch app-icon i-lucide-corner-down-right" aria-hidden="true" />
            </div>
            <button v-if="!context && canComplete(item)" type="button" role="checkbox" class="integration-complete" :aria-checked="completing.has(key)" :aria-label="`${copy('完成', 'Complete')} ${item.title}`" :title="copy('标记为已完成', 'Mark as completed')" :disabled="completing.has(key)" @click="complete(item)">
              <Icon :name="completing.has(key) ? 'check' : 'pending'" />
            </button>
            <span v-else-if="item.icon || configurationActionId" class="integration-entity-icon" aria-hidden="true">
              <VisualIcon v-if="item.icon" :icon="item.icon" fallback="package" />
              <span v-else class="app-icon i-ri-puzzle-line" />
            </span>
            <div class="integration-entity-content">
              <component
                :is="selectable && !context ? 'button' : item.url ? 'a' : 'div'"
                class="integration-entity-link"
                :href="selectable && !context ? undefined : item.url"
                :type="selectable && !context ? 'button' : undefined"
                :target="item.url ? '_blank' : undefined"
                :rel="item.url ? 'noreferrer' : undefined"
                @click="selectable && !context && emit('selected', item)"
              >
                <span class="integration-entity-body">
                  <span class="integration-entity-title">
                    <span v-if="item.metadata?.type" class="integration-type-badge" :data-type="String(item.metadata.type).toLowerCase()">{{ String(item.metadata.type).toUpperCase() }}</span>
                    <strong :title="item.title">{{ item.title }}</strong>
                    <button v-if="!context && itemAgentBadge(item)" type="button" class="integration-agent-badge" :data-state="itemAgentBadge(item)!.state" @click.stop="openItemAgent(item)">
                      {{ itemAgentBadge(item)!.label }}
                    </button>
                    <span v-if="childCount" class="integration-child-count" :title="t('integrationChildCount', { count: String(childCount) })">{{ childCount }}</span>
                  </span>
                  <small v-if="context">{{ t('integrationParentContext') }}</small>
                  <small v-else-if="item.description">{{ descriptionText(item.description) }}</small>
                  <dl v-if="!context && item.details?.length" class="integration-details">
                    <div v-for="(detail, index) in item.details" :key="index">
                      <dt>{{ detail.label }}</dt><dd>
                        <a v-if="sourceUrl(detail.sourcePath) && !item.url" :href="sourceUrl(detail.sourcePath)" :title="`${t(desktopSource ? 'integrationOpenSource' : 'integrationOpenSourceVSCode')} · ${detail.value}`" :aria-busy="openingSource" @click.stop="openSource($event, item.id, index)">{{ detail.value }} <Icon name="externalLink" /></a>
                        <template v-else>{{ detail.value }}</template>
                      </dd>
                    </div>
                  </dl>
                </span>
              </component>
              <IntegrationEntityMetadata v-if="!context" :entity="item" />
            </div>
          </div>
          <div v-if="showPriority" class="integration-entity-priority" :aria-labelledby="priorityColumnId">
            <span v-if="!context && entityPriority(item)" class="integration-priority-badge" :data-tone="entityPriority(item)!.tone ?? 'neutral'" :title="entityPriority(item)!.label">{{ entityPriority(item)!.label }}</span>
            <span v-else-if="!context" class="integration-empty-value">—</span>
          </div>
          <div v-if="showUpdatedAt" class="integration-updated-at" :aria-labelledby="updatedColumnId">
            <time v-if="!context && updatedTime(item)" :title="updatedTime(item)!.raw"><span>{{ updatedTime(item)!.date }}</span><span v-if="updatedTime(item)!.time">{{ updatedTime(item)!.time }}</span></time>
            <span v-else-if="!context" class="integration-empty-value">—</span>
          </div>
          <span class="integration-entity-tail">
            <IntegrationStatusTransitionControl
              v-if="!readOnly && !context && !item.archived && statusActions && item.status && item.statusUpdateAvailable !== false"
              :entity="item" trigger="status"
              :integration-id="statusActions.integrationId"
              :project-id="statusActions.projectId"
              :transitions-action-id="statusActions.transitionsActionId"
              :update-action-id="statusActions.updateActionId"
              @updated="emit('updated', $event)"
            />
            <IntegrationEntityStatus v-else-if="item.archived || (item.status && !(configurationActionId && item.configurationToggle))" :entity="item" />
          </span>
          <div class="integration-entity-actions">
            <a v-if="item.url" class="integration-original-link" :href="item.url" target="_blank" rel="noopener noreferrer" :aria-label="t('integrationOpenOriginal', { title: item.title })" :title="t('integrationOpenOriginal', { title: item.title })"><Icon name="externalLink" /></a>
            <UiButton v-if="!context && canPrepareHandoff(item)" variant="ghost" size="compact" class="integration-handoff-trigger" :aria-label="`${copy('准备交接', 'Prepare handoff')} ${item.title}`" @click="prepareHandoff(item)">
              <Icon name="copy" />{{ copy('准备交接', 'Prepare handoff') }}
            </UiButton>
            <IntegrationConfigurationToggle
              v-if="!context && configurationActionId && sourceContext && item.configurationToggle"
              :key="`${sourceContext.projectId ?? 'global'}:${configurationActionId}`"
              :entity="item" :integration-id="sourceContext.integrationId" :action-id="configurationActionId"
              :project-id="sourceContext.projectId" :disabled="loading"
              @updated="emit('configurationUpdated', $event)"
            />
            <IntegrationWorkItemDetail
              v-if="!readOnly && !context && workItemActions"
              :entity="item" :integration-id="workItemActions.integrationId"
              :project-id="workItemActions.projectId" :detail-action-id="workItemActions.detailActionId"
            />
          </div>
        </div>
      </div>
    </div>
    <WorkHandoffDialog v-if="handoffWork" v-model:open="handoffOpen" :work="handoffWork" :initial-project-id="sourceContext?.projectId" />
  </div>
</template>

<style scoped>
.integration-details { margin: 8px 0 0; display: grid; gap: 5px; font-size: var(--font-size-control); }
.integration-details > div { display: grid; grid-template-columns: minmax(100px, 140px) minmax(0, 1fr); gap: 12px; }
.integration-details a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
.integration-details a .app-icon { width: 12px; height: 12px; display: inline; }
.integration-details dt { color: var(--muted); }
.integration-details dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.integration-entity-browser { display: grid; min-width: 0; container-type: inline-size; }
.integration-entity-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-3); padding: var(--integration-row-padding-block) var(--integration-row-padding-inline); border-bottom: 1px solid var(--integration-card-border); background: var(--integration-disclosure-background); }
.integration-entity-toolbar > label { display: flex; flex: 1 1 150px; align-items: center; gap: var(--space-2); min-width: 0; min-height: 28px; }
.integration-entity-toolbar > label .app-icon { width: 15px; height: 15px; color: var(--muted); }
.integration-entity-toolbar input { width: 100%; min-width: 0; border: 0; outline: 0; color: var(--text); background: transparent; font: inherit; font-size: var(--font-size-body); }
.integration-entity-toolbar > span { flex: none; color: var(--muted); font-size: var(--font-size-control); font-variant-numeric: tabular-nums; }
.integration-entities { --compact-columns: minmax(0, 1fr) auto; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 12px; }
.integration-entities.has-priority-column { grid-template-columns: minmax(0, 1fr) 80px minmax(100px, max-content) auto; }
.integration-entities.has-updated-column { grid-template-columns: minmax(0, 1fr) 104px minmax(100px, max-content) auto; }
.integration-entities.has-priority-column.has-updated-column { --compact-columns: minmax(0, .7fr) minmax(0, 1fr) minmax(0, 1fr); grid-template-columns: minmax(0, 1fr) 80px 104px minmax(100px, max-content) auto; }
.integration-entity-rows { display: contents; }
.integration-entity-columns { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--integration-row-padding-inline); background: var(--integration-disclosure-background); color: var(--muted); font-size: var(--font-size-control); border-bottom: 1px solid var(--border-subtle, var(--border)); }
.integration-item-column { padding-inline-start: 28px; }
.integration-actions-column { text-align: right; }
.integration-entity { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; gap: var(--space-3); min-width: 0; border-top: 1px solid var(--border-subtle, var(--border)); padding: var(--integration-row-padding-block) var(--integration-row-padding-inline); }
.integration-entity:first-child { border-top: 0; }
.integration-entity-main { display: flex; min-width: 0; gap: 4px; padding-inline-start: calc(var(--hierarchy-depth) * 16px); }
.integration-entity-content { display: grid; flex: 1; min-width: 0; align-content: center; gap: 4px; }
.integration-entity-icon { display: grid; flex: 0 0 36px; place-items: center; width: 36px; height: 36px; margin-inline-end: 8px; border: 1px solid var(--border-subtle, var(--border)); border-radius: 9px; background: var(--surface-muted); color: var(--muted); overflow: hidden; }
.integration-entity-icon :deep(.visual-icon) { display: grid; place-items: center; width: 100%; height: 100%; }
.integration-entity-icon :deep(img) { padding: 5px; background: #fff; }
.integration-hierarchy-control { display: flex; flex: 0 0 24px; align-items: flex-start; justify-content: center; }
.integration-hierarchy-toggle { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--muted); cursor: pointer; }
.integration-hierarchy-toggle:hover { background: var(--surface-hover); color: var(--text); }
.integration-hierarchy-toggle .app-icon, .integration-hierarchy-branch { width: 14px; height: 14px; }
.integration-hierarchy-branch { margin-top: 5px; color: var(--muted); }
.integration-complete { display: grid; flex: 0 0 24px; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text-secondary); cursor: pointer; }
.integration-complete > .app-icon { width: 18px; height: 18px; }
.integration-complete:hover, .integration-complete[aria-checked='true'] { color: var(--accent); }
.integration-complete:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.integration-complete:disabled { cursor: progress; }
.is-completing .integration-entity-title strong { color: var(--text-secondary); text-decoration: line-through; }
.integration-completion { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); padding: var(--space-2) var(--integration-row-padding-inline); border-bottom: 1px solid var(--integration-card-border); background: var(--surface-subtle); font-size: var(--font-size-control); }
.integration-completion > span { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; overflow-wrap: anywhere; }
.integration-completion .app-icon { flex: none; width: 16px; height: 16px; color: var(--success); }
@media (max-width: 760px), (pointer: coarse) {
  .integration-complete { flex-basis: 44px; width: 44px; height: 44px; margin: -10px; }
}
.integration-hierarchy-context { background: var(--surface-subtle); }
.integration-hierarchy-context strong { color: var(--text-secondary); font-weight: 500; }
.integration-entity:has(.integration-entity-link[href]):hover { background: var(--surface-hover); }
.integration-entity-link { display: block; min-width: 0; padding: 0; color: inherit; text-decoration: none; }
button.integration-entity-link { border: 0; background: transparent; text-align: start; cursor: pointer; font: inherit; }
.integration-entity-body { display: grid; min-width: 0; gap: 4px; }
.integration-entity-title { display: flex; min-width: 0; align-items: center; gap: 7px; min-height: 24px; }
.integration-entity-title strong, .integration-entity-body > small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.integration-entity-title strong { font-size: var(--font-size-body); font-weight: 500; }
.integration-entity-body > small { color: var(--muted); font-size: var(--font-size-control); }
.integration-type-badge { flex: none; max-width: 76px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 4px; border-radius: 3px; font-size: var(--font-size-micro); font-weight: 600; line-height: 14px; letter-spacing: .02em; color: var(--text-secondary); background: var(--surface-muted); }
.integration-type-badge[data-type="story"] { background: var(--accent); color: var(--on-accent); }
.integration-type-badge[data-type="bug"] { background: var(--danger-fill); color: var(--on-danger); }
.integration-type-badge[data-type="task"] { background: var(--success-fill); color: var(--on-success); }
.integration-child-count { flex: none; min-width: 16px; padding: 0 4px; border-radius: 4px; color: var(--muted); background: var(--surface-muted); font-size: var(--font-size-caption); text-align: center; }
.integration-entity-priority { min-width: 0; display: flex; align-items: center; }
.integration-empty-value { color: var(--muted); font-size: var(--font-size-control); }
.integration-priority-badge { --priority-color: var(--text-secondary); display: inline-flex; align-items: center; max-width: 100%; padding: 1px 7px; border: 1px solid color-mix(in srgb, var(--priority-color) 22%, var(--border)); border-radius: var(--status-badge-radius); overflow-wrap: anywhere; background: color-mix(in srgb, var(--priority-color) 9%, var(--surface)); color: color-mix(in srgb, var(--priority-color) 65%, var(--text)); font-size: var(--font-size-control); font-weight: 600; line-height: 18px; }
.integration-priority-badge[data-tone='danger'] { --priority-color: var(--danger); }
.integration-priority-badge[data-tone='warning'] { --priority-color: var(--warning); }
.integration-priority-badge[data-tone='success'] { --priority-color: var(--success); }
.integration-priority-badge[data-tone='info'] { --priority-color: var(--accent); }
@media (prefers-contrast: more) { .integration-priority-badge { border-color: currentColor; background: var(--surface); color: var(--text); } }
@media (forced-colors: active) { .integration-priority-badge { border-color: CanvasText; background: Canvas; color: CanvasText; } }
.integration-updated-at { min-width: 0; color: var(--muted); font-size: var(--font-size-control); font-variant-numeric: tabular-nums; }
.integration-updated-at time { display: grid; gap: 1px; overflow-wrap: anywhere; }
.integration-entity-tail { display: flex; min-width: 0; align-items: center; color: var(--muted); }
.integration-entity-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
.integration-empty-copy { margin: 0; padding: var(--space-6) var(--integration-row-padding-inline); color: var(--muted); font-size: var(--font-size-emphasis); line-height: var(--line-height-heading-sm); text-align: center; }
.integration-inline-error { margin: var(--integration-row-gap) var(--integration-row-padding-inline); padding: var(--space-2) var(--integration-row-padding-inline); border: 1px solid color-mix(in srgb, var(--integration-status-attention) 32%, var(--border)); border-radius: var(--integration-card-radius); background: var(--danger-soft); color: var(--integration-status-attention); font-size: var(--font-size-body); }
.integration-status-filter, .integration-assignee-filter, .integration-project-filter { display: flex; align-items: center; gap: var(--space-1); flex: none; }
.integration-status-filter label, .integration-assignee-filter label, .integration-project-filter label { flex: none; white-space: nowrap; color: var(--muted); font-size: var(--font-size-control); }
.integration-status-filter :deep([data-slot="select-trigger"]), .integration-assignee-filter :deep([data-slot="select-trigger"]), .integration-project-filter :deep([data-slot="select-trigger"]) { width: 160px; min-height: 28px; padding: 3px 8px; font-size: var(--font-size-body); }
.integration-assignee-filter :deep([data-slot="select-trigger"]) { width: 194px; }
.integration-project-filter :deep([data-slot="select-trigger"]) { width: 176px; }
.integration-view-toggle { display: inline-flex; flex: none; align-items: center; padding: 2px; border: 1px solid var(--border); border-radius: var(--control-radius); background: var(--surface); }
.integration-view-toggle button { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 0 8px; border: 0; border-radius: calc(var(--control-radius) - 2px); background: transparent; color: var(--muted); font: inherit; font-size: var(--font-size-control); cursor: pointer; white-space: nowrap; }
.integration-view-toggle button:hover { color: var(--text); }
.integration-view-toggle button.active { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.integration-view-toggle button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.integration-view-toggle button .app-icon { width: 13px; height: 13px; }
.integration-board { display: flex; align-items: flex-start; gap: var(--space-3); overflow-x: auto; padding: var(--space-3) var(--integration-row-padding-inline) var(--space-4); }
.integration-board-column { display: grid; flex: 1 0 272px; min-width: 260px; max-width: 360px; gap: var(--space-2); padding: var(--space-2); border: 1px solid var(--border-subtle, var(--border)); border-radius: var(--integration-card-radius); background: var(--surface-subtle); }
.integration-board-column-header { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding: 4px 6px; font-size: var(--font-size-body); }
.integration-board-column-header strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.integration-board-column-count { flex: none; min-width: 20px; padding: 0 6px; border-radius: 999px; background: var(--surface-muted); color: var(--muted); font-size: var(--font-size-caption); font-variant-numeric: tabular-nums; text-align: center; }
.integration-board-cards { display: grid; gap: var(--space-2); }
.integration-board-card { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface); min-width: 0; }
.integration-board-card:hover { border-color: var(--border-strong); }
.integration-board-card-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
.integration-board-project-badge { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 6px; border-radius: 4px; background: var(--surface-muted); color: var(--text-secondary); font-size: var(--font-size-micro); font-weight: 500; }
.integration-agent-badge { flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 6px; border: 0; border-radius: 999px; background: var(--surface-muted); color: var(--text-secondary); font: inherit; font-size: var(--font-size-micro); font-weight: 600; cursor: pointer; }
.integration-agent-badge[data-state='running'] { background: var(--accent-soft); color: var(--accent); }
.integration-agent-badge[data-state='waiting'] { background: color-mix(in srgb, var(--warning) 16%, transparent); color: var(--warning); }
.integration-agent-badge[data-state='error'] { background: var(--danger-soft); color: var(--danger); }
.integration-agent-badge:hover { text-decoration: underline; }
.integration-board-repo { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: var(--font-size-micro); font-variant-numeric: tabular-nums; }
.integration-board-card-title { display: block; padding: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: var(--font-size-body); font-weight: 500; line-height: 1.4; text-align: start; text-decoration: none; overflow-wrap: anywhere; cursor: pointer; }
.integration-board-card-title:hover { color: var(--accent); }
.integration-board-card-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding-top: 6px; border-top: 1px solid var(--border-subtle, var(--border)); }
.integration-board-card-status { display: flex; min-width: 0; align-items: center; }
.integration-board-card-actions { display: flex; align-items: center; gap: 2px; margin-inline-start: auto; }
.integration-board-empty { margin: 0; padding: 14px 8px; color: var(--muted); font-size: var(--font-size-caption); text-align: center; }
.integration-filter-hint { margin: 0; padding: var(--space-2) var(--integration-row-padding-inline); color: var(--muted); font-size: var(--font-size-control); border-bottom: 1px solid var(--integration-card-border); }
.integration-original-link { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 5px; color: var(--muted); }
.integration-original-link:hover { color: var(--accent); background: var(--accent-soft); }
.integration-original-link .app-icon { width: 14px; height: 14px; }
.integration-configuration-list { grid-template-columns: minmax(0, 1fr) auto; }
.integration-configuration-list .integration-entity { align-items: start; gap: 16px; padding: 16px 18px; }
.integration-configuration-list .integration-entity:hover { background: var(--surface-subtle); }
.integration-configuration-list .integration-entity-main { gap: 4px; }
.integration-configuration-list .integration-entity-title { min-height: 20px; }
.integration-configuration-list .integration-entity-title strong { font-size: var(--font-size-emphasis); font-weight: 600; }
.integration-configuration-list .integration-entity-body > small { font-size: var(--font-size-control); }
.integration-configuration-list .integration-details { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 24px; margin-top: 10px; }
.integration-configuration-list .integration-details > div { grid-template-columns: max-content minmax(0, 1fr); gap: 10px; align-items: baseline; }
.integration-configuration-list .integration-details dd { min-width: 0; }
.integration-configuration-list .integration-details a { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-decoration: none; }
.integration-configuration-list .integration-details a:hover { text-decoration: underline; }
.integration-configuration-list .integration-entity-tail:empty { display: none; }
.integration-configuration-list .integration-entity-actions { grid-column: 2; grid-row: 1; }
.integration-configuration-list .integration-entity-tail:not(:empty) { grid-column: 2; grid-row: 1; }
@container (max-width: 900px) {
  .integration-configuration-list .integration-details { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) { .integration-entity-toolbar { align-items: stretch; flex-direction: column; gap: 8px; } .integration-entity-toolbar > label { flex-basis: auto; min-height: 36px; } }
@media (max-width: 720px) {
  .integration-status-filter :deep([data-slot="select-trigger"]), .integration-assignee-filter :deep([data-slot="select-trigger"]), .integration-project-filter :deep([data-slot="select-trigger"]) { min-height: 36px; width: 100%; }
  .integration-status-filter, .integration-assignee-filter, .integration-project-filter { gap: 10px; }
  .integration-status-filter label, .integration-assignee-filter label, .integration-project-filter label { width: 36px; }
}
@container (max-width: 620px) {
  .integration-entities, .integration-entities.has-priority-column, .integration-entities.has-updated-column, .integration-entities.has-priority-column.has-updated-column { grid-template-columns: minmax(0, 1fr); }
  .integration-entity-columns, .integration-entity { grid-template-columns: var(--compact-columns); gap: 8px 10px; padding: 10px; }
  .integration-item-column { grid-column: 1 / -1; padding-inline-start: 28px; }
  .integration-actions-column { display: none; }
  .integration-entity-main { grid-column: 1 / -1; padding-inline-start: calc(var(--hierarchy-depth) * 10px); }
  .integration-entity-title strong { white-space: normal; overflow-wrap: anywhere; }
  .integration-entity-tail { justify-content: flex-start; }
  .integration-entity-tail :deep(.integration-status-badge-trigger) { flex-shrink: 1; min-width: 0; max-width: 100%; }
  .integration-entity-tail :deep(.entity-status) { flex-shrink: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
  .integration-entity-actions { grid-column: 1 / -1; justify-content: flex-end; }
  .integration-hierarchy-context .integration-updated-at, .integration-hierarchy-context .integration-entity-priority { display: none; }
  .integration-hierarchy-context .integration-entity-tail { grid-column: 1 / -2; padding-inline-start: 28px; }
  .integration-hierarchy-context .integration-entity-actions { grid-column: -2 / -1; grid-row: 2; }
  .integration-hierarchy-toggle { min-height: 28px; }
  .integration-original-link { width: 32px; height: 32px; }
  .integration-configuration-list .integration-entity { grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 14px; }
  .integration-configuration-list .integration-entity-main { grid-column: 1; }
  .integration-configuration-list .integration-entity-actions, .integration-configuration-list .integration-entity-tail:not(:empty) { grid-column: 1; grid-row: auto; padding-inline-start: 48px; justify-content: flex-start; }
  .integration-configuration-list :deep(.configuration-control) { flex-direction: row; flex-wrap: wrap; align-items: center; min-width: 0; gap: 8px 12px; }
}
</style>
