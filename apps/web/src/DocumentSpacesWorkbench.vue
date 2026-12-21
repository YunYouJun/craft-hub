<script setup lang="ts">
import type { DocumentCard, DocumentChecklistItem, DocumentNode, DocumentRecord, DocumentSpace, DocumentSpaceChangeEvent } from 'craft-hub'
import type { FormSelectOption } from './components/ui/select'
import type { CaptureSeed } from './native-host'
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { api } from './api'
import { Button as UiButton } from './components/ui/button'
import { DialogShell } from './components/ui/dialog'
import { Input } from './components/ui/input'
import { LoadingState } from './components/ui/loading'
import { NavigationItem, NavigationList } from './components/ui/navigation'
import { FormSelect } from './components/ui/select'
import { SkeletonList } from './components/ui/skeleton'
import { ActionToast, useActionToast } from './components/ui/toast'
import { subscribeDocumentSpaceChanges } from './document-space-events'
import CraftDocumentEditor from './documents/CraftDocumentEditor.vue'
import { formatDocumentStatusLabel, resolveDocumentStatusTone, resolveNodeCoverUrl } from './documents/document-status'
import DocumentChecklistsView from './documents/DocumentChecklistsView.vue'
import DocumentCollectionView from './documents/DocumentCollectionView.vue'
import DocumentConflictBanner from './documents/DocumentConflictBanner.vue'
import DocumentTreeBranch from './documents/DocumentTreeBranch.vue'
import { formatRawDocument } from './documents/markdown-codec'
import { useI18n } from './i18n'
import { reportNativeDraftDirty } from './native-host'
import Icon from './NavigationIcon.vue'
import { quickCaptureBridgeKey } from './quick-capture'
import { matchesShortcut } from './shortcuts'
import { useWorkbenchStore } from './store'
import VisualIcon from './VisualIcon.vue'

const props = withDefaults(defineProps<{
  embedded?: boolean
  initialSpaceId?: string
  initialDocPath?: string
  rootPath?: string
  focusMode?: boolean
}>(), {
  embedded: false,
  focusMode: false,
})

const emit = defineEmits<{
  'update:focusMode': [value: boolean]
  'navigate': [spaceId: string, docPath?: string]
  'capture-todo': [seed: CaptureSeed]
}>()

const openQuickCapture = inject(quickCaptureBridgeKey, undefined)

const store = useWorkbenchStore()
const { locale } = useI18n()
const copy = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en

const spaces = ref<DocumentSpace[]>([])
const spacesLoading = ref(true)
const spacesError = ref('')
const activeSpaceId = ref('')
const activeSpace = computed(() => spaces.value.find(space => space.id === activeSpaceId.value))
const canBindLocalSpace = computed(() => store.hostEnvironment?.capabilities.localProjectDirectories !== false)
const canChooseLocalDirectory = Boolean(window.craftHubDesktop?.selectProjectDirectory)

const nodesByParent = reactive<Record<string, DocumentNode[]>>({})
const expandedFolders = reactive<Record<string, boolean>>({})
const nodesLoading = ref(false)
const nodesError = ref('')
const selectedFolderPath = ref(props.rootPath ?? '')
const searchQuery = ref('')
const collectionViewMode = ref<'grid' | 'list' | 'table'>('grid')
const activeView = ref<'collection' | 'checklists' | 'document'>('collection')
const mainScrolled = ref(false)
const failedCardCovers = reactive<Record<string, boolean>>({})

const checklists = ref<DocumentChecklistItem[]>([])
const checklistsPartial = ref(false)
const checklistsLoadedForSpace = ref('')
const checklistsStale = ref(false)
const checklistsLoading = ref(false)
const checklistsError = ref('')

const spaceOptions = computed<FormSelectOption[]>(() =>
  spaces.value.map(space => ({ value: space.id, label: space.title })),
)

const activeDocument = ref<DocumentRecord>()
const documentLoading = ref(false)
const documentError = ref('')
const lastKnownRevision = ref('')
const draftTitle = ref('')
const draftFrontmatter = ref<Record<string, unknown>>({})
const draftMarkdown = ref('')
const draftDirty = ref(false)
const saving = ref(false)
const saveError = ref('')
const conflictState = ref<{ current: DocumentRecord, message: string, localContent: string }>()
const editorRef = ref<InstanceType<typeof CraftDocumentEditor>>()

const addSpaceDialogOpen = ref(false)
const addSpacePath = ref('')
const addSpaceTitle = ref('')
const addSpaceSubmitting = ref(false)
const addSpaceError = ref('')

const createDialogOpen = ref(false)
const createKind = ref<'document' | 'bundle' | 'subpage-card'>('document')
const createTitle = ref('')
const createSubmitting = ref(false)
const createError = ref('')

const { message: actionToast, notify: notifyToast } = useActionToast()
let autosaveTimer: ReturnType<typeof setTimeout> | undefined
let stopSpaceEvents: (() => void) | undefined

const isReadOnly = computed(() => Boolean(activeSpace.value?.readOnly || activeDocument.value?.readOnly))
const activeBundleDir = computed(() => {
  if (!activeDocument.value)
    return ''
  const fileName = activeDocument.value.path.split('/').at(-1)?.toLowerCase() ?? ''
  if (['index.md', 'brief.md', 'readme.md'].includes(fileName))
    return activeDocument.value.folderPath ?? ''
  return ''
})

const rootNodes = computed(() => nodesByParent[props.rootPath ?? ''] ?? [])

const collectionNodes = computed(() => nodesByParent[selectedFolderPath.value] ?? [])

const breadcrumbs = computed(() => {
  if (!activeSpace.value)
    return []
  if (activeDocument.value) {
    return activeDocument.value.breadcrumbs
  }
  if (!selectedFolderPath.value)
    return []
  const parts = selectedFolderPath.value.split('/').filter(Boolean)
  return parts.map((segment, index) => ({
    path: parts.slice(0, index + 1).join('/'),
    title: segment,
  }))
})

