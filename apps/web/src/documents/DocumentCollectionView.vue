<script setup lang="ts">
import type { DocumentNode, DocumentPropertyValue, DocumentSpace } from 'craft-hub'
import type { FormSelectOption } from '../components/ui/select'
import { computed, reactive, ref, watch } from 'vue'
import { Button as UiButton } from '../components/ui/button'
import { NavigationItem, NavigationList } from '../components/ui/navigation'
import { FormSelect } from '../components/ui/select'
import { SkeletonList } from '../components/ui/skeleton'
import { useI18n } from '../i18n'
import Icon from '../NavigationIcon.vue'
import VisualIcon from '../VisualIcon.vue'
import { formatDocumentStatusLabel, resolveDocumentStatusTone, resolveNodeCoverUrl } from './document-status'

const props = withDefaults(defineProps<{
  space: DocumentSpace
  folderPath: string
  nodes: DocumentNode[]
  loading?: boolean
  searchQuery: string
  viewMode: 'grid' | 'list' | 'table'
}>(), {
  loading: false,
})

const emit = defineEmits<{
  'update:viewMode': [mode: 'grid' | 'list' | 'table']
  'select-node': [node: DocumentNode]
  'create-document': []
  'create-bundle': []
}>()

const { locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en

const statusFilter = ref('__all__')
const tagFilter = ref('__all__')
const kindFilter = ref<'all' | 'document' | 'bundle' | 'folder'>('all')
const sortBy = ref<'default' | 'updated' | 'title' | 'status'>('default')
const failedCovers = reactive<Record<string, boolean>>({})

watch(() => [props.space.id, props.folderPath] as const, () => {
  statusFilter.value = '__all__'
  tagFilter.value = '__all__'
  kindFilter.value = 'all'
  sortBy.value = 'default'
  for (const key of Object.keys(failedCovers))
    delete failedCovers[key]
})

const uniqueStatuses = computed(() => {
  const values = new Set<string>()
  for (const node of props.nodes) {
    if (node.status?.trim())
      values.add(node.status.trim())
  }
  return [...values].sort((a, b) => a.localeCompare(b))
})

const uniqueTags = computed(() => {
  const values = new Set<string>()
  for (const node of props.nodes) {
    for (const tag of node.tags ?? []) {
      if (tag.trim())
        values.add(tag.trim())
    }
  }
  return [...values].sort((a, b) => a.localeCompare(b))
})

const uniqueKinds = computed(() => {
  const values = new Set<DocumentNode['kind']>()
  for (const node of props.nodes)
    values.add(node.kind)
  return values
})

const statusOptions = computed<FormSelectOption[]>(() => [
  { value: '__all__', label: copy('全部状态', 'All statuses') },
  ...uniqueStatuses.value.map(status => ({
    value: status,
    label: formatDocumentStatusLabel(status, locale.value),
  })),
])

const tagOptions = computed<FormSelectOption[]>(() => [
  { value: '__all__', label: copy('全部标签', 'All tags') },
  ...uniqueTags.value.map(tag => ({ value: tag, label: `#${tag}` })),
])

const kindOptions = computed<FormSelectOption[]>(() => [
  { value: 'all', label: copy('全部类型', 'All types') },
  { value: 'document', label: copy('文档', 'Document') },
  { value: 'bundle', label: copy('卡片包', 'Bundle') },
  { value: 'folder', label: copy('文件夹', 'Folder') },
])

const sortOptions = computed<FormSelectOption[]>(() => [
  { value: 'default', label: copy('默认顺序', 'Default order') },
  { value: 'updated', label: copy('最近更新', 'Recently updated') },
  { value: 'title', label: copy('标题 A–Z', 'Title A–Z') },
  { value: 'status', label: copy('按状态', 'Status') },
])

const hasActiveFilters = computed(() =>
  statusFilter.value !== '__all__'
  || tagFilter.value !== '__all__'
  || kindFilter.value !== 'all'
  || sortBy.value !== 'default',
)

const filteredNodes = computed(() => {
  const query = props.searchQuery.trim().toLowerCase()
  const result = props.nodes.filter((node) => {
    if (query) {
      const matched = node.title.toLowerCase().includes(query)
        || node.name.toLowerCase().includes(query)
        || (node.summary?.toLowerCase().includes(query) ?? false)
        || (node.tags?.some(tag => tag.toLowerCase().includes(query)) ?? false)
      if (!matched)
        return false
    }
    if (statusFilter.value !== '__all__' && node.status?.trim() !== statusFilter.value)
      return false
    if (tagFilter.value !== '__all__' && !(node.tags?.includes(tagFilter.value) ?? false))
      return false
    if (kindFilter.value !== 'all' && node.kind !== kindFilter.value)
      return false
    return true
  })

  if (sortBy.value === 'default')
    return result

  const sorted = [...result]
  if (sortBy.value === 'updated') {
    sorted.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? '') || left.title.localeCompare(right.title))
  }
  else if (sortBy.value === 'title') {
    sorted.sort((left, right) => left.title.localeCompare(right.title))
  }
  else if (sortBy.value === 'status') {
    sorted.sort((left, right) => (left.status ?? 'zzz').localeCompare(right.status ?? 'zzz') || left.title.localeCompare(right.title))
  }
  return sorted
})

