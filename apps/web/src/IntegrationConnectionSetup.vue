<script setup lang="ts">
import { Input } from './components/ui/input'
import { Alert } from './components/ui/alert'
import { Field, FieldGroup, FieldLabel } from './components/ui/field'
import { Button as UiButton } from './components/ui/button'
import type { IntegrationConnectionStatus } from 'craft-hub'
import { computed, onBeforeUnmount, reactive, ref, useId, watch } from 'vue'
import { api } from './api'
import { Icon } from './icons'
import { useI18n } from './i18n'
import IntegrationConnectionScan from './IntegrationConnectionScan.vue'

const props = defineProps<{ status: IntegrationConnectionStatus, integrationId: string, actionId?: string, projectId?: string, translate: (value: string) => string }>()
const emit = defineEmits<{ updated: [] }>()
const { locale, t } = useI18n()
const connectionFormId = useId()
const values = reactive<Record<string, Record<string, string>>>({})
const saving = ref(false)
const error = ref('')
const authorizationUrl = ref('')
const deviceAuthorization = ref<IntegrationConnectionStatus['deviceAuthorization']>()
const browserConnection = window.craftHubDesktop?.connectIntegrationBrowser
const scanForm = computed(() => props.status.forms?.find(form => form.id === 'qr-code' && !form.fields.length && !form.browserAuthorization))
const otherForms = computed(() => props.status.forms?.filter(form => form !== scanForm.value))

async function connectBrowser(formId: string): Promise<void> {
  if (!browserConnection || saving.value)
    return
  saving.value = true
  error.value = ''
  try {
    const result = await browserConnection({ integrationId: props.integrationId, formId, ...(props.projectId ? { projectId: props.projectId } : {}) })
    if (active && result.connected)
      emit('updated')
  }
  catch {
    if (active)
      error.value = locale.value === 'zh-CN' ? '连接未完成，请重新打开登录窗口后重试。' : 'Connection did not finish. Reopen the sign-in window to retry.'
  }
  finally { saving.value = false }
}
let active = true
let authorizationRefresh: ReturnType<typeof setInterval> | undefined
let authorizationDeadline: ReturnType<typeof setTimeout> | undefined
function stopWaiting(): void {
  clearInterval(authorizationRefresh)
  clearTimeout(authorizationDeadline)
  authorizationRefresh = undefined
  authorizationDeadline = undefined
}
watch(() => props.status.connected, (connected) => {
  if (connected) {
    authorizationUrl.value = ''
    deviceAuthorization.value = undefined
    stopWaiting()
  }
})
watch([() => props.status.deviceAuthorization, () => props.status.capabilities?.create], ([value, canCreate], previous) => {
  if (value)
    waitForDeviceAuthorization(value)
  // A grant can finish before a refresh has ever reflected the locally received code.
  else if (deviceAuthorization.value && (previous?.[0] || (props.status.connected && canCreate === true))) {
    deviceAuthorization.value = undefined
    stopWaiting()
  }
}, { immediate: true })
onBeforeUnmount(() => { active = false; stopWaiting() })

function waitForDeviceAuthorization(value: NonNullable<IntegrationConnectionStatus['deviceAuthorization']>): void {
  const url = safeUrl(value.verificationUrl)
  const remaining = Date.parse(value.expiresAt) - Date.now()
  if (!url?.startsWith('https:') || remaining <= 0 || !Number.isFinite(remaining))
    return
  stopWaiting()
  deviceAuthorization.value = { ...value, verificationUrl: url }
  authorizationRefresh = setInterval(() => emit('updated'), 2000)
  authorizationDeadline = setTimeout(() => { stopWaiting(); deviceAuthorization.value = undefined; emit('updated') }, Math.min(remaining, 15 * 60 * 1000))
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined
  }
  catch { return undefined }
}