function resetSpaceTreeState(): void {
  for (const key of Object.keys(nodesByParent))
    delete nodesByParent[key]
  for (const key of Object.keys(expandedFolders))
    delete expandedFolders[key]
  for (const key of Object.keys(failedCardCovers))
    delete failedCardCovers[key]
}

async function flushPendingDraftIfNeeded(): Promise<boolean> {
  if (conflictState.value || saving.value)
    return false
  if (draftDirty.value && activeDocument.value && !isReadOnly.value)
    return saveNow()
  return true
}

async function guardNavigationBeforeLeavingDocument(): Promise<boolean> {
  const ok = await flushPendingDraftIfNeeded()
  if (!ok) {
    notifyToast(copy('当前文档尚未保存或存在冲突，请先处理后再切换。', 'Save or resolve conflicts in the current document before leaving.'), true)
    return false
  }
  return true
}

function handleCaptureTodo(seed: CaptureSeed): void {
  emit('capture-todo', seed)
  openQuickCapture?.(seed)
}

async function loadSpaceChecklists(): Promise<void> {
  const spaceId = activeSpaceId.value
  if (!spaceId)
    return
  checklistsLoading.value = true
  checklistsError.value = ''
  try {
    const result = await api.documentSpaceChecklists(spaceId, props.rootPath ?? '')
    if (activeSpaceId.value !== spaceId)
      return
    checklists.value = result.items
    checklistsPartial.value = result.partial
    checklistsLoadedForSpace.value = spaceId
    checklistsStale.value = false
  }
  catch (caught) {
    if (activeSpaceId.value !== spaceId)
      return
    checklistsError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    if (activeSpaceId.value === spaceId)
      checklistsLoading.value = false
  }
}

async function openChecklistsView(): Promise<void> {
  if (!activeSpaceId.value)
    return
  if (!await guardNavigationBeforeLeavingDocument())
    return
  clearAutosave()
  activeDocument.value = undefined
  conflictState.value = undefined
  draftDirty.value = false
  activeView.value = 'checklists'
  mainScrolled.value = false
  emit('navigate', activeSpaceId.value)
  if (checklistsLoadedForSpace.value !== activeSpaceId.value || checklistsStale.value)
    await loadSpaceChecklists()
}

function handleMainScroll(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLElement))
    return
  if (target.matches('.spaces-collection-view, .spaces-checklists-view, .craft-canvas-scroll'))
    mainScrolled.value = target.scrollTop > 0
}

function subpageCoverUrl(card: DocumentCard): string {
  if (!activeSpaceId.value || failedCardCovers[card.path])
    return ''
  return resolveNodeCoverUrl(activeSpaceId.value, card)
}

async function loadNodes(parentPath = ''): Promise<DocumentNode[]> {
  if (!activeSpaceId.value)
    return []
  nodesLoading.value = true
  nodesError.value = ''
  try {
    const list = await api.documentSpaceNodes(activeSpaceId.value, parentPath)
    nodesByParent[parentPath] = list
    return list
  }
  catch (caught) {
    nodesError.value = caught instanceof Error ? caught.message : String(caught)
    return []
  }
  finally {
    nodesLoading.value = false
  }
}

async function openDocument(docPath: string, options: { emitNav?: boolean } = { emitNav: true }): Promise<void> {
  if (!activeSpaceId.value || !docPath)
    return
  if (activeDocument.value?.path !== docPath && !await guardNavigationBeforeLeavingDocument())
    return

  clearAutosave()
  activeView.value = 'document'
  mainScrolled.value = false
  documentLoading.value = true
  documentError.value = ''
  conflictState.value = undefined
  saveError.value = ''
  try {
    const doc = await api.readDocument(activeSpaceId.value, docPath)
    activeDocument.value = doc
    lastKnownRevision.value = doc.revision
    draftTitle.value = doc.title
    draftFrontmatter.value = { ...doc.frontmatter }
    draftMarkdown.value = doc.markdown
    draftDirty.value = false
    if (doc.folderPath) {
      selectedFolderPath.value = doc.folderPath
      expandedFolders[doc.folderPath] = true
    }
    if (options.emitNav)
      emit('navigate', activeSpaceId.value, doc.path)
  }
  catch (caught) {
    documentError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    documentLoading.value = false
  }
}

async function selectSpace(spaceId: string, initialDoc?: string): Promise<void> {
  if (!spaceId)
    return
  if (activeSpaceId.value && activeSpaceId.value !== spaceId && !await guardNavigationBeforeLeavingDocument())
    return
  clearAutosave()
  activeSpaceId.value = spaceId
  activeDocument.value = undefined
  activeView.value = 'collection'
  mainScrolled.value = false
  conflictState.value = undefined
  draftDirty.value = false
  saveError.value = ''
  documentError.value = ''
  checklists.value = []
  checklistsPartial.value = false
  checklistsLoadedForSpace.value = ''
  checklistsStale.value = false
  checklistsError.value = ''
  selectedFolderPath.value = props.rootPath ?? ''
  resetSpaceTreeState()
  const rootList = await loadNodes(props.rootPath ?? '')
  if (initialDoc) {
    await openDocument(initialDoc, { emitNav: false })
  }
  else {
    emit('navigate', spaceId)
    if (!rootList.length)
      selectedFolderPath.value = props.rootPath ?? ''
  }
}

async function loadSpaces(requestedId?: string): Promise<void> {
  spacesLoading.value = true
  spacesError.value = ''
  try {
    const list = await api.documentSpaces()
    if (requestedId && (props.initialSpaceId !== requestedId || !list.some(space => space.id === requestedId)))
      return
    spaces.value = list
    const targetSpace = (props.initialSpaceId && list.some(space => space.id === props.initialSpaceId))
      ? props.initialSpaceId
      : (activeSpaceId.value && list.some(space => space.id === activeSpaceId.value))
          ? activeSpaceId.value
          : (list[0]?.id ?? '')

    if (targetSpace) {
      await selectSpace(targetSpace, props.initialDocPath)
    }
    else {
      activeSpaceId.value = ''
      activeDocument.value = undefined
      resetSpaceTreeState()
    }
  }
  catch (caught) {
    spacesError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    spacesLoading.value = false
  }
}

