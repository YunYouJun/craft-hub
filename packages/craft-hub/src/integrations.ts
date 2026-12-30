import type { ConfigurationManagementPage } from './configuration-management'
import type { ResourcePage, ResourcePageAdapter } from './resource-pages'
import type { WorkItemDueDate, WorkItemPersonalMembership, WorkItemSourceRef } from './work-items'
import { satisfies, validRange } from 'semver'
import { z } from 'zod'
import { workItemCompletionActionId, workItemFieldsSchema, workItemPageFieldsSchema } from './work-items'

export const integrationEffectSchema = z.enum(['local-read', 'local-write', 'remote-read', 'remote-write'])
export const integrationConfirmationSchema = z.enum(['never', 'risk-based', 'always'])
export const integrationOperationSchema = z.enum([
  'configuration.read',
  'configuration.execute',
  'resources.read',
  'resources.update',
  'resources.execute',
  'connection.status',
  'connection.update',
  'configuration.list',
  'configuration.update',
  'work-items.get',
  'work-items.search',
  'work-items.list',
  'work-items.transitions',
  'work-items.update-status',
  'work-items.delete',
  'work-items.rename',
  'work-items.create',
  'workspaces.get',
  'repositories.search',
  'merge-requests.list',
  'merge-requests.create',
  'merge-requests.add-reviewer',
  'issues.list',
  'ci.status',
])

const integrationIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/)
const remoteWriteOperations = new Set<IntegrationOperation>([
  'resources.execute',
  'configuration.execute',
  'merge-requests.add-reviewer',
  'merge-requests.create',
  'work-items.update-status',
  'work-items.delete',
  'work-items.rename',
  'work-items.create',
])
const integrationViewBlockSchema = z.object({
  id: integrationIdSchema,
  type: z.enum(['connection-status', 'entity-search', 'entity-list', 'action-form', 'resource-browser', 'configuration-manager', 'document-space']),
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  actionId: integrationIdSchema.optional(),
  spaceId: z.string().min(1).optional(),
  rootPath: z.string().min(1).optional(),
  collapsible: z.boolean().optional(),
  requiresProject: z.boolean().optional(),
  statusFilter: z.enum(['active', 'all']).optional(),
  assigneeFilter: z.enum(['current-user', 'all']).optional(),
  viewMode: z.enum(['list', 'board']).optional(),
  fields: z.array(z.object({
    id: z.string().regex(/^[a-z]\w*$/i).refine(value => !['constructor', 'prototype', '__proto__'].includes(value), 'Invalid field id'),
    label: z.string().min(1),
    type: z.enum(['text', 'textarea', 'number', 'string-list', 'select', 'checkbox']).default('text'),
    required: z.boolean().optional(),
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
    suggestions: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
    placeholder: z.string().optional(),
  })).optional(),
  previewInput: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  input: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
})