const tablePropertyColumns = computed(() => {
  const keys = new Set<string>()
  for (const node of filteredNodes.value) {
    for (const key of Object.keys(node.properties ?? {}))
      keys.add(key)
  }
  return [...keys].sort((a, b) => a.localeCompare(b)).slice(0, 3)
})

function resetFilters(): void {
  statusFilter.value = '__all__'
  tagFilter.value = '__all__'
  kindFilter.value = 'all'
  sortBy.value = 'default'
}

function coverUrl(node: DocumentNode): string {
  if (failedCovers[node.path])
    return ''
  return resolveNodeCoverUrl(props.space.id, node)
}

function kindLabel(kind: DocumentNode['kind']): string {
  if (kind === 'bundle')
    return copy('卡片包', 'Bundle')
  if (kind === 'folder')
    return copy('文件夹', 'Folder')
  return copy('文档', 'Document')
}

function formatProperty(value: DocumentPropertyValue | undefined): string {
  if (value === undefined)
    return '—'
  if (Array.isArray(value))
    return value.join(', ')
  if (typeof value === 'boolean')
    return value ? copy('是', 'Yes') : copy('否', 'No')
  return String(value)
}

function formatDate(iso?: string): string {
  if (!iso)
    return '—'
  return new Date(iso).toLocaleDateString(locale.value)
}
</script>

