<script setup lang="ts">
import type { WorkbenchDomainView } from 'craft-hub'
import { computed, ref } from 'vue'
import AgentProgressPanel from './AgentProgressPanel.vue'
import { api } from './api'
import { FormSelect } from './components/ui/select'
import { useI18n } from './i18n'
import { useWorkbenchStore } from './store'
import WorkbenchViewFrame from './WorkbenchViewFrame.vue'

defineProps<{ refreshKey?: number }>()
const emit = defineEmits<{
  openProject: [projectId: string]
  openIntegration: [integrationId: string, viewId: string, scope?: 'global']
}>()

const store = useWorkbenchStore()
const { locale } = useI18n()
const copy = (zh: string, en: string): string => locale.value === 'zh-CN' ? zh : en
const home = computed(() => store.settings?.settings['workbench.home'] ?? { tools: [] })
const domainView = computed<WorkbenchDomainView>(() => home.value.workDomains?.activeView ?? 'all')
const selectedProjectId = ref('')
const savingDomain = ref(false)
const noProjectValue = '__craft_hub_no_project__'

const projectOptions = computed(() => [
  { value: noProjectValue, label: copy('仅打开应用', 'App only') },
  ...store.projects.map(project => ({ value: project.id, label: project.name })),
])
const projectSelection = computed({
  get: () => selectedProjectId.value || noProjectValue,
  set: (value: string) => { selectedProjectId.value = value === noProjectValue ? '' : value },
})

const domainOptions: ReadonlyArray<{ value: WorkbenchDomainView, zh: string, en: string }> = [
  { value: 'all', zh: '全部', en: 'All' },
  { value: 'work', zh: '工作', en: 'Work' },
  { value: 'personal', zh: '个人', en: 'Personal' },
]

async function setDomainView(view: WorkbenchDomainView): Promise<void> {
  if (!store.settings || savingDomain.value || domainView.value === view)
    return
  savingDomain.value = true
  try {
    const nextHome = {
      ...home.value,
      workDomains: {
        ...home.value.workDomains,
        activeView: view,
      },
    }
    await store.applySettings(await api.updateSettings({ 'workbench.home': nextHome }, store.settings.revision))
  }
  finally {
    savingDomain.value = false
  }
}
</script>

<template>
  <WorkbenchViewFrame :title="copy('任务进度', 'Activity')" icon="builtin:terminal">
    <div class="activity-workbench" data-testid="agent-activity-workbench">
      <div class="activity-toolbar">
        <div class="domain-switcher" role="tablist" :aria-label="copy('工作域视图', 'Domain view')" data-testid="activity-domain-switcher">
          <button
            v-for="option in domainOptions"
            :key="option.value"
            type="button"
            role="tab"
            :aria-selected="domainView === option.value"
            :class="{ active: domainView === option.value }"
            :disabled="savingDomain"
            @click="setDomainView(option.value)"
          >
            {{ copy(option.zh, option.en) }}
          </button>
        </div>
        <label class="activity-project-picker">
          <span>{{ copy('拉起目标项目', 'Target project') }}</span>
          <FormSelect v-model="projectSelection" :options="projectOptions" />
        </label>
      </div>
      <AgentProgressPanel
        :domain-view="domainView"
        :refresh-key="refreshKey"
        :selected-project-id="selectedProjectId || undefined"
        @open-project="emit('openProject', $event)"
        @open-integration="(id, view) => emit('openIntegration', id, view, 'global')"
      />
    </div>
  </WorkbenchViewFrame>
</template>

<style scoped>
.activity-workbench { display: grid; gap: 16px; min-width: 0; }
.activity-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.domain-switcher { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: var(--control-radius); background: var(--surface-subtle); }
.domain-switcher button { min-height: 28px; padding: 0 12px; border: 0; border-radius: calc(var(--control-radius) - 2px); background: transparent; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; }
.domain-switcher button.active { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: var(--control-shadow); }
.domain-switcher button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.activity-project-picker { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
.activity-project-picker :deep([data-slot='select-trigger']) { min-width: 180px; }
</style>