export const integrationContributionSchema = z.object({
  id: integrationIdSchema,
  translations: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  provider: z.object({
    id: integrationIdSchema,
    requires: z.string().refine(value => validRange(value) !== null, 'Provider requirement must be a valid SemVer range'),
  }),
  actions: z.array(z.object({
    id: integrationIdSchema,
    title: z.string().min(1),
    description: z.string().min(1).optional(),
    operation: integrationOperationSchema,
    effect: integrationEffectSchema,
    confirmation: integrationConfirmationSchema.default('risk-based'),
  })).default([]),
  views: z.array(z.object({
    id: integrationIdSchema,
    title: z.string().min(1),
    icon: z.string().min(1),
    placement: z.literal('primary-sidebar'),
    showInSidebar: z.boolean().optional(),
    order: z.number().int().optional(),
    scope: z.enum(['global', 'project', 'global-and-project']),
    rendering: z.enum(['native', 'web']).optional(),
    blocks: z.array(integrationViewBlockSchema).default([]),
  })).default([]),
}).superRefine((integration, context) => {
  const actionIds = new Set<string>()
  for (const [index, action] of integration.actions.entries()) {
    if (actionIds.has(action.id))
      context.addIssue({ code: 'custom', message: `Duplicate integration action id: ${action.id}`, path: ['actions', index, 'id'] })
    if (remoteWriteOperations.has(action.operation) && action.effect !== 'remote-write')
      context.addIssue({ code: 'custom', message: `${action.operation} must declare the remote-write effect`, path: ['actions', index, 'effect'] })
    if (action.effect === 'local-read' && !['configuration.list', 'configuration.read'].includes(action.operation))
      context.addIssue({ code: 'custom', message: 'Local read is reserved for configuration inspection', path: ['actions', index, 'effect'] })
    if (['configuration.list', 'configuration.read'].includes(action.operation) && action.effect !== 'local-read')
      context.addIssue({ code: 'custom', message: 'configuration.list must declare local-read', path: ['actions', index, 'effect'] })
    if (['configuration.update', 'connection.update', 'resources.update'].includes(action.operation) !== (action.effect === 'local-write'))
      context.addIssue({ code: 'custom', message: 'Configuration and connection updates must declare local-write', path: ['actions', index, 'effect'] })
    actionIds.add(action.id)
  }
  const viewIds = new Set<string>()
  for (const [viewIndex, view] of integration.views.entries()) {
    if (viewIds.has(view.id))
      context.addIssue({ code: 'custom', message: `Duplicate integration view id: ${view.id}`, path: ['views', viewIndex, 'id'] })
    viewIds.add(view.id)
    for (const [blockIndex, block] of view.blocks.entries()) {
      if (block.statusFilter && !['entity-list', 'entity-search'].includes(block.type))
        context.addIssue({ code: 'custom', message: 'Status filters require an entity list or search', path: ['views', viewIndex, 'blocks', blockIndex] })
      if (block.assigneeFilter && !['entity-list', 'entity-search'].includes(block.type))
        context.addIssue({ code: 'custom', message: 'Assignee filters require an entity list or search', path: ['views', viewIndex, 'blocks', blockIndex] })
      if (block.viewMode && !['entity-list', 'entity-search'].includes(block.type))
        context.addIssue({ code: 'custom', message: 'View mode requires an entity list or search', path: ['views', viewIndex, 'blocks', blockIndex] })
      if ((block.collapsible || block.requiresProject) && block.type !== 'action-form')
        context.addIssue({ code: 'custom', message: 'Form presentation options require an action form', path: ['views', viewIndex, 'blocks', blockIndex] })
      if (block.type === 'action-form' && !block.fields?.length)
        context.addIssue({ code: 'custom', message: 'Action forms require fields', path: ['views', viewIndex, 'blocks', blockIndex, 'fields'] })
      if (block.type !== 'document-space' && !block.actionId)
        context.addIssue({ code: 'custom', message: 'Integration block requires an actionId', path: ['views', viewIndex, 'blocks', blockIndex, 'actionId'] })
      if (block.actionId && block.type !== 'action-form' && integration.actions.find(action => action.id === block.actionId)?.effect.endsWith('write'))
        context.addIssue({ code: 'custom', message: 'Writes require an explicit action form', path: ['views', viewIndex, 'blocks', blockIndex, 'actionId'] })
      if (block.previewInput && (block.type === 'document-space' || integration.actions.find(action => action.id === block.actionId)?.effect !== 'local-read'))
        context.addIssue({ code: 'custom', message: 'Preview inputs require a local-read action', path: ['views', viewIndex, 'blocks', blockIndex, 'previewInput'] })
      if (block.actionId && !actionIds.has(block.actionId))
        context.addIssue({ code: 'custom', message: `Unknown integration action: ${block.actionId}`, path: ['views', viewIndex, 'blocks', blockIndex, 'actionId'] })
    }
  }
})

export type IntegrationEffect = z.infer<typeof integrationEffectSchema>
export type IntegrationConfirmation = z.infer<typeof integrationConfirmationSchema>
export type IntegrationOperation = z.infer<typeof integrationOperationSchema>
export type IntegrationContribution = z.infer<typeof integrationContributionSchema>

