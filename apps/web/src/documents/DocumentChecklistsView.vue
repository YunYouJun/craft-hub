<script setup lang="ts">
import type { DocumentChecklistItem, DocumentSpace } from 'craft-hub'
import type { CaptureSeed } from '../native-host'
import { computed, ref } from 'vue'
import { Button as UiButton } from '../components/ui/button'
import { NavigationItem, NavigationList } from '../components/ui/navigation'
import { SkeletonList } from '../components/ui/skeleton'
import { useI18n } from '../i18n'
import Icon from '../NavigationIcon.vue'
import { formatDocumentStatusLabel, resolveDocumentStatusTone } from './document-status'

const props = defineProps<{
  space: DocumentSpace
  items: DocumentChecklistItem[]
  partial: boolean
  loading: boolean
  error: string
  searchQuery: string
}>()

const emit = defineEmits<{
  'refresh': []
  'open-document': [docPath: string]
  'capture-todo': [seed: CaptureSeed]
}>()

const { locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en

const statusFilter = ref<'incomplete' | 'all' | 'completed'>('incomplete')

const uncheckedCount = computed(() => props.items.filter(item => !item.checked).length)
const checkedCount = computed(() => props.items.filter(item => item.checked).length)

const visibleItems = computed(() => {
  const query = props.searchQuery.trim().toLowerCase()
  return props.items.filter((item) => {
    if (statusFilter.value === 'incomplete' && item.checked)
      return false
    if (statusFilter.value === 'completed' && !item.checked)
      return false
    if (query) {
      const matched = item.text.toLowerCase().includes(query)
        || item.documentTitle.toLowerCase().includes(query)
        || item.path.toLowerCase().includes(query)
        || (item.section?.toLowerCase().includes(query) ?? false)
      if (!matched)
        return false
    }
    return true
  })
})

interface ChecklistDocumentGroup {
  path: string
  title: string
  status?: string
  items: DocumentChecklistItem[]
}

const groupedItems = computed<ChecklistDocumentGroup[]>(() => {
  const groups = new Map<string, ChecklistDocumentGroup>()
  for (const item of visibleItems.value) {
    let group = groups.get(item.path)
    if (!group) {
      group = {
        path: item.path,
        title: item.documentTitle,
        ...(item.documentStatus ? { status: item.documentStatus } : {}),
        items: [],
      }
      groups.set(item.path, group)
    }
    group.items.push(item)
  }
  return [...groups.values()]
})

function sendToCloudTodo(item: DocumentChecklistItem): void {
  const notes = [
    copy(`来源文档：${item.documentTitle}`, `From document: ${item.documentTitle}`),
    ...(item.section ? [copy(`章节：${item.section}`, `Section: ${item.section}`)] : []),
  ].join('\n')
  emit('capture-todo', { title: item.text, notes })
}
</script>

<template>
  <section class="spaces-checklists-view" data-testid="document-checklists-view">
    <header class="spaces-checklists-header">
      <div class="spaces-checklists-heading">
        <h1>{{ copy('文档检查清单', 'Checklists') }}</h1>
        <p>
          {{ copy(`未勾选 ${uncheckedCount} · 已勾选 ${checkedCount}`, `${uncheckedCount} unchecked · ${checkedCount} checked`) }}
          <span v-if="partial" class="spaces-checklists-partial-tag">
            · {{ copy('部分结果', 'partial') }}
          </span>
        </p>
      </div>

      <div class="spaces-checklists-actions">
        <NavigationList role="group" variant="segmented" :aria-label="copy('清单筛选', 'Checklist filter')">
          <NavigationItem
            :aria-pressed="statusFilter === 'incomplete'"
            data-testid="checklists-filter-incomplete"
            @click="statusFilter = 'incomplete'"
          >
            {{ copy('未勾选', 'Unchecked') }}
          </NavigationItem>
          <NavigationItem
            :aria-pressed="statusFilter === 'all'"
            data-testid="checklists-filter-all"
            @click="statusFilter = 'all'"
          >
            {{ copy('全部', 'All') }}
          </NavigationItem>
          <NavigationItem
            :aria-pressed="statusFilter === 'completed'"
            data-testid="checklists-filter-completed"
            @click="statusFilter = 'completed'"
          >
            {{ copy('已勾选', 'Checked') }}
          </NavigationItem>
        </NavigationList>

        <UiButton
          size="compact"
          variant="secondary"
          :disabled="loading"
          data-testid="refresh-checklists-button"
          @click="emit('refresh')"
        >
          <Icon name="refresh" :class="{ spinning: loading }" />
          {{ copy('刷新', 'Refresh') }}
        </UiButton>
      </div>
    </header>

    <p v-if="partial" class="spaces-checklists-partial-notice" role="status" data-testid="checklists-partial-notice">
      {{ copy('已达到扫描上限，当前仅展示部分文档检查清单结果。', 'Scan limit reached; showing a partial list of document checklists.') }}
    </p>

    <p v-if="error" class="spaces-checklists-error" role="alert">{{ error }}</p>

    <div v-if="loading && !items.length" class="spaces-checklists-surface">
      <SkeletonList :label="copy('正在扫描文档中的检查清单…', 'Scanning Markdown checklists…')" :rows="4" icon />
    </div>

    <div v-else-if="groupedItems.length" class="spaces-checklist-groups motion-reveal-list">
      <section v-for="group in groupedItems" :key="group.path" class="spaces-checklist-group">
        <header class="spaces-checklist-group-header">
          <div class="spaces-checklist-group-meta">
            <Icon name="docs" />
            <div class="spaces-checklist-group-titles">
              <strong>{{ group.title }}</strong>
              <code>{{ group.path }}</code>
            </div>
            <span
              v-if="group.status"
              class="doc-status-pill"
              :data-tone="resolveDocumentStatusTone(group.status)"
            >
              {{ formatDocumentStatusLabel(group.status, locale) }}
            </span>
          </div>
          <UiButton
            size="compact"
            variant="ghost"
            :data-testid="`checklist-group-open-${group.path}`"
            @click="emit('open-document', group.path)"
          >
            {{ copy('打开文档', 'Open') }}
          </UiButton>
        </header>

        <ul class="spaces-checklist-list">
          <li
            v-for="item in group.items"
            :key="item.id"
            class="spaces-checklist-row"
            :class="{ completed: item.checked }"
            :data-testid="`checklist-row-${item.id}`"
          >
            <span class="spaces-checklist-marker" :class="{ checked: item.checked }" aria-hidden="true">
              <Icon :name="item.checked ? 'check' : 'pending'" />
            </span>
            <button
              type="button"
              class="spaces-checklist-text"
              :title="copy('打开原文档并编辑', 'Open source document to edit')"
              @click="emit('open-document', item.path)"
            >
              {{ item.text }}
            </button>
            <span class="spaces-checklist-badges">
              <span v-if="item.section" class="spaces-checklist-section">§ {{ item.section }}</span>
              <span class="spaces-checklist-line">L{{ item.line }}</span>
              <UiButton
                size="compact"
                variant="ghost"
                :data-testid="`checklist-send-todo-${item.id}`"
                @click="sendToCloudTodo(item)"
              >
                <Icon name="plus" />
                {{ copy('发送到云待办', 'Send to To-Do') }}
              </UiButton>
            </span>
          </li>
        </ul>
      </section>
    </div>

    <div v-else class="spaces-checklists-empty" data-testid="checklists-empty-state">
      <Icon :name="statusFilter === 'incomplete' && items.length && !partial ? 'check' : 'list'" />
      <p v-if="statusFilter === 'incomplete' && items.length && !searchQuery.trim() && !partial">
        {{ copy('已扫描文档中的检查项均已勾选。', 'All scanned checklist items in this view are checked.') }}
      </p>
      <p v-else-if="statusFilter === 'incomplete' && items.length && partial">
        {{ copy('已加载部分没有未勾选检查项；由于扫描已截断，其余文档尚未检查。', 'No unchecked items in the loaded subset; more documents were not scanned.') }}
      </p>
      <p v-else-if="items.length">
        {{ copy('没有匹配当前筛选条件的检查项。', 'No checklist items match the current filter.') }}
      </p>
      <p v-else>
        {{ copy('当前范围还没有 Markdown 检查清单（- [ ]）。勾选请在原文档编辑器内完成。', 'No Markdown checklists (- [ ]) found in this scope yet. Toggle items inside the source document.') }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.spaces-checklists-view {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: var(--page-padding-block) var(--page-padding-inline) var(--page-content-bottom);
}
.spaces-checklists-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}
.spaces-checklists-heading h1 {
  margin: 0;
  font-size: var(--page-title-size);
  font-weight: var(--page-title-weight);
  line-height: var(--page-title-line-height);
}
.spaces-checklists-heading p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.spaces-checklists-partial-tag {
  color: var(--warning);
}
.spaces-checklists-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.spaces-checklists-partial-notice {
  margin: 0 0 var(--space-3);
  border: 1px solid color-mix(in srgb, var(--warning) 30%, var(--border));
  border-radius: var(--control-radius);
  background: var(--warning-soft);
  padding: var(--space-2) var(--space-3);
  color: var(--warning);
  font-size: var(--font-size-caption);
}
.spaces-checklists-error {
  margin: 0 0 var(--space-3);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  border-radius: var(--control-radius);
  background: var(--danger-soft);
  padding: var(--space-2) var(--space-3);
  color: var(--danger);
  font-size: var(--font-size-caption);
}
.spaces-checklists-surface {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
}
.spaces-checklist-groups {
  display: grid;
  gap: var(--space-3);
}
.spaces-checklist-group {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
  box-shadow: var(--surface-shadow);
}
.spaces-checklist-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  border-bottom: 1px solid var(--border);
  background: var(--surface-subtle);
  padding: var(--space-2) var(--space-4);
}
.spaces-checklist-group-meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
}
.spaces-checklist-group-meta > .app-icon {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--muted);
}
.spaces-checklist-group-titles {
  display: grid;
  min-width: 0;
  gap: 1px;
}
.spaces-checklist-group-titles strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-body);
  font-weight: 600;
}
.spaces-checklist-group-titles code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: var(--font-size-caption);
}
.doc-status-pill {
  display: inline-flex;
  flex: none;
  align-items: center;
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  padding: 1px 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 500;
  line-height: 1.45;
  white-space: nowrap;
}
.doc-status-pill[data-tone='planning'] {
  background: color-mix(in srgb, var(--status-planning) 14%, var(--surface));
  color: var(--status-planning);
}
.doc-status-pill[data-tone='active'] {
  background: var(--accent-soft);
  color: var(--accent);
}
.doc-status-pill[data-tone='review'] {
  background: color-mix(in srgb, var(--status-review) 14%, var(--surface));
  color: var(--status-review);
}
.doc-status-pill[data-tone='resolved'] {
  background: color-mix(in srgb, var(--status-resolved) 14%, var(--surface));
  color: var(--status-resolved);
}
.doc-status-pill[data-tone='archived'] {
  background: var(--surface-muted);
  color: var(--muted);
}
.spaces-checklist-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.spaces-checklist-row {
  display: flex;
  min-height: 48px;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
}
.spaces-checklist-row + .spaces-checklist-row {
  border-top: 1px solid var(--border);
}
.spaces-checklist-marker {
  display: grid;
  width: 18px;
  height: 18px;
  flex: none;
  place-items: center;
  color: var(--muted);
}
.spaces-checklist-marker.checked {
  color: var(--success);
}
.spaces-checklist-marker :deep(.app-icon) {
  width: 15px;
  height: 15px;
}
.spaces-checklist-text {
  min-width: 0;
  flex: 1;
  background: transparent;
  padding: 0;
  color: var(--text);
  font-size: var(--font-size-body);
  line-height: 1.5;
  text-align: left;
  overflow-wrap: anywhere;
}
@media (hover: hover) and (pointer: fine) {
  .spaces-checklist-text:hover {
    color: var(--accent);
  }
}
.spaces-checklist-row.completed .spaces-checklist-text {
  color: var(--muted);
  text-decoration: line-through;
}
.spaces-checklist-badges {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}
.spaces-checklist-section {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  padding: 1px 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}
.spaces-checklist-line {
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.spaces-checklists-empty {
  display: grid;
  justify-items: center;
  gap: var(--space-2);
  border: 1px dashed var(--border);
  border-radius: var(--panel-radius);
  padding: var(--space-6);
  color: var(--muted);
  text-align: center;
}
.spinning {
  animation: spin var(--motion-duration-spin) linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (max-width: 760px) {
  .spaces-checklist-row {
    min-height: 56px;
    flex-wrap: wrap;
  }
  .spaces-checklist-badges {
    width: 100%;
    flex-wrap: wrap;
    padding-left: 30px;
  }
}
</style>