async function toggleFolder(folderPath: string): Promise<void> {
  const next = !expandedFolders[folderPath]
  expandedFolders[folderPath] = next
  if (next)
    await loadNodes(folderPath)
}

async function selectNode(node: DocumentNode): Promise<void> {
  if (node.kind === 'folder') {
    if (!await guardNavigationBeforeLeavingDocument())
      return
    clearAutosave()
    activeDocument.value = undefined
    activeView.value = 'collection'
    mainScrolled.value = false
    selectedFolderPath.value = node.path
    expandedFolders[node.path] = true
    await loadNodes(node.path)
    if (activeSpaceId.value)
      emit('navigate', activeSpaceId.value)
    return
  }
  await openDocument(node.primaryDocumentPath ?? node.path)
}

async function enterCollectionFolder(folderPath = ''): Promise<void> {
  if (!await guardNavigationBeforeLeavingDocument())
    return
  clearAutosave()
  activeDocument.value = undefined
  activeView.value = 'collection'
  mainScrolled.value = false
  conflictState.value = undefined
  draftDirty.value = false
  selectedFolderPath.value = folderPath
  void loadNodes(folderPath)
  if (activeSpaceId.value)
    emit('navigate', activeSpaceId.value)
}

function openCreateDialog(kind: 'document' | 'bundle' | 'subpage-card'): void {
  createKind.value = kind
  createTitle.value = ''
  createError.value = ''
  createDialogOpen.value = true
}

function deriveSlug(title: string): string {
  const trimmed = title.trim()
  const cleaned = Array.from(trimmed, ch => ('\\/:*?"<>|'.includes(ch) ? '-' : ch))
    .join('')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || `note-${Date.now()}`
}

async function submitCreateDocument(): Promise<void> {
  const title = createTitle.value.trim()
  if (!title || !activeSpaceId.value || createSubmitting.value)
    return
  createSubmitting.value = true
  createError.value = ''
  try {
    const parentPath = createKind.value === 'subpage-card'
      ? (activeDocument.value?.folderPath ?? selectedFolderPath.value)
      : selectedFolderPath.value
    const slug = deriveSlug(title)
    const created = await api.createDocument(activeSpaceId.value, {
      parentPath: parentPath || undefined,
      name: slug,
      title,
      kind: createKind.value === 'bundle' ? 'bundle' : 'document',
    })
    createDialogOpen.value = false
    await loadNodes(parentPath || '')
    if (createKind.value === 'subpage-card' && activeDocument.value) {
      const targetRef = `./${slug}.md`
      editorRef.value?.insertPageCard(targetRef, title)
      await saveNow()
      const refreshed = await api.readDocument(activeSpaceId.value, activeDocument.value.path)
      activeDocument.value = refreshed
      lastKnownRevision.value = refreshed.revision
    }
    else {
      await openDocument(created.path)
    }
  }
  catch (caught) {
    createError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    createSubmitting.value = false
  }
}

async function openTodayDailyNote(): Promise<void> {
  if (!activeSpaceId.value || activeSpace.value?.readOnly)
    return
  try {
    const doc = await api.openDailyNote(activeSpaceId.value)
    await Promise.all([loadNodes(''), loadNodes('daily')])
    expandedFolders.daily = true
    await openDocument(doc.path)
  }
  catch (caught) {
    documentError.value = caught instanceof Error ? caught.message : String(caught)
  }
}

async function chooseLocalFolder(): Promise<void> {
  const selected = await window.craftHubDesktop?.selectProjectDirectory?.()
  if (selected)
    addSpacePath.value = selected
}

async function submitAddLocalSpace(): Promise<void> {
  const path = addSpacePath.value.trim()
  if (!path || addSpaceSubmitting.value)
    return
  addSpaceSubmitting.value = true
  addSpaceError.value = ''
  try {
    const created = await api.registerLocalDocumentSpace({
      path,
      ...(addSpaceTitle.value.trim() ? { title: addSpaceTitle.value.trim() } : {}),
    })
    addSpaceDialogOpen.value = false
    addSpacePath.value = ''
    addSpaceTitle.value = ''
    spaces.value = await api.documentSpaces()
    await selectSpace(created.id)
  }
  catch (caught) {
    addSpaceError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    addSpaceSubmitting.value = false
  }
}

async function unregisterCurrentSpace(): Promise<void> {
  if (!activeSpace.value || activeSpace.value.kind !== 'local')
    return
  await api.unregisterLocalDocumentSpace(activeSpace.value.id)
  activeSpaceId.value = ''
  await loadSpaces()
}

function clearAutosave(): void {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer)
    autosaveTimer = undefined
  }
}

function handleDraftUpdate(payload: { title: string, frontmatter: Record<string, unknown>, markdown: string }): void {
  draftTitle.value = payload.title
  draftFrontmatter.value = payload.frontmatter
  draftMarkdown.value = payload.markdown
  draftDirty.value = true
  saveError.value = ''
  if (isReadOnly.value || conflictState.value)
    return
  clearAutosave()
  autosaveTimer = setTimeout(() => {
    void saveNow()
  }, 800)
}