export interface IntegrationProviderContext {
  /** Actual integration instance selected by the host; never accepted from caller-supplied context. */
  integrationId?: string
  /** Host location, supplied by the runtime rather than plugin input. */
  hostEnvironment?: 'local' | 'hosted'
  /** Host-derived project catalog for cross-project reads and execution scope checks. */
  projects?: Array<{ id: string, name: string, path: string, trust: 'trusted' | 'untrusted' }>
  /** Whether the host reviewed and confirmed the current action invocation. */
  confirmed?: boolean
  /** Host-derived OAuth callback URL, never accepted from action input. */
  callbackUrl?: string
  locale?: 'en' | 'zh-CN'
  projectId?: string
  projectPath?: string
}

/** Declarative policy for an isolated, host-owned browser sign-in; scripts and credentials are never declarations. */
export interface IntegrationBrowserAuthorization {
  title: string
  url: string
  allowedOrigins: string[]
  cookieOrigin: string
  cookieNames: string[]
  requiredCookieGroups: string[][]
  cookieField: string
  originField: string
}

/** Display-safe setup form; credentials are submitted once and never returned. */
export interface IntegrationConnectionForm {
  id: string
  title: string
  description?: string
  submitLabel: string
  browserAuthorization?: IntegrationBrowserAuthorization
  /** A display-only raster challenge for a connection form. */
  challengeImage?: string
  /** A fieldless qr-code form reports this deadline while pending. Only its confirmed update returns the PNG. */
  challengeExpiresAt?: string
  openByDefault?: boolean
  fields: Array<{ id: string, label: string, type: 'text' | 'password', required?: boolean, value?: string, placeholder?: string }>
}

export interface IntegrationConnectionStatus {
  /** Public grant lifetime and a provider-issued opaque cache identity; never credentials. */
  session?: { cacheKey?: string, expiresAt?: string, renewal?: 'automatic' | 'unavailable' | 'failed', renewalExpiresAt?: string, cacheReads?: boolean }
  connected: boolean
  /** Writes are separately granted by the source account. */
  capabilities?: { create?: boolean }
  accountLabel?: string
  message?: string
  forms?: IntegrationConnectionForm[]
  links?: Array<{ title: string, url: string }>
  authorizationUrl?: string
  /** Public device-login instructions; never include access, refresh or device tokens. */
  deviceAuthorization?: { verificationUrl: string, userCode: string, expiresAt: string }
}

export interface IntegrationEntity {
  configurationToggle?: { enabled: boolean, inherited: boolean, revision: string, scope: 'global' | 'project' }
  id: string
  /** Stable provider identity, required for persisted project associations; absent on legacy providers. */
  sourceRef?: WorkItemSourceRef
  /** Explicit personal ownership or assignment, scoped to the authorized source account. */
  personalMembership?: WorkItemPersonalMembership
  /** Provider-local deadline and timezone, without host-local date conversion. */
  dueDate?: WorkItemDueDate
  /** Enabled provider-local reminder and timezone; omitted when the source reminder is disabled. */
  reminderDate?: WorkItemDueDate
  /** Source modification time as an ISO instant with a UTC offset. */
  updatedAt?: string
  /** Provider availability hint for this entity and request context; writes still require server authorization. */
  statusUpdateAvailable?: boolean
  title: string
  /** Display icon as an isolated image URL or a host-supported semantic icon. */
  icon?: string
  url?: string
  status?: string
  /** Archived entities are excluded from unfinished work regardless of workflow status. */
  archived?: boolean
  /** Display copy and semantic state; status remains the provider's native value for writes. */
  statusLabel?: string
  statusCategory?: 'open' | 'planning' | 'active' | 'testing' | 'review' | 'releasing' | 'resolved' | 'done' | 'closed' | 'cancelled' | 'unknown'
  /** Source labels available for local filtering. */
  tags?: string[]
  /** Exact provider account identifiers; multi-assignee items include every current handler. */
  assignees?: Array<{ id: string, label?: string, url?: string, urlLabel?: string }>
  /** Provider-normalized presentation; native priority values remain in metadata. */
  priority?: { label: string, tone?: 'danger' | 'warning' | 'success' | 'info' | 'neutral' }
  /** Provider-declared importance, independent of translated labels and presentation colors. */
  important?: boolean
  /** Provider-native project and item type, with display names for local classification. */
  project?: { id: string, title: string }
  type?: { id: string, title: string }
  description?: string
  metadata?: Record<string, string | number | boolean | null>
  /** Root-to-parent context, independent of this item's status and the current result filters. */
  ancestors?: Array<Pick<IntegrationEntity, 'id' | 'title' | 'sourceRef' | 'url' | 'status' | 'statusLabel' | 'statusCategory' | 'archived' | 'metadata'>>
  /** Display-safe fields supplied by the provider, never raw configuration. */
  details?: Array<{ label: string, value: string, sourcePath?: string }>
}

