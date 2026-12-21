import type { CraftHubPlugin, IntegrationConnectionStatus, IntegrationEntity, IntegrationEntityPage, IntegrationEntityQuery, IntegrationProviderContext, IntegrationStatusTransitionPage } from 'craft-hub'
import type { GhCommandRunner, GhProject, GhProjectFieldValue, GhProjectItem, GhViewer } from './client'
import { createHash } from 'node:crypto'
import { createGitHubProjectsClient } from './client'

export type { GhCommandRunner }

const pluginId = 'github-projects'
const unsetStatusId = '__none__'
const maxPreviewLength = 240

const msgMissingCli = 'Install the GitHub CLI (gh) and run gh auth login -s project.'
const msgUnauthenticated = 'Sign in to GitHub with gh auth login -s project to load your Projects.'
const msgMissingScope = 'Grant project scope with gh auth refresh -s project to read and update Projects.'

const copy = (context: IntegrationProviderContext, zh: string, en: string): string => context.locale === 'zh-CN' ? zh : en

function mapStatusCategory(label: string | undefined, contentState: string | null | undefined): NonNullable<IntegrationEntity['statusCategory']> {
  const normalized = (label ?? '').trim().toLowerCase()
  if (['done', 'completed', 'shipped', 'released'].includes(normalized))
    return 'done'
  if (['cancelled', 'canceled', 'won\'t fix', 'wontfix', 'dropped', 'deprecated', 'archived', 'obsolete'].includes(normalized))
    return 'cancelled'
  if (['in review', 'review', 'reviewing'].includes(normalized))
    return 'review'
  if (['testing', 'qa'].includes(normalized))
    return 'testing'
  if (['in progress', 'doing', 'active', 'working'].includes(normalized))
    return 'active'
  if (['backlog', 'planning', 'needs context', 'triage'].includes(normalized))
    return 'planning'
  if (['todo', 'to do', 'ready', 'open'].includes(normalized))
    return 'open'
  if (contentState === 'CLOSED' || contentState === 'MERGED')
    return 'closed'
  return 'open'
}

function priorityTone(label: string): NonNullable<IntegrationEntity['priority']>['tone'] {
  const normalized = label.trim().toLowerCase()
  if (/\b(?:p0|urgent|critical|blocker|high)\b/.test(normalized))
    return 'danger'
  if (/\b(?:p1|medium|normal)\b/.test(normalized))
    return 'warning'
  if (/\b(?:p2|p3|low|minor)\b/.test(normalized))
    return 'info'
  return 'neutral'
}

function findFieldValue(item: GhProjectItem, candidateNames: string[]): GhProjectFieldValue | undefined {
  const targets = new Set(candidateNames.map(name => name.toLowerCase()))
  return (item.fieldValues?.nodes ?? []).find((value): value is GhProjectFieldValue => {
    const name = value?.field?.name?.trim().toLowerCase()
    return Boolean(name && targets.has(name))
  })
}

function previewText(body: string | null | undefined, full: boolean): string | undefined {
  if (!body)
    return undefined
  const trimmed = body.trim()
  if (!trimmed)
    return undefined
  if (full)
    return trimmed
  const collapsed = trimmed.replace(/\s+/g, ' ')
  return collapsed.length <= maxPreviewLength ? collapsed : `${collapsed.slice(0, maxPreviewLength - 1)}…`
}

function projectDisplayTitle(project: Pick<GhProject, 'title' | 'ownerType' | 'ownerLogin'>): string {
  return project.ownerType === 'organization' ? `${project.ownerLogin} / ${project.title}` : project.title
}

