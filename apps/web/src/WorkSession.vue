<script setup lang="ts">
import type { IntegrationEntity, WorkSessionChange } from 'craft-hub'
import { workItemSourceKey } from 'craft-hub/work-items'
import { computed, ref } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { FormSelect } from './components/ui/select'
import { useI18n } from './i18n'
import { Icon } from './icons'
import { useWorkSessions } from './work-sessions'

const props = defineProps<{ item: IntegrationEntity, editable?: boolean }>()
const { locale } = useI18n()
const { snapshot, refresh } = useWorkSessions()
const busy = ref(false)
const notice = ref('')
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en
const key = computed(() => props.item.sourceRef && workItemSourceKey(props.item.sourceRef))
const link = computed(() => snapshot.value?.links?.find(entry => entry.workItem.sourceKey === key.value))
const session = computed(() => snapshot.value?.sessions?.find(entry => entry.harness === link.value?.target && entry.id === link.value.sessionId))
const label = computed(() => {
  const state = session.value?.state
  const states = {
    running: copy('执行中', 'Running'), waiting: copy('待确认', 'Waiting'), idle: copy('空闲', 'Idle'),
    completed: copy('已完成', 'Completed'), error: copy('异常', 'Error'), closed: copy('已关闭', 'Closed'),
  }
  return [link.value?.target === 'codex' ? 'Codex' : 'Paseo', state ? states[state] : copy('状态未知', 'Unknown')].join(' · ')
})
const choices = computed(() => (snapshot.value?.sessions ?? []).flatMap((entry) => {
  const target = entry.harness
  if (!entry.canOpenSession || (target !== 'codex' && target !== 'paseo') || snapshot.value?.links?.some(other => other.target === target && other.sessionId === entry.id))
    return []
  const destination: WorkSessionChange['session'] = { target, sessionId: entry.id }
  return [{ value: JSON.stringify(destination), destination, icon: target, label: [target, entry.title, entry.id.slice(0, 12)].join(' · ') }]
}))
async function change(value: string) {
  const sourceRef = props.item.sourceRef
  const choice = choices.value.find(option => option.value === value)
  if (!sourceRef || busy.value || (value && !choice))
    return
  busy.value = true
  notice.value = ''
  try {
    await api.changeWorkSession({ sourceRef, title: [...props.item.title].slice(0, 150).join(''), session: choice?.destination ?? null })
    await refresh()
  }
  catch { notice.value = copy('关联未保存，请刷新会话后重试。', 'Link not saved. Refresh sessions and retry.') }
  finally { busy.value = false }
}
async function open() {
  if (!link.value || busy.value)
    return
  busy.value = true
  notice.value = ''
  try {
    const { target, sessionId } = link.value
    const result = await api.openAgentTarget({ target, sessionId })
    if (result.mode !== 'session' || result.sessionId !== sessionId)
      notice.value = copy('仅打开了应用，未定位到会话。', 'Opened the app only.')
  }
  catch { notice.value = copy('会话打开失败', 'Could not open session') }
  finally { busy.value = false }
}
</script>

<template>
  <div v-if="editable || link" class="work-session" :class="{ editable }">
    <button v-if="link" type="button" :disabled="busy" :title="copy('返回会话', 'Return to session') + ' · ' + (session?.title ?? link.sessionId)" :data-state="session?.state" data-testid="item-agent-badge" @click.stop="open">
      <Icon :name="link.target" />{{ label }}
    </button>
    <template v-if="editable">
      <FormSelect model-value="" :options="choices" :disabled="busy || !choices.length" :placeholder="copy('关联已有 Agent 会话', 'Link existing Agent session')" :aria-label="copy('关联会话', 'Link session')" @update:model-value="change" />
      <UiButton v-if="link" variant="ghost" size="compact" :disabled="busy" @click="change('')">{{ copy('解除关联', 'Unlink') }}</UiButton>
      <UiButton variant="ghost" size="compact" :disabled="busy" @click="refresh">{{ copy('刷新会话', 'Refresh sessions') }}</UiButton>
    </template>
    <span v-if="notice" role="status">{{ notice }}</span>
  </div>
</template>

<style scoped>
.work-session { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
.work-session [data-testid="item-agent-badge"] { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); cursor: pointer; font-size: var(--font-size-caption); background: none; border: 0; white-space: nowrap; }
.work-session button > .app-icon { width: 15px; height: 15px; }
.work-session [data-state="error"] { color: var(--danger); }
.work-session [data-state="waiting"] { color: var(--warning); }
</style>