export interface IntegrationEntityQuery {
  keyword?: string
  limit?: number
  cursor?: string
  /** Declarative provider-specific filters forwarded as inert data. */
  [key: string]: unknown
}

export interface IntegrationEntityPage {
  /** A local snapshot, with writes and remote detail actions disabled. */
  cache?: { reason: 'preview' | 'offline' | 'authorization', readOnly: true }
  items: IntegrationEntity[]
  /** Available source containers, including empty lists; IDs match sourceRef.containerId. */
  collections?: Array<{ id: string, title: string, shared?: boolean }>
  /** Identity of the account authorized with this provider, never inferred from the host user. */
  currentUser?: { id: string, label?: string }
  nextCursor?: string
  /** Whether this provider read covers the requested scope; a cursor always indicates more pages. */
  coverage?: 'complete' | 'partial'
  /** Time this provider read was fetched, as an ISO instant with a UTC offset. */
  fetchedAt?: string
}

export interface WorkItemIntegrationAdapter {
  create?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
  get?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
  search: (context: IntegrationProviderContext, query: IntegrationEntityQuery) => Promise<IntegrationEntityPage>
  list: (context: IntegrationProviderContext, query: IntegrationEntityQuery) => Promise<IntegrationEntityPage>
  transitions?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationStatusTransitionPage>
  /**
   * Apply a confirmed status change. Workflow providers receive a selected transition; providers
   * without `transitions` accept a one-step `statusCategory` of `done` or `open`, plus an optional
   * native `status` to restore when reopening. For a definite permission denial only, throw
   * an Error with code `WORK_ITEM_WRITE_FORBIDDEN` and a display-safe message (HTTP 403).
   */
  updateStatus?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
  /** Delete a confirmed work item and return its archived receipt. */
  delete?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
  /** Rename a confirmed work item and return its receipt. */
  rename?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
}

export interface IntegrationStatusTransition {
  id: string
  title: string
  fromStatus: string
  toStatus: string
  requiredFields: string[]
}

export interface IntegrationStatusTransitionPage {
  currentStatus: string
  transitions: IntegrationStatusTransition[]
}

export interface WorkspaceIntegrationAdapter {
  get: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
}

export interface RepositoryIntegrationAdapter {
  search: (context: IntegrationProviderContext, query: IntegrationEntityQuery) => Promise<IntegrationEntityPage>
}

export interface MergeRequestIntegrationAdapter {
  list: (context: IntegrationProviderContext, query: IntegrationEntityQuery) => Promise<IntegrationEntityPage>
  create?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
  addReviewer?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntity>
}

export interface IssueIntegrationAdapter {
  list: (context: IntegrationProviderContext, query: IntegrationEntityQuery) => Promise<IntegrationEntityPage>
}

export interface CiIntegrationAdapter {
  status: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntityPage>
}

/** Trusted host implementation used by declarative marketplace integrations. */
export interface IntegrationProvider {
  resources?: ResourcePageAdapter
  id: string
  apiVersion: string
  connectionStatus: (context: IntegrationProviderContext) => Promise<IntegrationConnectionStatus>
  connection?: {
    update: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationConnectionStatus>
    complete?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationConnectionStatus>
  }
  workItems?: WorkItemIntegrationAdapter
  workspaces?: WorkspaceIntegrationAdapter
  repositories?: RepositoryIntegrationAdapter
  mergeRequests?: MergeRequestIntegrationAdapter
  issues?: IssueIntegrationAdapter
  configuration?: { update?: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<IntegrationEntityPage>, list: (context: IntegrationProviderContext, input?: Record<string, unknown>) => Promise<IntegrationEntityPage> }
  /** Workstation-backed review, apply and recovery; results contain display-safe values only. */
  configurationManagement?: {
    read: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<ConfigurationManagementPage>
    update: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<ConfigurationManagementPage>
    execute: (context: IntegrationProviderContext, input: Record<string, unknown>) => Promise<ConfigurationManagementPage>
  }
  ci?: CiIntegrationAdapter
}

