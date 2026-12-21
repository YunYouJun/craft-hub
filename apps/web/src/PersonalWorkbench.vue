<script setup lang="ts">
import type { IntegrationEntity, PersonalWorkbenchHome, WorkbenchDomain, WorkbenchDomainsConfig, WorkbenchDomainView } from 'craft-hub'
import type { HomeWorkSource } from './personal-workbench'
import { computed, ref, watch } from 'vue'
import AgentProgressPanel from './AgentProgressPanel.vue'
import { api } from './api'
import { DialogShell } from './components/ui/dialog'
import { Button as UiButton } from './components/ui/button'
import { SkeletonList } from './components/ui/skeleton'
import { formatDisplayPath } from './display-path'
import { Icon } from './icons'
import { useI18n } from './i18n'
import MachineReadiness from './MachineReadiness.vue'
import { matchesWorkbenchDomainView, resolveIntegrationDomain, resolveProjectDomain } from './personal-workbench'
import { useWorkbenchStore } from './store'
import PersonalTools from './PersonalTools.vue'
import VisualIcon from './VisualIcon.vue'
import WorkbenchViewFrame from './WorkbenchViewFrame.vue'
import WorkHandoffDialog from './WorkHandoffDialog.vue'
import WorkItemsOverview from './WorkItemsOverview.vue'

