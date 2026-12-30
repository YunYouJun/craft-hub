<script setup lang="ts">
import type { IntegrationConnectionStatus } from 'craft-hub'
import { onBeforeUnmount, ref, watch } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { useI18n } from './i18n'

const props = defineProps<{
  integrationId: string
  projectId?: string
  actionId: string
  status: IntegrationConnectionStatus & { reviewRevision?: string }
}>()
const emit = defineEmits<{ updated: [] }>()
const { locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en
const scan = ref<{ image: string, expiresAt: string }>()
const starting = ref(false)
const failed = ref(false)
let attempt = 0
let refresh: ReturnType<typeof setInterval> | undefined
let deadline: ReturnType<typeof setTimeout> | undefined

function stop(): void {
  attempt++
  clearInterval(refresh)
  clearTimeout(deadline)
  scan.value = undefined
  starting.value = false
}

onBeforeUnmount(stop)
watch(() => [props.integrationId, props.projectId, props.actionId], stop)
watch(() => props.status, (status) => {
  if (status.connected) {
    stop()
    failed.value = false
  }
  else if (scan.value && status.forms?.find(form => form.id === 'qr-code')?.challengeExpiresAt !== scan.value.expiresAt) {
    stop()
    failed.value = true
  }
})

async function start(): Promise<void> {
  if (starting.value || scan.value || props.status.connected || !props.status.reviewRevision)
    return
  const current = ++attempt
  starting.value = true
  failed.value = false
  try {
    // A scan must stay mounted until the provider verifies the grant. Its parent refreshes on each status check.
    const result = await api.invokeIntegrationAction<IntegrationConnectionStatus>(
      props.integrationId, props.actionId, { method: 'qr-code', locale: locale.value }, props.projectId,
      true, { broadcast: false, reviewedConnection: props.status.reviewRevision },
    )
    if (current !== attempt)
      return
    if (result.connected) {
      emit('updated')
      return
    }
    const form = result.forms?.find(form => form.id === 'qr-code')
    const expiresAt = form?.challengeExpiresAt
    const remaining = Date.parse(expiresAt ?? '') - Date.now()
    if (!expiresAt || !(remaining > 0 && remaining <= 600_000) || !form?.challengeImage?.startsWith('data:image/png;base64,')) {
      failed.value = true
      return
    }
    scan.value = { image: form.challengeImage, expiresAt }
    refresh = setInterval(() => emit('updated'), 2500)
    deadline = setTimeout(() => {
      stop()
      failed.value = true
      emit('updated')
    }, remaining)
  }
  catch {
    if (current === attempt)
      failed.value = true
  }
  finally {
    if (current === attempt)
      starting.value = false
  }
}
</script>

<template>
  <div class="connection-scan">
    <template v-if="scan">
      <img :src="scan.image" :alt="copy('授权二维码', 'Authorization QR code')" draggable="false">
      <span role="status">{{ copy('在手机上扫码确认，待办会自动刷新。', 'Scan and approve on your phone. Tasks refresh automatically.') }}</span>
      <UiButton variant="secondary" size="compact" @click="stop">{{ copy('停止等待', 'Stop Waiting') }}</UiButton>
    </template>
    <template v-else>
      <UiButton size="compact" :disabled="starting || !status.reviewRevision" @click="start">
        {{ starting ? copy('正在获取二维码…', 'Getting QR code…') : failed || status.session?.renewal === 'failed' ? copy('重新授权', 'Reauthorize') : copy('扫码连接', 'Scan to Connect') }}
      </UiButton>
      <span v-if="failed" role="alert">{{ copy('授权未完成，请重试。', 'Authorization did not finish. Try again.') }}</span>
    </template>
  </div>
</template>

<style scoped>
.connection-scan { display: grid; justify-items: start; gap: var(--space-2); }
.connection-scan img { width: min(100%, 240px); aspect-ratio: 1; object-fit: contain; padding: var(--space-2); border-radius: var(--control-radius); background: white; image-rendering: pixelated; }
</style>