export interface InstalledIntegrationContribution extends IntegrationContribution {
  pluginId: string
  source: string
}

export type ResolvedIntegrationAction = IntegrationContribution['actions'][number] & {
  effectiveConfirmation: IntegrationConfirmation
}

export type IntegrationActionResult
  = ConfigurationManagementPage
    | ResourcePage
    | IntegrationConnectionStatus
    | IntegrationEntity
    | IntegrationEntityPage
    | IntegrationStatusTransitionPage

export interface ResolvedIntegrationContribution extends Omit<InstalledIntegrationContribution, 'actions'> {
  actions: ResolvedIntegrationAction[]
  providerVersion: string
}

export interface IntegrationDiagnostic {
  integrationId: string
  pluginId: string
  message: string
}

/** Raised before an integration performs a remote write that has not been reviewed. */
export class IntegrationConfirmationRequiredError extends Error {
  constructor(readonly integrationId: string, readonly actionId: string) {
    super(`Integration action requires confirmation: ${integrationId}/${actionId}`)
    this.name = 'IntegrationConfirmationRequiredError'
  }
}

/** A client review can bind the operation/effect so changed declarations cannot reuse its confirmation. */
export const integrationReviewedActionSchema = z.object({ operation: integrationOperationSchema, effect: integrationEffectSchema }).strict()

export class IntegrationReviewChangedError extends Error {
  constructor() {
    super('The integration action changed. Reload and review it again.')
    this.name = 'IntegrationReviewChangedError'
  }
}

const operationSupport: Record<IntegrationOperation, (provider: IntegrationProvider) => boolean> = {
  'configuration.read': provider => Boolean(provider.configurationManagement?.read),
  'configuration.execute': provider => Boolean(provider.configurationManagement?.execute),
  'resources.read': provider => Boolean(provider.resources),
  'resources.update': provider => Boolean(provider.resources),
  'resources.execute': provider => Boolean(provider.resources),
  'connection.status': () => true,
  'connection.update': provider => provider.connection !== undefined,
  'configuration.list': provider => Boolean(provider.configuration?.list),
  'configuration.update': provider => Boolean(provider.configurationManagement?.update || provider.configuration?.update),
  'work-items.create': provider => provider.workItems?.create !== undefined,
  'work-items.get': provider => provider.workItems?.get !== undefined,
  'work-items.search': provider => provider.workItems !== undefined,
  'work-items.list': provider => provider.workItems !== undefined,
  'work-items.transitions': provider => provider.workItems?.transitions !== undefined,
  'work-items.update-status': provider => provider.workItems?.updateStatus !== undefined,
  'work-items.delete': provider => provider.workItems?.delete !== undefined,
  'work-items.rename': provider => provider.workItems?.rename !== undefined,
  'workspaces.get': provider => provider.workspaces?.get !== undefined,
  'repositories.search': provider => provider.repositories !== undefined,
  'merge-requests.list': provider => provider.mergeRequests !== undefined,
  'merge-requests.create': provider => provider.mergeRequests?.create !== undefined,
  'merge-requests.add-reviewer': provider => provider.mergeRequests?.addReviewer !== undefined,
  'issues.list': provider => provider.issues !== undefined,
  'ci.status': provider => provider.ci !== undefined,
}

/**
 * Resolve active declarative integrations against trusted host providers.
 *
 * The registry owns compatibility checks and host confirmation floors so UI
 * callers only consume integrations that can actually run.
 */