async function saveNow(force = false, explicitPayload?: { markdown: string, frontmatter: Record<string, unknown> }): Promise<boolean> {
  if (!activeSpaceId.value || !activeDocument.value || isReadOnly.value)
    return true
  if (saving.value)
    return false
  clearAutosave()
  const payload = explicitPayload ?? editorRef.value?.flushDraft() ?? {
    markdown: draftMarkdown.value,
    frontmatter: draftFrontmatter.value,
  }
  const expectedRevision = force
    ? conflictState.value?.current.revision
    : lastKnownRevision.value || activeDocument.value.revision
  saving.value = true
  saveError.value = ''
  try {
    const result = await api.writeDocument(activeSpaceId.value, {
      path: activeDocument.value.path,
      markdown: payload.markdown,
      frontmatter: payload.frontmatter,
      expectedRevision,
    })
    if (result.status === 'conflict') {
      conflictState.value = {
        current: result.current,
        message: result.message,
        localContent: formatRawDocument(payload.markdown, payload.frontmatter),
      }
      return false
    }
    activeDocument.value = result.document
    lastKnownRevision.value = result.document.revision
    draftTitle.value = result.document.title
    draftFrontmatter.value = { ...result.document.frontmatter }
    draftMarkdown.value = result.document.markdown
    draftDirty.value = false
    conflictState.value = undefined
    await loadNodes(result.document.folderPath ?? '')
    if (activeView.value === 'checklists')
      void loadSpaceChecklists()
    else if (checklistsLoadedForSpace.value === activeSpaceId.value)
      checklistsStale.value = true
    return true
  }
  catch (caught) {
    saveError.value = caught instanceof Error ? caught.message : String(caught)
    return false
  }
  finally {
    saving.value = false
  }
}

async function reloadFromDisk(): Promise<void> {
  if (!activeSpaceId.value || !activeDocument.value)
    return
  conflictState.value = undefined
  draftDirty.value = false
  await openDocument(activeDocument.value.path, { emitNav: false })
}

async function keepLocalVersion(): Promise<void> {
  await saveNow(true)
}

function handleOpenCard(targetPath: string): void {
  void openDocument(targetPath)
}

function openSubpageFromCard(card: DocumentCard): void {
  void openDocument(card.path)
}

async function handleCopyHandoff(selectionText: string): Promise<void> {
  if (!activeSpace.value || !activeDocument.value)
    return
  const lines = [
    `- Space: ${activeSpace.value.title} (${activeSpace.value.id})`,
    ...(activeSpace.value.rootPath ? [`- Local Root: ${activeSpace.value.rootPath}`] : []),
    `- Document: ${activeDocument.value.path}`,
    `- Revision: ${activeDocument.value.revision}`,
    `- Title: ${draftTitle.value || activeDocument.value.title}`,
  ]
  if (selectionText.trim())
    lines.push('', 'Excerpt:', '```markdown', selectionText.trim(), '```')
  const payload = lines.join('\n')
  try {
    await navigator.clipboard?.writeText(payload)
    notifyToast(copy('已复制 AI / Paseo 上下文', 'Copied AI / Paseo handoff context'))
  }
  catch {
    notifyToast(copy('复制失败，请检查剪贴板权限', 'Clipboard unavailable'), true)
  }
}

async function handleExternalChange(event: DocumentSpaceChangeEvent): Promise<void> {
  if (event.spaceId !== activeSpaceId.value)
    return
  const affectedDirs = new Set<string>([props.rootPath ?? ''])
  for (const changedPath of event.paths) {
    const slash = changedPath.lastIndexOf('/')
    if (slash > 0)
      affectedDirs.add(changedPath.slice(0, slash))
  }
  await Promise.all([...affectedDirs].map(dir => loadNodes(dir).catch(() => [])))
  if (event.paths.some(path => path.toLowerCase().endsWith('.md'))) {
    if (activeView.value === 'checklists')
      void loadSpaceChecklists()
    else if (checklistsLoadedForSpace.value === activeSpaceId.value)
      checklistsStale.value = true
  }

  const currentDoc = activeDocument.value
  if (!currentDoc || !event.paths.includes(currentDoc.path))
    return

  try {
    const latest = await api.readDocument(activeSpaceId.value, currentDoc.path)
    if (latest.revision === lastKnownRevision.value)
      return
    if (!draftDirty.value) {
      activeDocument.value = latest
      lastKnownRevision.value = latest.revision
      draftTitle.value = latest.title
      draftFrontmatter.value = { ...latest.frontmatter }
      draftMarkdown.value = latest.markdown
      conflictState.value = undefined
    }
    else {
      conflictState.value = {
        current: latest,
        message: copy('磁盘文件在外部被更新，当前包含未保存内容。', 'File updated on disk while you have unsaved edits.'),
        localContent: formatRawDocument(draftMarkdown.value, draftFrontmatter.value),
      }
    }
  }
  catch {
    // External delete/transient lock leaves existing editor content intact.
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing)
    return
  const platform = window.craftHubDesktop?.platform ?? navigator.platform
  if (matchesShortcut(event, 'Mod+J', platform)) {
    event.preventDefault()
    void openTodayDailyNote()
    return
  }
  if (matchesShortcut(event, 'Mod+\\', platform)) {
    event.preventDefault()
    emit('update:focusMode', !props.focusMode)
  }
}

async function refresh(): Promise<void> {
  await loadSpaces()
}

defineExpose({ refresh })

watch(() => [props.initialSpaceId, props.initialDocPath] as const, ([spaceId, docPath], [prevSpaceId, prevDocPath]) => {
  // The native space picker can register a directory while this editor stays mounted.
  if (spaceId && spaceId !== activeSpaceId.value) {
    if (!spaces.value.some(space => space.id === spaceId)) {
      if (!spacesLoading.value)
        void loadSpaces(spaceId)
      return
    }
    void selectSpace(spaceId, docPath)
    return
  }
  if (docPath && docPath !== activeDocument.value?.path && docPath !== prevDocPath && spaceId === prevSpaceId) {
    void openDocument(docPath, { emitNav: false })
    return
  }
  if (!docPath && prevDocPath && spaceId === activeSpaceId.value) {
    activeDocument.value = undefined
    if (activeView.value === 'document')
      activeView.value = 'collection'
    conflictState.value = undefined
    draftDirty.value = false
  }
})

const hasUnsavedWork = computed(() => draftDirty.value || Boolean(conflictState.value) || saving.value)