async function submit(form: NonNullable<IntegrationConnectionStatus['forms']>[number]): Promise<void> {
  if (!props.actionId || saving.value)
    return
  saving.value = true
  error.value = ''
  const openExternal = window.craftHubDesktop?.openExternalUrl
  const popup = ['oauth', 'device-code'].includes(form.id) && !openExternal ? window.open('about:blank', '_blank') : null
  if (popup)
    popup.opener = null
  try {
    const input = Object.fromEntries(form.fields.map(field => [field.id, values[form.id]?.[field.id] ?? field.value ?? '']))
    const result = await api.invokeIntegrationAction(props.integrationId, props.actionId, { ...input, method: form.id, locale: locale.value }, props.projectId, true)
    if (!active) {
      popup?.close()
      return
    }
    if ('connected' in result && result.deviceAuthorization) {
      waitForDeviceAuthorization(result.deviceAuthorization)
      if (deviceAuthorization.value) {
        if (popup)
          popup.location.href = deviceAuthorization.value.verificationUrl
        else if (openExternal)
          await openExternal(deviceAuthorization.value.verificationUrl)
      }
      else { popup?.close() }
      emit('updated')
    }
    else if ('connected' in result && result.authorizationUrl) {
      authorizationUrl.value = safeUrl(result.authorizationUrl) ?? ''
      if (authorizationUrl.value) {
        if (popup)
          popup.location.href = authorizationUrl.value
        else if (openExternal)
          await openExternal(authorizationUrl.value)
        stopWaiting()
        authorizationRefresh = setInterval(() => emit('updated'), 2000)
        authorizationDeadline = setTimeout(stopWaiting, 10 * 60 * 1000)
      }
      else {
        popup?.close()
      }
    }
    else {
      popup?.close()
      authorizationUrl.value = ''
      emit('updated')
    }
  }
  catch (caught) {
    popup?.close()
    if (active)
      error.value = props.translate(caught instanceof Error ? caught.message : String(caught))
  }
  finally {
    // Secrets must not remain in the rendered form after either success or failure.
    for (const field of form.fields) {
      if (field.type === 'password' && values[form.id])
        values[form.id]![field.id] = ''
    }
    saving.value = false
  }
}
</script>

<template>
  <div class="connection-setup">
    <p v-for="link in status.links" :key="link.url" class="connection-link-row">
      <a v-if="safeUrl(link.url)" class="connection-link" :href="safeUrl(link.url)" target="_blank" rel="noopener noreferrer">
        {{ translate(link.title) }}<Icon name="externalLink" />
      </a>
    </p>
    <template v-if="actionId">
      <template v-if="scanForm && !status.connected">
        <p v-if="scanForm.description" class="connection-form-description">{{ translate(scanForm.description) }}</p>
        <IntegrationConnectionScan
          :integration-id="integrationId" :project-id="projectId" :action-id="actionId" :status="status"
          @updated="emit('updated')"
        />
      </template>
      <template v-for="form in otherForms" :key="`browser-${form.id}`">
        <UiButton v-if="browserConnection && form.browserAuthorization" variant="primary" :disabled="saving" @click="connectBrowser(form.id)">
          {{ translate(form.browserAuthorization.title) }}
        </UiButton>
      </template>
      <details v-for="form in otherForms" :key="form.id" class="connection-disclosure" :open="!status.connected && (form.openByDefault || ['oauth', 'device-code'].includes(form.id))">
        <summary class="connection-disclosure-summary">
          <span class="connection-disclosure-chevron"><Icon name="arrowRight" /></span>
          <span>{{ browserConnection && form.browserAuthorization ? (locale === 'zh-CN' ? '高级：手动连接' : 'Advanced: manual connection') : translate(form.title) }}</span>
        </summary>
        <form class="connection-form" @submit.prevent="submit(form)">
          <p v-if="form.description" class="connection-form-description">{{ translate(form.description) }}</p>
          <img v-if="form.challengeImage" class="connection-challenge" :src="form.challengeImage" :alt="locale === 'zh-CN' ? '图形验证码' : 'Image verification code'">
          <FieldGroup><Field v-for="field in form.fields" :key="field.id" :data-disabled="saving">
            <FieldLabel :for="`${connectionFormId}-${form.id}-${field.id}`">{{ translate(field.label) }}</FieldLabel>
            <Input :id="`${connectionFormId}-${form.id}-${field.id}`"
              :type="field.type" :required="field.required" :model-value="values[form.id]?.[field.id] ?? field.value ?? ''"
              :placeholder="field.placeholder" :autocomplete="field.type === 'password' ? 'new-password' : 'off'" :disabled="saving"
              @update:model-value="(values[form.id] ??= {})[field.id] = $event"
            />
          </Field></FieldGroup>
          <div class="connection-form-actions">
            <UiButton type="submit" :disabled="saving">{{ translate(form.submitLabel) }}</UiButton>
          </div>
        </form>
      </details>
    </template>
    <p v-if="authorizationUrl" class="connection-authorization" role="status">
      <Icon name="link" />
      <span><a :href="authorizationUrl" target="_blank" rel="noopener noreferrer">{{ t('integrationContinueAuthorization') }}</a> · {{ t('integrationReturnRefresh') }}</span>
    </p>
    <div v-if="deviceAuthorization" class="connection-authorization connection-device-code" role="status">
      <strong>{{ locale === 'zh-CN' ? '在授权页面输入登录码' : 'Enter this code on the authorization page' }}</strong>
      <code>{{ deviceAuthorization.userCode }}</code>
      <a :href="deviceAuthorization.verificationUrl" target="_blank" rel="noopener noreferrer">{{ t('integrationContinueAuthorization') }}</a>
      <span>{{ t('integrationReturnRefresh') }}</span>
    </div>
    <Alert v-if="error" variant="danger">{{ error }}</Alert>
  </div>