export class IntegrationRegistry {
  private readonly authorizations = new Map<string, { integrationId: string, context: IntegrationProviderContext, expires: number }>()
  private readonly providers = new Map<string, IntegrationProvider>()

  constructor(providers: IntegrationProvider[] = []) {
    for (const provider of providers) {
      if (this.providers.has(provider.id))
        throw new Error(`Duplicate integration provider id: ${provider.id}`)
      this.providers.set(provider.id, provider)
    }
  }

  resolve(contributions: InstalledIntegrationContribution[]): { integrations: ResolvedIntegrationContribution[], diagnostics: IntegrationDiagnostic[] } {
    const integrations: ResolvedIntegrationContribution[] = []
    const diagnostics: IntegrationDiagnostic[] = []
    const ids = new Set<string>()

    for (const contribution of contributions) {
      if (ids.has(contribution.id)) {
        diagnostics.push(this.diagnostic(contribution, `Duplicate integration id: ${contribution.id}`))
        continue
      }
      ids.add(contribution.id)
      const provider = this.providers.get(contribution.provider.id)
      if (!provider) {
        diagnostics.push(this.diagnostic(contribution, `Integration provider is not available: ${contribution.provider.id}`))
        continue
      }
      if (!satisfies(provider.apiVersion, contribution.provider.requires, { includePrerelease: true })) {
        diagnostics.push(this.diagnostic(contribution, `Integration provider ${provider.id}@${provider.apiVersion} does not satisfy ${contribution.provider.requires}`))
        continue
      }
      const unsupported = contribution.actions.find(action => !operationSupport[action.operation](provider))
      if (unsupported) {
        diagnostics.push(this.diagnostic(contribution, `Integration provider ${provider.id} does not support ${unsupported.operation}`))
        continue
      }
      integrations.push({
        ...structuredClone(contribution),
        providerVersion: provider.apiVersion,
        actions: contribution.actions.map(action => ({
          ...action,
          effectiveConfirmation: effectiveConfirmation(action.effect, action.confirmation),
        })),
      })
    }

    return { integrations, diagnostics }
  }