watch(hasUnsavedWork, (dirty) => {
  reportNativeDraftDirty(dirty)
}, { immediate: true })

onMounted(() => {
  if (!props.embedded)
    window.addEventListener('keydown', onKeydown)
  stopSpaceEvents = subscribeDocumentSpaceChanges(event => void handleExternalChange(event))
  void loadSpaces()
})

onBeforeUnmount(() => {
  if (!props.embedded)
    window.removeEventListener('keydown', onKeydown)
  clearAutosave()
  stopSpaceEvents?.()
  reportNativeDraftDirty(false)
})
</script>

<template>
  <section class="document-spaces-workbench" :class="{ embedded, 'focus-mode': focusMode }" data-testid="document-spaces-workbench">
    <aside v-if="!focusMode" class="spaces-sidebar" data-testid="spaces-sidebar">
      <header class="spaces-sidebar-header">
        <div class="spaces-selector-row">
          <FormSelect
            v-if="spaces.length"
            class="spaces-selector-control"
            :model-value="activeSpaceId"
            :options="spaceOptions"
            :aria-label="copy('文档空间', 'Document space')"
            test-id="space-selector"
            @update:model-value="value => selectSpace(value)"
          />
          <strong v-else class="spaces-sidebar-title">{{ copy('文档空间', 'Document Spaces') }}</strong>

          <UiButton
            v-if="canBindLocalSpace"
            size="icon"
            variant="ghost"
            :title="copy('添加本地目录', 'Add local folder')"
            aria-label="Add local folder"
            data-testid="add-local-space-button"
            @click="addSpaceDialogOpen = true"
          >
            <Icon name="plus" />
          </UiButton>
          <UiButton
            v-if="activeSpace?.kind === 'local' && canBindLocalSpace"
            size="icon"
            variant="ghost"
            :title="copy('移除空间绑定（不删除文件）', 'Unregister space')"
            aria-label="Unregister space"
            data-testid="remove-local-space-button"
            @click="unregisterCurrentSpace"
          >
            <Icon name="trash" />
          </UiButton>
        </div>

        <NavigationList v-if="activeSpace" variant="sidebar" class="spaces-primary-nav" :aria-label="copy('空间视图', 'Space views')">
          <NavigationItem
            :aria-current="activeView === 'collection' && selectedFolderPath === (rootPath ?? '') ? 'page' : undefined"
            data-testid="space-all-docs-button"
            @click="enterCollectionFolder(rootPath ?? '')"
          >
            <template #icon><Icon name="collection" /></template>
            <span class="ui-navigation-label">{{ copy('全部文档', 'All Documents') }}</span>
          </NavigationItem>
          <NavigationItem
            v-if="!activeSpace.readOnly"
            data-testid="daily-note-button"
            @click="openTodayDailyNote"
          >
            <template #icon><Icon name="calendar" /></template>
            <span class="ui-navigation-label">{{ copy('今日笔记', 'Daily Note') }}</span>
            <kbd class="spaces-nav-hint">⌘J</kbd>
          </NavigationItem>
          <NavigationItem
            :aria-current="activeView === 'checklists' ? 'page' : undefined"
            data-testid="space-checklists-button"
            @click="openChecklistsView"
          >
            <template #icon><Icon name="list" /></template>
            <span class="ui-navigation-label">{{ copy('文档检查清单', 'Checklists') }}</span>
          </NavigationItem>
        </NavigationList>

        <div v-if="activeSpace && activeSpace.capabilities.create && !activeSpace.readOnly" class="spaces-quick-actions">
          <UiButton
            size="compact"
            variant="secondary"
            data-testid="new-document-button"
            @click="openCreateDialog('document')"
          >
            <Icon name="docs" />
            {{ copy('新建页面', 'New page') }}
          </UiButton>
          <UiButton
            size="compact"
            variant="ghost"
            :title="copy('新建目录卡片包', 'New folder bundle')"
            data-testid="new-bundle-button"
            @click="openCreateDialog('bundle')"
          >
            <Icon name="collection" />
            {{ copy('卡片包', 'Bundle') }}
          </UiButton>
        </div>

        <div v-if="activeSpace" class="spaces-search-box">
          <Icon name="search" />
          <input
            v-model="searchQuery"
            type="search"
            :placeholder="copy('过滤文档、卡片与清单…', 'Filter pages, cards, and checklists…')"
            aria-label="Filter documents"
            data-testid="space-search-input"
          />
          <button v-if="searchQuery" type="button" aria-label="Clear search" @click="searchQuery = ''">
            <Icon name="close" />
          </button>
        </div>
      </header>

      <div class="spaces-tree-scroll">
        <SkeletonList v-if="spacesLoading || (nodesLoading && !rootNodes.length)" :label="copy('正在加载文档空间…', 'Loading spaces…')" :rows="5" :meta="false" />
        <p v-else-if="nodesError" class="spaces-tree-error">{{ nodesError }}</p>
        <p v-else-if="activeSpace && !rootNodes.length" class="spaces-tree-empty">
          {{ copy('此目录中还没有 Markdown 文档。', 'No Markdown documents in this folder yet.') }}
        </p>
        <DocumentTreeBranch
          v-else-if="activeSpace"
          :nodes="rootNodes"
          :nodes-by-parent="nodesByParent"
          :expanded-folders="expandedFolders"
          :active-doc-path="activeDocument?.path ?? ''"
          :active-folder-path="activeView === 'collection' ? selectedFolderPath : ''"
          :search-query="searchQuery"
          @toggle-folder="toggleFolder"
          @select-node="selectNode"
        />
      </div>
    </aside>

    <main class="spaces-main" @scroll.capture="handleMainScroll">
      <ActionToast :message="actionToast" />

      <section v-if="!spacesLoading && !spaces.length" class="spaces-empty-onboarding" data-testid="spaces-empty-state">
        <div class="spaces-empty-card">
          <span class="spaces-empty-icon"><Icon name="docs" /></span>
          <h1>{{ copy('本地优先的文档与灵感空间', 'Local-first Document Spaces') }}</h1>
          <p>{{ copy('挂载本机 Markdown 目录或项目文档库，用卡片、折叠块、今日笔记与本地 AI 一起创作，文件始终留在你的磁盘上。', 'Mount a local Markdown folder to write with Craft-style cards, toggles, daily notes, and local AI handoff while files stay on disk.') }}</p>
          <div class="spaces-empty-actions">
            <UiButton v-if="canBindLocalSpace" variant="primary" data-testid="empty-add-space-button" @click="addSpaceDialogOpen = true">
              <Icon name="folderOpen" />
              {{ copy('添加本地文档目录', 'Add local Markdown folder') }}
            </UiButton>
            <p v-else class="spaces-hosted-hint">{{ copy('当前托管环境不支持挂载本机目录，可查看插件提供的只读文档空间。', 'Local directories are unavailable on this host.') }}</p>
          </div>
          <p v-if="spacesError" class="spaces-tree-error">{{ spacesError }}</p>
        </div>
      </section>

      <template v-else-if="activeSpace">
        <nav v-if="breadcrumbs.length || activeDocument || activeView === 'checklists'" class="spaces-breadcrumbs" :class="{ scrolled: mainScrolled }" aria-label="Document breadcrumbs">
          <button type="button" class="spaces-breadcrumb-item" data-testid="breadcrumb-root" @click="enterCollectionFolder(rootPath ?? '')">
            <Icon name="folderOpen" />
            {{ activeSpace.title }}
          </button>
          <template v-if="activeView === 'checklists'">
            <Icon name="arrowRight" class="spaces-breadcrumb-sep" />
            <span class="spaces-breadcrumb-item current">{{ copy('文档检查清单', 'Checklists') }}</span>
          </template>
          <template v-for="(crumb, index) in breadcrumbs" v-else :key="crumb.path">
            <Icon name="arrowRight" class="spaces-breadcrumb-sep" />
            <button
              type="button"
              class="spaces-breadcrumb-item"
              :class="{ current: index === breadcrumbs.length - 1 && activeDocument }"
              @click="index === breadcrumbs.length - 1 && activeDocument ? undefined : crumb.path.endsWith('.md') ? openDocument(crumb.path) : enterCollectionFolder(crumb.path)"
            >
              {{ crumb.title }}
            </button>
          </template>
          <UiButton
            v-if="focusMode"
            size="compact"
            variant="ghost"
            class="spaces-exit-focus"
            data-testid="exit-focus-mode"
            @click="emit('update:focusMode', false)"
          >
            {{ copy('退出专注 (⌘\\)', 'Exit focus') }}
          </UiButton>
        </nav>

        <LoadingState v-if="activeView === 'document' && documentLoading && !activeDocument" class="spaces-loading-panel" :label="copy('正在打开文档…', 'Opening document…')" variant="page" />

        <section v-else-if="activeView === 'document' && activeDocument" class="spaces-document-view">
          <DocumentConflictBanner
            v-if="conflictState"
            :path="activeDocument.path"
            :message="conflictState.message"
            :disk-content="conflictState.current.rawContent"
            :local-content="conflictState.localContent"
            :saving="saving"
            @reload="reloadFromDisk"
            @keep-local="keepLocalVersion"
          />

          <p v-if="documentError" class="spaces-tree-error">{{ documentError }}</p>

          <CraftDocumentEditor
            ref="editorRef"
            :space="activeSpace"
            :document="activeDocument"
            :focus-mode="focusMode"
            :saving="saving"
            :dirty="draftDirty"
            :has-conflict="Boolean(conflictState)"
            :save-error="saveError"
            @update-draft="handleDraftUpdate"
            @save="payload => saveNow(false, payload)"
            @open-card="handleOpenCard"
            @request-subpage-card="openCreateDialog('subpage-card')"
            @toggle-focus="emit('update:focusMode', !focusMode)"
            @copy-handoff="handleCopyHandoff"
            @capture-todo="handleCaptureTodo"
          />

          <footer v-if="activeDocument.cards.length || activeBundleDir" class="spaces-subpage-strip" data-testid="subpage-cards-strip">
            <div class="spaces-subpage-strip-header">
              <h2>{{ copy('关联子页面与卡片', 'Subpage cards') }}</h2>
              <UiButton
                v-if="!isReadOnly && activeSpace.capabilities.create"
                size="compact"
                variant="secondary"
                data-testid="add-subpage-card-button"
                @click="openCreateDialog('subpage-card')"
              >
                <Icon name="plus" />
                {{ copy('添加子页面卡片', 'Add subpage card') }}
              </UiButton>
            </div>
            <div v-if="activeDocument.cards.length" class="spaces-subpage-grid">
              <button
                v-for="card in activeDocument.cards"
                :key="card.path"
                type="button"
                class="spaces-subpage-card"
                data-testid="subpage-card-item"
                @click="openSubpageFromCard(card)"
              >
                <span v-if="subpageCoverUrl(card)" class="spaces-subpage-cover">
                  <img :src="subpageCoverUrl(card)" :alt="card.title" loading="lazy" @error="failedCardCovers[card.path] = true" />
                </span>
                <span class="spaces-subpage-content">
                  <span class="spaces-card-icon">
                    <VisualIcon v-if="card.icon" :icon="card.icon" :fallback="card.kind === 'bundle' ? 'folderOpen' : 'docs'" />
                    <Icon v-else :name="card.kind === 'bundle' ? 'folderOpen' : 'docs'" />
                  </span>
                  <span class="spaces-card-body">
                    <span class="spaces-card-title-row">
                      <strong>{{ card.title }}</strong>
                      <span
                        v-if="card.status"
                        class="doc-status-pill"
                        :data-tone="resolveDocumentStatusTone(card.status)"
                      >
                        {{ formatDocumentStatusLabel(card.status, locale) }}
                      </span>
                    </span>
                    <small v-if="card.summary">{{ card.summary }}</small>
                    <small v-else>{{ card.path }}</small>
                  </span>
                </span>
              </button>
            </div>
          </footer>
        </section>

        <DocumentChecklistsView
          v-else-if="activeView === 'checklists'"
          :space="activeSpace"
          :items="checklists"
          :partial="checklistsPartial"
          :loading="checklistsLoading"
          :error="checklistsError"
          :search-query="searchQuery"
          @refresh="loadSpaceChecklists"
          @open-document="openDocument"
          @capture-todo="handleCaptureTodo"
        />

        <DocumentCollectionView
          v-else
          :space="activeSpace"
          :folder-path="selectedFolderPath"
          :nodes="collectionNodes"
          :loading="nodesLoading"
          :search-query="searchQuery"
          :view-mode="collectionViewMode"
          @update:view-mode="mode => collectionViewMode = mode"
          @select-node="selectNode"
          @create-document="openCreateDialog('document')"
          @create-bundle="openCreateDialog('bundle')"
        />
      </template>
    </main>

    <DialogShell v-model:open="addSpaceDialogOpen" layout="panel">
      <template #title>{{ copy('添加本地文档目录', 'Add local document folder') }}</template>
      <template #description>{{ copy('选择一个已有的 Markdown 文件夹；Craft Hub 只读取与编辑你选定的目录，不会移动原有文件。', 'Choose an existing folder containing Markdown notes or docs. Files stay in place on disk.') }}</template>
      <form id="add-local-space-form" class="spaces-dialog-form" data-testid="add-local-space-form" @submit.prevent="submitAddLocalSpace">
        <label class="spaces-dialog-field">
          <span>{{ copy('目录路径', 'Folder path') }}</span>
          <div class="spaces-path-input-row">
            <Input v-model="addSpacePath" name="space-path" placeholder="/Users/you/Documents/Notes" required />
            <UiButton v-if="canChooseLocalDirectory" type="button" size="compact" variant="secondary" @click="chooseLocalFolder">
              {{ copy('选择目录…', 'Browse…') }}
            </UiButton>
          </div>
        </label>
        <label class="spaces-dialog-field">
          <span>{{ copy('显示名称（可选）', 'Title (optional)') }}</span>
          <Input v-model="addSpaceTitle" name="space-title" :placeholder="copy('默认使用文件夹名', 'Defaults to folder name')" />
        </label>
        <p v-if="addSpaceError" class="spaces-tree-error">{{ addSpaceError }}</p>
      </form>
      <template #footer>
        <UiButton variant="secondary" @click="addSpaceDialogOpen = false">{{ copy('取消', 'Cancel') }}</UiButton>
        <UiButton type="submit" form="add-local-space-form" variant="primary" :disabled="addSpaceSubmitting">
          {{ addSpaceSubmitting ? copy('添加中…', 'Adding…') : copy('添加空间', 'Add space') }}
        </UiButton>
      </template>
    </DialogShell>

    <DialogShell v-model:open="createDialogOpen" layout="panel">
      <template #title>
        {{ createKind === 'bundle' ? copy('新建卡片包', 'New folder bundle') : createKind === 'subpage-card' ? copy('新建并嵌入子页面卡片', 'New subpage card') : copy('新建 Markdown 页面', 'New Markdown page') }}
      </template>
      <form id="create-document-form" class="spaces-dialog-form" data-testid="create-document-form" @submit.prevent="submitCreateDocument">
        <label class="spaces-dialog-field">
          <span>{{ copy('标题', 'Title') }}</span>
          <Input v-model="createTitle" name="document-title" :placeholder="copy('例如：产品发布灵感与分镜', 'e.g. Release notes & draft')" required />
        </label>
        <p v-if="createError" class="spaces-tree-error">{{ createError }}</p>
      </form>
      <template #footer>
        <UiButton variant="secondary" @click="createDialogOpen = false">{{ copy('取消', 'Cancel') }}</UiButton>
        <UiButton type="submit" form="create-document-form" variant="primary" :disabled="createSubmitting">
          {{ createSubmitting ? copy('创建中…', 'Creating…') : copy('创建', 'Create') }}
        </UiButton>
      </template>
    </DialogShell>
  </section>
