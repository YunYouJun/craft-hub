import type { CraftHubRuntime, HostExtensionStatus } from 'craft-hub'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { NativeNavigationService } from './native-navigation.ts'
import type { ProjectLaunchService } from './project-launch.ts'
import { Buffer } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { openPersonalWorkbenchTool, openSystemTarget } from './adapters/open-targets.ts'
import { invokeProjectLaunch, projectLaunchActions } from './project-launch.ts'

export { openSystemTarget } from './adapters/open-targets.ts'

const cookieName = 'craft-hub-host-session'
const hostPrefix = '/__craft_hub_host/'

/** Restricts the sidecar to its owning native client and the web view it bootstraps. */
export interface SidecarSessionGuard {
  setOrigin: (value: string) => void
  authorize: (request: IncomingMessage) => boolean
  bootstrap: (response: ServerResponse) => void
  issueWebSession: () => { version: 1, generation: number, url: string }
}

/** Runtime-authoritative activity report used before draining an idle sidecar. */
export interface SidecarActivityReport {
  idle: boolean
  reasons: string[]
}

function sameSecret(value: string | null | undefined, secret: string): boolean {
  const candidate = Buffer.from(value ?? '')
  const expected = Buffer.from(secret)
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

// The system browser has no host session. Only the integration registry can redeem the one-use state.
function isIntegrationReturn(request: IncomingMessage, origin: string): boolean {
  if (request.method !== 'GET' || !request.url || !/^\/api\/integrations\/[a-z0-9][a-z0-9._-]*\/callback\?/.test(request.url))
    return false
  const params = new URL(request.url, origin).searchParams
  const states = params.getAll('state')
  const outcomes = [...params.getAll('code'), ...params.getAll('error')]
  return states.length === 1 && !!states[0]?.trim() && outcomes.length === 1 && !!outcomes[0]?.trim()
}

/**
 * Accept one bootstrap request carrying the secret, then only requests on the loopback origin that present the
 * HttpOnly session cookie it set. The native client receives a separate API-only bearer token over the parent pipe;
 * it never enters a URL, web content, persistent storage, or a cookie. Both credentials expire with this process.
 * The exact agent-access endpoint authenticates its own revocable read grant, independently of the native session.
 * A browser returning from OAuth can reach only the dedicated callback and receives no host session.
 */
export function createSessionGuard(secret: string, nativeApiToken?: string): SidecarSessionGuard {
  let origin: string | undefined
  let activeSecret = secret
  let generation = 1
  let bootstrapped = false
  return {
    setOrigin(value: string): void {
      const parsed = new URL(value)
      if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1')
        throw new Error('The runtime sidecar must use IPv4 loopback')
      origin = parsed.origin
    },
    authorize(request: IncomingMessage): boolean {
      if (!origin || request.headers.host !== new URL(origin).host)
        return false
      if (request.headers.origin && request.headers.origin !== origin)
        return false
      if (request.url === '/api/agent-access' && request.method === 'POST'
        && !request.headers.origin && !request.headers['sec-fetch-site']
        && request.headers['content-type']?.split(';')[0]?.trim() === 'application/json'
        && /^Bearer [a-f\d]{64}$/.test(request.headers.authorization ?? '')) {
        // Only route to the credential-protected read handler; this is not a host session grant.
        return true
      }
      if (request.headers.authorization !== undefined) {
        // A native token cannot bootstrap a browser session or reach host actions/static assets.
        const pathname = new URL(request.url ?? '/', origin).pathname
        return pathname.startsWith('/api/') && !!nativeApiToken
          && sameSecret(request.headers.authorization, `Bearer ${nativeApiToken}`)
      }
      const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))
      if (sameSecret(cookie?.slice(cookieName.length + 1), activeSecret))
        return true
      if (isIntegrationReturn(request, origin))
        return true
      if (!bootstrapped && request.method === 'GET' && request.url?.startsWith(`${hostPrefix}bootstrap?`)) {
        const url = new URL(request.url, origin)
        return url.pathname === `${hostPrefix}bootstrap` && sameSecret(url.searchParams.get('token'), activeSecret)
      }
      return false
    },
    bootstrap(response: ServerResponse): void {
      bootstrapped = true
      response.writeHead(303, {
        'cache-control': 'no-store',
        'location': '/overview',
        'referrer-policy': 'no-referrer',
        'set-cookie': `${cookieName}=${activeSecret}; HttpOnly; SameSite=Strict; Path=/`,
      })
      response.end()
    },
    issueWebSession(): { version: 1, generation: number, url: string } {
      if (!origin)
        throw new Error('The runtime sidecar origin is not ready')
      activeSecret = randomBytes(32).toString('hex')
      bootstrapped = false
      generation += 1
      return {
        version: 1,
        generation,
        url: `${origin}${hostPrefix}bootstrap?token=${activeSecret}`,
      }
    },
  }
}