<template>
  <section class="spaces-collection-view" data-testid="collection-view">
    <header class="spaces-collection-header">
      <div class="spaces-collection-heading">
        <h1>{{ folderPath ? folderPath.split('/').at(-1) : space.title }}</h1>
        <p v-if="space.description">{{ space.description }}</p>
        <code v-else-if="space.rootPath">{{ space.rootPath }}</code>
      </div>

      <div class="spaces-collection-actions">
        <NavigationList role="group" variant="segmented" :aria-label="copy('集合视图布局', 'Collection view layout')">
          <NavigationItem
            :aria-pressed="viewMode === 'grid'"
            data-testid="collection-view-grid"
            @click="emit('update:viewMode', 'grid')"
          >
            {{ copy('卡片', 'Cards') }}
          </NavigationItem>
          <NavigationItem
            :aria-pressed="viewMode === 'list'"
            data-testid="collection-view-list"
            @click="emit('update:viewMode', 'list')"
          >
            {{ copy('列表', 'List') }}
          </NavigationItem>
          <NavigationItem
            :aria-pressed="viewMode === 'table'"
            data-testid="collection-view-table"
            @click="emit('update:viewMode', 'table')"
          >
            {{ copy('表格', 'Table') }}
          </NavigationItem>
        </NavigationList>

        <UiButton
          v-if="space.capabilities.create && !space.readOnly"
          size="compact"
          variant="primary"
          @click="emit('create-document')"
        >
          <Icon name="plus" />
          {{ copy('新建页面', 'New page') }}
        </UiButton>
      </div>
    </header>

    <div v-if="nodes.length" class="spaces-collection-toolbar">
      <div class="spaces-filter-controls">
        <FormSelect
          v-if="uniqueStatuses.length"
          v-model="statusFilter"
          :options="statusOptions"
          :aria-label="copy('按状态筛选', 'Filter by status')"
          test-id="collection-status-filter"
        />
        <FormSelect
          v-if="uniqueTags.length"
          v-model="tagFilter"
          :options="tagOptions"
          :aria-label="copy('按标签筛选', 'Filter by tag')"
          test-id="collection-tag-filter"
        />
        <FormSelect
          v-if="uniqueKinds.size > 1"
          :model-value="kindFilter"
          :options="kindOptions"
          :aria-label="copy('按类型筛选', 'Filter by type')"
          test-id="collection-kind-filter"
          @update:model-value="value => kindFilter = value as 'all' | 'document' | 'bundle' | 'folder'"
        />
        <FormSelect
          :model-value="sortBy"
          :options="sortOptions"
          :aria-label="copy('排序方式', 'Sort items')"
          test-id="collection-sort-select"
          @update:model-value="value => sortBy = value as 'default' | 'updated' | 'title' | 'status'"
        />
        <UiButton
          v-if="hasActiveFilters"
          size="compact"
          variant="ghost"
          data-testid="collection-reset-filters"
          @click="resetFilters"
        >
          {{ copy('重置筛选', 'Reset') }}
        </UiButton>
      </div>
      <span class="spaces-collection-count">
        {{ filteredNodes.length }} / {{ nodes.length }}
      </span>
    </div>

    <div v-if="loading && !nodes.length" class="spaces-collection-skeleton">
      <SkeletonList :label="copy('正在加载文档列表…', 'Loading documents…')" :rows="4" icon />
    </div>

    <div v-else-if="filteredNodes.length && viewMode === 'grid'" class="spaces-card-grid motion-reveal-list">
      <button
        v-for="node in filteredNodes"
        :key="node.path"
        type="button"
        class="spaces-collection-card"
        :class="{ 'has-cover': Boolean(coverUrl(node)) }"
        :data-testid="`collection-node-${node.path}`"
        @click="emit('select-node', node)"
      >
        <span v-if="coverUrl(node)" class="spaces-card-cover">
          <img :src="coverUrl(node)" :alt="node.title" loading="lazy" @error="failedCovers[node.path] = true" />
        </span>
        <span class="spaces-card-content">
          <span class="spaces-card-icon">
            <VisualIcon
              v-if="node.icon"
              :icon="node.icon"
              :fallback="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'"
            />
            <Icon v-else :name="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'" />
          </span>
          <span class="spaces-card-body">
            <span class="spaces-card-title-row">
              <strong>{{ node.title }}</strong>
              <span
                v-if="node.status"
                class="doc-status-pill"
                :data-tone="resolveDocumentStatusTone(node.status)"
              >
                {{ formatDocumentStatusLabel(node.status, locale) }}
              </span>
              <span v-else-if="node.kind === 'bundle'" class="doc-status-pill" data-tone="neutral">
                {{ copy('卡片包', 'Bundle') }}
              </span>
            </span>
            <small v-if="node.summary">{{ node.summary }}</small>
            <span v-if="node.tags?.length || node.childCount || node.updatedAt" class="spaces-card-meta">
              <span v-for="tag in (node.tags ?? []).slice(0, 3)" :key="tag" class="spaces-card-tag">#{{ tag }}</span>
              <span v-if="(node.tags?.length ?? 0) > 3" class="spaces-card-tag">+{{ node.tags!.length - 3 }}</span>
              <span v-if="node.childCount" class="spaces-card-children">{{ node.childCount }} {{ copy('项', 'items') }}</span>
              <time v-if="node.updatedAt">{{ formatDate(node.updatedAt) }}</time>
            </span>
          </span>
        </span>
      </button>
    </div>

    <div v-else-if="filteredNodes.length && viewMode === 'list'" class="spaces-card-list motion-reveal-list">
      <button
        v-for="node in filteredNodes"
        :key="node.path"
        type="button"
        class="spaces-list-row"
        :data-testid="`collection-node-${node.path}`"
        @click="emit('select-node', node)"
      >
        <span class="spaces-card-icon compact">
          <VisualIcon
            v-if="node.icon"
            :icon="node.icon"
            :fallback="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'"
          />
          <Icon v-else :name="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'" />
        </span>
        <span class="spaces-list-main">
          <strong>{{ node.title }}</strong>
          <small v-if="node.summary">{{ node.summary }}</small>
        </span>
        <span class="spaces-list-meta">
          <span
            v-if="node.status"
            class="doc-status-pill"
            :data-tone="resolveDocumentStatusTone(node.status)"
          >
            {{ formatDocumentStatusLabel(node.status, locale) }}
          </span>
          <span v-else-if="node.kind === 'bundle'" class="doc-status-pill" data-tone="neutral">
            {{ copy('卡片包', 'Bundle') }}
          </span>
          <span v-for="tag in (node.tags ?? []).slice(0, 2)" :key="tag" class="spaces-card-tag">#{{ tag }}</span>
          <time v-if="node.updatedAt">{{ formatDate(node.updatedAt) }}</time>
        </span>
      </button>
    </div>

    <div v-else-if="filteredNodes.length && viewMode === 'table'" class="spaces-table-wrap motion-reveal" data-testid="collection-table">
      <table class="spaces-collection-table">
        <thead>
          <tr>
            <th>{{ copy('标题', 'Title') }}</th>
            <th>{{ copy('类型', 'Type') }}</th>
            <th>{{ copy('状态', 'Status') }}</th>
            <th>{{ copy('标签', 'Tags') }}</th>
            <th v-for="propKey in tablePropertyColumns" :key="propKey">{{ propKey }}</th>
            <th>{{ copy('更新', 'Updated') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="node in filteredNodes" :key="node.path">
            <td>
              <button
                type="button"
                class="spaces-table-title-btn"
                :data-testid="`collection-node-${node.path}`"
                @click="emit('select-node', node)"
              >
                <span class="spaces-table-icon">
                  <VisualIcon
                    v-if="node.icon"
                    :icon="node.icon"
                    :fallback="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'"
                  />
                  <Icon v-else :name="node.kind === 'bundle' ? 'folderOpen' : node.kind === 'folder' ? 'folder' : 'docs'" />
                </span>
                <span class="spaces-table-title-text">
                  <strong>{{ node.title }}</strong>
                  <small v-if="node.summary">{{ node.summary }}</small>
                </span>
              </button>
            </td>
            <td class="spaces-table-muted">{{ kindLabel(node.kind) }}</td>
            <td>
              <span
                v-if="node.status"
                class="doc-status-pill"
                :data-tone="resolveDocumentStatusTone(node.status)"
              >
                {{ formatDocumentStatusLabel(node.status, locale) }}
              </span>
              <span v-else class="spaces-table-muted">—</span>
            </td>
            <td>
              <span v-if="node.tags?.length" class="spaces-table-tags">
                <span v-for="tag in node.tags.slice(0, 3)" :key="tag" class="spaces-card-tag">#{{ tag }}</span>
              </span>
              <span v-else class="spaces-table-muted">—</span>
            </td>
            <td v-for="propKey in tablePropertyColumns" :key="propKey" class="spaces-table-muted">
              {{ formatProperty(node.properties?.[propKey]) }}
            </td>
            <td class="spaces-table-muted spaces-table-date">
              {{ formatDate(node.updatedAt) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else-if="nodes.length" class="spaces-collection-empty" data-testid="collection-filtered-empty">
      <Icon name="search" />
      <p>{{ copy('没有匹配当前筛选条件的文档或卡片。', 'No pages or cards match the current filters.') }}</p>
      <UiButton v-if="hasActiveFilters" size="compact" variant="secondary" @click="resetFilters">
        {{ copy('清除筛选', 'Clear filters') }}
      </UiButton>
    </div>

    <div v-else class="spaces-collection-empty">
      <Icon name="docs" />
      <p>{{ copy('点击左侧“今日笔记”或“新建页面”开始创作。', 'Click Daily Note or New page to start writing.') }}</p>
      <div v-if="space.capabilities.create && !space.readOnly" class="spaces-collection-empty-actions">
        <UiButton size="compact" variant="primary" @click="emit('create-document')">
          <Icon name="plus" />
          {{ copy('新建页面', 'New page') }}
        </UiButton>
        <UiButton size="compact" variant="secondary" @click="emit('create-bundle')">
          <Icon name="collection" />
          {{ copy('新建卡片包', 'New bundle') }}
        </UiButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.spaces-collection-view {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: var(--page-padding-block) var(--page-padding-inline) var(--page-content-bottom);
}
.spaces-collection-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}
.spaces-collection-heading {
  min-width: 0;
}
.spaces-collection-heading h1 {
  margin: 0;
  font-size: var(--page-title-size);
  font-weight: var(--page-title-weight);
  line-height: var(--page-title-line-height);
}
.spaces-collection-heading p,
.spaces-collection-heading code {
  display: block;
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  overflow-wrap: anywhere;
}
.spaces-collection-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.spaces-collection-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  margin-bottom: var(--space-4);
}
.spaces-filter-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.spaces-filter-controls :deep(.ui-select-trigger) {
  min-width: 118px;
  height: var(--control-height-compact);
  font-size: var(--font-size-caption);
}
.spaces-collection-count {
  color: var(--muted);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.spaces-collection-skeleton {
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
  overflow: hidden;
}
.spaces-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(256px, 1fr));
  gap: var(--space-3);
}
.spaces-collection-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
  padding: 0;
  color: var(--text);
  text-align: left;
  box-shadow: var(--surface-shadow);
  transition: border-color var(--motion-duration-fast) var(--motion-ease-standard),
    background-color var(--motion-duration-fast) var(--motion-ease-standard),
    box-shadow var(--motion-duration-fast) var(--motion-ease-standard);
}
@media (hover: hover) and (pointer: fine) {
  .spaces-collection-card:hover {
    border-color: var(--border-strong);
    box-shadow: var(--surface-shadow-hover);
  }
}
.spaces-card-cover {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  max-height: 132px;
  overflow: hidden;
  border-bottom: 1px solid var(--border);
  background: var(--surface-subtle);
}
.spaces-card-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.spaces-card-content {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
}
.spaces-card-icon {
  display: grid;
  width: 32px;
  height: 32px;
  flex: none;
  place-items: center;
  border-radius: var(--control-radius);
  background: var(--accent-soft);
  color: var(--accent);
}
.spaces-card-icon.compact {
  width: 28px;
  height: 28px;
}
.spaces-card-body {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 5px;
}
.spaces-card-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.spaces-card-title-row strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-body);
  font-weight: 600;
}
.spaces-card-body small {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.5;
}
.spaces-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  color: var(--muted);
  font-size: var(--font-size-caption);
}
.spaces-card-tag {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}
.spaces-card-children {
  color: var(--muted);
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
.spaces-card-list {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
  box-shadow: var(--surface-shadow);
}
.spaces-list-row {
  display: flex;
  width: 100%;
  min-width: 0;
  min-height: 56px;
  align-items: center;
  gap: var(--space-3);
  background: transparent;
  padding: var(--space-2) var(--space-4);
  color: var(--text);
  text-align: left;
  transition: background-color var(--motion-duration-fast) var(--motion-ease-standard);
}
.spaces-list-row + .spaces-list-row {
  border-top: 1px solid var(--border);
}
@media (hover: hover) and (pointer: fine) {
  .spaces-list-row:hover {
    background: var(--surface-hover);
  }
}
.spaces-list-main {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 2px;
}
.spaces-list-main strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-body);
  font-weight: 500;
}
.spaces-list-main small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}
.spaces-list-meta {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  color: var(--muted);
  font-size: var(--font-size-caption);
}
.spaces-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface);
  box-shadow: var(--surface-shadow);
}
.spaces-collection-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-body);
}
.spaces-collection-table th {
  border-bottom: 1px solid var(--border);
  background: var(--surface-subtle);
  padding: var(--space-2) var(--space-3);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}