</template>

<style scoped>
.document-spaces-workbench {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--workbench-canvas);
}
.document-spaces-workbench.embedded {
  min-height: 560px;
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
}
.spaces-sidebar {
  display: flex;
  flex: 0 0 264px;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--workbench-sidebar-border);
  background: var(--workbench-sidebar-background);
}
.spaces-sidebar-header {
  display: grid;
  gap: var(--space-2);
  border-bottom: 1px solid var(--workbench-sidebar-border);
  padding: var(--space-3);
}
.spaces-selector-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.spaces-selector-control {
  min-width: 0;
  flex: 1;
}
.spaces-selector-control :deep(.ui-select-trigger) {
  font-weight: 600;
}
.spaces-primary-nav {
  width: 100%;
}
.spaces-primary-nav :deep(.ui-navigation-item) {
  width: 100%;
  justify-content: flex-start;
}
.spaces-nav-hint {
  margin-left: auto;
  border-radius: 5px;
  background: var(--surface-hover);
  padding: 1px 5px;
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: var(--font-size-tiny);
}
.spaces-sidebar-title {
  flex: 1;
  font-size: var(--font-size-body);
}
.spaces-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.spaces-search-box {
  display: flex;
  height: 30px;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--border);
  border-radius: var(--control-radius);
  background: var(--surface);
  padding: 0 8px;
  color: var(--muted);
}
.spaces-search-box > .app-icon {
  width: 14px;
  height: 14px;
}
.spaces-search-box input {
  width: 0;
  min-width: 0;
  flex: 1;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: var(--font-size-caption);
}
.spaces-search-box button {
  display: grid;
  width: 18px;
  height: 18px;
  place-items: center;
  background: transparent;
  color: var(--muted);
}
.spaces-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: var(--space-2);
}
.spaces-tree-scroll :deep(.space-tree-list) {
  list-style: none;
  margin: 0;
  padding: 0;
}
.spaces-tree-scroll :deep(.space-tree-list .space-tree-list) {
  padding-left: 14px;
}
.spaces-tree-scroll :deep(.space-tree-row) {
  display: flex;
  align-items: center;
  gap: 2px;
  border-radius: var(--control-radius);
  min-height: 30px;
}
.spaces-tree-scroll :deep(.space-tree-row:hover) {
  background: var(--surface-hover);
}
.spaces-tree-scroll :deep(.space-tree-row.selected) {
  background: var(--workbench-sidebar-active-background);
  color: var(--workbench-sidebar-active-color);
  font-weight: var(--workbench-sidebar-active-weight);
}
.spaces-tree-scroll :deep(.space-tree-disclosure),
.spaces-tree-scroll :deep(.space-tree-spacer) {
  display: grid;
  width: 20px;
  height: 24px;
  flex: none;
  place-items: center;
  background: transparent;
  color: var(--muted);
}
.spaces-tree-scroll :deep(.space-tree-disclosure .app-icon) {
  width: 14px;
  height: 14px;
}
.spaces-tree-scroll :deep(.space-tree-button) {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 6px;
  border-radius: var(--control-radius);
  background: transparent;
  padding: 4px 6px 4px 2px;
  color: inherit;
  text-align: left;
  font-size: var(--workbench-sidebar-font-size);
}
.spaces-tree-scroll :deep(.space-tree-button .app-icon) {
  width: 15px;
  height: 15px;
  flex: none;
  color: var(--muted);
}
.spaces-tree-scroll :deep(.space-tree-label) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.spaces-tree-scroll :deep(.space-tree-count) {
  border-radius: var(--radius-pill);
  background: var(--surface-hover);
  padding: 0 6px;
  color: var(--muted);
  font-size: var(--font-size-caption);
}
.spaces-tree-empty,
.spaces-tree-error {
  margin: var(--space-3) var(--space-2);
  font-size: var(--font-size-caption);
}
.spaces-tree-empty {
  color: var(--muted);
}
.spaces-tree-error {
  color: var(--danger);
}
.spaces-main {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--surface);
}
.spaces-breadcrumbs {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  border-bottom: 1px solid transparent;
  background: var(--surface);
  padding: 6px var(--space-4);
  transition: border-color var(--motion-duration-fast) var(--motion-ease-standard);
}
.spaces-breadcrumbs.scrolled {
  border-bottom-color: var(--border);
}
.spaces-breadcrumb-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 6px;
  background: transparent;
  padding: 2px 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}