/** Validate a browser destination before handing it to the operating system. */
export function externalUrl(value: unknown): string {
  if (typeof value !== 'string' || Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))
    throw new Error('An HTTPS URL is required')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('An HTTPS URL without credentials is required')
  return url.href
}

/** Open a validated HTTPS URL in the default browser with a fixed executable and no shell. */
export function openInBrowser(url: string): Promise<void> {
  return openSystemTarget(externalUrl(url))
}

/** Read a bounded JSON host request without accepting arrays or primitive values. */
export async function inputBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.byteLength
    if (size > 256 * 1024)
      throw new Error('Host action input is too large')
    chunks.push(buffer)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Host action input must be an object')
  return value as Record<string, unknown>
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

/** Native host management is limited to optional code already shipped in the application bundle. */
export interface SidecarBundledExtensions {
  status: () => Promise<HostExtensionStatus>
  setEnabled: (id: string, enabled: boolean) => Promise<HostExtensionStatus>
}

/**
 * Serve the bootstrap and the host actions that need runtime state. Operating-system actions such as dialogs and
 * the clipboard belong to the native host; these routes cover only what it cannot do without the runtime.
 */
function hasNativeBearerAuthorization(request: IncomingMessage, guard: SidecarSessionGuard): boolean {
  return Boolean(request.headers.authorization && guard.authorize(request) && request.headers['sec-fetch-site'] !== 'cross-site')
}

