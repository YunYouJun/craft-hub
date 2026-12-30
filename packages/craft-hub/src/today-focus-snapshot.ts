import type { HomeWorkSource } from './home-work-sources'
import type { IntegrationActionResult, IntegrationConnectionStatus, IntegrationEntity, IntegrationEntityPage, ResolvedIntegrationContribution } from './integrations'
import type { ClassifiedWorkbenchDomain } from './personal-workbench'
import type { CraftHubRuntime } from './runtime'
import type { CraftHubSettingsService, WorkbenchLocale } from './settings'
import type { FocusEntry } from './today-focus'
import type { TodayWorkBrowser } from './today-work-browser'
import type { FocusCandidate } from './work-assistant'
import type { WorkItemActionTarget } from './work-item-action-target'
import { createHash } from 'node:crypto'
import { homeWorkSources } from './home-work-sources'
import { connectionReviewRevision } from './integration-connection-review'
import { resolveIntegrationDomain } from './personal-workbench'
import { focusCandidates, rankTodayFocus } from './today-focus'
import { todayWorkBrowser } from './today-work-browser'
import { workItemActionTarget } from './work-item-action-target'
import { personalActiveWork, workItemIdentityKey } from './work-items'

const DEFAULT_SOURCE_TIMEOUT_MS = 12_000
const MAX_SNAPSHOT_SOURCES = 40
const SNAPSHOT_CONCURRENCY = 4

/** Optional controls for reading the shared Today Focus projection. */
export interface TodayFocusSnapshotOptions {
  /** Read only local cached pages without contacting remote providers. */
  cacheOnly?: boolean
  /** Bound how long one slow source may delay completion. */
  sourceTimeoutMs?: number
}

/** Read coverage for one declared global source; a missing account never becomes an empty success. */
export interface TodayFocusSource {
  key: string
  integrationId?: string
  domain?: ClassifiedWorkbenchDomain
  title: string
  sectionTitle?: string
  path: string
  state: 'loaded' | 'disconnected' | 'error'
  complete: boolean
  cached: boolean
  count: number
  icon?: string
  accountLabel?: string
  oauth?: { action: string, status: string, revision: string }
  browser?: TodayWorkBrowser
}

/** Small, read-only projection for native clients; source credentials, query inputs and local paths stay private. */
export interface TodayFocusSnapshot {
  version: 1
  checkedAt: string
  sourceCount: number
  total: number
  sources: TodayFocusSource[]
  items: {
    key: string
    title: string
    url?: string
    sourceTitle: string
    sourceKey: string
    domain?: ClassifiedWorkbenchDomain
    path: string
    reasons: string[]
    status?: string
    statusCategory?: IntegrationEntity['statusCategory']
    project?: string
    actionTarget?: WorkItemActionTarget
  }[]
  candidates: FocusCandidate[]
}

type FocusRuntime = Pick<CraftHubRuntime, 'integrationContributions' | 'invokeIntegrationAction'> & {
  settings?: Pick<CraftHubSettingsService, 'get'>
}

// Only a single fieldless form can be reviewed directly on Home. Other flows need the connection settings.
function homeOAuth(contribution: ResolvedIntegrationContribution, actionId: string, connection: IntegrationConnectionStatus): TodayFocusSource['oauth'] {
  const forms = connection.forms?.filter(form => form.id === 'oauth')
  const form = forms?.[0]
  if (!form || forms?.length !== 1 || form.fields.length || form.browserAuthorization || form.challengeImage)
    return
  const updates = contribution.actions.filter(action => action.operation === 'connection.update')
  const update = updates[0]
  const check = contribution.actions.find(action => action.operation === 'connection.status')
  if (updates.length !== 1 || update?.effect !== 'local-write' || update.effectiveConfirmation === 'never'
    || check?.id !== actionId || check.effect !== 'remote-read' || check.effectiveConfirmation !== 'never') {
    return
  }
  return { action: update.id, status: check.id, revision: connectionReviewRevision(connection) }
}

function sourcePath(source: HomeWorkSource): string {
  return `/integrations/${encodeURIComponent(source.integrationId)}/${encodeURIComponent(source.viewId)}`
}

function opaqueKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

function connectionRequestKey(source: HomeWorkSource): string {
  const entries = Object.entries(source.connection?.input ?? {}).sort(([left], [right]) => left.localeCompare(right))
  return JSON.stringify([source.integrationId, source.connection?.actionId ?? '', entries])
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    return promise
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Source read timed out')), timeoutMs)
      }),
    ])
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
  }
}

/**
 * Read at most forty source pages, four concurrently via a sliding worker pool. Reuses resolved contributions
 * and deduplicates connection checks per integration. This never paginates, authorizes, writes, or invokes AI automatically.
 */