function mapEntity(
  context: IntegrationProviderContext,
  viewer: GhViewer,
  project: Omit<GhProject, 'items' | 'hasNextPage'>,
  item: GhProjectItem,
  options: { fullBody?: boolean } = {},
): IntegrationEntity | undefined {
  const content = item.content
  if (!content)
    return undefined
  const contentType = content.__typename === 'PullRequest'
    ? 'pull-request'
    : content.__typename === 'Issue' ? 'issue' : 'draft'
  const statusField = project.fields.find(field => field.name.trim().toLowerCase() === 'status')
  const statusValue = findFieldValue(item, ['status'])
  const priorityValue = findFieldValue(item, ['priority'])
  const sizeValue = findFieldValue(item, ['size'])
  const aiReadinessValue = findFieldValue(item, ['ai-readiness', 'ai readiness'])
  const statusLabel = statusValue?.name?.trim() || copy(context, '未设状态', 'No Status')
  const statusOptionId = statusValue?.optionId?.trim() || undefined
  const priorityLabel = priorityValue?.name?.trim() || priorityValue?.text?.trim() || undefined
  const sizeLabel = sizeValue?.name?.trim() || sizeValue?.text?.trim() || undefined
  const aiReadinessLabel = aiReadinessValue?.name?.trim() || aiReadinessValue?.text?.trim() || undefined
  const repo = content.repository ?? undefined
  const assignees = (content.assignees?.nodes ?? [])
    .filter((actor): actor is NonNullable<typeof actor> => Boolean(actor?.login))
    .map(actor => ({
      id: actor.login,
      label: actor.name?.trim() || actor.login,
      ...(actor.url ? { url: actor.url } : {}),
    }))
  const authorLogin = content.author?.login ?? content.creator?.login ?? undefined
  const isAssignedToViewer = assignees.some(actor => actor.id === viewer.login)
  const membershipRelation = isAssignedToViewer
    ? 'assigned'
    : (project.ownerType === 'user' || (authorLogin === viewer.login && assignees.length === 0))
        ? 'owned'
        : 'unknown'
  const labels = (content.labels?.nodes ?? []).flatMap(label => label?.name ? [label.name] : [])
  const displayProject = projectDisplayTitle(project)
  const details: NonNullable<IntegrationEntity['details']> = [
    { label: copy(context, '项目看板', 'Project'), value: displayProject },
    ...(repo ? [{ label: copy(context, '仓库', 'Repository'), value: content.number ? `${repo.nameWithOwner} #${content.number}` : repo.nameWithOwner }] : []),
    ...(labels.length ? [{ label: copy(context, '标签', 'Labels'), value: labels.join(', ') }] : []),
    ...(sizeLabel ? [{ label: 'Size', value: sizeLabel }] : []),
    ...(aiReadinessLabel ? [{ label: 'AI readiness', value: aiReadinessLabel }] : []),
  ]
  const statusOrder = statusField?.options.length
    ? JSON.stringify(statusField.options.map(option => ({ id: option.id, name: option.name })))
    : null
  const updatedAt = item.updatedAt || content.updatedAt || undefined
  return {
    id: item.id,
    sourceRef: {
      providerId: pluginId,
      instanceId: context.integrationId ?? pluginId,
      accountId: viewer.login,
      containerId: repo ? `repo:${repo.nameWithOwner}` : `project:${project.id}`,
      kind: contentType,
      itemId: item.id,
    },
    personalMembership: { accountId: viewer.login, relation: membershipRelation },
    project: { id: project.id, title: displayProject },
    type: {
      id: contentType,
      title: contentType === 'pull-request' ? 'PR' : contentType === 'issue' ? 'Issue' : 'Draft',
    },
    title: content.title,
    url: content.url ?? project.url,
    archived: item.isArchived,
    status: statusOptionId ?? unsetStatusId,
    statusLabel,
    statusCategory: mapStatusCategory(statusValue?.name ?? undefined, content.state),
    statusUpdateAvailable: Boolean(statusField?.options.length && !item.isArchived),
    assignees,
    ...(priorityLabel ? { priority: { label: priorityLabel, tone: priorityTone(priorityLabel) } } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(previewText(content.body, Boolean(options.fullBody)) ? { description: previewText(content.body, Boolean(options.fullBody)) } : {}),
    metadata: {
      projectId: project.id,
      projectTitle: displayProject,
      projectUrl: project.url,
      projectItemId: item.id,
      statusFieldId: statusField?.id ?? null,
      statusOptionId: statusOptionId ?? null,
      statusOrder,
      repository: repo?.nameWithOwner ?? null,
      number: content.number ?? null,
      type: contentType === 'pull-request' ? 'pr' : contentType,
      updatedAt: updatedAt ?? null,
      priority: priorityLabel ?? null,
      size: sizeLabel ?? null,
      aiReadiness: aiReadinessLabel ?? null,
    },
    details,
  }
}

function readStringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function resolveItemId(input: Record<string, unknown>): string {
  const sourceRef = input.sourceRef
  if (sourceRef && typeof sourceRef === 'object' && 'itemId' in sourceRef) {
    const id = (sourceRef as { itemId?: unknown }).itemId
    if (typeof id === 'string' && id.trim())
      return id.trim()
  }
  const id = readStringField(input, 'projectItemId') ?? readStringField(input, 'itemId')
  if (!id)
    throw new Error('Missing GitHub Project item ID.')
  return id
}

function matchesKeyword(entity: IntegrationEntity, keyword: string | undefined): boolean {
  const term = keyword?.trim().toLowerCase()
  if (!term)
    return true
  const haystack = [
    entity.title,
    entity.description,
    entity.project?.title,
    entity.statusLabel,
    entity.metadata?.repository,
    entity.metadata?.number ? `#${entity.metadata.number}` : undefined,
    ...(entity.details ?? []).map(detail => detail.value),
  ].filter(Boolean).join('\n').toLowerCase()
  return haystack.includes(term)
}

/**
 * Create the built-in GitHub Projects v2 Host Plugin backed by the local `gh` CLI (`shell: false`).
 * Discovers open personal and organization Projects without storing separate credentials.
 */
export function createGitHubProjectsPlugin(options: { runGh?: GhCommandRunner } = {}): CraftHubPlugin {
  const client = createGitHubProjectsClient(options.runGh)

  async function connectionStatus(): Promise<IntegrationConnectionStatus> {
    const result = await client.checkConnection()
    switch (result.state) {
      case 'connected':
        return {
          connected: true,
          accountLabel: result.viewer.name ? `${result.viewer.name} (@${result.viewer.login})` : `@${result.viewer.login}`,
          session: {
            cacheKey: createHash('sha256').update(result.viewer.login).digest('hex'),
            cacheReads: true,
          },
          links: [{ title: 'GitHub Projects', url: `https://github.com/${encodeURIComponent(result.viewer.login)}?tab=projects` }],
        }
      case 'missing-cli':
        return { connected: false, message: msgMissingCli }
      case 'unauthenticated':
        return { connected: false, message: msgUnauthenticated }
      case 'missing-scope':
        return { connected: false, message: msgMissingScope }
      case 'error':
        return { connected: false, message: result.message }
    }
  }

  async function listItems(context: IntegrationProviderContext, query: IntegrationEntityQuery = {}): Promise<IntegrationEntityPage> {
    const snapshot = await client.fetchProjectsSnapshot()
    const collections = snapshot.projects.map(project => ({
      id: project.id,
      title: projectDisplayTitle(project),
    }))
    const items: IntegrationEntity[] = []
    for (const project of snapshot.projects) {
      for (const item of project.items) {
        const entity = mapEntity(context, snapshot.viewer, project, item)
        if (entity && matchesKeyword(entity, typeof query.keyword === 'string' ? query.keyword : undefined))
          items.push(entity)
      }
    }
    return {
      collections,
      items,
      currentUser: { id: snapshot.viewer.login, label: snapshot.viewer.name?.trim() || snapshot.viewer.login },
      coverage: snapshot.partial ? 'partial' : 'complete',
      fetchedAt: new Date().toISOString(),
    }
  }

  async function getItem(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    const detail = await client.fetchProjectItem(resolveItemId(input))
    const mapped = mapEntity(context, detail.viewer, detail.project, detail.item, { fullBody: true })
    if (!mapped)
      throw new Error('GitHub Project item content is unavailable.')
    return mapped
  }

  async function transitions(_context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationStatusTransitionPage> {
    const detail = await client.fetchProjectItem(resolveItemId(input))
    const statusField = detail.project.fields.find(field => field.name.trim().toLowerCase() === 'status')
    if (!statusField)
      return { currentStatus: unsetStatusId, transitions: [] }
    const statusValue = findFieldValue(detail.item, ['status'])
    const currentStatus = statusValue?.optionId?.trim() || unsetStatusId
    return {
      currentStatus,
      transitions: statusField.options
        .filter(option => option.id !== currentStatus)
        .map(option => ({
          id: option.id,
          title: option.name,
          fromStatus: currentStatus,
          toStatus: option.id,
          requiredFields: [],
        })),
    }
  }

  async function updateStatus(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    if (context.confirmed !== true)
      throw new Error('Confirm the GitHub Project status change before updating.')
    const itemId = resolveItemId(input)
    const optionId = readStringField(input, 'status') ?? readStringField(input, 'toStatus') ?? readStringField(input, 'transitionId')
    if (!optionId)
      throw new Error('Select a target Status option.')
    const detail = await client.fetchProjectItem(itemId)
    const statusField = detail.project.fields.find(field => field.name.trim().toLowerCase() === 'status')
    if (!statusField)
      throw new Error('This GitHub Project has no Status single-select field.')
    if (!statusField.options.some(option => option.id === optionId))
      throw new Error('The selected Status option is no longer available.')
    await client.updateItemStatus({
      projectId: detail.project.id,
      itemId: detail.item.id,
      fieldId: statusField.id,
      optionId,
    })
    return getItem(context, { itemId: detail.item.id })
  }

  return {
    id: `@craft-hub/craft-hub-plugin-${pluginId}`,
    name: 'GitHub Projects',
    version: '0.1.0',
    integrationProviders: [{
      id: pluginId,
      apiVersion: '1.0.0',
      connectionStatus: () => connectionStatus(),
      workItems: {
        list: (context, query) => listItems(context, query),
        search: (context, query) => listItems(context, query),
        get: (context, input) => getItem(context, input),
        transitions: (context, input) => transitions(context, input),
        updateStatus: (context, input) => updateStatus(context, input),
      },
    }],
    integrations: [{
      id: pluginId,
      provider: { id: pluginId, requires: '^1.0.0' },
      actions: [
        { id: 'connection', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never' },
        { id: 'items', title: 'Projects Board', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never' },
        { id: 'item', title: 'Item details', operation: 'work-items.get', effect: 'remote-read', confirmation: 'never' },
        { id: 'transitions', title: 'Status options', operation: 'work-items.transitions', effect: 'remote-read', confirmation: 'never' },
        { id: 'update-status', title: 'Update status', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always' },
      ],
      views: [{
        id: 'board',
        title: 'GitHub Projects',
        icon: 'builtin:collection',
        placement: 'primary-sidebar',
        scope: 'global',
        blocks: [
          { id: 'connection', type: 'connection-status', actionId: 'connection' },
          { id: 'items', title: 'Projects Board', type: 'entity-list', actionId: 'items', statusFilter: 'all', assigneeFilter: 'all', viewMode: 'board' },
        ],
      }],
      translations: {
        'zh-CN': {
          'GitHub Projects': 'GitHub Projects',
          'Projects Board': '项目看板',
          'Connection': '连接状态',
          [msgMissingCli]: '请先安装 GitHub CLI（gh）并执行 gh auth login -s project。',
          [msgUnauthenticated]: '请先在终端执行 gh auth login -s project 登录 GitHub。',
          [msgMissingScope]: '当前 gh 登录缺少 project 权限，请执行 gh auth refresh -s project。',
        },
      },
    }],
  }
}