  /** Invoke one previously resolved action through its trusted host adapter. */
  async invoke(options: {
    contribution: ResolvedIntegrationContribution
    actionId: string
    context?: IntegrationProviderContext
    input?: Record<string, unknown>
    confirmed?: boolean
  }): Promise<IntegrationActionResult> {
    const action = options.contribution.actions.find(candidate => candidate.id === options.actionId)
    if (!action)
      throw new Error(`Integration action is unavailable: ${options.actionId}`)
    if (action.effectiveConfirmation !== 'never' && options.confirmed !== true)
      throw new IntegrationConfirmationRequiredError(options.contribution.id, action.id)

    const provider = this.providers.get(options.contribution.provider.id)
    if (!provider)
      throw new Error(`Integration provider is unavailable: ${options.contribution.provider.id}`)
    const context = { ...options.context, integrationId: options.contribution.id, confirmed: options.confirmed === true }
    const input = options.input ?? {}
    const query = integrationEntityQuery(input)

    switch (action.operation) {
      case 'configuration.read': return requireMethod(provider.configurationManagement?.read, action.operation)(context, input)
      case 'configuration.execute': return requireMethod(provider.configurationManagement?.execute, action.operation)(context, input)
      case 'resources.read': return requireAdapter(provider.resources, action.operation).read(context, input)
      case 'resources.update': return requireAdapter(provider.resources, action.operation).update(context, input)
      case 'resources.execute': return requireAdapter(provider.resources, action.operation).execute(context, input)
      case 'connection.status': return validateConnectionStatus(await provider.connectionStatus(context))
      case 'connection.update': {
        const result = validateConnectionStatus(await requireAdapter(provider.connection, action.operation).update(context, input), context.confirmed && input.method === 'qr-code')
        if (result.authorizationUrl) {
          const url = new URL(result.authorizationUrl)
          const state = url.searchParams.get('state')
          if (url.protocol !== 'https:' || !state || !context.callbackUrl || !provider.connection?.complete)
            throw new Error('Invalid authorization response')
          for (const [key, pending] of this.authorizations) {
            if (pending.expires < Date.now())
              this.authorizations.delete(key)
          }
          this.authorizations.set(state, { integrationId: options.contribution.id, context, expires: Date.now() + 600_000 })
        }
        return result
      }
      case 'configuration.update': return requireMethod(provider.configurationManagement?.update ?? provider.configuration?.update, action.operation)(context, input)
      case 'configuration.list': return requireMethod(provider.configuration?.list, action.operation)(context, input)
      case 'work-items.create': return validateWorkItem(await requireMethod(provider.workItems?.create, action.operation)(context, input), options.contribution)
      case 'work-items.get': return validateWorkItem(await requireMethod(provider.workItems?.get, action.operation)(context, input), options.contribution)
      case 'work-items.search': return validateWorkItemPage(await requireAdapter(provider.workItems, action.operation).search(context, query), options.contribution)
      case 'work-items.list': return validateWorkItemPage(await requireAdapter(provider.workItems, action.operation).list(context, query), options.contribution)
      case 'work-items.transitions': return requireMethod(provider.workItems?.transitions, action.operation)(context, input)
      case 'work-items.update-status': return validateWorkItem(await requireMethod(provider.workItems?.updateStatus, action.operation)(context, input), options.contribution)
      case 'work-items.delete': return validateWorkItem(await requireMethod(provider.workItems?.delete, action.operation)(context, input), options.contribution)
      case 'work-items.rename': return validateWorkItem(await requireMethod(provider.workItems?.rename, action.operation)(context, input), options.contribution)
      case 'workspaces.get': return requireMethod(provider.workspaces?.get, action.operation)(context, input)
      case 'repositories.search': return requireAdapter(provider.repositories, action.operation).search(context, query)
      case 'merge-requests.list': return requireAdapter(provider.mergeRequests, action.operation).list(context, query)
      case 'merge-requests.create': return requireMethod(provider.mergeRequests?.create, action.operation)(context, input)
      case 'merge-requests.add-reviewer': return requireMethod(provider.mergeRequests?.addReviewer, action.operation)(context, input)
      case 'issues.list': return requireAdapter(provider.issues, action.operation).list(context, query)
      case 'ci.status': return requireAdapter(provider.ci, action.operation).status(context, input)
    }
  }

  /** Complete a pending, explicitly initiated OAuth flow once, in its original scope. */
  async completeConnection(contribution: ResolvedIntegrationContribution, input: Record<string, unknown>): Promise<void> {
    const state = typeof input.state === 'string' ? input.state : ''
    const pending = this.authorizations.get(state)
    if (!pending || pending.integrationId !== contribution.id || pending.expires < Date.now())
      throw new Error('Authorization session is invalid or expired')
    this.authorizations.delete(state)
    const provider = this.providers.get(contribution.provider.id)
    await requireMethod(provider?.connection?.complete, 'connection.update')(pending.context, input)
  }

  private diagnostic(contribution: InstalledIntegrationContribution, message: string): IntegrationDiagnostic {
    return { integrationId: contribution.id, pluginId: contribution.pluginId, message }
  }
}

function validateWorkItem(item: IntegrationEntity, contribution: ResolvedIntegrationContribution): IntegrationEntity {
  workItemFieldsSchema.parse(item)
  if (item.sourceRef && (item.sourceRef.providerId !== contribution.provider.id || item.sourceRef.instanceId !== contribution.id))
    throw new Error('Work item source identity must match its provider and integration instance')
  // A newer host provider can serve an installed, read-only version of the same plugin.
  if (item.metadata?.personalCompletion === true && item.statusUpdateAvailable === true && !workItemCompletionActionId(contribution))
    item = { ...item, statusUpdateAvailable: false }
  if (item.ancestors?.length)
    return { ...item, ancestors: item.ancestors.map(ancestor => validateWorkItem(ancestor, contribution)) }
  return item
}

