import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SidecarSessionGuard } from './sidecar-host.ts'
import { execFile } from 'node:child_process'
import { access, constants, mkdir, realpath, stat, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { repositoryCleanup } from './repository-cleanup.ts'
import { inputBody } from './sidecar-host.ts'
import { readBundledWorkstation } from './workstation-runtime.ts'

type Lookup = (id: string) => Promise<{ path: string, trust: string }>
interface LocalState {
  staged?: number
  unstaged?: number
  untracked?: number
  stashes?: number
  ahead?: number
  behind?: number
  detached?: boolean
  hasHead?: boolean
  upstreamGone?: boolean
}
interface Row extends LocalState { error?: string | null, path: string, branch?: string, upstream?: string, details?: string, status?: string }
interface Report { root: string, repositories: Row[], error?: string, dryRun?: boolean }

/** State facets shared by the native filters and the local automation command. */
export function repositoryStates(row: Row): string[] {
  if (row.error)
    return ['failed']
  const states: string[] = []
  if (row.hasHead === false)
    states.push('empty')
  else if (row.detached)
    states.push('detached')
  else if (row.upstreamGone || !row.upstream)
    states.push('no-upstream')
  for (const key of ['staged', 'unstaged', 'untracked', 'ahead', 'behind', 'stashes'] as const) {
    if ((row[key] ?? 0) > 0)
      states.push(key)
  }
  return states.length ? states : ['clean']
}

function projectRow(row: Row, root: string): Row & { host?: string, states: string[], state: LocalState & { failed: boolean } } {
  const { path, branch, upstream, details, staged, unstaged, untracked, stashes, ahead, behind, detached, hasHead, upstreamGone } = row
  const parts = relative(root, path).split(sep)
  const host = parts.length > 1 && parts[0]?.includes('.') && !parts[0].startsWith('.') ? parts[0].toLowerCase() : undefined
  return {
    path,
    host,
    branch,
    upstream,
    details,
    states: repositoryStates(row),
    state: { staged, unstaged, untracked, stashes, ahead, behind, detached, hasHead, upstreamGone, failed: Boolean(row.error) },
  }
}

/** Optional terminal entry point, separate from application startup. Never replace an existing launcher. */
export async function installWorkstationLauncher(directory: string, home = homedir()): Promise<void> {
  if (!readBundledWorkstation(directory))
    throw new Error('Workstation is unavailable')
  const source = join(directory, 'dist/cli.js')
  await access(source, constants.X_OK)
  const bin = join(home, '.local/bin')
  await mkdir(bin, { recursive: true })
  const target = join(bin, 'workstation')
  try {
    await symlink(source, target)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await realpath(target).catch(() => '') !== await realpath(source))
      throw new Error('Could not install Workstation. Existing files were preserved.')
  }
}

/** Start the signed app's Workstation only for an explicit request. Never install a global executable. */
export function workstationProjects(directory: string): (root: string, pull: boolean) => Promise<Report> {
  return async (root: string, pull: boolean): Promise<Report> => {
    if (!readBundledWorkstation(directory))
      throw new Error('The bundled Workstation engine is unavailable')
    const args = [join(directory, 'dist/cli.js'), 'projects', pull ? 'pull' : 'status', '--root', root, '--json', '--all']
    if (pull)
      args.push('--max-depth', '1', '--yes')
    // Discovery must not refresh the index or start a repository's filesystem monitor.
    const env = {
      ...process.env,
      NODE_OPTIONS: undefined,
      NODE_PATH: undefined,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: 'false',
    }
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      cwd: root,
      shell: false,
      env,
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
    }).catch((error: { code?: number, stdout?: string }) => {
      // Workstation returns 1 with a valid partial status report if one repository failed.
      if (!pull && error.code === 1 && error.stdout)
        return { stdout: error.stdout }
      throw new Error('Workstation failed or timed out. Check Git and rescan before retrying.')
    })
    const report = JSON.parse(stdout) as Report
    if (report.error || report.root !== root || !Array.isArray(report.repositories) || (pull && report.dryRun !== false))
      throw new Error('Unexpected Workstation report')
    return report
  }
}

/** Native-only repository inspection and confirmed, single-project fast-forward updates. */
export class WorkstationProjects {
  busy = false

  constructor(private readonly lookup: Lookup, private readonly run: ReturnType<typeof workstationProjects>, private readonly install?: () => Promise<void>, private readonly catalog?: () => Promise<readonly { path: string }[]>) {}

  async execute(input: Record<string, unknown>): Promise<{ repositories: ReturnType<typeof projectRow>[] } | { status: string }> {
    if (this.busy)
      throw new Error('Workstation is busy')
    this.busy = true
    try {
      if (this.catalog && (input.action === 'cleanup-preview' || input.action === 'cleanup-trash')) {
        const cleanup = await repositoryCleanup(input, this.catalog)
        return { status: cleanup.moved ? 'trashed' : 'preview', ...cleanup }
      }
      if (input.action === 'install' && input.confirmed === true && this.install) {
        await this.install()
        return { status: 'installed' }
      }
      if (input.action === 'scan' && typeof input.root === 'string' && isAbsolute(input.root)) {
        const root = await realpath(input.root)
        const report = await this.run(root, false)
        return { repositories: report.repositories.map(row => projectRow(row, root)) }
      }
      const { projectId, path, branch, upstream } = input
      if (input.action !== 'pull' || input.confirmed !== true || typeof projectId !== 'string' || typeof path !== 'string'
        || typeof branch !== 'string' || !branch || typeof upstream !== 'string' || !upstream) {
        throw new Error('Review and confirm a single repository first')
      }
      const check = async (): Promise<void> => {
        const project = await this.lookup(projectId)
        if (project.trust !== 'trusted' || project.path !== path || await realpath(path) !== path)
          throw new Error('A matching trusted project is required')
        await stat(join(path, '.git'))
      }
      await check()
      const { repositories } = await this.run(path, false)
      const row = repositories[0]
      if (repositories.length !== 1 || row?.path !== path || row.branch !== branch || row.upstream !== upstream)
        throw new Error('Repository changed. Scan again before pulling.')
      if (input.behindOnly === true && repositoryStates(row).join() !== 'behind')
        return { status: 'skipped' }
      await check()
      const result = await this.run(path, true)
      const pulled = result.repositories[0]
      if (result.repositories.length !== 1 || pulled?.path !== path || !pulled.status || !['updated', 'unchanged', 'skipped'].includes(pulled.status))
        throw new Error('Could not verify the pull. Rescan the repository.')
      return { status: pulled.status }
    }
    finally {
      this.busy = false
    }
  }

  async handle(request: IncomingMessage, response: ServerResponse, guard: SidecarSessionGuard): Promise<boolean> {
    if (request.url !== '/api/native-host/repositories')
      return false
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'no-store')
    if (!request.headers.authorization || !guard.authorize(request)) {
      response.writeHead(403).end()
      return true
    }
    try {
      if (request.method !== 'POST' || request.headers['content-type']?.split(';')[0] !== 'application/json')
        throw new Error('Expected JSON POST')
      response.end(JSON.stringify(await this.execute(await inputBody(request))))
    }
    catch (error) {
      response.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : 'Workstation failed' }))
    }
    return true
  }
}
