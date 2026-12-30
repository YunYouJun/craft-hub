import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { IntegrationActionResult } from './integrations'
import type { PersonalGitSyncResolution } from './personal-git-sync'
import type { TodayFocusSnapshot } from './today-focus-snapshot'
import type { CommandInputValues, ProjectAccentColor, ProjectDescriptionChange, WorkspaceManifest } from './types'
import type { UserConfigStatus } from './user-config'
import type { ProjectChangeEvent } from './watcher'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import process from 'node:process'
import { z, ZodError } from 'zod'
import { handleAccountRequest } from './accounts'
import { AgentConnectionService } from './agent-connection'
import { handleAgentConnectionRequest } from './agent-connection-http'
import { AgentProgressError, agentProgressOpenRequestSchema, recordHandoffReceiptRequestSchema, workSessionChangeSchema } from './agent-progress'
import { applicationRevealRequestSchema } from './application-maintenance'
import { CommandInputValidationError } from './command-inputs'
import { CommandReviewError } from './command-review'
import { CommandRunGuardError } from './command-run-guard'
import { projectConfigSchemaRevision } from './config'
import { startDeliveryConnection } from './delivery/connection'
import {
  documentCreateInputSchema,
  documentDailyInputSchema,
  documentMoveInputSchema,
  DocumentSpaceError,
  documentWriteInputSchema,
  localDocumentSpaceInputSchema,
} from './document-spaces'
import { dotfilesOperations, DotfilesTrustError, DotfilesValidationError } from './dotfiles-manager'
import { environmentSourceCommandSchema, EnvironmentSourceError } from './environment-sources'
import { GitIntegrationConflictError, GitIntegrationValidationError } from './git-integration'
import { isLocalDirectoryMutation } from './host-environment'
import { presentConnection } from './integration-connection-review'
import { IntegrationFormError } from './integration-forms'
import { presentIntegrationAction } from './integration-presentation'
import { IntegrationConfirmationRequiredError, IntegrationReviewChangedError } from './integrations'
import { PluginInstallPlanChangedError } from './marketplace'
import { marketplaceOverview } from './marketplace-model'
import { PaseoDispatchError, paseoDispatchRequestSchema } from './paseo-dispatch'
import { ProjectSpaceError } from './project-space'
import { captureDueInstant, parseQuickCapture } from './quick-capture'
import { CraftHubRuntime } from './runtime'
import { SettingsConflictError, SettingsValidationError } from './settings'
import { setupProfileCommandSchema, SetupProfileError } from './setup-profile'
import { softwareApplicationRequestSchema, softwareInstallationConfirmationSchema, softwareInstallationRequestSchema, SoftwareOperationError } from './software-catalog'
import { softwareSourceCommandSchema, SoftwareSourceError } from './software-sources'
import { teamIconSchema } from './team-icon'
import { TeamLifecycleValidationError } from './teams'
import { todayFocusSnapshot } from './today-focus-snapshot'
import { PERSONAL_OWNER_SCOPE_ID, projectAccentColors } from './types'
import { ProjectWatcher } from './watcher'
import { WorkItemProjectConflictError, workItemProjectDeleteRequestSchema, WorkItemProjectError, workItemProjectUpdateRequestSchema } from './work-item-projects'
import { WorkspaceSubscriptionError } from './workspace-repository'
import { WorkspaceConflictError } from './workspaces'

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

async function jsonBody(request: IncomingMessage, limit = Number.POSITIVE_INFINITY): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk)
    if (size > limit)
      throw new WorkspaceSubscriptionError(413, 'Request exceeds the size limit')
    chunks.push(Buffer.from(chunk))
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {}
}

function commandInputValues(value: unknown): CommandInputValues {
  if (value === undefined)
    return {}
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new CommandInputValidationError('inputs must be an object of strings')
  const entries = Object.entries(value)
  if (!entries.every(([, input]) => typeof input === 'string'))
    throw new CommandInputValidationError('inputs must be an object of strings')
  return Object.fromEntries(entries) as CommandInputValues
}

// Identity remains opaque and in memory. Existing host authorization validates these credentials first.
function commandReviewOwner(request: IncomingMessage): string {
  return createHash('sha256').update(JSON.stringify([request.headers.authorization ?? '', request.headers.cookie ?? ''])).digest('hex')
}

function terminalInput(body: Record<string, unknown>): string | Uint8Array {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new CommandInputValidationError('Terminal input must be an object')
  const text = Object.hasOwn(body, 'data')
  const encoded = Object.hasOwn(body, 'dataBase64')
  if (text && encoded)
    throw new CommandInputValidationError('Use either data or dataBase64, not both')
  if (text && typeof body.data === 'string')
    return body.data
  if (encoded && typeof body.dataBase64 === 'string') {
    const value = body.dataBase64
    if (value.length <= 4 * Math.ceil(65536 / 3) && /^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i.test(value)) {
      const data = Buffer.from(value, 'base64')
      if (data.byteLength <= 65536 && data.toString('base64') === value)
        return data
    }
    throw new CommandInputValidationError('dataBase64 must be canonical base64 containing at most 64 KiB')
  }
  throw new CommandInputValidationError('Terminal input requires data text or dataBase64 bytes')
}

function projectDescriptionChanges(value: unknown): ProjectDescriptionChange[] {
  if (!Array.isArray(value))
    throw new TypeError('changes must be an array')
  return value.map((change) => {
    if (!change || typeof change !== 'object' || Array.isArray(change))
      throw new TypeError('Every description change must be an object')
    const record = change as Record<string, unknown>
    if (typeof record.id !== 'string' || (record.target !== 'command' && record.target !== 'package') || typeof record.key !== 'string')
      throw new TypeError('Every description change must include id, target, and key')
    if (!record.description || typeof record.description !== 'object' || Array.isArray(record.description))
      throw new TypeError('Every description change must include localized description text')
    const entries = Object.entries(record.description)
    if (!entries.length || !entries.every((entry): entry is [string, string] => typeof entry[1] === 'string'))
      throw new TypeError('Description locale values must be strings')
    return { id: record.id, target: record.target, key: record.key, description: Object.fromEntries(entries) }
  })
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

function sendIntegrationAction(response: ServerResponse, result: IntegrationActionResult, presentation: string): void {
  if ('connected' in result) {
    response.setHeader('cache-control', 'no-store')
    if (!presentation && result.forms?.some(form => form.id === 'qr-code'))
      return sendJson(response, 200, presentConnection(result))
  }
  sendJson(response, 200, presentation ? presentIntegrationAction(result) : result)
}

async function serveStatic(response: ServerResponse, staticDir: string, pathname: string): Promise<void> {
  const relativePath = normalize(pathname).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '')
  let path = join(staticDir, relativePath || 'index.html')
  try {
    await access(path)
  }
  catch {
    path = join(staticDir, 'index.html')
  }
  response.writeHead(200, {
    'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https:`,
    'content-type': contentTypes[extname(path)] ?? 'application/octet-stream',
  })
  createReadStream(path).pipe(response)
}