const props = defineProps<{ refreshKey?: number }>()
const emit = defineEmits<{
  capture: []
  openActivity: []
  openProject: [projectId: string]
  openWorkspace: [workspaceId: string]
  openIntegration: [integrationId: string, viewId: string, scope?: 'global']
  openPluginWorkbench: [pluginId: string, workbenchId: string]
  openNavigation: []
  openSettings: []
  openDiagnostics: []
  openMarketplace: []
}>()
const store = useWorkbenchStore()
const { locale, t } = useI18n()
const zh = computed(() => locale.value === 'zh-CN')
const copy = (chinese: string, english: string) => zh.value ? chinese : english
const home = computed<PersonalWorkbenchHome>(() => store.settings?.settings['workbench.home'] ?? { tools: [] })
const domainConfig = computed<WorkbenchDomainsConfig>(() => home.value.workDomains ?? { activeView: 'all' })
const activeDomainView = computed<WorkbenchDomainView>(() => domainConfig.value.activeView ?? 'all')
const saving = ref(false)
const actionError = ref('')
const domainRulesOpen = ref(false)
const newPathPrefix = ref('')
const newPathDomain = ref<WorkbenchDomain>('work')
const domainOptions: ReadonlyArray<{ value: WorkbenchDomainView, zh: string, en: string }> = [
  { value: 'all', zh: '全部', en: 'All' },
  { value: 'work', zh: '工作', en: 'Work' },
  { value: 'personal', zh: '个人', en: 'Personal' },
]
const visibleProjects = computed(() => {
  const scopeId = store.activeOwnerScopeId
  const ids = new Set([
    ...store.unassignedProjects.map(project => project.id),
    ...store.allWorkspaces.filter(workspace => (workspace.ownerScopeId ?? 'personal') === scopeId).flatMap(workspace => workspace.members.map(member => member.projectId)),
  ])
  return store.projects.filter(project => ids.has(project.id))
})
const domainFilteredProjects = computed(() => visibleProjects.value.filter(
  project => matchesWorkbenchDomainView(resolveProjectDomain(project, domainConfig.value), activeDomainView.value),
))
const unclassifiedProjects = computed(() => visibleProjects.value.filter(
  project => resolveProjectDomain(project, domainConfig.value) === 'unclassified',
))
const integrationEntriesForRules = computed(() => {
  const seen = new Map<string, string>()
  for (const contribution of store.integrationContributions) {
    const view = contribution.views.find(candidate => candidate.scope !== 'project')
    if (view && !seen.has(contribution.id))
      seen.set(contribution.id, contribution.translations?.[locale.value]?.[view.title] ?? view.title)
  }
  return [...seen.entries()].map(([id, title]) => ({ id, title }))
})
const orderedProjects = computed(() => {
  const pins = home.value.pinnedProjectIds ?? []
  const priority = [...pins, ...store.recentProjectIds.filter(id => !pins.includes(id))]
  return [...domainFilteredProjects.value].sort((a, b) => {
    const left = priority.indexOf(a.id)
    const right = priority.indexOf(b.id)
    return (left < 0 ? Infinity : left) - (right < 0 ? Infinity : right) || a.name.localeCompare(b.name)
  })
})
const showAllProjects = ref(false)
const displayedProjects = computed(() => showAllProjects.value ? orderedProjects.value : orderedProjects.value.slice(0, 5))
async function saveWorkDomains(nextDomains: WorkbenchDomainsConfig): Promise<void> {
  if (saving.value || !store.settings)
    return
  saving.value = true
  actionError.value = ''
  try {
    await store.applySettings(await api.updateSettings({
      'workbench.home': { ...home.value, workDomains: nextDomains },
    }, store.settings.revision))
  }
  catch {
    actionError.value = copy('工作域设置未保存，请刷新后重试。', 'Domain settings were not saved. Reload settings and try again.')
  }
  finally {
    saving.value = false
  }
}
async function setActiveDomainView(view: WorkbenchDomainView): Promise<void> {
  if (view === activeDomainView.value)
    return
  handoffOpen.value = false
  handoffWork.value = undefined
  await saveWorkDomains({ ...domainConfig.value, activeView: view })
}
async function assignIntegrationDomain(integrationId: string, domain: WorkbenchDomain | 'unclassified'): Promise<void> {
  const nextIntegrations = { ...(domainConfig.value.integrations ?? {}) }
  if (domain === 'unclassified')
    delete nextIntegrations[integrationId]
  else
    nextIntegrations[integrationId] = domain
  await saveWorkDomains({ ...domainConfig.value, integrations: nextIntegrations })
}
async function assignProjectDomain(projectId: string, domain: WorkbenchDomain | 'unclassified'): Promise<void> {
  const nextProjects = { ...(domainConfig.value.projects ?? {}) }
  if (domain === 'unclassified')
    delete nextProjects[projectId]
  else
    nextProjects[projectId] = domain
  await saveWorkDomains({ ...domainConfig.value, projects: nextProjects })
}
async function addPathPrefixRule(): Promise<void> {
  const prefix = newPathPrefix.value.trim()
  if (!prefix)
    return
  const nextPrefixes = [...(domainConfig.value.pathPrefixes ?? []).filter(rule => rule.prefix !== prefix), { prefix, domain: newPathDomain.value }]
  newPathPrefix.value = ''
  await saveWorkDomains({ ...domainConfig.value, pathPrefixes: nextPrefixes })
}
async function removePathPrefixRule(prefix: string): Promise<void> {
  const nextPrefixes = (domainConfig.value.pathPrefixes ?? []).filter(rule => rule.prefix !== prefix)
  await saveWorkDomains({ ...domainConfig.value, pathPrefixes: nextPrefixes })
}
async function togglePin(projectId: string): Promise<void> {
  if (saving.value || !store.settings)
    return
  saving.value = true
  actionError.value = ''
  const pins = home.value.pinnedProjectIds ?? []
  const next = { ...home.value, pinnedProjectIds: pins.includes(projectId) ? pins.filter(id => id !== projectId) : [...pins, projectId] }
  try { await store.applySettings(await api.updateSettings({ 'workbench.home': next }, store.settings.revision)) }
  catch { actionError.value = copy('收藏未保存，请刷新设置后重试。', 'The pin was not saved. Reload settings and try again.') }
  finally { saving.value = false }
}
const addingProject = ref(false)
async function addProject(): Promise<void> {
  if (addingProject.value)
    return
  addingProject.value = true
  actionError.value = ''
  try {
    const path = window.craftHubDesktop?.selectProjectDirectory
      ? await window.craftHubDesktop.selectProjectDirectory(store.repositoriesRoot)
      : window.prompt(t('projectPath'))
    if (path)
      await store.addProject(path)
  }
  catch { actionError.value = copy('添加项目失败，请检查路径后重试。', 'Could not add the project. Check the path and try again.') }
  finally { addingProject.value = false }
}