</template>

<style scoped>
.connection-setup { display: grid; gap: var(--integration-row-gap); padding: 0 var(--integration-row-padding-inline) var(--space-4); font-size: var(--font-size-body); }
.connection-setup p { margin: 0; }
.connection-device-code { flex-direction: column; }
.connection-device-code code { color: var(--text); font-size: var(--font-size-heading-md); letter-spacing: .15em; user-select: all; }
.connection-link-row { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.connection-link { display: inline-flex; align-items: center; gap: var(--space-1); color: var(--accent); font-weight: 500; text-decoration: none; }
.connection-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.connection-link .app-icon { width: 13px; height: 13px; }
.connection-disclosure { overflow: hidden; border: 1px solid var(--integration-card-border); border-radius: var(--integration-disclosure-radius); background: var(--integration-disclosure-background); }
.connection-disclosure-summary { display: flex; align-items: center; gap: var(--space-2); padding: var(--integration-row-padding-block) var(--integration-row-padding-inline); color: var(--text); font-size: var(--font-size-emphasis); font-weight: 500; cursor: pointer; list-style: none; }
.connection-disclosure-summary::-webkit-details-marker { display: none; }
.connection-disclosure-summary:hover { background: var(--surface-hover); }
.connection-disclosure-summary:focus-visible { outline: var(--control-focus-width) solid var(--focus-ring); outline-offset: calc(-1 * var(--control-focus-width)); }
.connection-disclosure-chevron { display: grid; place-items: center; color: var(--muted); transition: transform var(--motion-duration-fast) ease; }
.connection-disclosure-chevron .app-icon { width: 15px; height: 15px; }
.connection-disclosure[open] > .connection-disclosure-summary { border-bottom: 1px solid var(--integration-card-border); }
.connection-disclosure[open] > .connection-disclosure-summary .connection-disclosure-chevron { transform: rotate(90deg); }
.connection-form { display: grid; gap: var(--integration-row-gap); padding: var(--space-3) var(--integration-row-padding-inline); background: var(--integration-card-background); }
.connection-form-description { color: var(--muted); line-height: var(--line-height-body); }
.connection-challenge { max-width: 100%; justify-self: start; }
.connection-form-actions { display: flex; justify-content: flex-start; }
.connection-authorization { display: flex; align-items: flex-start; gap: var(--space-2); padding: var(--space-2) var(--integration-row-padding-inline); border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--border)); border-radius: var(--integration-disclosure-radius); background: var(--accent-soft); color: var(--text-secondary); }
.connection-authorization .app-icon { flex: none; width: 15px; height: 15px; margin-top: 2px; color: var(--accent); }
.connection-authorization a { color: var(--accent); font-weight: 500; }
</style>