export interface CraftHubServerOptions {
  host?: string
  port?: number
  staticDir?: string
  runtime?: CraftHubRuntime
  /** Canonical origin this host is reached through, required when a reverse proxy terminates TLS. */
  publicOrigin?: string
  /** Optional host access gate, checked before static files, host adapters, and runtime routes. */
  authorizeRequest?: (request: IncomingMessage) => boolean
  /** Respond to a host adapter route after authorization; return true when the response is handled. */
  handleHostRequest?: (request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>
  /** Observe an already requested today snapshot; hosts may persist an explicitly shared summary without polling. */
  onTodayFocusSnapshot?: (snapshot: TodayFocusSnapshot) => void | Promise<void>
}

export interface CraftHubServerCloseOptions {
  /** Release remaining HTTP connections and skip project watcher teardown when the host will terminate. */
  processExiting?: boolean
}

export interface CraftHubServer {
  runtime: CraftHubRuntime
  server: Server
  url: string
  close: (options?: CraftHubServerCloseOptions) => Promise<void>
}

/** Start the local-only HTTP API used by the web and Electron clients. */
export async function startCraftHubServer(options: CraftHubServerOptions = {}): Promise<CraftHubServer> {
  const runtime = options.runtime ?? new CraftHubRuntime()
  await runtime.protectProfile()
  let disposed = false
  const disposeRuntime = async (): Promise<void> => {
    if (!disposed) {
      disposed = true
      await runtime.close()
    }
  }
  try {
    return await startProtectedServer(options, runtime, disposeRuntime)
  }
  catch (error) {
    await disposeRuntime()
    throw error
  }
}

async function startProtectedServer(options: CraftHubServerOptions, runtime: CraftHubRuntime, disposeRuntime: () => Promise<void>): Promise<CraftHubServer> {
  const agentConnection = new AgentConnectionService(runtime)
  let stopDeliveryConnection: (() => Promise<void>) | undefined
  await runtime.accountSync.recover()
  const eventClients = new Set<ServerResponse>()
  const pendingMutations = new Set<Promise<void>>()
  const inFlightTodaySnapshots = new Map<string, Promise<TodayFocusSnapshot>>()
  let shuttingDown = false
  const broadcastEvent = (name: string, event: unknown): void => {
    const message = `event: ${name}\ndata: ${JSON.stringify(event)}\n\n`
    for (const client of eventClients)
      client.write(message)
  }
  const watcher = new ProjectWatcher(event => broadcastEvent('project-change', event))
  const stopProjectEvents = runtime.projects.onChanged(() => broadcastEvent('project-catalog-change', { changedAt: new Date().toISOString() }))
  const stopIntegrationEvents = runtime.onIntegrationsChanged(integrationId => broadcastEvent('integration-change', { integrationId }))
  const stopRunEvents = runtime.onRunsChanged(summary => broadcastEvent('run-change', summary))
  const stopAgentTaskEvents = runtime.agentTasks.onChanged(task => broadcastEvent('agent-task-change', task))
  const stopSettingsEvents = runtime.settings.onChanged(snapshot => broadcastEvent('settings-change', snapshot))
  const stopPluginEvents = runtime.pluginManager.onChanged(scope => broadcastEvent('plugin-change', { scope, changedAt: new Date().toISOString() }))
  const stopDocumentSpaceEvents = runtime.documentSpaces.onChanged(event => broadcastEvent('document-space-change', event))
  const localConfigStatus = async (): Promise<UserConfigStatus> => {
    await Promise.allSettled([runtime.ownerScopes.list(), runtime.workspaces.list()])
    return runtime.userConfig.status()
  }
  const stopUserConfigEvents = runtime.userConfig.onChanged(() => {
    void localConfigStatus()
      .then(status => broadcastEvent('user-config-change', status))
      .catch(error => broadcastEvent('user-config-change', { error: error instanceof Error ? error.message : String(error) }))
  })
  let projectWatchStartup: Promise<void> | undefined
  const watchProjects = async (): Promise<void> => {
    if (shuttingDown)
      return
    const snapshot = await runtime.projects.snapshot()
    await Promise.allSettled(snapshot.projects.map(project => shuttingDown ? Promise.resolve() : watcher.watch(project)))
  }
  let teamFollowStatus: Array<{ id: string, error?: string }> = []
  let refreshing = false
  const sharedConfigurationStatus = (): string => JSON.stringify({
    state: runtime.accountSync.status.state,
    error: runtime.accountSync.status.error,
    teams: [...teamFollowStatus].sort((left, right) => left.id.localeCompare(right.id)),
  })
  async function refreshSharedConfiguration(resolution?: 'use-local' | 'use-cloud'): Promise<void> {
    if (refreshing)
      return
    refreshing = true
    try {
      const previousStatus = sharedConfigurationStatus()
      const refreshesContent = Boolean(runtime.accountProvider?.sync)
        || (await runtime.workspaceSubscriptions.list()).some(subscription => subscription.autoFollow)
      const before = refreshesContent ? await runtime.accountSync.configurationRevision() : undefined
      if (runtime.accountProvider?.sync)
        await runtime.accountSync.synchronize(resolution)
      else
        teamFollowStatus = refreshesContent ? await runtime.withConfiguration(() => runtime.workspaceSubscriptions.followTeams()) : []
      // A completed check is not a configuration change. Successful timestamps remain available through the API.
      if ((before !== undefined && before !== await runtime.accountSync.configurationRevision()) || previousStatus !== sharedConfigurationStatus())
        broadcastEvent('configuration-sync', { ...runtime.accountSync.status, teams: teamFollowStatus })
    }
    finally {
      refreshing = false
    }
  }
  const configurationTimer = setInterval(() => {
    void refreshSharedConfiguration().catch(() => {})
  }, 30_000)
  configurationTimer.unref()
  let softwareSourceTimer: ReturnType<typeof setInterval> | undefined
  const refreshSoftwareSources = async (): Promise<void> => {
    if (await runtime.softwareSources.refreshDue())
      broadcastEvent('software-source-change', { changedAt: new Date().toISOString() })
  }
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const rejectDuringShutdown = (response: ServerResponse): boolean => {
    if (!shuttingDown)
      return false
    response.setHeader('connection', 'close')
    sendJson(response, 503, { error: 'Server is shutting down' })
    return true
  }
  const handleRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      if (rejectDuringShutdown(response))
        return
      if (await options.handleHostRequest?.(request, response))
        return
      // Closing can start while an adapter is awaiting work. Do not resume routing
      // against a closed listener or leave another keep-alive/event-stream socket open.
      if (rejectDuringShutdown(response))
        return
      if (await handleAgentConnectionRequest(agentConnection, loopbackOrigin(), request, response))
        return
      if (rejectDuringShutdown(response))
        return
      if (await handleAccountRequest(runtime.accountProvider, request, response))
        return
      if (rejectDuringShutdown(response))
        return
      const url = new URL(request.url ?? '/', 'http://localhost')
      const parts = url.pathname.split('/').filter(Boolean)
      if (!runtime.hostEnvironment.capabilities.localProjectDirectories && isLocalDirectoryMutation(request.method ?? 'GET', url.pathname))
        return sendJson(response, 403, { error: 'Local directory operations are unavailable on this host', code: 'LOCAL_DIRECTORY_UNAVAILABLE' })
      const requestedOwnerScopeId = url.searchParams.get('ownerScopeId') ?? PERSONAL_OWNER_SCOPE_ID
      const ownerScopeId = async (): Promise<string> => {
        await runtime.ownerScopes.get(requestedOwnerScopeId)
        return requestedOwnerScopeId
      }

      if (request.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(response, 200, {
          distribution: {
            id: runtime.distribution.id,
            name: runtime.distribution.name,
            documentationUrl: runtime.distribution.documentationUrl,
          },
          projectConfigSchemaRevision,
          hostEnvironment: runtime.hostEnvironment,
          agentExecution: runtime.hostEnvironment.kind === 'local' ? runtime.agentTasks.availability() : { id: 'unavailable', available: false },
          status: 'ok',
        })
      }

      if (request.method === 'GET' && url.pathname === '/api/diagnostics')
        return sendJson(response, 200, await runtime.diagnosticSnapshot())

      if (request.method === 'GET' && url.pathname === '/api/workbench/today') {
        const locale = url.searchParams.get('locale') ?? 'en'
        if (locale !== 'en' && locale !== 'zh-CN')
          return sendJson(response, 400, { error: 'Locale must be en or zh-CN' })
        const cache = url.searchParams.get('cache')
        if (cache !== null && cache !== 'only')
          return sendJson(response, 400, { error: 'Cache mode must be only' })
        const cacheOnly = cache === 'only'
        let snapshot: TodayFocusSnapshot
        if (cacheOnly) {
          snapshot = await todayFocusSnapshot(runtime, locale, Date.now(), { cacheOnly: true })
        }
        else {
          let pending = inFlightTodaySnapshots.get(locale)
          if (!pending) {
            pending = todayFocusSnapshot(runtime, locale).finally(() => {
              if (inFlightTodaySnapshots.get(locale) === pending)
                inFlightTodaySnapshots.delete(locale)
            })
            inFlightTodaySnapshots.set(locale, pending)
          }
          snapshot = await pending
        }
        // An optional host cache must never turn a successful read into a failed business request.
        if (!cacheOnly) {
          try {
            await options.onTodayFocusSnapshot?.(snapshot)
          }
          catch { /* The host reports its own cache errors without exposing paths or credentials here. */ }
        }
        // Availability is a local provider flag. Never run an analysis or send provider details here.
        const assistantAvailable = !cacheOnly && runtime.hostEnvironment.kind === 'local' && runtime.workAssistant.status().available
        return sendJson(response, 200, { ...snapshot, assistantAvailable })
      }

      if (parts[0] === 'api' && parts[1] === 'work-assistant') {
        if (runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Work assistance requires a local host' })
        if (!addressesThisSocket(request.headers.host ?? '', request) || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
          return sendJson(response, 403, { error: 'Work assistance requires a same-origin request' })
        }
        if (request.method === 'GET' && parts.length === 2)
          return sendJson(response, 200, runtime.workAssistant.status())
        if (request.method !== 'POST' || request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
          return sendJson(response, 405, { error: 'Use a JSON POST request' })
        const input = await jsonBody(request, 192 * 1024)
        if (parts.length === 3 && parts[2] === 'capture-preview') {
          const data = z.object({
            text: z.string().max(10000),
            localNow: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).refine((value) => {
              try {
                return Boolean(captureDueInstant(value))
              }
              catch { return false }
            }),
            lists: z.array(z.object({ id: z.string().max(1024), title: z.string().max(500) }).strict()).max(200),
          }).strict().parse(input)
          return sendJson(response, 200, parseQuickCapture(data.text, data.lists, new Date(data.localNow)))
        }
        if (parts.length === 3 && parts[2] === 'capture')
          return sendJson(response, 200, await runtime.workAssistant.capture(input))
        if (parts.length === 3 && parts[2] === 'focus')
          return sendJson(response, 200, await runtime.workAssistant.focus(input))
        return sendJson(response, 404, { error: 'Unknown work assistance operation' })
      }

      if (url.pathname === '/api/agent-progress' || url.pathname === '/api/agent-progress/open' || url.pathname === '/api/agent-progress/receipts' || url.pathname === '/api/agent-progress/links') {
        const declaredOrigin = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
        const origin = declaredOrigin ? new URL(declaredOrigin).origin : `http://${request.headers.host}`
        if ((!declaredOrigin && !addressesThisSocket(request.headers.host ?? '', request))
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Agent progress requires a same-origin JSON request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Agent progress endpoints accept no query parameters' })
        if (url.pathname === '/api/agent-progress') {
          if (request.method !== 'GET')
            return sendJson(response, 405, { error: 'Method not allowed' })
          return sendJson(response, 200, await runtime.agentProgress.snapshot())
        }
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Method not allowed' })
        try {
          if (url.pathname === '/api/agent-progress/links') {
            await runtime.agentProgress.changeWorkSession(workSessionChangeSchema.parse(await jsonBody(request, 32 * 1024)))
            return sendJson(response, 200, { ok: true })
          }
          if (url.pathname === '/api/agent-progress/open') {
            const input = agentProgressOpenRequestSchema.parse(await jsonBody(request, 16 * 1024))
            return sendJson(response, 200, await runtime.agentProgress.open(input))
          }
          const input = recordHandoffReceiptRequestSchema.parse(await jsonBody(request, 32 * 1024))
          return sendJson(response, 201, await runtime.agentProgress.recordReceipt(input))
        }
        catch (error) {
          if (error instanceof AgentProgressError)
            return sendJson(response, error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) })
          throw error
        }
      }

      if (url.pathname === '/api/paseo/status' || url.pathname === '/api/paseo/dispatch') {
        const declaredOrigin = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
        const origin = declaredOrigin ? new URL(declaredOrigin).origin : `http://${request.headers.host}`
        if ((!declaredOrigin && !addressesThisSocket(request.headers.host ?? '', request))
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Paseo dispatch requires a same-origin JSON request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Paseo endpoints accept no query parameters' })
        if (url.pathname === '/api/paseo/status') {
          if (request.method !== 'GET')
            return sendJson(response, 405, { error: 'Method not allowed' })
          return sendJson(response, 200, await runtime.paseoDispatch.status())
        }
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Method not allowed' })
        try {
          const input = paseoDispatchRequestSchema.parse(await jsonBody(request, 64 * 1024))
          return sendJson(response, 200, await runtime.paseoDispatch.dispatch(input))
        }
        catch (error) {
          if (error instanceof PaseoDispatchError)
            return sendJson(response, error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) })
          throw error
        }
      }