const entries = computed(() => store.standaloneIntegrationViews.filter(view => view.scope !== 'project'))
const workspaces = computed(() => store.allWorkspaces.filter(workspace => (workspace.ownerScopeId ?? 'personal') === store.activeOwnerScopeId).slice(0, 4))
const diagnosticsCount = computed(() => store.workbenchDiagnostics?.summary?.errors ?? 0)
const todayLabel = computed(() => new Date().toLocaleDateString(locale.value, { month: 'long', day: 'numeric', weekday: 'short' }))
const scopeLabel = computed(() => store.activeOwnerScope?.name || (store.activeOwnerScopeId === 'personal' ? copy('个人空间', 'Personal') : store.activeOwnerScopeId))
const handoffOpen = ref(false)
const handoffProjectId = ref('')
const handoffWork = ref<{ source: HomeWorkSource, item: IntegrationEntity }>()
watch(activeDomainView, () => {
  handoffOpen.value = false
  handoffWork.value = undefined
})
function prepareHandoff(projectId = '', work?: { source: HomeWorkSource, item: IntegrationEntity }): void {
  handoffProjectId.value = projectId
  handoffWork.value = work
  handoffOpen.value = true
}
</script>

<template>
  <WorkbenchViewFrame :title="copy('首页', 'Home')" icon="builtin:hub" hide-heading>
    <div class="personal-home" data-testid="personal-workbench">
      <header class="home-masthead">
        <div class="home-masthead-copy">
          <h2>{{ copy('工作台', 'Workbench') }}</h2>
          <p>{{ todayLabel }} · {{ scopeLabel }}</p>
        </div>
        <div class="home-domain-controls">
          <div class="home-domain-switcher" role="tablist" :aria-label="copy('切换工作或个人视图', 'Switch work or personal view')" data-testid="workbench-domain-switcher">
            <button
              v-for="option in domainOptions"
              :key="option.value"
              type="button"
              role="tab"
              :aria-selected="activeDomainView === option.value"
              :class="{ active: activeDomainView === option.value }"
              :data-testid="`domain-view-${option.value}`"
              :disabled="saving || !store.settings"
              @click="setActiveDomainView(option.value)"
            >
              {{ copy(option.zh, option.en) }}
            </button>
          </div>
          <UiButton variant="ghost" size="compact" data-testid="open-domain-rules" :disabled="!store.settings" @click="domainRulesOpen = true">
            <Icon name="settings" />{{ copy('归类规则', 'Domain rules') }}
          </UiButton>
        </div>
      </header>
      <div class="home-work-column">
        <WorkItemsOverview compact tabbed :domain-view="activeDomainView" :domain-config="domainConfig" @capture="emit('capture')" :refresh-key="props.refreshKey" @prepare-handoff="work => prepareHandoff('', work)" @open-integration="(id, view, scope) => emit('openIntegration', id, view, scope)" @open-marketplace="emit('openMarketplace')" @assign-integration-domain="assignIntegrationDomain" />
        <AgentProgressPanel compact :domain-view="activeDomainView" :refresh-key="props.refreshKey" @open-activity="emit('openActivity')" @open-project="emit('openProject', $event)" @open-integration="(id, view) => emit('openIntegration', id, view, 'global')" />
      </div>

      <aside class="home-support-column" :aria-label="copy('项目与工具', 'Projects and tools')">
        <MachineReadiness :refresh-key="props.refreshKey" />
        <section class="home-card home-projects">
          <div class="home-section-heading"><h2>{{ copy('常用项目', 'Projects') }}</h2><button v-if="store.hostEnvironment.capabilities.localProjectDirectories" class="home-text-button" :disabled="addingProject" @click="addProject"><Icon name="plus" />{{ copy('添加项目', 'Add project') }}</button></div>
          <SkeletonList v-if="['idle', 'loading'].includes(store.projectsLoadState) && !displayedProjects.length" class="home-project-skeleton" :label="copy('正在读取项目…', 'Loading projects…')" icon />
          <p v-else-if="store.projectsLoadState === 'error'" class="home-error" role="alert">{{ copy('项目未载入。', 'Projects could not be loaded.') }}<button class="home-text-button" @click="store.loadProjects()">{{ copy('重试', 'Retry') }}</button></p>
          <div v-else-if="!displayedProjects.length" class="home-empty"><Icon name="folder" /><strong>{{ copy('把项目放到工作台', 'Bring your projects here') }}</strong><p>{{ copy('添加本机项目，或从工作区订阅中导入。', 'Add a local project or import a workspace subscription.') }}</p></div>
          <div class="home-project-list motion-reveal-list"><div v-for="project in displayedProjects" :key="project.id" class="home-project-row">
            <button class="home-project-open" :title="project.path" @click="emit('openProject', project.id)"><span class="home-project-icon"><VisualIcon :icon="project.icon" fallback="folder" /></span><span><strong>{{ project.name }}</strong><small>{{ formatDisplayPath(project.path) }}</small></span></button>
            <button class="home-icon-button" :aria-label="`${copy('准备交接', 'Prepare handoff')} ${project.name}`" @click="prepareHandoff(project.id)"><Icon name="copy" /></button>
            <button class="home-pin" :class="{ pinned: home.pinnedProjectIds?.includes(project.id) }" :disabled="saving || !store.settings" :aria-pressed="home.pinnedProjectIds?.includes(project.id) ?? false" :aria-label="`${home.pinnedProjectIds?.includes(project.id) ? copy('取消收藏', 'Unpin') : copy('收藏', 'Pin')} ${project.name}`" @click="togglePin(project.id)"><Icon :name="home.pinnedProjectIds?.includes(project.id) ? 'starFilled' : 'star'" /></button>
          </div></div>
          <button v-if="orderedProjects.length > 5" class="home-text-button home-show-projects" @click="showAllProjects = !showAllProjects">{{ showAllProjects ? copy('收起项目', 'Show fewer projects') : copy('查看全部项目', 'Show all projects') }}<Icon name="arrowDown" /></button>
          <div v-if="activeDomainView !== 'all' && unclassifiedProjects.length" class="home-unclassified-hint" data-testid="unclassified-projects-hint">
            <span>{{ copy(`${unclassifiedProjects.length} 个项目尚未归类`, `${unclassifiedProjects.length} unclassified projects`) }}</span>
            <button class="home-text-button" @click="domainRulesOpen = true">{{ copy('去归类', 'Classify') }}</button>
          </div>
          <div v-if="workspaces.length" class="home-workspaces"><span>{{ copy('工作区', 'Workspaces') }}</span><button v-for="workspace in workspaces" :key="workspace.id" @click="emit('openWorkspace', workspace.id)"><VisualIcon :icon="workspace.icon" fallback="workspace" />{{ workspace.name }}<Icon name="arrowRight" /></button></div>
          <p v-if="actionError" class="home-error" role="alert">{{ actionError }}</p>
        </section>
        <PersonalTools compact :domain-view="activeDomainView" @open-navigation="emit('openNavigation')" />
      </aside>

      <section v-if="store.pluginWorkbenches.length || entries.length" class="home-integrations"><div class="home-section-heading"><h2>{{ copy('已接入的工作台', 'Connected workbenches') }}</h2><button class="home-text-button" @click="emit('openMarketplace')">{{ copy('管理插件', 'Manage plugins') }}<Icon name="arrowRight" /></button></div><div class="home-entry-grid">
        <button v-for="workbench in store.pluginWorkbenches" :key="`${workbench.pluginId}:${workbench.id}`" @click="emit('openPluginWorkbench', workbench.pluginId, workbench.id)"><VisualIcon :icon="workbench.icon" fallback="workspace" /><span><strong>{{ workbench.title }}</strong><small>{{ workbench.pluginName }}</small></span><Icon name="arrowRight" /></button>
        <button v-for="view in entries" :key="`${view.integrationId}:${view.id}`" @click="emit('openIntegration', view.integrationId, view.id)"><VisualIcon :icon="view.icon" fallback="list" /><span><strong>{{ view.title }}</strong><small>{{ view.providerId }}</small></span><Icon name="arrowRight" /></button>
      </div></section>
      <footer class="home-status"><strong>{{ copy('工作台状态', 'Workbench status') }}</strong><span>{{ store.workbenchDiagnosticsError ? copy('诊断未载入，请重试', 'Diagnostics could not be loaded. Retry in diagnostics.') : store.workbenchDiagnostics.checkedAt ? (diagnosticsCount ? copy('有诊断需要处理', 'Diagnostics need attention') : copy('诊断已载入', 'Diagnostics loaded')) : copy('打开诊断查看连接与配置', 'Open diagnostics to check connections and configuration') }}</span><button class="home-text-button" @click="emit('openSettings')"><Icon name="settings" />{{ copy('配置', 'Settings') }}</button><button class="home-text-button" @click="emit('openDiagnostics')"><Icon name="chart" />{{ copy('诊断', 'Diagnostics') }}</button></footer>
    </div>
  </WorkbenchViewFrame>

  <WorkHandoffDialog v-model:open="handoffOpen" :initial-project-id="handoffProjectId" :work="handoffWork" :projects="visibleProjects" />

  <DialogShell v-model:open="domainRulesOpen" layout="panel" content-class="dialog-content domain-rules-dialog" data-testid="domain-rules-dialog">
    <template #title>{{ copy('工作 / 个人归类规则', 'Work / personal domain rules') }}</template>
    <template #description>{{ copy('显式归类待办来源、本机项目和目录前缀；规则保存在本机设置中。', 'Explicitly classify work sources, local projects, and path prefixes. Rules stay in local settings.') }}</template>
    <div class="domain-rules-body">
      <section v-if="integrationEntriesForRules.length" class="domain-rules-section">
        <h3>{{ copy('任务来源', 'Work sources') }}</h3>
        <div v-for="entry in integrationEntriesForRules" :key="entry.id" class="domain-rule-row">
          <span class="domain-rule-label"><strong>{{ entry.title }}</strong><small>{{ entry.id }}</small></span>
          <select :value="resolveIntegrationDomain(entry.id, domainConfig)" :disabled="saving" :aria-label="entry.title" @change="assignIntegrationDomain(entry.id, ($event.target as HTMLSelectElement).value as WorkbenchDomain | 'unclassified')">
            <option value="unclassified">{{ copy('未归类', 'Unclassified') }}</option>
            <option value="work">{{ copy('工作', 'Work') }}</option>
            <option value="personal">{{ copy('个人', 'Personal') }}</option>
          </select>
        </div>
      </section>
      <section v-if="visibleProjects.length" class="domain-rules-section">
        <h3>{{ copy('本机项目', 'Local projects') }}</h3>
        <div v-for="project in visibleProjects" :key="project.id" class="domain-rule-row">
          <span class="domain-rule-label"><strong>{{ project.name }}</strong><small>{{ formatDisplayPath(project.path) }}</small></span>
          <select :value="resolveProjectDomain(project, domainConfig)" :disabled="saving" :aria-label="project.name" @change="assignProjectDomain(project.id, ($event.target as HTMLSelectElement).value as WorkbenchDomain | 'unclassified')">
            <option value="unclassified">{{ copy('未归类', 'Unclassified') }}</option>
            <option value="work">{{ copy('工作', 'Work') }}</option>
            <option value="personal">{{ copy('个人', 'Personal') }}</option>
          </select>
        </div>
      </section>
      <section class="domain-rules-section">
        <h3>{{ copy('目录前缀规则', 'Path prefix rules') }}</h3>
        <div v-for="rule in (domainConfig.pathPrefixes ?? [])" :key="rule.prefix" class="domain-rule-row">
          <span class="domain-rule-label"><strong>{{ rule.prefix }}</strong><small>{{ rule.domain === 'work' ? copy('工作', 'Work') : copy('个人', 'Personal') }}</small></span>
          <UiButton variant="ghost" size="compact" :disabled="saving" @click="removePathPrefixRule(rule.prefix)">{{ copy('移除', 'Remove') }}</UiButton>
        </div>
        <form class="domain-prefix-form" @submit.prevent="addPathPrefixRule">
          <input v-model="newPathPrefix" type="text" :placeholder="copy('例如 ~/repos/github.com', 'e.g. ~/repos/github.com')" :aria-label="copy('目录前缀', 'Path prefix')">
          <select v-model="newPathDomain" :aria-label="copy('归类为', 'Classify as')">
            <option value="work">{{ copy('工作', 'Work') }}</option>
            <option value="personal">{{ copy('个人', 'Personal') }}</option>
          </select>
          <UiButton type="submit" size="compact" :disabled="saving || !newPathPrefix.trim()">{{ copy('添加', 'Add') }}</UiButton>
        </form>
      </section>
    </div>
    <template #footer>
      <UiButton variant="primary" @click="domainRulesOpen = false">{{ copy('完成', 'Done') }}</UiButton>
    </template>
  </DialogShell>