export function createSidecarRequestHandler(
  guard: SidecarSessionGuard,
  getRuntime: () => Pick<CraftHubRuntime, 'settings'>,
  openTool: typeof openPersonalWorkbenchTool = openPersonalWorkbenchTool,
  openUrl: (url: string) => Promise<void> = openInBrowser,
  bundledExtensions?: SidecarBundledExtensions,
  projectLaunch?: ProjectLaunchService,
  navigation?: NativeNavigationService,
  checkActivity?: () => Promise<SidecarActivityReport>,
): (request: IncomingMessage, response: ServerResponse) => Promise<boolean> {
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname
    if (pathname === '/api/native-host/web-session') {
      if (!hasNativeBearerAuthorization(request, guard)) {
        send(response, 403, { error: 'Native authorization is required' })
        return true
      }
      if (request.method !== 'POST') {
        send(response, 405, { error: 'Use a POST request' })
        return true
      }
      try {
        if (url.search)
          throw new Error('Query parameters are not accepted')
        if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length'] !== '0'))
          throw new Error('Web session renewal does not accept a request body')
        send(response, 200, guard.issueWebSession())
      }
      catch (error) { send(response, 400, { error: error instanceof Error ? error.message : 'Web session could not be issued' }) }
      return true
    }
    if (pathname === '/api/native-host/activity') {
      if (!hasNativeBearerAuthorization(request, guard)) {
        send(response, 403, { error: 'Native authorization is required' })
        return true
      }
      if (request.method !== 'GET') {
        send(response, 405, { error: 'Use a GET request' })
        return true
      }
      try {
        if (url.search)
          throw new Error('Query parameters are not accepted')
        if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length'] !== '0'))
          throw new Error('Activity inspection does not accept a request body')
        const report = checkActivity ? await checkActivity() : { idle: true, reasons: [] }
        send(response, 200, { version: 1, idle: report.idle && report.reasons.length === 0, reasons: report.reasons })
      }
      catch {
        send(response, 503, { error: 'Runtime activity state could not be checked' })
      }
      return true
    }
    if (pathname === '/api/native-host/terminal-applications' || pathname === '/api/native-host/open-project-terminal') {
      if (!request.headers.authorization || !guard.authorize(request) || request.headers['sec-fetch-site'] === 'cross-site') {
        send(response, 403, { error: 'Native authorization is required' })
        return true
      }
      const listing = pathname === '/api/native-host/terminal-applications'
      if (request.method !== (listing ? 'GET' : 'POST') || (!listing && request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')) {
        send(response, 405, { error: listing ? 'Use a GET request' : 'Use a JSON POST request' })
        return true
      }
      try {
        if (!projectLaunch)
          throw new Error('Project launch is unavailable')
        if (url.search)
          throw new Error('Query parameters are not accepted')
        const applications = projectLaunch.listInstalledTerminalApplications()
        if (listing) {
          if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length'] !== '0'))
            throw new Error('Terminal discovery does not accept a request body')
          send(response, 200, { version: 1, applications })
        }
        else {
          const input = await inputBody(request)
          const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
          if (Object.keys(input).some(key => !['projectId', 'application', 'capabilityId'].includes(key))
            || !id(input.projectId) || !id(input.application) || (input.capabilityId !== undefined && !id(input.capabilityId))) {
            throw new TypeError('Only a project identifier, installed terminal and optional command identifier are accepted')
          }
          if (!applications.includes(input.application))
            throw new Error('The selected terminal application is not installed')
          await projectLaunch.openProjectInTerminal(input.projectId, input.application, input.capabilityId)
          send(response, 200, { version: 1, destination: 'terminal', application: input.application })
        }
      }
      catch (error) { send(response, 400, { error: error instanceof Error ? error.message : 'Terminal could not be opened' }) }
      return true
    }
    if (pathname === '/api/native-host/open-workbench-tool') {
      if (!request.headers.authorization || !guard.authorize(request)) {
        send(response, 403, { error: 'Native authorization is required' })
        return true
      }
      if (request.method !== 'POST' || request.headers['content-type']?.split(';')[0] !== 'application/json') {
        send(response, 405, { error: 'Use a JSON POST request' })
        return true
      }
      try {
        if (url.search)
          throw new Error('Query parameters are not accepted')
        const input = await inputBody(request)
        if (Object.keys(input).length !== 1 || typeof input.toolId !== 'string' || !input.toolId || input.toolId.length > 128)
          throw new Error('Only a saved tool identifier is accepted')
        const tool = (await getRuntime().settings.get()).settings['workbench.home'].tools.find(tool => tool.id === input.toolId)
        if (!tool)
          throw new Error('Unknown workbench tool')
        send(response, 200, await openTool(tool, openUrl))
      }
      catch (error) { send(response, 400, { error: error instanceof Error ? error.message : 'Tool could not be opened' }) }
      return true
    }
    if (pathname === '/api/native-host/extensions') {
      // This narrow native capability must never inherit the browser's cookie credential.
      if (!request.headers.authorization || !guard.authorize(request)) {
        send(response, 403, { error: 'Native authorization is required' })
        return true
      }
      try {
        if (!bundledExtensions)
          throw new Error('Bundled extension management is unavailable')
        if (request.method === 'GET') {
          send(response, 200, await bundledExtensions.status())
        }
        else if (request.method === 'PUT' && request.headers['content-type'] === 'application/json') {
          const input = await inputBody(request)
          if (typeof input.id !== 'string' || typeof input.enabled !== 'boolean')
            throw new TypeError('A bundled extension identifier and boolean state are required')
          send(response, 200, await bundledExtensions.setEnabled(input.id, input.enabled))
        }
        else {
          send(response, 405, { error: 'Only reading status and changing bundled choices are supported' })
        }
      }
      catch (error) {
        send(response, 400, { error: error instanceof Error ? error.message : 'Extension operation failed' })
      }
      return true
    }
    if (!pathname.startsWith(hostPrefix))
      return false
    if (pathname === `${hostPrefix}bootstrap` && request.method === 'GET') {
      guard.bootstrap(response)
      return true
    }
    // The custom header forces a CORS preflight, so only the bootstrapped page itself can call these actions.
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json' || request.headers['x-craft-hub-host'] !== '1') {
      send(response, 403, { error: 'Host actions require a same-origin JSON request' })
      return true
    }
    try {
      const input = await inputBody(request)
      const action = pathname.slice(hostPrefix.length)
      if (projectLaunch && projectLaunchActions.has(action)) {
        send(response, 200, { value: await invokeProjectLaunch(projectLaunch, action, input) })
        return true
      }
      switch (action) {
        case 'resolve-desktop-link': {
          if (!navigation)
            throw new Error('Desktop navigation is unavailable')
          send(response, 200, { value: await navigation.resolve(input.url) })
          return true
        }
        case 'verify-project-reference': {
          if (!navigation)
            throw new Error('Desktop navigation is unavailable')
          send(response, 200, { value: await navigation.verify(input.reference, input.path) })
          return true
        }
        case 'host-extensions': {
          if (!bundledExtensions)
            throw new Error('Bundled extension management is unavailable')
          send(response, 200, { value: await bundledExtensions.status() })
          return true
        }
        case 'set-host-extension-enabled': {
          if (!bundledExtensions || typeof input.id !== 'string' || typeof input.enabled !== 'boolean')
            throw new Error('A bundled extension identifier and boolean state are required')
          send(response, 200, { value: await bundledExtensions.setEnabled(input.id, input.enabled) })
          return true
        }
        case 'open-workbench-tool': {
          if (typeof input.toolId !== 'string')
            throw new TypeError('Workbench tool identifier is required')
          const home = (await getRuntime().settings.get()).settings['workbench.home']
          const tool = home.tools.find(tool => tool.id === input.toolId)
          if (!tool)
            throw new Error('Unknown workbench tool')
          send(response, 200, { value: await openTool(tool, openUrl) })
          return true
        }
        default:
          send(response, 404, { error: 'Unknown host action' })
          return true
      }
    }
    catch (error) {
      send(response, 400, { error: error instanceof Error ? error.message : 'Host action failed' })
      return true
    }
  }
}
