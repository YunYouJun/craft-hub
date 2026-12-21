<script setup lang="ts">
import type { IconName } from './icons'
import { computed, ref, watch } from 'vue'
import { Icon } from './icons'
import { repositoryHostFaviconUrl, repositoryHostLabel } from './repository-host'

const props = withDefaults(defineProps<{
  domain: string
  label?: string
  size?: number
  fallback?: 'badge' | 'icon'
  fallbackIcon?: IconName
}>(), {
  size: 16,
  fallback: 'badge',
  fallbackIcon: 'gitRepository',
})

const faviconUrl = computed(() => repositoryHostFaviconUrl(props.domain))
const displayLabel = computed(() => props.label ?? repositoryHostLabel(props.domain))
const tone = computed(() => displayLabel.value === 'GitLab' ? 'gitlab' : 'default')
const loaded = ref(false)
const failed = ref(false)

watch(faviconUrl, () => {
  loaded.value = false
  failed.value = false
})
</script>

<template>
  <span
    class="repository-host-icon"
    :class="{ 'repository-host-icon-loaded': loaded }"
    :style="{ '--repository-host-icon-size': `${size}px` }"
    aria-hidden="true"
  >
    <template v-if="!loaded">
      <span v-if="fallback === 'badge'" class="repository-host-badge" :data-tone="tone">{{ displayLabel }}</span>
      <Icon v-else :name="fallbackIcon" />
    </template>
    <img
      v-if="faviconUrl && !failed"
      :key="faviconUrl"
      :src="faviconUrl"
      alt=""
      loading="lazy"
      decoding="async"
      referrerpolicy="no-referrer"
      draggable="false"
      @load="loaded = true"
      @error="failed = true; loaded = false"
    >
  </span>
</template>

<style scoped>
.repository-host-icon { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; min-width: var(--repository-host-icon-size, 16px); height: var(--repository-host-icon-size, 16px); }
.repository-host-icon-loaded { width: var(--repository-host-icon-size, 16px); }
.repository-host-icon > .app-icon { width: var(--repository-host-icon-size, 16px); height: var(--repository-host-icon-size, 16px); }
.repository-host-icon img { position: absolute; inset: 0; width: var(--repository-host-icon-size, 16px); height: var(--repository-host-icon-size, 16px); object-fit: contain; opacity: 0; }
.repository-host-icon-loaded img { opacity: 1; }
.repository-host-badge { display: inline-block; flex: none; max-width: 72px; overflow: hidden; padding: 1px 5px; border-radius: 4px; background: rgb(13 148 136 / 12%); color: #0d9488; font-size: 11px; font-weight: 600; line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
.repository-host-badge[data-tone='gitlab'] { background: rgb(234 88 12 / 12%); color: #ea580c; }
</style>