      if (url.pathname === '/api/work-item-projects') {
        if (request.method !== 'GET' && runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Project associations require a connected local host', code: 'LOCAL_DIRECTORY_UNAVAILABLE' })
        const declaredOrigin = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
        const origin = declaredOrigin ? new URL(declaredOrigin).origin : `http://${request.headers.host}`
        if ((!declaredOrigin && !addressesThisSocket(request.headers.host ?? '', request))
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Project association access requires a same-origin JSON request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Project associations accept no query parameters' })
        if (request.method === 'GET')
          return sendJson(response, 200, await runtime.workItemProjects.snapshot())
        if (request.method === 'PATCH' || request.method === 'PUT')
          return sendJson(response, 200, await runtime.workItemProjects.upsert(workItemProjectUpdateRequestSchema.parse(await jsonBody(request, 16 * 1024))))
        if (request.method === 'DELETE')
          return sendJson(response, 200, await runtime.workItemProjects.remove(workItemProjectDeleteRequestSchema.parse(await jsonBody(request, 16 * 1024))))
        return sendJson(response, 405, { error: 'Method not allowed' })
      }

      if (['/api/setup-profile', '/api/environment/setup', '/api/environment/sources'].includes(url.pathname)) {
        const declaredOrigin = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
        const origin = declaredOrigin ? new URL(declaredOrigin).origin : `http://${request.headers.host}`
        if ((!declaredOrigin && !addressesThisSocket(request.headers.host ?? '', request))
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Environment profiles require a same-origin JSON request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Environment profiles accept no query parameters' })
        if (url.pathname === '/api/environment/sources') {
          if (request.method === 'GET')
            return sendJson(response, 200, runtime.environmentSources.snapshot())
          if (request.method === 'POST')
            return sendJson(response, 200, runtime.environmentSources.command(environmentSourceCommandSchema.parse(await jsonBody(request, 16 * 1024))))
          return sendJson(response, 405, { error: 'Method not allowed' })
        }
        if (request.method === 'GET' && url.pathname === '/api/environment/setup')
          return sendJson(response, 200, await runtime.environmentSetup.snapshot())
        if (url.pathname === '/api/environment/setup')
          return sendJson(response, 405, { error: 'Setup guidance is read-only' })
        if (request.method === 'GET')
          return sendJson(response, 200, await runtime.setupProfile.snapshot())
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Method not allowed' })
        const input = setupProfileCommandSchema.parse(await jsonBody(request, 256 * 1024))
        if (input.operation === 'inventory')
          return sendJson(response, 200, await runtime.setupProfile.inventory())
        if (input.operation === 'review')
          return sendJson(response, 200, await runtime.setupProfile.review())
        if (input.operation === 'save')
          return sendJson(response, 200, await runtime.setupProfile.save(input))
        return sendJson(response, 200, await runtime.setupProfile.import(input.profile, input.revision))
      }

      if (url.pathname === '/api/software-sources') {
        const declaredOrigin = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
        const origin = declaredOrigin ? new URL(declaredOrigin).origin : `http://${request.headers.host}`
        if ((!declaredOrigin && !addressesThisSocket(request.headers.host ?? '', request))
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Repository sources require a same-origin JSON request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Repository sources accept no query parameters' })
        if (request.method === 'GET')
          return sendJson(response, 200, await runtime.softwareSources.snapshot())
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Method not allowed' })
        const input = softwareSourceCommandSchema.parse(await jsonBody(request, 16 * 1024))
        if (input.operation === 'preview')
          return sendJson(response, 200, await runtime.softwareSources.preview(input.input))
        if (input.operation === 'apply')
          return sendJson(response, 200, await runtime.softwareSources.apply(input.previewId))
        if (input.operation === 'refresh')
          return sendJson(response, 200, await runtime.softwareSources.refresh(input.id))
        if (input.operation === 'configure-refresh')
          return sendJson(response, 200, await runtime.softwareSources.configureRefresh(input.id, input.refreshPolicy, input.revision))
        return sendJson(response, 200, await runtime.softwareSources.remove(input.id, input.revision))
      }

      if (parts[0] === 'api' && parts[1] === 'application-maintenance') {
        if (runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Application inspection is unavailable on this host' })
        if (!addressesThisSocket(request.headers.host ?? '', request) || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
          return sendJson(response, 403, { error: 'Application inspection requires a same-origin local request' })
        }
        if (url.search)
          return sendJson(response, 400, { error: 'Application inspection accepts no query parameters' })
        if (request.method === 'GET' && parts.length === 2)
          return sendJson(response, 200, await runtime.applicationMaintenance.snapshot())
        if (request.method === 'GET' && parts.length === 3)
          return sendJson(response, 200, await runtime.applicationMaintenance.guidance(parts[2]))
        if (request.method === 'POST' && parts.length === 4 && parts[3] === 'reveal') {
          if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
            return sendJson(response, 403, { error: 'Finder requests require JSON' })
          const { candidateId } = applicationRevealRequestSchema.parse(await jsonBody(request, 1024))
          return sendJson(response, 200, await runtime.applicationMaintenance.reveal(parts[2], candidateId))
        }
        return sendJson(response, 405, { error: 'Unsupported application inspection request' })
      }

      if (request.method === 'GET' && url.pathname === '/api/software') {
        if (url.search && url.search !== '?discovery=none')
          return sendJson(response, 400, { error: 'Software discovery only accepts discovery=none' })
        return sendJson(response, 200, await runtime.softwareCatalogSnapshot({ localDiscovery: !url.search }))
      }

      if (url.pathname === '/api/software-favorites') {
        if (url.search)
          return sendJson(response, 400, { error: 'Favorites accept no query parameters' })
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Use a JSON POST request' })
        if (!addressesThisSocket(request.headers.host ?? '', request) || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)
          || request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
          return sendJson(response, 403, { error: 'Favorites require a same-origin local JSON request' })
        }
        return sendJson(response, 200, await runtime.updateSoftwareFavorite(await jsonBody(request, 4 * 1024 * 1024)))
      }

      if (parts[0] === 'api' && parts[1] === 'software' && parts.length >= 3) {
        if (runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Local software management is unavailable on this host', code: 'LOCAL_SOFTWARE_UNAVAILABLE' })
        if (url.search)
          return sendJson(response, 400, { error: 'Software management accepts no query parameters' })
        // Host headers must address this socket, preventing DNS rebinding of the local installer.
        const localPort = request.socket.localPort
        const hosts = [`127.0.0.1:${localPort}`, `localhost:${localPort}`, `[::1]:${localPort}`]
        if (!hosts.includes(request.headers.host ?? '')
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)
          || (request.method !== 'GET' && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
          return sendJson(response, 403, { error: 'Software management requires a same-origin local JSON request' })
        }
        const sourceId = decodeURIComponent(parts[2])
        if (request.method === 'GET' && parts.length === 4 && parts[3] === 'runs')
          return sendJson(response, 200, await runtime.softwareInstallationRuns(sourceId))
        if (request.method === 'POST' && parts.length === 4 && parts[3] === 'plan') {
          const { softwareIds } = softwareInstallationRequestSchema.parse(await jsonBody(request, 16 * 1024))
          return sendJson(response, 200, await runtime.softwareInstallationPlan(sourceId, softwareIds))
        }
        if (request.method === 'POST' && parts.length === 4 && parts[3] === 'install') {
          const { planId, confirmed } = softwareInstallationConfirmationSchema.parse(await jsonBody(request, 16 * 1024))
          return sendJson(response, 200, await runtime.installSoftware(sourceId, planId, confirmed))
        }
        if (request.method === 'POST' && parts.length === 4 && parts[3] === 'open') {
          const { softwareId } = softwareApplicationRequestSchema.parse(await jsonBody(request, 16 * 1024))
          return sendJson(response, 200, await runtime.openSoftwareApplication(sourceId, softwareId))
        }
        if (request.method === 'POST' && parts.length === 6 && parts[3] === 'runs' && parts[5] === 'cancel') {
          const body = await jsonBody(request, 16 * 1024)
          if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)
            return sendJson(response, 400, { error: 'Cancellation accepts no body parameters' })
          return sendJson(response, 200, await runtime.cancelSoftwareInstallation(sourceId, decodeURIComponent(parts[4])))
        }
        return sendJson(response, 404, { error: 'Not found' })
      }

      if (request.method === 'GET' && url.pathname === '/api/environment') {
        if (runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Local environment inspection is unavailable on this host', code: 'LOCAL_ENVIRONMENT_UNAVAILABLE' })
        if (url.search)
          return sendJson(response, 400, { error: 'Environment inspection accepts no command or path parameters' })
        return sendJson(response, 200, await runtime.localEnvironmentSnapshot())
      }

      if (request.method === 'GET' && url.pathname === '/api/events') {
        response.writeHead(200, {
          'cache-control': 'no-cache, no-transform',
          'connection': 'keep-alive',
          'content-type': 'text/event-stream; charset=utf-8',
          'x-accel-buffering': 'no',
        })
        response.write('retry: 1000\n\n')
        eventClients.add(response)
        request.once('close', () => eventClients.delete(response))
        return
      }

      if (request.method === 'GET' && url.pathname === '/api/owner-scopes')
        return sendJson(response, 200, await runtime.ownerScopes.list())

      if (request.method === 'GET' && url.pathname === '/api/user-config')
        return sendJson(response, 200, await localConfigStatus())

      if (request.method === 'GET' && url.pathname === '/api/dotfiles-manager')
        return sendJson(response, 200, await runtime.dotfilesManager.status())

      if (request.method === 'PUT' && url.pathname === '/api/dotfiles-manager') {
        const body = await jsonBody(request)
        if (typeof body.repositoryPath !== 'string')
          return sendJson(response, 400, { error: 'repositoryPath is required' })
        return sendJson(response, 200, await runtime.dotfilesManager.configure(body.repositoryPath))
      }

      if (request.method === 'POST' && url.pathname === '/api/dotfiles-manager/trust')
        return sendJson(response, 200, await runtime.dotfilesManager.trust())

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'dotfiles-manager' && parts[2] === 'operations' && parts[3] && parts.length === 4) {
        if (!dotfilesOperations.includes(parts[3] as typeof dotfilesOperations[number]))
          return sendJson(response, 400, { error: 'operation must be check, status, or diff' })
        return sendJson(response, 200, await runtime.dotfilesManager.run(parts[3] as typeof dotfilesOperations[number]))
      }

      if (request.method === 'POST' && url.pathname === '/api/owner-scopes') {
        const body = await jsonBody(request)
        if (typeof body.name !== 'string' || !body.name.trim() || (body.repositoryPath !== undefined && typeof body.repositoryPath !== 'string'))
          return sendJson(response, 400, { error: 'name is required; repositoryPath must be a string when provided' })
        if (body.repositoryPath && !runtime.hostEnvironment.capabilities.localGitSync)
          return sendJson(response, 403, { error: 'Local Git is unavailable on this host' })
        if (body.directory !== undefined && typeof body.directory !== 'string')
          return sendJson(response, 400, { error: 'directory must be a string when provided' })
        return sendJson(response, 201, await runtime.teams.create({
          name: body.name,
          icon: teamIconSchema.optional().parse(body.icon),
          repositoryPath: body.repositoryPath as string | undefined,
          directory: body.directory as string | undefined,
        }))
      }

      if (request.method === 'PUT' && parts[0] === 'api' && parts[1] === 'owner-scopes' && parts[2] && parts[3] === 'icon' && parts.length === 4) {
        const body = z.object({ icon: teamIconSchema.nullable() }).strict().parse(await jsonBody(request))
        return sendJson(response, 200, await runtime.teams.updateIcon(parts[2], body.icon ?? undefined))
      }

      if (parts[0] === 'api' && parts[1] === 'owner-scopes' && parts[2] && parts.length === 3) {
        const scopeId = parts[2]
        if (request.method === 'PATCH') {
          const body = await jsonBody(request)
          if (typeof body.name !== 'string' || !body.name.trim())
            return sendJson(response, 400, { error: 'name is required' })
          return sendJson(response, 200, await runtime.teams.rename(scopeId, body.name))
        }
        if (request.method === 'DELETE') {
          const body = await jsonBody(request)
          if (typeof body.confirmationName !== 'string')
            return sendJson(response, 400, { error: 'confirmationName is required' })
          if ((await runtime.workspaceSubscriptions.list()).some(item => item.ownerScopeId === scopeId))
            return sendJson(response, 409, { error: 'Leave this Team from its source subscription first' })
          return sendJson(response, 200, await runtime.teams.delete(scopeId, body.confirmationName))
        }
      }

      if (request.method === 'GET' && url.pathname === '/api/owner-scopes/state')
        return sendJson(response, 200, await runtime.ownerScopes.uiState())

      if (request.method === 'PUT' && url.pathname === '/api/owner-scopes/state') {
        const body = await jsonBody(request)
        if (typeof body.activeScopeId !== 'string')
          return sendJson(response, 400, { error: 'activeScopeId is required' })
        return sendJson(response, 200, await runtime.ownerScopes.activate(body.activeScopeId))
      }

      if (parts[0] === 'api' && parts[1] === 'owner-scopes' && parts[2] && parts[3] === 'git-sync') {
        const scopeId = parts[2]
        if (request.method === 'GET' && parts.length === 4) {
          const source = (await runtime.workspaceSubscriptions.list()).find(item => item.ownerScopeId === scopeId)
          if (source) {
            await runtime.ownerScopes.get(scopeId)
            return sendJson(response, 200, { ownerScopeId: scopeId, state: 'clean', source: { subscriptionId: source.id, revision: source.lastRevision, autoFollow: !!source.autoFollow } })
          }
          return sendJson(response, 200, await runtime.teamGitSync.status(scopeId))
        }
        if (request.method === 'PUT' && parts.length === 4) {
          const body = await jsonBody(request)
          if (typeof body.repositoryPath !== 'string' || (body.directory !== undefined && typeof body.directory !== 'string'))
            return sendJson(response, 400, { error: 'repositoryPath is required and directory must be a string' })
          return sendJson(response, 200, await runtime.teamGitSync.configure(scopeId, { repositoryPath: body.repositoryPath, directory: body.directory as string | undefined }))
        }
        if (request.method === 'POST' && parts[4] === 'synchronize') {
          const body = await jsonBody(request)
          const resolution = body.resolution ?? 'auto'
          if (resolution !== 'auto' && resolution !== 'use-local' && resolution !== 'use-repository')
            return sendJson(response, 400, { error: 'resolution must be auto, use-local, or use-repository' })
          return sendJson(response, 200, await runtime.teamGitSync.synchronize(scopeId, resolution as PersonalGitSyncResolution))
        }
      }

      if (request.method === 'GET' && url.pathname === '/api/projects') {
        const snapshot = await runtime.projects.snapshot()
        if (!shuttingDown)
          void Promise.allSettled(snapshot.projects.map(project => watcher.watch(project)))
        return sendJson(response, 200, snapshot)
      }

      if (request.method === 'GET' && url.pathname === '/api/projects/owner-scopes') {
        const teamIds = (await runtime.ownerScopes.list()).filter(scope => scope.kind === 'team').map(scope => scope.id)
        return sendJson(response, 200, await runtime.workspaces.projectOwnerScopes(teamIds))
      }

      if (url.pathname.startsWith('/api/config-subscriptions') || url.pathname.startsWith('/api/team-subscriptions') || url.pathname.startsWith('/api/config-sync') || url.pathname === '/api/workspace-catalogs') {
        const origin = runtime.accountProvider?.publicOrigin ?? `http://${request.headers.host}`
        const localHost = `${request.socket.localAddress}:${request.socket.localPort}`
        if ((!runtime.accountProvider?.publicOrigin && request.headers.host !== localHost && request.headers.host !== `localhost:${request.socket.localPort}`)
          || request.headers['sec-fetch-site'] === 'cross-site'
          || (request.headers.origin && request.headers.origin !== origin)
          || (request.method !== 'GET' && !request.headers['content-type']?.startsWith('application/json'))) {
          return sendJson(response, 403, { error: 'Subscription access requires a same-origin JSON request' })
        }
      }

      if (url.pathname === '/api/team-subscriptions/join' && request.method === 'POST') {
        const body = await jsonBody(request, 4096)
        if (typeof body.url !== 'string')
          return sendJson(response, 400, { error: 'Team source URL is required' })
        return sendJson(response, 200, await runtime.workspaceSubscriptions.joinTeam(body.url))
      }
      if (url.pathname === '/api/config-sync' && request.method === 'GET')
        return sendJson(response, 200, { ...runtime.accountSync.status, teams: teamFollowStatus })
      if (url.pathname === '/api/config-sync/export' && request.method === 'GET')
        return sendJson(response, 200, { configuration: await runtime.accountSync.snapshot(), conflict: await runtime.accountSync.conflict() })
      if (url.pathname === '/api/config-sync' && request.method === 'POST') {
        const body = await jsonBody(request, 4096)
        if (body.resolution !== undefined && !['use-local', 'use-cloud'].includes(String(body.resolution)))
          return sendJson(response, 400, { error: 'Invalid conflict resolution' })
        await refreshSharedConfiguration(body.resolution as 'use-local' | 'use-cloud' | undefined)
        return sendJson(response, 200, { ...runtime.accountSync.status, teams: teamFollowStatus })
      }

      if (request.method === 'GET' && url.pathname === '/api/config-subscriptions')
        return sendJson(response, 200, { connected: true, canConnect: false, provider: 'Git repositories', subscriptions: await runtime.workspaceSubscriptions.list() })

      if (request.method === 'POST' && url.pathname === '/api/config-subscriptions') {
        const body = await jsonBody(request, 64 * 1024)
        if (typeof body.url !== 'string' || typeof body.name !== 'string')
          return sendJson(response, 400, { error: 'Source URL and name are required' })
        return sendJson(response, 201, await runtime.workspaceSubscriptions.configure({ url: body.url, name: body.name }))
      }

      if (url.pathname.startsWith('/api/config-subscriptions/')) {
        const route = /^\/api\/config-subscriptions\/(?:(preview|apply)|([a-f0-9]{24})(?:\/(preview|apply|export|copy))?)$/.exec(url.pathname)
        if (!route)
          return sendJson(response, 404, { error: 'Subscription action not found' })
        const [, createAction, id, memberAction] = route
        const action = createAction ?? memberAction
        if (request.method === 'PATCH' && id && !action) {
          const body = await jsonBody(request, 64 * 1024)
          if (typeof body.url !== 'string' || typeof body.name !== 'string' || typeof body.expectedSourceRevision !== 'string')
            return sendJson(response, 400, { error: 'Source URL, name and revision are required' })
          return sendJson(response, 200, await runtime.workspaceSubscriptions.configure({ id, url: body.url, name: body.name, expectedSourceRevision: body.expectedSourceRevision }))
        }
        if (request.method === 'DELETE' && id && !action) {
          await runtime.workspaceSubscriptions.remove(id)
          return sendJson(response, 200, { ok: true })
        }
        if (request.method === 'GET' && id && action === 'export') {
          response.setHeader('content-disposition', 'attachment; filename="workspace-subscription.json"')
          return sendJson(response, 200, await runtime.workspaceSubscriptions.export(id))
        }
        if (request.method !== 'POST')
          return sendJson(response, 405, { error: 'Method not allowed' })
        const body = await jsonBody(request, 64 * 1024)
        const sourceUrl = typeof body.url === 'string' ? body.url : undefined
        if (action === 'preview')
          return sendJson(response, 200, await runtime.workspaceSubscriptions.preview(sourceUrl, id))
        if (action === 'copy' && id && typeof body.workspaceId === 'string')
          return sendJson(response, 201, await runtime.workspaceSubscriptions.copy(id, body.workspaceId))
        if (action === 'apply' && typeof body.expectedRevision === 'string') {
          if (body.selectedWorkspaceIds !== undefined && (!Array.isArray(body.selectedWorkspaceIds) || !body.selectedWorkspaceIds.every(value => typeof value === 'string')))
            return sendJson(response, 400, { error: 'selectedWorkspaceIds must be a string array' })
          return sendJson(response, 200, await runtime.workspaceSubscriptions.apply({ url: sourceUrl, id, expectedRevision: body.expectedRevision, selectedWorkspaceIds: body.selectedWorkspaceIds as string[] | undefined }))
        }
        return sendJson(response, 400, { error: 'Invalid subscription request' })
      }

      if (request.method === 'GET' && url.pathname === '/api/workspace-catalogs')
        return sendJson(response, 200, await runtime.workspaceCatalog.discover())

      if (request.method === 'GET' && url.pathname === '/api/workspaces')
        return sendJson(response, 200, await runtime.workspaces.list(await ownerScopeId()))

      if (request.method === 'GET' && url.pathname === '/api/workspace-groups')
        return sendJson(response, 200, await runtime.workspaces.groups(await ownerScopeId()))

      if (request.method === 'GET' && url.pathname === '/api/workspace-groups/project-assignments')
        return sendJson(response, 200, await runtime.workspaces.projectGroupAssignments(await ownerScopeId()))

      if (request.method === 'GET' && url.pathname === '/api/personal-git-sync')
        return sendJson(response, 200, await runtime.personalGitSync.status())

      if (request.method === 'PUT' && url.pathname === '/api/personal-git-sync') {
        const body = await jsonBody(request)
        if (typeof body.repositoryPath !== 'string' || (body.directory !== undefined && typeof body.directory !== 'string'))
          return sendJson(response, 400, { error: 'repositoryPath is required and directory must be a string' })
        return sendJson(response, 200, await runtime.personalGitSync.configure({
          repositoryPath: body.repositoryPath,
          directory: body.directory as string | undefined,
        }))
      }

      if (request.method === 'POST' && url.pathname === '/api/personal-git-sync/synchronize') {
        const body = await jsonBody(request)
        const resolution = body.resolution ?? 'auto'
        if (resolution !== 'auto' && resolution !== 'use-local' && resolution !== 'use-repository')
          return sendJson(response, 400, { error: 'resolution must be auto, use-local, or use-repository' })
        return sendJson(response, 200, await runtime.personalGitSync.synchronize(resolution as PersonalGitSyncResolution))
      }

      if (request.method === 'POST' && url.pathname === '/api/workspace-groups') {
        const body = await jsonBody(request)
        if (typeof body.name !== 'string' || !body.name.trim())
          return sendJson(response, 400, { error: 'name is required' })
        return sendJson(response, 201, await runtime.workspaces.createGroup(body.name, await ownerScopeId()))
      }

      if (request.method === 'POST' && url.pathname === '/api/workspaces/import/vscode/preview') {
        const body = await jsonBody(request)
        if (typeof body.sourceDirectory !== 'string' || !body.sourceDirectory.trim())
          return sendJson(response, 400, { error: 'sourceDirectory is required' })
        return sendJson(response, 200, await runtime.workspaceImports.previewVscodeDirectory(
          body.sourceDirectory,
          typeof body.groupName === 'string' ? body.groupName : undefined,
          await ownerScopeId(),
        ))
      }

      if (request.method === 'POST' && url.pathname === '/api/workspaces/import/vscode') {
        const body = await jsonBody(request)
        if (typeof body.sourceDirectory !== 'string' || !body.sourceDirectory.trim() || typeof body.expectedRevision !== 'string')
          return sendJson(response, 400, { error: 'sourceDirectory and expectedRevision are required' })
        return sendJson(response, 201, await runtime.workspaceImports.importVscodeDirectory(
          body.sourceDirectory,
          typeof body.groupName === 'string' ? body.groupName : undefined,
          body.expectedRevision,
          await ownerScopeId(),
        ))
      }

      if (request.method === 'POST' && url.pathname === '/api/workspaces/register-member') {
        const body = await jsonBody(request)
        if (typeof body.workspaceId !== 'string' || typeof body.project !== 'string')
          return sendJson(response, 400, { error: 'workspaceId and project are required' })
        return sendJson(response, 201, await runtime.workspaces.registerImportedProject(
          body.workspaceId,
          body.project,
          typeof body.path === 'string' ? body.path : undefined,
          await ownerScopeId(),
        ))
      }

      if (request.method === 'POST' && url.pathname === '/api/workspaces') {
        const body = await jsonBody(request)
        if (typeof body.name !== 'string' || !body.name.trim())
          return sendJson(response, 400, { error: 'name is required' })
        return sendJson(response, 201, await runtime.workspaces.create(body.name, await ownerScopeId()))
      }

      if (request.method === 'PUT' && url.pathname === '/api/workspaces/order') {
        const body = await jsonBody(request)
        if (!Array.isArray(body.workspaceOrder) || !body.workspaceOrder.every(id => typeof id === 'string'))
          return sendJson(response, 400, { error: 'workspaceOrder must be an array of strings' })
        return sendJson(response, 200, await runtime.workspaces.reorder(body.workspaceOrder, await ownerScopeId()))
      }

      if (request.method === 'GET' && url.pathname === '/api/workspaces/state')
        return sendJson(response, 200, await runtime.workspaces.uiState(await ownerScopeId()))

      if (request.method === 'PUT' && url.pathname === '/api/workspaces/state') {
        const body = await jsonBody(request)
        if (!Array.isArray(body.expandedWorkspaceIds) || !body.expandedWorkspaceIds.every(id => typeof id === 'string'))
          return sendJson(response, 400, { error: 'expandedWorkspaceIds must be an array of strings' })
        return sendJson(response, 200, await runtime.workspaces.updateUiState({
          expandedWorkspaceIds: body.expandedWorkspaceIds as string[],
          selectedWorkspaceId: typeof body.selectedWorkspaceId === 'string' ? body.selectedWorkspaceId : undefined,
          selectedProjectId: typeof body.selectedProjectId === 'string' ? body.selectedProjectId : undefined,
        }, await ownerScopeId()))
      }

      if (request.method === 'GET' && url.pathname === '/api/runs/summary')
        return sendJson(response, 200, runtime.projectRunSummaries())

      if (request.method === 'GET' && url.pathname === '/api/runs')
        return sendJson(response, 200, await runtime.runs())

      if (request.method === 'GET' && url.pathname === '/api/agent-tasks')
        return sendJson(response, 200, await runtime.agentTasks.list())

      if (request.method === 'POST' && url.pathname === '/api/agent-tasks') {
        if (runtime.hostEnvironment.kind !== 'local')
          return sendJson(response, 403, { error: 'Local agent execution is unavailable on this hosted workbench' })
        const body = await jsonBody(request)
        if (typeof body.prompt !== 'string' || typeof body.primaryProjectId !== 'string'
          || !Array.isArray(body.projectIds) || !body.projectIds.every(id => typeof id === 'string')) {
          return sendJson(response, 400, { error: 'prompt, primaryProjectId, and projectIds are required' })
        }
        return sendJson(response, 202, await runtime.agentTasks.start({
          prompt: body.prompt,
          projectIds: body.projectIds as string[],
          primaryProjectId: body.primaryProjectId,
          primaryProjectRelativePath: typeof body.primaryProjectRelativePath === 'string' ? body.primaryProjectRelativePath : undefined,
          capabilityId: typeof body.capabilityId === 'string' ? body.capabilityId : undefined,
          workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : undefined,
          parentTaskId: typeof body.parentTaskId === 'string' ? body.parentTaskId : undefined,
        }))
      }

      if (request.method === 'POST' && url.pathname === '/api/runs/cleanup') {
        const body = await jsonBody(request)
        const projectIds = Array.isArray(body.projectIds) && body.projectIds.every(id => typeof id === 'string')
          ? body.projectIds as string[]
          : undefined
        return sendJson(response, 200, await runtime.cleanupRuns({
          projectIds,
          includeAllUnpinned: body.includeAllUnpinned === true,
          olderThan: typeof body.olderThan === 'string' ? body.olderThan : undefined,
          maxBytes: typeof body.maxBytes === 'number' ? body.maxBytes : undefined,
          preview: body.preview === true,
        }))
      }

      if (request.method === 'GET' && url.pathname === '/api/settings')
        return sendJson(response, 200, await runtime.settings.get())

      if (request.method === 'GET' && url.pathname === '/api/settings/schema')
        return sendJson(response, 200, runtime.settings.schema())

      if (request.method === 'GET' && url.pathname === '/api/marketplace/overview') {
        const installed = await runtime.pluginManager.listInstalled()
        const catalog = await runtime.pluginManager.catalog()
        const sources = await runtime.pluginManager.listSources()
        return sendJson(response, 200, marketplaceOverview(catalog, installed, sources))
      }

      if (request.method === 'GET' && url.pathname === '/api/marketplace/catalog')
        return sendJson(response, 200, await runtime.pluginManager.catalog())

      if (request.method === 'GET' && url.pathname === '/api/marketplace/sources')
        return sendJson(response, 200, await runtime.pluginManager.listSources())

      if (request.method === 'POST' && url.pathname === '/api/marketplace/sources/preview') {
        const body = await jsonBody(request)
        if (typeof body.catalogUrl !== 'string')
          return sendJson(response, 400, { error: 'catalogUrl is required' })
        return sendJson(response, 200, await runtime.pluginManager.previewSource({
          name: typeof body.name === 'string' ? body.name : undefined,
          catalogUrl: body.catalogUrl,
          registry: typeof body.registry === 'string' ? body.registry : undefined,
        }))
      }

      if (request.method === 'POST' && url.pathname === '/api/marketplace/sources') {
        const body = await jsonBody(request)
        if (typeof body.name !== 'string' || typeof body.catalogUrl !== 'string')
          return sendJson(response, 400, { error: 'name and catalogUrl are required' })
        return sendJson(response, 201, await runtime.pluginManager.addSource({
          name: body.name,
          catalogUrl: body.catalogUrl,
          registry: typeof body.registry === 'string' ? body.registry : undefined,
        }))
      }

      if (request.method === 'GET' && url.pathname === '/api/plugins')
        return sendJson(response, 200, await runtime.pluginManager.listInstalled())

      if (request.method === 'GET' && url.pathname === '/api/navigation-panels')
        return sendJson(response, 200, await runtime.pluginManager.navigationPanels(url.searchParams.get('locale') ?? 'en'))

      if (request.method === 'GET' && url.pathname === '/api/workbenches')
        return sendJson(response, 200, await runtime.workbenches(url.searchParams.get('locale') ?? 'en'))

      if (parts[0] === 'api' && parts[1] === 'document-spaces') {
        const sameSiteJson = (): boolean => request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() === 'application/json'
          && request.headers['sec-fetch-site'] !== 'cross-site'
        if (request.method === 'GET' && parts.length === 2)
          return sendJson(response, 200, await runtime.documentSpaces.listSpaces())
        if (request.method === 'POST' && parts.length === 3 && parts[2] === 'local') {
          if (!sameSiteJson())
            return sendJson(response, 403, { error: 'Document space mutations require a same-site JSON request' })
          const input = localDocumentSpaceInputSchema.parse(await jsonBody(request, 16 * 1024))
          return sendJson(response, 201, await runtime.documentSpaces.addLocalSpace(input))
        }
        if (request.method === 'DELETE' && parts.length === 4 && parts[2] === 'local' && parts[3]) {
          if (request.headers['sec-fetch-site'] === 'cross-site')
            return sendJson(response, 403, { error: 'Document space mutations require a same-site request' })
          await runtime.documentSpaces.removeLocalSpace(decodeURIComponent(parts[3]))
          return sendJson(response, 200, { deleted: true })
        }
        const spaceId = parts[2] ? decodeURIComponent(parts[2]) : ''
        if (spaceId) {
          if (request.method === 'GET' && parts.length === 4 && parts[3] === 'nodes') {
            const parent = url.searchParams.get('parent') ?? ''
            return sendJson(response, 200, await runtime.documentSpaces.listNodes(spaceId, parent))
          }
          if (request.method === 'GET' && parts.length === 4 && parts[3] === 'checklists') {
            const folder = url.searchParams.get('folder') ?? ''
            return sendJson(response, 200, await runtime.documentSpaces.listChecklists(spaceId, folder ? { folderPath: folder } : undefined))
          }
          if (request.method === 'GET' && parts.length === 4 && parts[3] === 'document') {
            const docPath = url.searchParams.get('path')
            if (!docPath)
              return sendJson(response, 400, { error: 'path is required' })
            return sendJson(response, 200, await runtime.documentSpaces.readDocument(spaceId, docPath))
          }
          if (request.method === 'PUT' && parts.length === 4 && parts[3] === 'document') {
            if (!sameSiteJson())
              return sendJson(response, 403, { error: 'Document updates require a same-site JSON request' })
            const input = documentWriteInputSchema.parse(await jsonBody(request, 2 * 1024 * 1024))
            const result = await runtime.documentSpaces.writeDocument(spaceId, input.path, {
              markdown: input.markdown,
              frontmatter: input.frontmatter,
              expectedRevision: input.expectedRevision,
            })
            return sendJson(response, result.status === 'conflict' ? 409 : 200, result)
          }
          if (request.method === 'DELETE' && parts.length === 4 && parts[3] === 'document') {
            if (request.headers['sec-fetch-site'] === 'cross-site')
              return sendJson(response, 403, { error: 'Document deletions require a same-site request' })
            const docPath = url.searchParams.get('path')
            if (!docPath)
              return sendJson(response, 400, { error: 'path is required' })
            await runtime.documentSpaces.deleteDocument(spaceId, docPath)
            return sendJson(response, 200, { deleted: true })
          }
          if (request.method === 'POST' && parts.length === 4 && parts[3] === 'documents') {
            if (!sameSiteJson())
              return sendJson(response, 403, { error: 'Document creation requires a same-site JSON request' })
            const input = documentCreateInputSchema.parse(await jsonBody(request, 1024 * 1024))
            return sendJson(response, 201, await runtime.documentSpaces.createDocument(spaceId, input))
          }
          if (request.method === 'POST' && parts.length === 5 && parts[3] === 'documents' && parts[4] === 'move') {
            if (!sameSiteJson())
              return sendJson(response, 403, { error: 'Document moves require a same-site JSON request' })
            const input = documentMoveInputSchema.parse(await jsonBody(request, 16 * 1024))
            return sendJson(response, 200, await runtime.documentSpaces.moveDocument(spaceId, input))
          }
          if (request.method === 'POST' && parts.length === 4 && parts[3] === 'daily') {
            if (!sameSiteJson())
              return sendJson(response, 403, { error: 'Daily note creation requires a same-site JSON request' })
            const input = documentDailyInputSchema.parse(await jsonBody(request, 4096))
            return sendJson(response, 200, await runtime.documentSpaces.openOrCreateDailyNote(spaceId, input.date))
          }
          if (request.method === 'GET' && parts.length === 4 && parts[3] === 'asset') {
            const assetPath = url.searchParams.get('path')
            if (!assetPath)
              return sendJson(response, 400, { error: 'path is required' })
            const asset = await runtime.documentSpaces.resolveAsset(spaceId, assetPath)
            if ('redirectUrl' in asset) {
              const target = new URL(asset.redirectUrl)
              if (target.protocol !== 'https:')
                return sendJson(response, 400, { error: 'Asset redirects must use HTTPS' })
              response.writeHead(302, {
                'cache-control': 'private, no-store',
                'location': target.toString(),
              })
              response.end()
              return
            }
            response.writeHead(200, {
              'cache-control': 'private, no-store',
              'content-length': asset.content.byteLength,
              'content-type': asset.mimeType,
              'x-content-type-options': 'nosniff',
              ...(asset.mimeType === 'image/svg+xml' ? { 'content-security-policy': 'default-src \'none\'; sandbox' } : {}),
            })
            response.end(asset.content)
            return
          }
        }
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'integrations' && parts[2] && parts[3] === 'callback' && parts.length === 4) {
        response.setHeader('cache-control', 'no-store')
        response.setHeader('referrer-policy', 'no-referrer')
        try {
          await runtime.completeIntegrationConnection(parts[2], Object.fromEntries(url.searchParams))
          response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('连接成功，请返回 Craft Hub 并刷新。Connected. Return to Craft Hub and refresh.')
        }
        catch {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('授权失败或已过期，请返回 Craft Hub 重新连接。Authorization failed or expired. Please reconnect.')
        }
        return
      }

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'integrations' && parts[2] && parts[3] === 'view-filters' && parts.length === 4) {
        if (!request.headers['content-type']?.startsWith('application/json') || request.headers['sec-fetch-site'] === 'cross-site')
          return sendJson(response, 403, { error: 'View state requires a same-site JSON request' })
        const body = await jsonBody(request)
        if (typeof body.viewId !== 'string' || typeof body.blockId !== 'string' || (body.projectId !== undefined && typeof body.projectId !== 'string'))
          return sendJson(response, 400, { error: 'viewId and blockId are required' })
        const filters = await runtime.integrationViewFilters({ integrationId: parts[2], viewId: body.viewId, blockId: body.blockId, projectId: body.projectId as string | undefined, accountKey: typeof body.accountKey === 'string' ? body.accountKey : undefined, filters: body.filters })
        return sendJson(response, 200, { filters: filters ?? null })
      }

      if (request.method === 'GET' && url.pathname === '/api/integrations')
        return sendJson(response, 200, await runtime.integrationContributions())

      const formParts = parts[1] === 'projects' ? parts.slice(3) : parts.slice(1)
      if (request.method === 'POST' && parts[0] === 'api' && formParts[0] === 'integrations' && formParts[1] && formParts[2] === 'forms' && formParts.length === 4) {
        if (url.search || !['prepare', 'execute', 'discard'].includes(formParts[3]!))
          return sendJson(response, 400, { error: 'Unknown integration form operation' })
        if (!request.headers['content-type']?.startsWith('application/json') || request.headers['sec-fetch-site'] === 'cross-site')
          return sendJson(response, 403, { error: 'Integration forms require a same-site JSON request' })
        const body = await jsonBody(request, 1_048_576)
        const project = parts[1] === 'projects' ? parts[2] : undefined
        if (formParts[3] === 'prepare')
          return sendJson(response, 200, await runtime.integrationForms.prepare(formParts[1], project, body))
        if (formParts[3] === 'discard') {
          runtime.integrationForms.discard(formParts[1], project, body)
          return sendJson(response, 200, { version: 1 })
        }
        return sendJson(response, 200, presentIntegrationAction(await runtime.integrationForms.execute(formParts[1], project, body, callbackUrl(formParts[1], request))))
      }

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'integrations' && parts[2] && parts[3] === 'actions' && parts[4] && parts.length === 5) {
        if (url.search && url.search !== '?presentation=workbench-v1')
          return sendJson(response, 400, { error: 'Unknown integration presentation' })
        if (!request.headers['content-type']?.startsWith('application/json') || request.headers['sec-fetch-site'] === 'cross-site')
          return sendJson(response, 403, { error: 'Integration actions require a same-site JSON request' })
        const body = await jsonBody(request)
        const input = body.input === undefined ? {} : body.input
        if (!input || typeof input !== 'object' || Array.isArray(input))
          return sendJson(response, 400, { error: 'input must be an object' })
        const result = await runtime.invokeIntegrationAction({
          integrationId: parts[2],
          callbackUrl: callbackUrl(parts[2], request),
          actionId: parts[4],
          reviewedAction: body.reviewedAction,
          reviewedConnection: body.reviewedConnection,
          input: input as Record<string, unknown>,
          confirmed: body.confirmed === true,
        })
        return sendIntegrationAction(response, result, url.search)
      }

      if (request.method === 'GET' && url.pathname === '/api/plugins/document') {
        const sourceId = url.searchParams.get('sourceId')
        const packageName = url.searchParams.get('package')
        if (!sourceId || !packageName)
          return sendJson(response, 400, { error: 'sourceId and package are required' })
        return sendJson(response, 200, await runtime.pluginManager.pluginDocument({
          sourceId,
          package: packageName,
          version: url.searchParams.get('version') ?? undefined,
          path: url.searchParams.get('path') ?? undefined,
        }))
      }

      if (request.method === 'GET' && url.pathname === '/api/plugins/icon') {
        const sourceId = url.searchParams.get('sourceId')
        const packageName = url.searchParams.get('package')
        if (!sourceId || !packageName)
          return sendJson(response, 400, { error: 'sourceId and package are required' })
        const icon = await runtime.pluginManager.pluginIcon({
          sourceId,
          package: packageName,
          version: url.searchParams.get('version') ?? undefined,
        })
        if (!icon)
          return sendJson(response, 404, { error: 'Icon not found' })
        response.writeHead(200, {
          'cache-control': sourceId === 'local' ? 'no-cache' : 'private, max-age=3600',
          'content-length': icon.content.byteLength,
          'content-type': icon.contentType,
          'content-security-policy': 'default-src \'none\'; sandbox',
          'x-content-type-options': 'nosniff',
        })
        response.end(icon.content)
        return
      }

      if (request.method === 'GET' && url.pathname === '/api/plugins/document-asset') {
        const sourceId = url.searchParams.get('sourceId')
        const packageName = url.searchParams.get('package')
        const path = url.searchParams.get('path')
        if (!sourceId || !packageName || !path)
          return sendJson(response, 400, { error: 'sourceId, package, and path are required' })
        const asset = await runtime.pluginManager.pluginDocumentAsset({
          sourceId,
          package: packageName,
          version: url.searchParams.get('version') ?? undefined,
          path,
        })
        if (!asset)
          return sendJson(response, 404, { error: 'Asset not found' })
        response.writeHead(200, {
          'cache-control': 'private, max-age=3600',
          'content-length': asset.content.byteLength,
          'content-type': asset.contentType,
          'x-content-type-options': 'nosniff',
        })
        response.end(asset.content)
        return
      }

      if (request.method === 'POST' && url.pathname === '/api/plugins/local') {
        const body = await jsonBody(request)
        if (typeof body.path !== 'string' || !body.path.trim())
          return sendJson(response, 400, { error: 'path is required' })
        return sendJson(response, 201, await runtime.pluginManager.linkLocal(body.path))
      }

      if (request.method === 'GET' && url.pathname === '/api/plugins/updates')
        return sendJson(response, 200, await runtime.pluginManager.planUpdates())

      if (request.method === 'POST' && url.pathname === '/api/plugins/updates')
        return sendJson(response, 200, await runtime.pluginManager.updateAll({ refreshSources: true }))

      if (request.method === 'POST' && url.pathname === '/api/plugins/install/preview') {
        const body = await jsonBody(request)
        if (typeof body.sourceId !== 'string' || typeof body.package !== 'string')
          return sendJson(response, 400, { error: 'sourceId and package are required' })
        return sendJson(response, 200, await runtime.pluginManager.planInstall({
          sourceId: body.sourceId,
          package: body.package,
          version: typeof body.version === 'string' ? body.version : undefined,
        }))
      }

      if (request.method === 'POST' && url.pathname === '/api/plugins/install') {
        const body = await jsonBody(request)
        if (typeof body.sourceId !== 'string' || typeof body.package !== 'string')
          return sendJson(response, 400, { error: 'sourceId and package are required' })
        return sendJson(response, 201, await runtime.pluginManager.install({
          sourceId: body.sourceId,
          package: body.package,
          version: typeof body.version === 'string' ? body.version : undefined,
        }, body.reviewedPlan))
      }

      if (request.method === 'PATCH' && url.pathname === '/api/settings') {
        const body = await jsonBody(request)
        if (typeof body.revision !== 'string' || !body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings))
          return sendJson(response, 400, { error: 'revision and settings are required' })
        return sendJson(response, 200, await runtime.settings.update(body.settings as Record<string, unknown>, body.revision))
      }

      if (request.method === 'POST' && url.pathname === '/api/settings/export') {
        const body = await jsonBody(request)
        if (body.mode !== 'minimal' && body.mode !== 'full')
          return sendJson(response, 400, { error: 'mode must be minimal or full' })
        return sendJson(response, 200, await runtime.settings.export(body.mode))
      }

      if (request.method === 'POST' && url.pathname === '/api/settings/import/preview') {
        const body = await jsonBody(request)
        if ((body.strategy !== 'merge' && body.strategy !== 'replace') || !body.document)
          return sendJson(response, 400, { error: 'document and strategy are required' })
        return sendJson(response, 200, await runtime.settings.previewImport(body.document, body.strategy))
      }

      if (request.method === 'POST' && url.pathname === '/api/settings/import') {
        const body = await jsonBody(request)
        if ((body.strategy !== 'merge' && body.strategy !== 'replace') || !body.document || typeof body.revision !== 'string')
          return sendJson(response, 400, { error: 'document, strategy, and revision are required' })
        return sendJson(response, 200, await runtime.settings.import(body.document, body.strategy, body.revision))
      }

      if (request.method === 'POST' && url.pathname === '/api/projects') {
        const body = await jsonBody(request)
        if (typeof body.path !== 'string')
          return sendJson(response, 400, { error: 'path is required' })
        const project = await runtime.addProject(body.path)
        void watcher.watch(project).catch(() => {})
        return sendJson(response, 201, project)
      }

      if (request.method === 'PUT' && url.pathname === '/api/projects/order') {
        const body = await jsonBody(request)
        if (!Array.isArray(body.projectOrder) || !body.projectOrder.every(id => typeof id === 'string'))
          return sendJson(response, 400, { error: 'projectOrder must be an array of strings' })
        return sendJson(response, 200, await runtime.projects.reorder(body.projectOrder as string[]))
      }

      if (parts[0] === 'api' && parts[1] === 'runs' && parts[2]) {
        const runId = parts[2]
        if (request.method === 'DELETE' && parts.length === 3)
          return sendJson(response, 200, await runtime.cancelRun(runId))
        if (request.method === 'POST' && parts[3] === 'input') {
          const body = await jsonBody(request)
          runtime.writeRun(runId, terminalInput(body))
          return sendJson(response, 202, { accepted: true })
        }
        if (request.method === 'POST' && parts[3] === 'resize') {
          const body = await jsonBody(request)
          if (typeof body.columns !== 'number' || typeof body.rows !== 'number')
            return sendJson(response, 400, { error: 'columns and rows are required' })
          runtime.resizeRun(runId, body.columns, body.rows)
          return sendJson(response, 202, { accepted: true })
        }
        if (request.method === 'PUT' && parts[3] === 'pin') {
          const body = await jsonBody(request)
          if (typeof body.pinned !== 'boolean')
            return sendJson(response, 400, { error: 'pinned is required' })
          return sendJson(response, 200, await runtime.pinRun(runId, body.pinned))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'agent-tasks' && parts[2] && request.method === 'DELETE')
        return sendJson(response, 200, await runtime.agentTasks.cancel(parts[2]))

      if (parts[0] === 'api' && parts[1] === 'marketplace' && parts[2] === 'sources' && parts[3]) {
        const sourceId = decodeURIComponent(parts[3])
        if (request.method === 'POST' && parts[4] === 'refresh')
          return sendJson(response, 200, await runtime.pluginManager.refreshSource(sourceId))
        if (request.method === 'DELETE' && parts.length === 4) {
          await runtime.pluginManager.removeSource(sourceId)
          return sendJson(response, 200, { deleted: true })
        }
      }

      if (parts[0] === 'api' && parts[1] === 'plugins' && parts[2] === 'local' && parts[3]) {
        const packageName = decodeURIComponent(parts[3])
        if (request.method === 'POST' && parts[4] === 'refresh')
          return sendJson(response, 200, await runtime.pluginManager.refreshLocal(packageName))
        if (request.method === 'DELETE' && parts.length === 4) {
          await runtime.pluginManager.unlinkLocal(packageName)
          return sendJson(response, 200, { unlinked: true })
        }
      }

      if (parts[0] === 'api' && parts[1] === 'plugins' && parts[2] && parts[2] !== 'install' && parts[2] !== 'updates' && parts[2] !== 'local') {
        const packageName = decodeURIComponent(parts[2])
        if (request.method === 'PUT' && parts[3] === 'enabled') {
          const body = await jsonBody(request)
          if (typeof body.enabled !== 'boolean')
            return sendJson(response, 400, { error: 'enabled is required' })
          return sendJson(response, 200, await runtime.pluginManager.setEnabled(packageName, body.enabled))
        }
        if (request.method === 'POST' && parts[3] === 'rollback')
          return sendJson(response, 200, await runtime.pluginManager.rollback(packageName))
        if (request.method === 'DELETE' && parts.length === 3) {
          const body = await jsonBody(request)
          await runtime.pluginManager.remove(packageName, body.deleteData === true)
          return sendJson(response, 200, { deleted: true })
        }
      }

      if (parts[0] === 'api' && parts[1] === 'workspaces' && parts[2]) {
        const workspaceId = parts[2]
        const scopeId = await ownerScopeId()
        if (request.method === 'GET' && parts.length === 3)
          return sendJson(response, 200, await runtime.workspaces.get(workspaceId, scopeId))
        if (request.method === 'PUT' && parts.length === 3) {
          const body = await jsonBody(request)
          if (!body.manifest || typeof body.manifest !== 'object' || Array.isArray(body.manifest))
            return sendJson(response, 400, { error: 'manifest is required' })
          const manifest = body.manifest as WorkspaceManifest
          if (manifest.ownerScopeId && manifest.ownerScopeId !== scopeId)
            return sendJson(response, 400, { error: 'manifest ownerScopeId must match the requested owner scope' })
          return sendJson(response, 200, await runtime.workspaces.save({
            manifest: { ...manifest, ownerScopeId: scopeId === PERSONAL_OWNER_SCOPE_ID ? undefined : scopeId },
            revision: typeof body.revision === 'string' ? body.revision : undefined,
          }))
        }
        if (request.method === 'DELETE' && parts.length === 3) {
          const body = await jsonBody(request)
          if (typeof body.revision !== 'string')
            return sendJson(response, 400, { error: 'revision is required' })
          await runtime.workspaces.delete(workspaceId, body.revision, scopeId)
          return sendJson(response, 200, { deleted: true })
        }
        if (request.method === 'POST' && parts[3] === 'bindings') {
          const body = await jsonBody(request)
          if (typeof body.project !== 'string' || typeof body.projectId !== 'string')
            return sendJson(response, 400, { error: 'project and projectId are required' })
          await runtime.workspaces.get(workspaceId, scopeId)
          await runtime.workspaces.bind(body.project, body.projectId, scopeId)
          return sendJson(response, 200, await runtime.workspaces.get(workspaceId, scopeId))
        }
        if (request.method === 'POST' && parts[3] === 'members') {
          const body = await jsonBody(request)
          if (typeof body.projectId !== 'string')
            return sendJson(response, 400, { error: 'projectId is required' })
          return sendJson(response, 200, await runtime.workspaces.addProject(workspaceId, body.projectId, scopeId))
        }
        if (request.method === 'DELETE' && parts[3] === 'members' && parts[4])
          return sendJson(response, 200, await runtime.workspaces.removeProject(workspaceId, parts[4], scopeId))
        if (request.method === 'PUT' && parts[3] === 'group') {
          const body = await jsonBody(request)
          if (body.groupId !== undefined && typeof body.groupId !== 'string')
            return sendJson(response, 400, { error: 'groupId must be a string when provided' })
          return sendJson(response, 200, await runtime.workspaces.assignGroup(workspaceId, body.groupId || undefined, scopeId))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'workspace-groups' && parts[2]) {
        const groupId = parts[2]
        const scopeId = await ownerScopeId()
        if (request.method === 'PATCH' && parts.length === 3) {
          const body = await jsonBody(request)
          const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : undefined
          return sendJson(response, 200, await runtime.workspaces.setGroupIcon(groupId, icon, scopeId))
        }
        if (request.method === 'PUT' && parts.length === 3) {
          const body = await jsonBody(request)
          if (typeof body.name !== 'string' || !body.name.trim())
            return sendJson(response, 400, { error: 'name is required' })
          return sendJson(response, 200, await runtime.workspaces.renameGroup(groupId, body.name, scopeId))
        }
        if (request.method === 'DELETE' && parts.length === 3) {
          await runtime.workspaces.deleteGroup(groupId, scopeId)
          return sendJson(response, 200, { deleted: true })
        }
      }

      if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
        const projectId = parts[2]
        if (request.method === 'POST' && parts[3] === 'integrations' && parts[4] && parts[5] === 'actions' && parts[6] && parts.length === 7) {
          if (url.search && url.search !== '?presentation=workbench-v1')
            return sendJson(response, 400, { error: 'Unknown integration presentation' })
          if (!request.headers['content-type']?.startsWith('application/json') || request.headers['sec-fetch-site'] === 'cross-site')
            return sendJson(response, 403, { error: 'Integration actions require a same-site JSON request' })
          const body = await jsonBody(request)
          const input = body.input === undefined ? {} : body.input
          if (!input || typeof input !== 'object' || Array.isArray(input))
            return sendJson(response, 400, { error: 'input must be an object' })
          const result = await runtime.invokeIntegrationAction({
            integrationId: parts[4],
            callbackUrl: callbackUrl(parts[4], request),
            actionId: parts[6],
            reviewedAction: body.reviewedAction,
            reviewedConnection: body.reviewedConnection,
            projectId,
            input: input as Record<string, unknown>,
            confirmed: body.confirmed === true,
          })
          return sendIntegrationAction(response, result, url.search)
        }
        if (request.method === 'PUT' && parts[3] === 'group') {
          const body = await jsonBody(request)
          if (body.groupId !== undefined && typeof body.groupId !== 'string')
            return sendJson(response, 400, { error: 'groupId must be a string when provided' })
          return sendJson(response, 200, await runtime.workspaces.assignProjectGroup(projectId, body.groupId || undefined, await ownerScopeId()))
        }
        if (request.method === 'PATCH' && parts.length === 3) {
          const body = await jsonBody(request)
          const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : undefined
          const color = typeof body.color === 'string' && projectAccentColors.includes(body.color as ProjectAccentColor)
            ? body.color as ProjectAccentColor
            : undefined
          if ((await runtime.projects.get(projectId)).trust !== 'trusted')
            return sendJson(response, 403, { error: 'Project must be trusted before changing project appearance' })
          return sendJson(response, 200, await runtime.projects.setVisual(projectId, { icon, color }))
        }
        if (request.method === 'DELETE' && parts.length === 3) {
          const project = await runtime.unregisterProject(projectId)
          await watcher.unwatch(projectId)
          return sendJson(response, 200, project)
        }
        if (request.method === 'GET' && parts[3] === 'capabilities')
          return sendJson(response, 200, await runtime.capabilities(projectId))
        if (request.method === 'GET' && parts[3] === 'capability-discovery') {
          const discovery = await runtime.capabilityDiscovery(projectId)
          watcher.setCapabilityPatterns(projectId, discovery.skillWatchPatterns ?? [])
          return sendJson(response, 200, discovery)
        }
        if (request.method === 'GET' && parts[3] === 'skills')
          return sendJson(response, 200, await runtime.projectSkills(projectId))
        if (request.method === 'PUT' && parts[3] === 'skills') {
          const body = await jsonBody(request)
          if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings))
            return sendJson(response, 400, { error: 'settings are required' })
          const state = await runtime.updateProjectSkills(projectId, body.settings)
          const discovery = await runtime.capabilityDiscovery(projectId)
          watcher.setCapabilityPatterns(projectId, discovery.skillWatchPatterns ?? [])
          return sendJson(response, 200, state)
        }
        if (parts[3] === 'space') {
          if (!addressesThisSocket(request.headers.host ?? '', request) || request.headers['sec-fetch-site'] === 'cross-site'
            || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
            return sendJson(response, 403, { error: 'Project space analysis requires a same-origin local request' })
          }
          if (parts.length !== 4 || url.search)
            return sendJson(response, 400, { error: 'Project space analysis accepts only a registered project ID' })
          if (request.method !== 'GET')
            return sendJson(response, 405, { error: 'Project space analysis is read-only' })
          const controller = new AbortController()
          const cancel = (): void => {
            if (!response.writableFinished)
              controller.abort()
          }
          response.once('close', cancel)
          try {
            const snapshot = await runtime.projectSpace(projectId, controller.signal)
            if (!response.destroyed) {
              response.setHeader('cache-control', 'no-store')
              return sendJson(response, 200, snapshot)
            }
          }
          catch (error) {
            if (!controller.signal.aborted)
              throw error
          }
          finally {
            response.off('close', cancel)
          }
          return
        }
        if (request.method === 'GET' && parts[3] === 'overview') {
          const packagePath = url.searchParams.get('package') ?? '.'
          const locale = url.searchParams.get('locale')
          if (locale !== null && locale !== 'en' && locale !== 'zh-CN')
            return sendJson(response, 400, { error: 'locale must be en or zh-CN' })
          return sendJson(response, 200, await runtime.projectOverview(projectId, packagePath, locale ?? undefined))
        }
        if (request.method === 'GET' && parts[3] === 'overview-asset') {
          const path = url.searchParams.get('path')
          if (!path)
            return sendJson(response, 400, { error: 'path is required' })
          const asset = await runtime.projectOverviewAsset(projectId, path)
          if (!asset)
            return sendJson(response, 404, { error: 'Asset not found' })
          response.writeHead(200, {
            'cache-control': 'private, max-age=60',
            'content-length': asset.content.byteLength,
            'content-type': asset.contentType,
            'x-content-type-options': 'nosniff',
          })
          response.end(asset.content)
          return
        }
        if (request.method === 'POST' && parts[3] === 'git-integration' && parts[4] === 'plan') {
          const body = await jsonBody(request)
          if (body.targetBranch !== undefined && typeof body.targetBranch !== 'string')
            return sendJson(response, 400, { error: 'targetBranch must be a string when provided' })
          if (body.deleteSourceBranch !== undefined && typeof body.deleteSourceBranch !== 'boolean')
            return sendJson(response, 400, { error: 'deleteSourceBranch must be a boolean when provided' })
          return sendJson(response, 200, await runtime.planGitIntegration(projectId, {
            targetBranch: body.targetBranch as string | undefined,
            deleteSourceBranch: body.deleteSourceBranch as boolean | undefined,
          }))
        }
        if (request.method === 'POST' && parts[3] === 'git-integration' && parts[4] === 'apply') {
          const body = await jsonBody(request)
          if (typeof body.expectedRevision !== 'string')
            return sendJson(response, 400, { error: 'expectedRevision is required' })
          if (body.targetBranch !== undefined && typeof body.targetBranch !== 'string')
            return sendJson(response, 400, { error: 'targetBranch must be a string when provided' })
          if (body.deleteSourceBranch !== undefined && typeof body.deleteSourceBranch !== 'boolean')
            return sendJson(response, 400, { error: 'deleteSourceBranch must be a boolean when provided' })
          if ((await runtime.projects.get(projectId)).trust !== 'trusted')
            return sendJson(response, 403, { error: 'Project must be trusted before integrating Git branches' })
          return sendJson(response, 200, await runtime.applyGitIntegration(projectId, {
            expectedRevision: body.expectedRevision,
            targetBranch: body.targetBranch as string | undefined,
            deleteSourceBranch: body.deleteSourceBranch as boolean | undefined,
          }))
        }
        if (request.method === 'POST' && parts[3] === 'release-plan' && parts[4]) {
          const body = await jsonBody(request)
          return sendJson(response, 200, await runtime.releasePlan(projectId, decodeURIComponent(parts[4]), commandInputValues(body.inputs)))
        }
        if (parts[3] === 'agent-actions') {
          const locale = url.searchParams.get('locale') ?? (await runtime.settings.get()).settings['workbench.locale']
          if (locale !== 'en' && locale !== 'zh-CN')
            return sendJson(response, 400, { error: 'locale must be en or zh-CN' })
          if (request.method === 'GET' && parts.length === 4)
            return sendJson(response, 200, await runtime.agentActions.list(projectId, locale))
          if (request.method === 'GET' && parts[4] === 'improve-project-config' && parts[5] === 'audit')
            return sendJson(response, 200, await runtime.agentActions.audit(projectId, locale))
          if (request.method === 'POST' && parts[4] === 'improve-project-config' && parts[5] === 'apply') {
            const body = await jsonBody(request)
            if (typeof body.taskId !== 'string')
              return sendJson(response, 400, { error: 'taskId is required' })
            return sendJson(response, 200, await runtime.agentActions.apply(projectId, body.taskId, projectDescriptionChanges(body.changes)))
          }
          if (request.method === 'POST' && parts[4] === 'improve-project-config' && parts.length === 5)
            return sendJson(response, 202, await runtime.agentActions.start(projectId, 'improve-project-config', locale))
        }
        if (request.method === 'GET' && parts[3] === 'pins')
          return sendJson(response, 200, await runtime.capabilityPins(projectId))
        if (request.method === 'PUT' && parts[3] === 'pins') {
          const body = await jsonBody(request)
          if (!Array.isArray(body.capabilityIds) || !body.capabilityIds.every(id => typeof id === 'string'))
            return sendJson(response, 400, { error: 'capabilityIds must be an array of strings' })
          const pins = await runtime.updateCapabilityPins(projectId, body.capabilityIds)
          broadcastEvent('project-change', { projectId, scopes: ['capabilities'] } satisfies ProjectChangeEvent)
          return sendJson(response, 200, pins)
        }
        if (request.method === 'GET' && parts[3] === 'icon') {
          const path = await runtime.projects.iconPath(projectId)
          if (!path)
            return sendJson(response, 404, { error: 'Project does not have a file icon' })
          response.writeHead(200, {
            'cache-control': 'no-cache',
            'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'`,
            'content-type': contentTypes[extname(path)] ?? 'application/octet-stream',
            'x-content-type-options': 'nosniff',
          })
          createReadStream(path).pipe(response)
          return
        }
        if (request.method === 'POST' && parts[3] === 'trust' && parts.length === 4) {
          const body = await jsonBody(request, 64 * 1024)
          if (body.reviewId !== undefined && typeof body.reviewId !== 'string')
            return sendJson(response, 400, { error: 'reviewId must be a string' })
          return sendJson(response, 200, body.reviewId === undefined
            ? await runtime.projects.setTrust(projectId, 'trusted')
            : await runtime.commandReviews.trust(commandReviewOwner(request), projectId, body.reviewId))
        }
        if (request.method === 'DELETE' && parts[3] === 'trust' && parts.length === 4)
          return sendJson(response, 200, await runtime.projects.setTrust(projectId, 'untrusted'))
        if (request.method === 'POST' && parts[3] === 'config' && parts[4] === 'initialize') {
          const body = await jsonBody(request)
          if (body.mode !== 'preview' && body.mode !== 'apply')
            return sendJson(response, 400, { error: 'mode must be preview or apply' })
          if (body.mode === 'apply' && typeof body.expectedRevision !== 'string')
            return sendJson(response, 400, { error: 'expectedRevision is required when applying' })
          if (body.mode === 'apply' && (await runtime.projects.get(projectId)).trust !== 'trusted')
            return sendJson(response, 403, { error: 'Project must be trusted before creating project configuration' })
          const expectedRevision = typeof body.expectedRevision === 'string' ? body.expectedRevision : undefined
          return sendJson(response, 200, await runtime.initializeProjectConfig(projectId, body.mode, expectedRevision))
        }
        if (request.method === 'POST' && parts[3] === 'preview-command') {
          const body = await jsonBody(request)
          if (typeof body.capabilityId !== 'string')
            return sendJson(response, 400, { error: 'capabilityId is required' })
          return sendJson(response, 200, await runtime.previewCommand(projectId, body.capabilityId, commandInputValues(body.inputs)))
        }
        if (parts[3] === 'command-review') {
          if (runtime.hostEnvironment.kind !== 'local' || !addressesThisSocket(request.headers.host ?? '', request)
            || request.headers['sec-fetch-site'] === 'cross-site'
            || (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)
            || request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
            return sendJson(response, 403, { error: 'Command review requires a local same-origin JSON request' })
          }
          if (url.search)
            return sendJson(response, 400, { error: 'Command reviews accept no query parameters' })
          if (request.method === 'POST' && parts.length === 4) {
            const body = await jsonBody(request, 64 * 1024)
            if (typeof body.capabilityId !== 'string')
              return sendJson(response, 400, { error: 'capabilityId is required' })
            return sendJson(response, 200, await runtime.commandReviews.prepare(commandReviewOwner(request), projectId, body.capabilityId, commandInputValues(body.inputs)))
          }
          if (request.method === 'DELETE' && parts.length === 5) {
            runtime.commandReviews.cancel(commandReviewOwner(request), projectId, parts[4]!)
            return sendJson(response, 200, { cancelled: true })
          }
          return sendJson(response, 405, { error: 'Method not allowed' })
        }
        if (request.method === 'POST' && parts[3] === 'run') {
          const body = await jsonBody(request)
          if (typeof body.capabilityId !== 'string')
            return sendJson(response, 400, { error: 'capabilityId is required' })
          if (body.reviewId !== undefined && typeof body.reviewId !== 'string')
            return sendJson(response, 400, { error: 'reviewId must be a string' })
          const inputs = commandInputValues(body.inputs)
          const approval = body.reviewId === undefined ? undefined : await runtime.commandReviews.consume(commandReviewOwner(request), projectId, body.reviewId, body.capabilityId, inputs)
          const pendingOutput: string[] = []
          let streaming = false
          const handle = await runtime.run(projectId, body.capabilityId, (event) => {
            const line = `${JSON.stringify({ type: 'output', ...event })}\n`
            if (streaming)
              response.write(line)
            else
              pendingOutput.push(line)
          }, inputs, approval)
          response.writeHead(200, {
            'cache-control': 'no-cache, no-transform',
            'content-type': 'application/x-ndjson; charset=utf-8',
            'x-accel-buffering': 'no',
          })
          // Output emitted during startup already lives in handle.run and pendingOutput.
          // Start at an empty output boundary, then replay those chunks exactly once.
          response.write(`${JSON.stringify({ type: 'start', run: { ...handle.run, stdout: '', stderr: '' } })}\n`)
          streaming = true
          for (const line of pendingOutput)
            response.write(line)
          // Runtime shutdown owns cancellation and persistence of the running command.
          // Only its startup belongs to this request's write-drain phase.
          void handle.completion.then((run) => {
            if (!response.destroyed)
              response.end(`${JSON.stringify({ type: 'complete', run })}\n`)
          }).catch(() => response.destroy())
          return
        }
      }

      if (url.pathname === '/api' || url.pathname.startsWith('/api/'))
        return sendJson(response, 404, { error: 'Not found' })
      if (options.staticDir)
        return serveStatic(response, options.staticDir, url.pathname)
      sendJson(response, 404, { error: 'Not found' })
    }
    catch (error) {
      if (error instanceof CommandReviewError || error instanceof CommandRunGuardError)
        return sendJson(response, error instanceof CommandReviewError ? error.status : 409, { error: error.message, reviewRequired: true })
      if (error instanceof IntegrationFormError)
        return sendJson(response, error.status, { error: error.message })
      if (error instanceof WorkItemProjectConflictError)
        return sendJson(response, 409, { error: error.message, actualRevision: error.actualRevision })
      if (error instanceof WorkItemProjectError)
        return sendJson(response, error.status, { error: error.message })
      if (error instanceof SoftwareOperationError || error instanceof SoftwareSourceError || error instanceof SetupProfileError || error instanceof EnvironmentSourceError || error instanceof ProjectSpaceError || error instanceof DocumentSpaceError)
        return sendJson(response, error.status, { error: error.message })
      if (error instanceof PluginInstallPlanChangedError)
        return sendJson(response, 409, { error: error.message, reviewRequired: true })
      if (error instanceof SettingsConflictError)
        return sendJson(response, 409, { error: error.message, actualRevision: error.actualRevision })
      if (error instanceof WorkspaceSubscriptionError)
        return sendJson(response, error.status, { error: error.message })
      if (error instanceof WorkspaceConflictError)
        return sendJson(response, 409, { error: error.message, actualRevision: error.actualRevision })
      if (error instanceof GitIntegrationConflictError)
        return sendJson(response, 409, { error: error.message, actualRevision: error.actualRevision })
      if (error instanceof Error && 'code' in error && error.code === 'WORK_ITEM_WRITE_FORBIDDEN')
        return sendJson(response, 403, { error: error.message })
      if (error instanceof IntegrationConfirmationRequiredError)
        return sendJson(response, 409, { error: error.message, confirmationRequired: true })
      if (error instanceof IntegrationReviewChangedError)
        return sendJson(response, 409, { error: error.message, reviewRequired: true })
      if (error instanceof DotfilesTrustError)
        return sendJson(response, 403, { error: error.message })
      if (error instanceof CommandInputValidationError || error instanceof DotfilesValidationError || error instanceof GitIntegrationValidationError || error instanceof SettingsValidationError || error instanceof TeamLifecycleValidationError || error instanceof ZodError || error instanceof SyntaxError)
        return sendJson(response, 400, { error: error.message })
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const server = createServer((request, response) => {
    try {
      if (options.authorizeRequest && !options.authorizeRequest(request)) {
        sendJson(response, 403, { error: 'Host access denied' })
        return
      }
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      const configurationRoute = /^\/api\/(?:owner-scopes|workspaces|workspace-groups|config-subscriptions|team-subscriptions)(?:\/|$)/.test(path)
      const pending = configurationRoute ? runtime.withConfiguration(() => handleRequest(request, response)) : handleRequest(request, response)
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method ?? 'GET')) {
        pendingMutations.add(pending)
        const settled = (): void => {
          pendingMutations.delete(pending)
        }
        void pending.then(settled, settled)
      }
      void pending.catch(() => {
        if (response.headersSent)
          response.destroy()
        else
          sendJson(response, 500, { error: 'Request failed' })
      })
    }
    catch {
      sendJson(response, 400, { error: 'Invalid request' })
    }
  })

  /** Loopback origin of this listening socket, used where only this device may reach the host. */
  function loopbackOrigin(): string {
    const address = server.address() as AddressInfo
    return `http://127.0.0.1:${address.port}`
  }

  /**
   * OAuth callback URL handed to a trusted provider. The origin comes from declared host
   * configuration or from a Host header that addresses this same socket, so a proxied or LAN
   * deployment never redirects the browser to the server process' own loopback address.
   */
  function callbackUrl(integrationId: string, request: IncomingMessage): string {
    return new URL(`/api/integrations/${encodeURIComponent(integrationId)}/callback`, callbackOrigin(request)).toString()
  }

  function callbackOrigin(request: IncomingMessage): string {
    const declared = options.publicOrigin ?? runtime.accountProvider?.publicOrigin
    if (declared)
      return new URL(declared).origin
    const host = request.headers.host
    // A loopback alias keeps the historical callback so an OAuth app registered for 127.0.0.1
    // keeps working; only an address that names this socket and is not loopback may replace it.
    if (host && addressesThisSocket(host, request) && !isLoopbackHost(host))
      return `http://${host}`
    return loopbackOrigin()
  }

  /** Trust a browser-supplied Host only when it points back at this listening socket. */
  function addressesThisSocket(host: string, request: IncomingMessage): boolean {
    const { localAddress, localPort } = request.socket
    if (!localPort)
      return false
    const { hostname, port } = splitHost(host)
    if (port !== String(localPort))
      return false
    return hostname === localAddress || isLoopbackHost(host)
  }

  function isLoopbackHost(host: string): boolean {
    const { hostname } = splitHost(host)
    return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost'
  }

  function splitHost(host: string): { hostname: string, port: string | undefined } {
    if (host.startsWith('['))
      return { hostname: host.slice(1, host.indexOf(']')), port: host.slice(host.indexOf(']') + 2) }
    const [hostname, port] = host.split(':')
    return { hostname: hostname ?? '', port }
  }

  let closing: Promise<void> | undefined
  const close = (closeOptions: CraftHubServerCloseOptions = {}): Promise<void> => {
    closing ??= (async () => {
      shuttingDown = true
      clearInterval(configurationTimer)
      if (softwareSourceTimer)
        clearInterval(softwareSourceTimer)
      if (heartbeat)
        clearInterval(heartbeat)
      stopRunEvents()
      stopProjectEvents()
      stopIntegrationEvents()
      stopAgentTaskEvents()
      stopSettingsEvents()
      stopPluginEvents()
      stopDocumentSpaceEvents()
      stopUserConfigEvents()
      for (const client of eventClients)
        client.end()
      eventClients.clear()

      const httpCleanup = Promise.allSettled(server.listening
        ? [new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve())
          })]
        : [])
      // Let accepted writes finish before disposing their runtime or exiting the process.
      await Promise.allSettled([...pendingMutations])
      if (stopDeliveryConnection)
        await stopDeliveryConnection()
      const cleanup = [
        disposeRuntime(),
      ]
      if (!closeOptions.processExiting) {
        cleanup.push((async () => {
          await watcher.close()
          await projectWatchStartup
        })())
      }
      const results = await Promise.allSettled(cleanup)
      // Electron's network service can retain connections after its windows close.
      // Finish stateful cleanup before releasing sockets that would otherwise block exit.
      if (closeOptions.processExiting)
        server.closeAllConnections()
      results.push(...await httpCleanup)
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(result => result.reason)
      if (errors.length)
        throw new AggregateError(errors, 'Failed to close Craft Hub server resources')
    })()
    return closing
  }