.spaces-breadcrumb-item:hover:not(.current) {
  background: var(--surface-hover);
  color: var(--text);
}
.spaces-breadcrumb-item.current {
  color: var(--text);
  font-weight: 600;
}
.spaces-breadcrumb-item :deep(.app-icon),
.spaces-breadcrumb-sep {
  width: 14px;
  height: 14px;
  color: var(--muted);
}
.spaces-exit-focus {
  margin-left: auto;
}
.spaces-empty-onboarding {
  display: grid;
  flex: 1;
  place-items: center;
  padding: var(--space-6);
}
.spaces-empty-card {
  display: grid;
  justify-items: center;
  max-width: 500px;
  gap: var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--panel-radius);
  background: var(--surface-subtle);
  padding: var(--space-6);
  text-align: center;
}
.spaces-empty-icon {
  display: grid;
  width: 48px;
  height: 48px;
  place-items: center;
  border-radius: 12px;
  background: var(--accent-soft);
  color: var(--accent);
}
.spaces-empty-card h1 {
  margin: 0;
  font-size: var(--font-size-heading-md);
}
.spaces-empty-card p {
  margin: 0;
  color: var(--text-secondary);
  line-height: 1.55;
}
.spaces-hosted-hint {
  color: var(--muted);
  font-size: var(--font-size-caption);
}
.spaces-loading-panel {
  flex: 1;
}
.spaces-document-view {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.spaces-subpage-strip {
  flex: none;
  border-top: 1px solid var(--border);
  background: var(--surface-subtle);
  padding: var(--space-3) var(--space-4);
}
.spaces-subpage-strip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.spaces-subpage-strip-header h2 {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 600;
}
.spaces-subpage-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--space-3);
}
.spaces-subpage-card {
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
    box-shadow var(--motion-duration-fast) var(--motion-ease-standard);
}
@media (hover: hover) and (pointer: fine) {
  .spaces-subpage-card:hover {
    border-color: var(--border-strong);
    box-shadow: var(--surface-shadow-hover);
  }
}
.spaces-subpage-cover {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 8;
  max-height: 92px;
  overflow: hidden;
  border-bottom: 1px solid var(--border);
  background: var(--surface-subtle);
}
.spaces-subpage-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.spaces-subpage-content {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3);
}
.spaces-card-icon {
  display: grid;
  width: 30px;
  height: 30px;
  flex: none;
  place-items: center;
  border-radius: var(--control-radius);
  background: var(--accent-soft);
  color: var(--accent);
}
.spaces-card-body {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 3px;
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
  line-height: 1.45;
}
.doc-status-pill {
  display: inline-flex;
  flex: none;
  align-items: center;
  border-radius: var(--radius-pill);
  background: var(--surface-muted);
  padding: 1px 7px;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 500;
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
.spaces-dialog-form {
  display: grid;
  gap: var(--space-3);
}
.spaces-dialog-field {
  display: grid;
  gap: var(--space-1);
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
}
.spaces-path-input-row {
  display: flex;
  gap: var(--space-2);
}
.spaces-path-input-row :deep(input) {
  flex: 1;
}
@media (max-width: 900px) {
  .document-spaces-workbench {
    flex-direction: column;
  }
  .spaces-sidebar {
    flex: none;
    max-height: 240px;
    border-right: 0;
    border-bottom: 1px solid var(--workbench-sidebar-border);
  }
}
</style>