function validateConnectionStatus(status: IntegrationConnectionStatus, requestedScan = false): IntegrationConnectionStatus {
  for (const form of status.forms ?? []) {
    if (form.challengeImage !== undefined)
      z.string().max(128_000).regex(/^data:image\/(?:gif|png|jpeg);base64,[\w+/]+={0,2}$/).parse(form.challengeImage)
    if (form.challengeExpiresAt !== undefined)
      z.iso.datetime({ offset: true }).parse(form.challengeExpiresAt)
    if (form.id === 'qr-code' && form.challengeImage !== undefined
      && (!requestedScan || status.connected || status.authorizationUrl || status.deviceAuthorization || form.browserAuthorization
        || form.fields.length || !form.challengeExpiresAt || !form.challengeImage.startsWith('data:image/png;base64,'))) {
      throw new Error('Invalid scan authorization response')
    }
    if (!form.browserAuthorization)
      continue
    const origin = z.url().max(2048).refine((value) => {
      const url = new URL(value)
      return url.protocol === 'https:' && url.origin === value && !url.username && !url.password
    })
    const browser = z.object({
      title: z.string().min(1).max(200),
      url: z.url().max(2048),
      allowedOrigins: z.array(origin).min(1).max(8),
      cookieOrigin: origin,
      cookieNames: z.array(z.string().regex(/^[\w.-]{1,100}$/)).min(1).max(16),
      requiredCookieGroups: z.array(z.array(z.string()).min(1).max(16)).min(1).max(16),
      cookieField: z.string().regex(/^[a-z]\w{0,99}$/i),
      originField: z.string().regex(/^[a-z]\w{0,99}$/i),
    }).strict().parse(form.browserAuthorization)
    const url = new URL(browser.url)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.origin !== browser.cookieOrigin
      || !browser.allowedOrigins.includes(url.origin) || new Set(browser.cookieNames).size !== browser.cookieNames.length
      || browser.requiredCookieGroups.some(group => group.some(name => !browser.cookieNames.includes(name)))
      || !form.fields.some(field => field.id === browser.cookieField && field.type === 'password')
      || !form.fields.some(field => field.id === browser.originField && field.type === 'text' && field.value === browser.cookieOrigin)) {
      throw new Error('Invalid browser authorization declaration')
    }
  }
  if (status.session) {
    z.object({
      cacheKey: z.string().min(1).max(512).optional(),
      expiresAt: z.iso.datetime({ offset: true }).optional(),
      renewal: z.enum(['automatic', 'unavailable', 'failed']).optional(),
      renewalExpiresAt: z.iso.datetime({ offset: true }).optional(),
      cacheReads: z.boolean().optional(),
    }).strict().parse(status.session)
  }
  if (status.deviceAuthorization) {
    const device = z.object({
      verificationUrl: z.url().refine((value) => {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password
      }),
      userCode: z.string().regex(/^[A-Z0-9-]{4,32}$/i),
      expiresAt: z.iso.datetime({ offset: true }),
    }).strict()
    device.parse(status.deviceAuthorization)
  }
  return status
}

function validateWorkItemPage(page: IntegrationEntityPage, contribution: ResolvedIntegrationContribution): IntegrationEntityPage {
  workItemPageFieldsSchema.parse(page)
  return { ...page, items: page.items.map(item => validateWorkItem(item, contribution)) }
}

function integrationEntityQuery(input: Record<string, unknown>): IntegrationEntityQuery {
  return {
    ...structuredClone(input),
    keyword: typeof input.keyword === 'string' ? input.keyword : undefined,
    limit: typeof input.limit === 'number' ? input.limit : undefined,
    cursor: typeof input.cursor === 'string' ? input.cursor : undefined,
  }
}

function requireAdapter<T>(adapter: T | undefined, operation: IntegrationOperation): T {
  if (!adapter)
    throw new Error(`Integration provider does not support ${operation}`)
  return adapter
}

function requireMethod<T>(method: T | undefined, operation: IntegrationOperation): T {
  if (!method)
    throw new Error(`Integration provider does not support ${operation}`)
  return method
}

function effectiveConfirmation(effect: IntegrationEffect, requested: IntegrationConfirmation): IntegrationConfirmation {
  if (effect === 'local-read' || effect === 'remote-read' || requested === 'always')
    return requested
  return requested === 'never' ? 'risk-based' : requested
}