.spaces-collection-table td {
  border-top: 1px solid var(--border);
  padding: var(--space-2) var(--space-3);
  vertical-align: middle;
}
.spaces-collection-table tbody tr:first-child td {
  border-top: 0;
}
@media (hover: hover) and (pointer: fine) {
  .spaces-collection-table tbody tr:hover {
    background: var(--surface-hover);
  }
}
.spaces-table-title-btn {
  display: flex;
  min-width: 180px;
  max-width: 360px;
  align-items: center;
  gap: var(--space-2);
  background: transparent;
  padding: 2px 0;
  color: var(--text);
  text-align: left;
}
.spaces-table-icon {
  display: grid;
  width: 24px;
  height: 24px;
  flex: none;
  place-items: center;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent);
}
.spaces-table-icon :deep(.app-icon) {
  width: 14px;
  height: 14px;
}
.spaces-table-title-text {
  display: grid;
  min-width: 0;
  gap: 1px;
}
.spaces-table-title-text strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-body);
  font-weight: 500;
}
.spaces-table-title-text small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}
.spaces-table-muted {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  white-space: nowrap;
}
.spaces-table-tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.spaces-table-date {
  font-variant-numeric: tabular-nums;
}
.spaces-collection-empty {
  display: grid;
  justify-items: center;
  gap: var(--space-3);
  border: 1px dashed var(--border);
  border-radius: var(--panel-radius);
  padding: var(--space-6);
  color: var(--muted);
  text-align: center;
}
.spaces-collection-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
}
@media (max-width: 760px) {
  .spaces-list-row {
    min-height: 64px;
    flex-wrap: wrap;
  }
  .spaces-list-meta {
    width: 100%;
    padding-left: 40px;
  }
  .spaces-filter-controls :deep(.ui-select-trigger) {
    height: 44px;
  }
}
</style>