  try {
    if (process.env.CRAFT_HUB_DEVICE_CONFIG)
      stopDeliveryConnection = await startDeliveryConnection(runtime, process.env.CRAFT_HUB_DEVICE_CONFIG)
    await Promise.all([
      runtime.settings.startWatching(),
      runtime.userConfig.startWatching(),
      runtime.documentSpaces.startWatching(),
    ])
    heartbeat = setInterval(() => {
      for (const client of eventClients)
        client.write(': keep-alive\n\n')
    }, 15_000)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(options.port ?? 4318, options.host ?? '127.0.0.1', resolve)
    })
    if (!shuttingDown)
      projectWatchStartup = watchProjects().catch(() => {})
    if (runtime.hostEnvironment.kind === 'local') {
      void refreshSoftwareSources().catch(() => {})
      softwareSourceTimer = setInterval(() => {
        void refreshSoftwareSources().catch(() => {})
      }, 60 * 1000)
      softwareSourceTimer.unref()
    }
    void runtime.pluginManager.updateAll({ refreshSources: true })
      .then(result => broadcastEvent('plugin-update', result))
      .catch(error => broadcastEvent('plugin-update', { error: error instanceof Error ? error.message : String(error) }))
  }
  catch (error) {
    try {
      await close()
    }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Craft Hub server failed to start and clean up')
    }
    throw error
  }
  const address = server.address() as AddressInfo
  return {
    runtime,
    server,
    url: `http://${address.address}:${address.port}`,
    close,
  }
}