</template>

<style scoped>
.personal-home { display: grid; gap: 16px; min-width: 0; }
.home-masthead { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 2px; }
.home-domain-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.home-domain-switcher { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: var(--control-radius); background: var(--surface-subtle); }
.home-domain-switcher button { min-height: 26px; padding: 0 11px; border: 0; border-radius: calc(var(--control-radius) - 2px); background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
.home-domain-switcher button.active { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: var(--control-shadow); }
.home-domain-switcher button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.home-unclassified-hint { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; padding: 6px 10px; border-radius: 8px; background: var(--surface-subtle); color: var(--muted); font-size: 12px; }
.domain-rules-body { display: grid; gap: 18px; }
.domain-rules-section { display: grid; gap: 8px; }
.domain-rules-section h3 { margin: 0; font-size: 13px; font-weight: 600; }
.domain-rule-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 0; border-top: 1px solid var(--border); }
.domain-rule-label { display: grid; min-width: 0; flex: 1; }
.domain-rule-label strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.domain-rule-label small { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.domain-rule-row select, .domain-prefix-form select, .domain-prefix-form input { height: var(--control-height-compact); border: 1px solid var(--border); border-radius: var(--control-radius); padding: 0 8px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; }
.domain-prefix-form { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 6px; }
.domain-prefix-form input { flex: 1 1 200px; min-width: 0; }
.home-masthead-copy h2 { margin: 0; font-size: var(--page-title-size); font-weight: 650; line-height: var(--page-title-line-height); letter-spacing: -.02em; color: var(--text); }
.home-masthead-copy p { margin: 3px 0 0; color: var(--muted); font-size: var(--font-size-control); line-height: var(--line-height-control); }
.home-support-column { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 16px; min-width: 0; }
.home-support-column > :deep(.machine-readiness) { grid-column: 1 / -1; }
.home-card, .home-integrations { min-width: 0; border: 1px solid var(--border); border-radius: var(--panel-radius); padding: 0 16px 8px; background: var(--surface); box-shadow: var(--surface-shadow); }
.home-work-column { min-width: 0; }
.home-section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 46px; border-bottom: 1px solid var(--border); }
.home-section-heading h2 { margin: 0; font-size: 14px; font-weight: 600; line-height: 20px; }
.home-text-button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 28px; border: 0; border-radius: 4px; padding: 3px 0; background: none; color: var(--accent); font: inherit; font-size: var(--font-size-control); cursor: pointer; }
.home-text-button:hover { text-decoration: underline; }
.home-text-button > .app-icon { flex: none; width: 14px; height: 14px; }
.home-text-button:disabled, .home-icon-button:disabled { opacity: .55; cursor: default; }
.home-icon-button, .home-pin { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: var(--control-radius); color: var(--muted); background: transparent; cursor: pointer; }
.home-icon-button > .app-icon, .home-pin > .app-icon { width: 15px; height: 15px; }
.home-icon-button:hover, .home-pin:hover { background: var(--surface-hover); color: var(--text); }
.home-pin.pinned { color: var(--accent); }
.home-pin:disabled { opacity: .5; cursor: default; }
.home-text-button:focus-visible, .home-icon-button:focus-visible, .home-pin:focus-visible, .home-project-open:focus-visible, .home-work-item:focus-visible, .home-workspaces > button:focus-visible, .home-entry-grid > button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.home-project-list { display: grid; padding-block: 4px; }
.home-project-skeleton { --skeleton-row-height: 48px; --skeleton-row-padding: 6px 0; }
.home-project-row { position: relative; display: flex; align-items: center; min-width: 0; min-height: 50px; gap: 2px; margin-inline: -8px; padding-inline: 8px; border-radius: 9px; transition: background-color var(--motion-duration-fast) var(--motion-ease-standard); }
.home-project-row + .home-project-row::before { content: ''; position: absolute; top: 0; right: 8px; left: 8px; border-top: 1px solid var(--border); transition: opacity var(--motion-duration-fast) var(--motion-ease-standard); }
.home-project-row:hover, .home-project-row:focus-within { background: var(--surface-hover); }
.home-project-row:is(:hover, :focus-within)::before, .home-project-row:is(:hover, :focus-within) + .home-project-row::before { opacity: 0; }
.home-project-open { display: flex; flex: 1; gap: 8px; align-items: center; min-width: 0; min-height: 48px; padding: 6px 4px 6px 0; border: 0; border-radius: 4px; background: none; text-align: left; color: var(--text); cursor: pointer; font: inherit; }
.home-project-icon { display: flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; color: var(--muted); }
.home-project-icon :deep(.app-icon) { width: 18px; height: 18px; }
.home-project-open > span:last-child { flex: 1; min-width: 0; }
.home-project-open strong, .home-project-open small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-project-open strong { font-size: 14px; font-weight: 500; line-height: 20px; }
.home-project-open small { margin-top: 1px; font-size: 12px; line-height: 16px; color: var(--muted); }
.home-show-projects { width: 100%; margin-block: 4px; }
.home-workspaces { display: grid; grid-template-columns: 1fr; margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border); }
.home-workspaces > span { margin-bottom: 2px; color: var(--muted); font-size: 12px; font-weight: 500; line-height: 18px; }
.home-workspaces > button, .home-entry-grid > button { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 38px; padding: 6px 8px; border: 0; border-radius: 8px; background: none; color: var(--text); text-align: left; font: inherit; font-size: 14px; cursor: pointer; }
.home-workspaces > button + button { border-top: 1px solid var(--border); border-radius: 0; }
.home-workspaces > button:hover { background: var(--surface-subtle); }
.home-workspaces > button :deep(.app-icon) { flex: none; width: 16px; height: 16px; color: var(--muted); }
.home-workspaces > button > .app-icon:last-child { margin-left: auto; width: 13px; height: 13px; }
.home-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 22px 0; color: var(--muted); }
.home-empty > .app-icon { width: 24px; height: 24px; color: var(--muted); }
.home-empty strong { color: var(--text); font-size: var(--font-size-emphasis); font-weight: 500; }
.home-empty p { margin: 0; max-width: 340px; font-size: var(--font-size-caption); line-height: 1.7; }
.home-hint, .home-error, .home-preview-note { margin: 8px 0; font-size: var(--font-size-caption); line-height: 1.6; color: var(--muted); overflow-wrap: anywhere; }
.home-error { color: var(--danger); }
.home-hint .home-text-button, .home-error .home-text-button { margin-left: 6px; }
.home-source-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 34px; padding: 2px 0 6px; }
.home-source-heading > strong { color: var(--muted); font-size: var(--font-size-caption); font-weight: 600; line-height: 18px; }
.home-work-source { border-top: 1px solid var(--border); padding-top: 10px; }
.home-work-source + .home-work-source { margin-top: 16px; }
.home-work-row { display: flex; align-items: center; gap: 6px; min-height: 56px; border-top: 1px solid var(--border); }
.home-work-row:hover { background: var(--surface-subtle); }
.home-work-item { display: flex; flex: 1; align-items: center; gap: 10px; min-width: 0; min-height: 56px; padding: 9px 0; border: 0; border-radius: 4px; text-align: left; background: none; color: var(--text); font: inherit; font-size: var(--font-size-body); cursor: pointer; }
.home-work-item > .app-icon { flex: none; width: 16px; height: 16px; color: var(--muted); }
.home-work-item > .app-icon:last-child { width: 13px; height: 13px; }
.home-work-item > span { flex: 1; min-width: 0; }
.home-work-item strong { display: block; font-weight: 500; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-work-item small { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 3px; color: var(--muted); font-size: var(--font-size-caption); line-height: 16px; }
.home-entry-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 10px; padding: 12px 0 10px; }
.home-entry-grid > button { min-height: 56px; border: 1px solid var(--border); border-radius: 11px; padding: 12px 14px; background: var(--surface-subtle); transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease; }
.home-entry-grid > button:hover { background: var(--surface); border-color: var(--border-strong); box-shadow: var(--surface-shadow); transform: translateY(-1px); }
.home-entry-grid > button > .visual-icon { flex: none; width: 28px; height: 28px; }
.home-entry-grid > button :deep(.visual-icon-emoji) { font-size: 22px; }
.home-entry-grid > button :deep(.app-icon) { flex: none; width: 18px; height: 18px; color: var(--muted); }
.home-entry-grid > button > .app-icon:last-child { margin-left: auto; width: 13px; height: 13px; }
.home-entry-grid > button > span:nth-child(2) { flex: 1; min-width: 0; }
.home-entry-grid strong, .home-entry-grid small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home-entry-grid strong { font-size: 14px; font-weight: 500; line-height: 20px; }
.home-entry-grid small { margin-top: 1px; color: var(--muted); font-size: 12px; line-height: 16px; }
.home-status { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface-subtle); padding: 10px 16px; font-size: var(--font-size-caption); }
.home-status > strong { font-weight: 500; }
.home-status > span { flex: 1; color: var(--muted); }
.home-status > button { flex: none; }
.home-handoff-form { display: grid; gap: 14px; }
.home-handoff-form label { display: grid; gap: 6px; font-size: var(--font-size-body); }
.home-handoff-preview { resize: vertical; font-size: var(--font-size-control) !important; line-height: 1.6; }
.home-handoff-tools { display: flex; flex-wrap: wrap; gap: 16px; }
@media (min-width: 1080px) {
  .personal-home { grid-template-columns: minmax(0, 1.55fr) minmax(320px, 0.92fr); gap: 20px; align-items: start; }
  .home-masthead, .home-integrations, .home-status { grid-column: 1 / -1; }
  .home-support-column { grid-template-columns: minmax(0, 1fr); gap: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .home-project-row, .home-project-row + .home-project-row::before, .home-entry-grid > button { transition: none; }
  .home-entry-grid > button:hover { transform: none; }
}
@media (max-width: 767.9px), (pointer: coarse) { .home-tool-editor input, .home-tool-editor select, .home-handoff-form select, .home-handoff-form textarea { font-size: 16px; } }
@media (max-width: 680px) { .home-support-column { grid-template-columns: 1fr; } }
@media (max-width: 600px) { .home-card, .home-integrations { padding-inline: 12px; } .home-status { gap: 10px; padding: 10px 12px; } .home-status > span { flex-basis: calc(100% - 120px); } }
</style>
