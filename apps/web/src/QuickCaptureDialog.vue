<script setup lang="ts">
import type { CaptureDraft, IntegrationConnectionStatus, IntegrationEntity, IntegrationEntityPage } from 'craft-hub'
import { useLocalStorage } from '@vueuse/core'
import { computed, nextTick, onUnmounted, ref, useId, watch } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { DialogShell } from './components/ui/dialog'
import { Icon } from './icons'
import { useI18n } from './i18n'
import { captureDueInstant, localDateTime, parseQuickCapture } from './quick-capture'

const props = defineProps<{ open: boolean, seed?: { id: number, title: string, notes?: string } }>()
const emit = defineEmits<{ 'update:open': [value: boolean], saved: [], connect: [] }>()
const { locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en
const formId = useId()
const text = useLocalStorage('craft-hub-capture-text', '')
const captureInput = ref<HTMLTextAreaElement>()
const preferredLists = useLocalStorage<Record<string, string>>('craft-hub-capture-lists', {})
const initialDraft = parseQuickCapture(text.value, [])
const draft = useLocalStorage<CaptureDraft>('craft-hub-capture-draft', initialDraft)
let previewFields = { title: initialDraft.title, listId: initialDraft.listId }
const connection = ref<IntegrationConnectionStatus>()
const connectionVerified = ref(false)
const lists = ref<Array<{ id: string, title: string }>>([])
const loading = ref(false)
const saving = ref(false)
const analyzing = ref(false)
const aiAvailable = ref(false)
const shortcutRegistered = ref<boolean>()
const error = ref('')
const saved = ref('')
const seedNotice = ref('')
const lastAppliedSeedId = ref(0)
let suppressNextPreview = false
const ownerAccount = useLocalStorage('craft-hub-capture-owner', '')
const attempt = useLocalStorage('craft-hub-capture-attempt', { id: '', fingerprint: '' }, { flush: 'sync' })
let generation = 0
const busy = computed(() => saving.value || analyzing.value)
const selectedList = computed(() => lists.value.find(list => list.id === draft.value.listId))
const writable = computed(() => connection.value?.connected && connection.value.capabilities?.create && !!connection.value.session?.cacheKey)
const disabled = computed(() => busy.value || loading.value || !writable.value || !draft.value.title.trim() || !selectedList.value)

function focusInput(event: Event): void {
  event.preventDefault()
  void nextTick(() => captureInput.value?.focus())
}

function preview(): void {
  if (suppressNextPreview)
    return
  const parsed = parseQuickCapture(text.value, lists.value)
  draft.value = { ...parsed, listId: parsed.listId ?? draft.value.listId }
  previewFields = { title: draft.value.title, listId: draft.value.listId }
  seedNotice.value = ''
  saved.value = ''
  error.value = ''
}
watch(text, preview, { flush: 'sync' })
watch(draft, () => { saved.value = '' }, { deep: true, flush: 'sync' })

function applySeedIfPresent(): void {
  const incoming = props.seed
  if (!incoming || incoming.id === lastAppliedSeedId.value)
    return
  lastAppliedSeedId.value = incoming.id
  const title = incoming.title.trim().slice(0, 500)
  const notes = incoming.notes?.trim().slice(0, 2000) ?? ''
  if (!title)
    return
  const hasExistingDraft = Boolean(
    text.value.trim()
    || draft.value.title.trim()
    || draft.value.notes.trim()
    || attempt.value.id,
  )
  if (hasExistingDraft) {
    seedNotice.value = copy(
      '已有未保存草稿，未覆盖原内容。',
      'Existing unsaved draft preserved; new item was not overwritten.',
    )
    return
  }
  seedNotice.value = ''
  saved.value = ''
  error.value = ''
  suppressNextPreview = true
  text.value = title
  suppressNextPreview = false
  const parsed = parseQuickCapture(title, lists.value)
  draft.value = {
    ...parsed,
    listId: parsed.listId ?? draft.value.listId,
    notes,
  }
  previewFields = { title: draft.value.title, listId: draft.value.listId }
}

function readPendingAttempt(): { accountId?: string, listId?: string } | null {
  if (!attempt.value.id || !attempt.value.fingerprint)
    return null
  try {
    const parsed = JSON.parse(attempt.value.fingerprint) as { accountId?: unknown, listId?: unknown }
    return {
      accountId: typeof parsed.accountId === 'string' ? parsed.accountId : undefined,
      listId: typeof parsed.listId === 'string' ? parsed.listId : undefined,
    }
  }
  catch {
    return null
  }
}

async function load(): Promise<void> {
  const version = ++generation
  connectionVerified.value = false
  connection.value = undefined
  lists.value = []
  loading.value = true
  error.value = ''
  try {
    const status = await api.invokeIntegrationAction<IntegrationConnectionStatus>('yunlefun-todo', 'connection', { locale: locale.value })
    if (version !== generation) return
    connection.value = status
    if (status.connected && status.session?.cacheKey) {
      const account = status.session.cacheKey
      const pendingAttempt = readPendingAttempt()
      if (ownerAccount.value !== account) {
        saved.value = ''
        draft.value.listId = null
        previewFields.listId = null
        if (attempt.value.fingerprint && (!pendingAttempt || pendingAttempt.accountId !== account))
          attempt.value = { id: '', fingerprint: '' }
        ownerAccount.value = account
      }
      const page = await api.invokeIntegrationAction<IntegrationEntityPage>('yunlefun-todo', 'tasks', { locale: locale.value, captureAccountKey: account })
      if (version !== generation) return
      lists.value = page.collections ?? []
      const retryListId = pendingAttempt?.accountId === account
        ? lists.value.find(list => list.id === pendingAttempt.listId)?.id
        : undefined
      if (retryListId && !lists.value.some(list => list.id === draft.value.listId)) {
        draft.value.listId = retryListId
        previewFields.listId = retryListId
      }
      else {
        const parsed = parseQuickCapture(text.value, lists.value)
        if (parsed.listId) {
          // Newly loaded lists can resolve a typed hashtag, while reviewed fields keep their edits.
          if (draft.value.title === previewFields.title) {
            draft.value.title = parsed.title
            previewFields.title = parsed.title
          }
          if (draft.value.listId === previewFields.listId) {
            draft.value.listId = parsed.listId
            previewFields.listId = parsed.listId
          }
        }
      }
      const preferred = preferredLists.value[account]
      if (!lists.value.some(list => list.id === draft.value.listId)) {
        draft.value.listId = retryListId
          ?? lists.value.find(list => list.id === preferred)?.id
          ?? lists.value.find(list => /^(任务|Tasks|收件箱|Inbox)$/i.test(list.title))?.id
          ?? lists.value[0]?.id
          ?? null
        previewFields.listId = draft.value.listId
      }
      connectionVerified.value = true
    }
    else {
      saved.value = ''
      draft.value.listId = null
      previewFields.listId = null
      ownerAccount.value = ''
      connectionVerified.value = true
    }
  }
  catch {
    if (version === generation) {
      saved.value = ''
      connectionVerified.value = false
      connection.value = undefined
      lists.value = []
      error.value = copy('无法读取云乐坊连接或清单，请刷新重试。', 'Could not read the YunLeFun connection or lists. Refresh to retry.')
    }
  }
  finally { if (version === generation) loading.value = false }
}
async function analyze(): Promise<void> {
  if (!text.value.trim() || busy.value) return
  analyzing.value = true
  error.value = ''
  const version = generation
  try {
    const result = await api.parseCapture({ text: text.value, localNow: localDateTime(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, lists: lists.value, locale: locale.value })
    if (version === generation) draft.value = { ...result, listId: result.listId ?? draft.value.listId }
  }
  catch { error.value = copy('AI 理解暂不可用。已保留草稿，你可以编辑后直接保存。', 'AI is unavailable. Your draft is preserved; edit it and save directly.') }
  finally { analyzing.value = false }
}
async function save(): Promise<void> {
  if (disabled.value) return
  saving.value = true
  error.value = ''
  try {
    const dueAt = captureDueInstant(draft.value.dueLocal ?? '')
    const accountId = connection.value!.session!.cacheKey!
    const payload = { accountId, listId: draft.value.listId, title: draft.value.title, notes: draft.value.notes, important: draft.value.important, ...(dueAt ? { dueDate: draft.value.dueLocal!.slice(0, 10), ...(draft.value.remind ? { reminderAt: dueAt } : {}) } : {}) }
    const fingerprint = JSON.stringify(payload)
    if (attempt.value.fingerprint !== fingerprint || !attempt.value.id)
      attempt.value = { id: crypto.randomUUID(), fingerprint }
    const item = await api.invokeIntegrationAction<IntegrationEntity>('yunlefun-todo', 'create', { ...payload, requestId: attempt.value.id }, undefined, true)
    attempt.value = { id: '', fingerprint: '' }
    ownerAccount.value = accountId
    preferredLists.value = { ...preferredLists.value, [accountId]: draft.value.listId! }
    const listTitle = selectedList.value!.title
    text.value = ''
    draft.value = { ...parseQuickCapture('', lists.value), listId: draft.value.listId }
    seedNotice.value = ''
    saved.value = copy(`已保存到「${listTitle}」：${item.title}`, `Saved to ${listTitle}: ${item.title}`)
    emit('saved')
  }
  catch (caught) {
    error.value = caught instanceof Error && caught.message === 'Invalid local date'
      ? copy('截止时间无效，请调整后保存。', 'Invalid due date. Adjust it before saving.')
      : copy('保存未确认，草稿已保留。请刷新连接，再重试同一草稿。', 'Save was not confirmed; your draft is preserved. Refresh the connection, then retry the same draft.')
  }
  finally { saving.value = false }
}
watch(() => [props.open, props.seed?.id] as const, ([open]) => {
  if (open) {
    applySeedIfPresent()
    void load()
    void api.workAssistantStatus().then(status => aiAvailable.value = status.available).catch(() => { aiAvailable.value = false })
    void window.craftHubDesktop?.quickCaptureStatus?.().then(status => shortcutRegistered.value = status.registered)
  }
  else {
    generation++
    connectionVerified.value = false
    connection.value = undefined
    lists.value = []
    seedNotice.value = ''
  }
}, { immediate: true })
onUnmounted(() => { generation++ })
</script>

<template>
  <DialogShell :open="open" layout="panel" content-class="dialog-content capture-dialog" @open-auto-focus="focusInput" @update:open="value => { if (!busy) emit('update:open', value) }">
    <template #title>{{ copy('快速记录', 'Quick capture') }}</template>
    <template #description>{{ copy('记录想法，同步到云乐坊待办', 'Capture a thought in YunLeFun To-Do') }}</template>
    <template #header-actions><UiButton variant="ghost" size="icon" :disabled="busy" :aria-label="copy('关闭快速记录', 'Close quick capture')" @click="emit('update:open', false)"><Icon name="close" /></UiButton></template>
    <form :id="formId" class="capture-form" @submit.prevent="save">
      <div class="capture-connection"><span :class="{ connected: connection?.connected }"><Icon :name="connection?.connected ? 'check' : 'pending'" />{{ connection?.connected ? writable ? copy('已连接 · 可新增', 'Connected · Can create') : copy('已连接 · 只读', 'Connected · Read only') : copy('尚未连接', 'Not connected') }}</span><span v-if="connection?.accountLabel">{{ connection.accountLabel }}</span><UiButton variant="ghost" size="icon" :disabled="busy || loading" :aria-label="copy('刷新连接', 'Refresh connection')" :title="copy('刷新连接', 'Refresh connection')" @click="load"><Icon :name="loading ? 'loading' : 'refresh'" /></UiButton></div>
      <div v-if="!writable && !loading" class="capture-authorization">
        <UiButton variant="secondary" :disabled="busy" @click="emit('connect')">{{ copy('连接云乐坊待办', 'Connect YunLeFun To-Do') }}</UiButton>
      </div>
      <label class="capture-label capture-composer"><span>{{ copy('记点什么', 'What is on your mind?') }}</span><textarea ref="captureInput" v-model="text" :disabled="busy" rows="2" :placeholder="copy('明天下午三点跟进发布 #任务 !重要', 'Tomorrow 15:00 follow up on release #Tasks !important')" @keydown.meta.enter.prevent="save" @keydown.ctrl.enter.prevent="save" /></label>
      <div class="capture-tools"><span>{{ copy('识别日期、#列表、!重要', 'Dates, #list, !important') }}</span><UiButton variant="ghost" size="compact" :disabled="busy || !aiAvailable || !text.trim() || loading" @click="analyze"><Icon :name="analyzing ? 'loading' : 'skill'" />{{ analyzing ? copy('正在理解…', 'Understanding…') : copy('AI 理解', 'Understand with AI') }}</UiButton></div>
      <div class="capture-preview">
        <h3>{{ copy('保存预览', 'Review before saving') }}</h3>
        <div class="capture-fields settings-form-group">
          <label class="capture-title settings-form-row"><span class="settings-form-label">{{ copy('标题', 'Title') }}</span><input v-model="draft.title" :disabled="busy" maxlength="500" required></label>
          <label class="settings-form-row"><span class="settings-form-label"><Icon name="list" />{{ copy('待办清单', 'To-do list') }}</span><select v-model="draft.listId" :disabled="busy || loading"><option v-for="list in lists" :key="list.id" :value="list.id">{{ list.title }}</option></select></label>
          <label class="settings-form-row"><span class="settings-form-label"><Icon name="calendar" />{{ copy('日期与时间', 'Date and time') }}</span><input :value="draft.dueLocal ?? ''" type="datetime-local" :disabled="busy" @input="draft.dueLocal = ($event.target as HTMLInputElement).value || null"></label>
        </div>
        <div class="capture-toggles">
          <label class="capture-important" :class="{ selected: draft.important }"><input v-model="draft.important" type="checkbox" :disabled="busy"><Icon :name="draft.important ? 'starFilled' : 'star'" />{{ copy('重要', 'Important') }}</label>
          <label v-if="draft.dueLocal" class="capture-important" :class="{ selected: draft.remind }"><input v-model="draft.remind" type="checkbox" :disabled="busy"><Icon name="calendar" />{{ copy('到时提醒', 'Remind me') }}</label>
        </div>
        <p v-if="draft.dueLocal" class="capture-hint">{{ copy('截止日期按天保存；提醒保留具体时间。', 'Due dates use a calendar day; reminders keep the exact time.') }}</p>
        <details class="capture-notes" :open="!!draft.notes"><summary><Icon name="docs" />{{ copy('备注', 'Notes') }}<Icon name="arrowDown" /></summary><label class="capture-label"><textarea v-model="draft.notes" :aria-label="copy('备注', 'Notes')" :disabled="busy" rows="2" /></label></details>
        <p v-for="warning in draft.warnings" :key="warning" class="capture-warning">{{ warning }}</p>
      </div>
      <p v-if="loading" role="status">{{ copy('正在读取待办清单…', 'Loading To-do lists…') }}</p>
      <p v-if="seedNotice" role="status" class="capture-warning" data-testid="capture-seed-notice">{{ seedNotice }}</p>
      <p v-if="error" role="alert" class="capture-warning">{{ error }}</p>
      <p v-if="saved && connectionVerified && connection?.connected && connection.session?.cacheKey === ownerAccount" role="status" class="capture-success">{{ saved }}</p>
      <p v-if="shortcutRegistered === false" class="capture-warning">{{ copy('全局快捷键被其他应用占用，可从首页打开快速记录。', 'The global shortcut is unavailable. Use Quick capture on Home.') }}</p>

    </form>
    <template #footer><div class="capture-actions"><span>{{ copy('⌘ / Ctrl + Enter 保存', '⌘ / Ctrl + Enter to save') }}</span><UiButton variant="primary" type="submit" :form="formId" :disabled="disabled">{{ saving ? copy('正在保存…', 'Saving…') : copy('保存到云乐坊待办', 'Save to YunLeFun To-Do') }}</UiButton></div></template>
  </DialogShell>
</template>

<style>
.capture-dialog { --dialog-panel-width: 540px; --dialog-panel-padding: 20px; }
.capture-dialog .dialog-panel-header { align-items: center; }
.capture-form { display: grid; gap: 10px; }
.capture-connection, .capture-tools, .capture-actions { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 12px; color: var(--muted); font-size: var(--font-size-caption); line-height: var(--line-height-caption); }
.capture-connection > span { display: inline-flex; gap: 5px; align-items: center; }
.capture-connection .app-icon { width: 13px; height: 13px; }
.capture-connection .ui-button--icon { width: var(--control-height-compact); height: var(--control-height-compact); }
.capture-connection .connected, .capture-success { color: var(--success); }
.capture-label { display: grid; gap: 5px; font-size: var(--font-size-caption); color: var(--muted); min-width: 0; }
.capture-label > span { display: inline-flex; align-items: center; gap: 5px; }
.capture-label > span .app-icon { width: 13px; height: 13px; }
.capture-label input, .capture-label textarea, .capture-label select { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--border-strong); border-radius: var(--control-radius); background: var(--surface); color: var(--text); padding: 6px 10px; font: inherit; font-size: var(--font-size-body); }
.capture-label input:focus-visible, .capture-label textarea:focus-visible, .capture-label select:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.capture-label textarea { resize: vertical; max-height: 180px; }
.capture-composer > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.capture-composer textarea { background: var(--surface); font-size: var(--font-size-body); line-height: var(--line-height-body); padding: 10px 12px; min-height: 76px; }
.capture-tools { margin-top: -6px; }
.capture-preview { display: grid; min-width: 0; gap: 12px; border-top: 1px solid var(--border); padding-top: 12px; }
.capture-preview h3 { margin: 0; font-size: 12px; font-weight: 600; }
.capture-toggles { display: flex; flex-wrap: wrap; gap: 8px; }
.capture-important { position: relative; display: inline-flex; min-height: 28px; align-items: center; gap: 6px; padding: 4px 9px; border: 1px solid var(--border); border-radius: var(--control-radius); font-size: var(--font-size-caption); color: var(--text-secondary); cursor: pointer; }
.capture-important input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.capture-important:has(:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.capture-important:has(:disabled) { cursor: default; opacity: .5; }
.capture-important .app-icon { width: 14px; height: 14px; }
.capture-important.selected { color: var(--accent); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 30%, var(--border)); }
.capture-notes summary { display: flex; align-items: center; gap: 6px; min-height: 28px; cursor: pointer; font-size: 12px; color: var(--muted); list-style: none; }
.capture-notes summary::-webkit-details-marker { display: none; }
.capture-notes summary:focus-visible { outline: 2px solid var(--focus-ring); border-radius: 4px; }
.capture-notes summary .app-icon { width: 14px; height: 14px; }
.capture-notes summary .app-icon:last-child { margin-left: auto; }
.capture-notes[open] summary .app-icon:last-child { transform: rotate(180deg); }
.capture-hint { color: var(--muted); font-size: var(--font-size-caption); margin: -6px 0 0; line-height: var(--line-height-caption); }
.capture-warning, .capture-success { font-size: 12px; overflow-wrap: anywhere; margin: 0; line-height: 1.6; }
.capture-warning { color: var(--warning); }
.capture-authorization { display: grid; gap: 10px; padding: 12px; background: var(--surface-subtle); border-radius: 8px; font-size: 12px; }
.capture-actions { width: 100%; }
.capture-actions > button { flex: none; }
@media (max-width: 600px), (pointer: coarse) {
  .capture-dialog { --dialog-panel-padding: 16px; }
  .capture-connection .ui-button--icon { width: 44px; height: 44px; }
  .capture-important, .capture-notes summary, .capture-tools > .ui-button, .capture-actions > .ui-button { min-height: 44px; }
  .capture-actions > span { display: none; }
  .capture-actions > button { width: 100%; }
}
</style>
