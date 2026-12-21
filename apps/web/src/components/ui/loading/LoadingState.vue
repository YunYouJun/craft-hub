<script setup lang="ts">
import { Icon } from '../../../icons'

withDefaults(defineProps<{
  /** Status text announced and displayed below or beside the spinner. */
  label: string
  /** Layout density: full page, card/panel section, or compact inline row. */
  variant?: 'page' | 'section' | 'inline'
}>(), { variant: 'section' })
</script>

<template>
  <div class="ui-loading-state" :class="`ui-loading-state--${variant}`" data-slot="loading-state" role="status" aria-live="polite" aria-busy="true">
    <Icon name="loading" class="ui-loading-state-icon" />
    <span class="ui-loading-state-label">{{ label }}</span>
  </div>
</template>

<style>
.ui-loading-state {
  color: var(--muted);
  font-size: var(--font-size-body);
}

.ui-loading-state--page {
  display: grid;
  width: 100%;
  min-height: 100%;
  place-content: center;
  justify-items: center;
  gap: 10px;
  padding: 32px;
  text-align: center;
  box-sizing: border-box;
}

.ui-loading-state--page .ui-loading-state-icon {
  width: 24px;
  height: 24px;
  color: var(--accent);
}

.ui-loading-state--section {
  display: grid;
  width: 100%;
  min-height: 140px;
  place-content: center;
  justify-items: center;
  gap: 8px;
  padding: var(--space-6) var(--space-4);
  text-align: center;
  box-sizing: border-box;
}

.ui-loading-state--section .ui-loading-state-icon {
  width: 18px;
  height: 18px;
}

.ui-loading-state--inline {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-4);
  text-align: center;
  box-sizing: border-box;
}

.ui-loading-state--inline .ui-loading-state-icon {
  width: 15px;
  height: 15px;
}
</style>