export async function todayFocusSnapshot(
  runtime: FocusRuntime,
  locale: WorkbenchLocale,
  now = Date.now(),
  options: TodayFocusSnapshotOptions = {},
): Promise<TodayFocusSnapshot> {
  const [{ integrations }, settingsSnapshot] = await Promise.all([
    runtime.integrationContributions(),
    runtime.settings?.get().catch(() => undefined),
  ])
  const workDomains = settingsSnapshot?.settings['workbench.home'].workDomains
  const contributionsById = new Map<string, ResolvedIntegrationContribution>(
    integrations.map(contribution => [contribution.id, contribution]),
  )
  const catalog = homeWorkSources(integrations, locale)
  const connectionChecks = new Map<string, Promise<IntegrationActionResult>>()
  const timeoutMs = options.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS
  const cacheOnly = options.cacheOnly === true

  const checkConnection = (source: HomeWorkSource): Promise<IntegrationActionResult> => {
    const key = connectionRequestKey(source)
    const existing = connectionChecks.get(key)
    if (existing)
      return existing
    const contribution = contributionsById.get(source.integrationId)
    const pending = withTimeout(
      runtime.invokeIntegrationAction({
        integrationId: source.integrationId,
        actionId: source.connection!.actionId,
        input: source.connection!.input,
        ...(contribution ? { resolvedContribution: contribution } : {}),
      }),
      timeoutMs,
    )
    connectionChecks.set(key, pending)
    return pending
  }

  const read = async (source: HomeWorkSource): Promise<{ status: TodayFocusSource, entries: FocusEntry[], actionTargets?: Map<string, WorkItemActionTarget> }> => {
    const domain = resolveIntegrationDomain(source.integrationId, workDomains)
    const status: TodayFocusSource = { key: opaqueKey(source.key), integrationId: source.integrationId, domain, title: source.title, icon: source.icon, sectionTitle: source.sectionTitle, path: sourcePath(source), state: 'error', complete: false, cached: false, count: 0 }
    try {
      const contribution = contributionsById.get(source.integrationId)
      let connectionCacheKey: string | undefined
      let precheckedConnection: IntegrationActionResult | undefined
      if (source.connection) {
        const connection = await checkConnection(source)
        precheckedConnection = connection
        if ('connected' in connection && connection.connected === false) {
          if (contribution && !cacheOnly)
            status.oauth = homeOAuth(contribution, source.connection.actionId, connection)
          return { status: { ...status, state: 'disconnected' }, entries: [] }
        }
        if ('connected' in connection && connection.accountLabel)
          status.accountLabel = connection.accountLabel
        if ('connected' in connection)
          connectionCacheKey = connection.session?.cacheKey
      }
      const input = cacheOnly ? { ...source.input, cacheOnly: true } : source.input
      const result = await withTimeout(
        runtime.invokeIntegrationAction({
          integrationId: source.integrationId,
          actionId: source.actionId,
          input,
          ...(contribution ? { resolvedContribution: contribution } : {}),
          ...(precheckedConnection ? { precheckedConnection } : {}),
        }),
        timeoutMs,
      )
      if (!('items' in result) || !Array.isArray(result.items) || 'configuration' in result)
        return { status, entries: [] }
      const page = result as IntegrationEntityPage
      const items = personalActiveWork(page)
      const context = { integrationId: source.integrationId, ...(connectionCacheKey ? { connectionCacheKey } : {}) }
      const browser = todayWorkBrowser(page, now, context)
      const actionTargets = new Map<string, WorkItemActionTarget>()
      for (const item of items)
        actionTargets.set(`${source.key}:${workItemIdentityKey(item)}`, workItemActionTarget(item, page, context))
      return {
        status: { ...status, state: 'loaded', complete: page.coverage === 'complete' && !page.nextCursor, cached: Boolean(page.cache) || cacheOnly, count: items.length, browser },
        entries: items.map(item => ({ source, item })),
        ...(actionTargets.size > 0 ? { actionTargets } : {}),
      }
    }
    catch {
      // Provider errors may contain private configuration. The source view provides its own diagnostic flow.
      return { status, entries: [] }
    }
  }

  const selected = catalog.slice(0, MAX_SNAPSHOT_SOURCES)
  const results = Array.from<{ status: TodayFocusSource, entries: FocusEntry[], actionTargets?: Map<string, WorkItemActionTarget> }>({ length: selected.length })
  let nextIndex = 0
  const workerCount = Math.min(SNAPSHOT_CONCURRENCY, selected.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < selected.length) {
      const index = nextIndex++
      results[index] = await read(selected[index]!)
    }
  }))

  const sources: TodayFocusSource[] = []
  const entries: FocusEntry[] = []
  const actionTargets = new Map<string, WorkItemActionTarget>()
  for (const value of results) {
    sources.push(value.status)
    entries.push(...value.entries)
    if (value.actionTargets) {
      for (const [key, target] of value.actionTargets)
        actionTargets.set(key, target)
    }
  }
  const ranked = rankTodayFocus(entries, now, locale === 'zh-CN')
  const candidates = focusCandidates(ranked)
  const candidateKeys = new Set(candidates.map(candidate => candidate.key))
  return {
    version: 1,
    checkedAt: new Date(now).toISOString(),
    sourceCount: catalog.length,
    total: ranked.length,
    sources,
    items: ranked.filter(entry => candidateKeys.has(entry.key)).map(({ key, source, item, reasons }) => ({
      key: opaqueKey(key),
      title: item.title,
      ...(item.url ? { url: item.url } : {}),
      sourceTitle: source.title,
      sourceKey: opaqueKey(source.key),
      domain: resolveIntegrationDomain(source.integrationId, workDomains),
      path: sourcePath(source),
      reasons,
      ...(item.statusLabel ? { status: item.statusLabel } : {}),
      ...(item.statusCategory ? { statusCategory: item.statusCategory } : {}),
      ...(item.project ? { project: item.project.title } : {}),
      actionTarget: actionTargets.get(`${source.key}:${workItemIdentityKey(item)}`),
    })),
    candidates: candidates.map(candidate => ({ ...candidate, key: opaqueKey(candidate.key) })),
  }
}
