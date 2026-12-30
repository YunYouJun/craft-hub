<script setup lang="ts">
import type { IntegrationEntity } from 'craft-hub'
import { computed } from 'vue'
import { useI18n } from './i18n'
import { Icon } from './icons'
import { workItemCompletionAttributes } from './work-item-presentation'

const props = defineProps<{ item: IntegrationEntity, busy: boolean }>()
const { locale } = useI18n()
// A personal write may still be rejected or require readback. Only show its success after verification.
const checked = computed(() => props.busy && props.item.metadata?.personalCompletion !== true)
</script>

<template>
  <button
    class="work-item-completion-button" type="button" role="checkbox"
    v-bind="workItemCompletionAttributes(item, locale)"
    :aria-busy="busy" :aria-checked="checked" :disabled="busy"
  >
    <Icon :name="checked ? 'check' : busy ? 'loading' : 'pending'" />
  </button>
</template>

<style scoped>
.work-item-completion-button { display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text-secondary); cursor: pointer; }
.work-item-completion-button > .app-icon { width: 18px; height: 18px; }
.work-item-completion-button:hover, .work-item-completion-button:disabled { color: var(--accent); }
.work-item-completion-button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.work-item-completion-button:disabled { cursor: progress; }
</style>
