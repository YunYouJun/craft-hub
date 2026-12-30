import type { HostEnvironment } from './host-environment'
import type { ClassifiedWorkbenchDomain, WorkbenchDomainsConfig } from './personal-workbench'
import type { ProjectRecord } from './types'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, posix, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { assertCommandWorkingDirectory } from './path-security'
import { normalizeDomainPath, resolvePathDomain, resolveProjectDomain } from './personal-workbench'
import { workItemSourceKey, workItemSourceRefSchema } from './work-items'

const execute = promisify(execFile)
const cliTimeoutMs = 4_000
const maxReceipts = 100
const codexWindowMs = 72 * 60 * 60 * 1000
const maxCodexRollouts = 25
const maxAntigravityConversations = 20

/** Supported local ADE / harness progress sources. */
export const agentHarnessIdSchema = z.enum(['paseo', 'orca', 'codex', 'antigravity'])

/** Known local desktop applications that Craft Hub can launch safely without a shell. */
export const agentLaunchTargetSchema = z.enum([
  'paseo',
  'orca',
  'codex',
  'antigravity',
  'cursor',
  'vscode',
  'ghostty',
  'raycast',
  't3code',
])

/** Normalized lifecycle state shared across Paseo, Orca, Codex, and Antigravity sessions. */
export const agentProgressStateSchema = z.enum(['running', 'waiting', 'idle', 'completed', 'error', 'closed'])

/** Optional reference linking a handoff or live session back to its originating work item. */
export const handoffWorkItemRefSchema = z.object({
  title: z.string().trim().min(1).max(300),
  url: z.string().trim().url().max(2048).refine((value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password
    }
    catch {
      return false
    }
  }, 'Work item URL must use HTTPS without credentials').optional(),
  sourceKey: z.string().trim().min(1).max(2048).optional(),
  integrationId: z.string().trim().min(1).max(128).optional(),
  viewId: z.string().trim().min(1).max(128).optional(),
}).strict()

const classifiedDomainSchema = z.enum(['work', 'personal', 'unclassified'])

/** Availability and session summary for one ADE / harness adapter. */
export const agentHarnessStatusSchema = z.object({
  id: agentHarnessIdSchema,
  name: z.string().min(1).max(64),
  state: z.enum(['available', 'offline', 'missing', 'error']),
  installed: z.boolean(),
  reachable: z.boolean(),
  canLaunchApp: z.boolean(),
  sessionCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  reason: z.string().max(500).optional(),
}).strict()

/** Normalized read-only projection of one local agent session. */
export const agentProgressSessionSchema = z.object({
  harness: agentHarnessIdSchema,
  id: z.string().min(1).max(256),
  title: z.string().min(1).max(300),
  state: agentProgressStateSchema,
  provider: z.string().min(1).max(200).optional(),
  cwd: z.string().max(4096).optional(),
  branch: z.string().max(256).optional(),
  workspaceId: z.string().max(256).optional(),
  projectId: z.string().max(256).optional(),
  projectName: z.string().max(256).optional(),
  domain: classifiedDomainSchema,
  updatedAt: z.string().max(64).optional(),
  canOpenSession: z.boolean(),
  workItem: handoffWorkItemRefSchema.optional(),
}).strict()

/** Persisted handoff record linking a Craft Hub dispatch or app launch to a project and optional session. */
export const handoffReceiptSchema = z.object({
  id: z.string().min(1).max(128),
  target: agentLaunchTargetSchema,
  mode: z.enum(['dispatch', 'open']),
  projectId: z.string().min(1).max(256).optional(),
  projectName: z.string().min(1).max(256).optional(),
  cwd: z.string().max(4096).optional(),
  domain: classifiedDomainSchema,
  sessionId: z.string().min(1).max(256).optional(),
  workspaceId: z.string().min(1).max(256).optional(),
  branchName: z.string().min(1).max(256).optional(),
  profileName: z.string().min(1).max(200).optional(),
  contextTransferred: z.boolean(),
  createdAt: z.string().min(1).max(64),
  workItem: handoffWorkItemRefSchema.optional(),
}).strict()

const safeSessionIdSchema = z.string().trim().min(1).max(128).regex(
  /^[A-Z0-9][\w.-]{0,127}$/i,
  'Invalid session identifier',
)

const sessionTarget = z.object({ target: z.enum(['codex', 'paseo']), sessionId: safeSessionIdSchema }).strict()
const linkSchema = sessionTarget.extend({ workItem: handoffWorkItemRefSchema.extend({ sourceKey: z.string().min(1).max(2048) }) })
type SessionLink = z.infer<typeof linkSchema>

/** Explicitly link a discovered session or clear a task's local link. */
export const workSessionChangeSchema = z.object({
  sourceRef: workItemSourceRefSchema,
  title: z.string().trim().min(1).max(300),
  session: sessionTarget.nullable(),
}).strict()
export type WorkSessionChange = z.infer<typeof workSessionChangeSchema>

const extraAppSchema = z.enum(['cursor', 'vscode', 'ghostty', 'raycast'])

/** Combined snapshot of harness availability, live sessions, and recent handoff receipts. */
export const agentProgressSnapshotSchema = z.object({
  version: z.literal(1),
  checkedAt: z.string().min(1).max(64),
  harnesses: z.array(agentHarnessStatusSchema),
  installedExtraApps: z.array(extraAppSchema).optional(),
  sessions: z.array(agentProgressSessionSchema),
  links: z.array(linkSchema).optional(),
  receipts: z.array(handoffReceiptSchema),
}).strict()

/** Request to open a known local application, registered project, or specific session. */
export const agentProgressOpenRequestSchema = z.object({
  target: agentLaunchTargetSchema,
  sessionId: safeSessionIdSchema.optional(),
  projectId: z.string().trim().min(1).max(256).optional(),
}).strict()

/** Outcome of opening a local application, registered project, or session. */
export const agentProgressOpenResultSchema = z.object({
  ok: z.literal(true),
  target: agentLaunchTargetSchema,
  mode: z.enum(['session', 'project', 'application']),
  sessionId: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(256).optional(),
}).strict()

/** Validated input for recording a handoff receipt in the OS data directory. */
export const recordHandoffReceiptRequestSchema = z.object({
  target: agentLaunchTargetSchema,
  mode: z.enum(['dispatch', 'open']).default('dispatch'),
  projectId: z.string().trim().min(1).max(256).optional(),
  projectName: z.string().trim().min(1).max(256).optional(),
  cwd: z.string().trim().max(4096).optional(),
  sessionId: z.string().trim().min(1).max(256).optional(),
  workspaceId: z.string().trim().min(1).max(256).optional(),
  branchName: z.string().trim().min(1).max(256).optional(),
  profileName: z.string().trim().min(1).max(200).optional(),
  contextTransferred: z.boolean().default(false),
  workItem: handoffWorkItemRefSchema.optional(),
}).strict()

export type AgentHarnessId = z.infer<typeof agentHarnessIdSchema>
export type AgentLaunchTarget = z.infer<typeof agentLaunchTargetSchema>
export type AgentProgressState = z.infer<typeof agentProgressStateSchema>
export type HandoffWorkItemRef = z.infer<typeof handoffWorkItemRefSchema>
export type AgentHarnessStatus = z.infer<typeof agentHarnessStatusSchema>
export type AgentProgressSession = z.infer<typeof agentProgressSessionSchema>
export type HandoffReceipt = z.infer<typeof handoffReceiptSchema>
export type AgentProgressSnapshot = z.infer<typeof agentProgressSnapshotSchema>
export type AgentProgressOpenRequest = z.infer<typeof agentProgressOpenRequestSchema>
export type AgentProgressOpenResult = z.infer<typeof agentProgressOpenResultSchema>
export type RecordHandoffReceiptRequest = z.infer<typeof recordHandoffReceiptRequestSchema>

/** Structured error raised when an agent progress launch or write fails validation. */
export class AgentProgressError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 502,
    readonly code?: string,
  ) {
    super(message)
  }
}

export type ExecCommandFn = (command: string, args: string[], options?: { timeoutMs?: number }) => Promise<{ stdout: string, stderr: string }>

export interface AgentProgressFileHandle {
  stat: () => Promise<{ size: number }>
  read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>
  close: () => Promise<void>
}

export interface AgentProgressOptions {
  dataDir: string
  getProjects: () => Promise<ProjectRecord[]>
  getProject: (id: string) => Promise<ProjectRecord>
  getWorkDomains: () => Promise<WorkbenchDomainsConfig | undefined>
  hostEnvironment: () => HostEnvironment
  platform?: NodeJS.Platform
  homeDir?: string
  codexHome?: string
  execCommand?: ExecCommandFn
  exists?: (path: string) => boolean
  readDir?: (path: string) => Promise<Array<{ name: string, isDirectory: () => boolean, isFile: () => boolean }>>
  stat?: (path: string) => Promise<{ mtimeMs: number }>
  readFile?: (path: string) => Promise<string>
  openFile?: (path: string) => Promise<AgentProgressFileHandle>
  now?: () => number
}

const macAppNames: Readonly<Record<AgentLaunchTarget, string>> = Object.freeze({
  paseo: 'Paseo',
  orca: 'Orca',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  vscode: 'Visual Studio Code',
  ghostty: 'Ghostty',
  raycast: 'Raycast',
  t3code: 'T3 Code',
})

const stateRank: Readonly<Record<AgentProgressState, number>> = Object.freeze({
  running: 0,
  waiting: 1,
  error: 2,
  idle: 3,
  completed: 4,
  closed: 5,
})

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const antigravityRowPattern = /^([0-9a-f-]{36})\s+[\d.]+\s+[KMG]?B\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s+(\S.*)$/i

const defaultExecCommand: ExecCommandFn = async (command, args, options) => {
  const result = await execute(command, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: options?.timeoutMs ?? cliTimeoutMs,
    shell: false,
  })
  return { stdout: result.stdout, stderr: result.stderr }
}

const receiptsFileSchema = z.object({
  version: z.literal(1),
  links: z.array(linkSchema).optional(),
  receipts: z.array(handoffReceiptSchema).max(maxReceipts),
}).strict()

function receiptLink(receipt: HandoffReceipt): SessionLink | undefined {
  if (receipt.mode !== 'dispatch')
    return
  return linkSchema.safeParse({ target: receipt.target, sessionId: receipt.sessionId, workItem: receipt.workItem }).data
}

function replaceLink(links: SessionLink[], link: SessionLink): SessionLink[] {
  return [link, ...links.filter(previous => previous.workItem.sourceKey !== link.workItem.sourceKey
    && (previous.target !== link.target || previous.sessionId !== link.sessionId))]
}

function optionalString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : undefined
}

function isMissingBinary(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT')
}

function mapPaseoState(rawStatus: unknown, waitingOn: unknown): AgentProgressState {
  if (typeof waitingOn === 'number' && waitingOn > 0)
    return 'waiting'
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : ''
  if (status === 'running' || status === 'working' || status === 'busy')
    return 'running'
  if (status === 'waiting' || status === 'blocked')
    return 'waiting'
  if (status === 'error' || status === 'failed')
    return 'error'
  if (status === 'closed' || status === 'archived')
    return 'closed'
  if (status === 'completed' || status === 'done')
    return 'completed'
  return 'idle'
}

function mapOrcaState(rawState: unknown): AgentProgressState {
  const state = typeof rawState === 'string' ? rawState.trim().toLowerCase() : ''
  if (state === 'working' || state === 'running')
    return 'running'
  if (state === 'blocked' || state === 'waiting')
    return 'waiting'
  if (state === 'done' || state === 'completed')
    return 'completed'
  if (state === 'error' || state === 'failed')
    return 'error'
  return 'idle'
}

function mapAntigravityState(rawState: unknown): AgentProgressState {
  const state = typeof rawState === 'string' ? rawState.trim().toLowerCase() : ''
  if (state === 'running' || state === 'active' || state === 'working')
    return 'running'
  if (state === 'waiting' || state === 'blocked')
    return 'waiting'
  if (state === 'error' || state === 'failed')
    return 'error'
  if (state === 'closed')
    return 'closed'
  return 'idle'
}

function parseLocalTimestamp(value: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match)
    return undefined
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]))
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function extractOrcaAgents(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw))
    return raw.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
  if (!raw || typeof raw !== 'object')
    return []
  const record = raw as Record<string, unknown>
  if (Array.isArray(record.agents))
    return record.agents.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
  if (Array.isArray(record.result))
    return record.result.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
  if (record.result && typeof record.result === 'object') {
    const nested = record.result as Record<string, unknown>
    if (Array.isArray(nested.agents))
      return nested.agents.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
  }
  return []
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await file.sync()
    }
    finally {
      await file.close()
    }
    await chmod(temporary, 0o600)
    await rename(temporary, path)
  }
  finally {
    await rm(temporary, { force: true })
  }
}

function summarizeHarness(
  id: AgentHarnessId,
  name: string,
  state: AgentHarnessStatus['state'],
  installed: boolean,
  reachable: boolean,
  canLaunchApp: boolean,
  sessions: AgentProgressSession[],
  reason?: string,
): AgentHarnessStatus {
  return {
    id,
    name,
    state,
    installed,
    reachable,
    canLaunchApp,
    sessionCount: sessions.length,
    runningCount: sessions.filter(session => session.state === 'running').length,
    waitingCount: sessions.filter(session => session.state === 'waiting').length,
    ...(reason ? { reason: reason.slice(0, 500) } : {}),
  }
}

/**
 * Resolve the local Paseo CLI executable path, checking `PASEO_CLI_PATH` and the macOS app bundle.
 */
export function resolvePaseoBinary(
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string {
  if (process.env.PASEO_CLI_PATH)
    return process.env.PASEO_CLI_PATH
  if (platform === 'darwin') {
    const bundled = '/Applications/Paseo.app/Contents/Resources/bin/paseo'
    if (exists(bundled))
      return bundled
  }
  return platform === 'win32' ? 'paseo.cmd' : 'paseo'
}

/**
 * Read-only local ADE / harness progress aggregator with persisted handoff receipts
 * and validated shell-free app/session launchers.
 */
export class AgentProgressService {
  private readonly platform: NodeJS.Platform
  private readonly homeDir: string
  private readonly codexHome: string
  private readonly receiptsPath: string
  private readonly execCommand: ExecCommandFn
  private readonly exists: (path: string) => boolean
  private readonly readDir: NonNullable<AgentProgressOptions['readDir']>
  private readonly stat: NonNullable<AgentProgressOptions['stat']>
  private readonly readFile: NonNullable<AgentProgressOptions['readFile']>
  private readonly openFile: NonNullable<AgentProgressOptions['openFile']>
  private readonly now: () => number
  private writeTail: Promise<void> = Promise.resolve()

  constructor(private readonly options: AgentProgressOptions) {
    this.platform = options.platform ?? process.platform
    this.homeDir = options.homeDir ?? homedir()
    this.codexHome = options.codexHome ?? process.env.CODEX_HOME ?? join(this.homeDir, '.codex')
    this.receiptsPath = join(resolve(options.dataDir), 'handoff-receipts.json')
    this.execCommand = options.execCommand ?? defaultExecCommand
    this.exists = options.exists ?? existsSync
    this.readDir = options.readDir ?? (path => readdir(path, { withFileTypes: true }))
    this.stat = options.stat ?? (path => stat(path))
    this.readFile = options.readFile ?? (path => readFile(path, 'utf8'))
    this.openFile = options.openFile ?? (async (path) => {
      const handle = await open(path, 'r')
      return {
        stat: () => handle.stat(),
        read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
        close: () => handle.close(),
      }
    })
    this.now = options.now ?? Date.now
  }

  private resolveOrcaBinary(): string {
    if (process.env.ORCA_CLI_PATH)
      return process.env.ORCA_CLI_PATH
    if (this.platform === 'darwin') {
      const bundled = '/Applications/Orca.app/Contents/Resources/bin/orca'
      if (this.exists(bundled))
        return bundled
    }
    return this.platform === 'win32' ? 'orca.cmd' : 'orca'
  }

  private resolveAntigravityBinary(): string {
    if (process.env.AGY_CLI_PATH)
      return process.env.AGY_CLI_PATH
    const localBin = join(this.homeDir, '.local', 'bin', 'agy')
    if (this.exists(localBin))
      return localBin
    return this.platform === 'win32' ? 'agy.exe' : 'agy'
  }

  private resolveCodexBinary(): string {
    if (process.env.CODEX_CLI_PATH)
      return process.env.CODEX_CLI_PATH
    if (this.platform === 'darwin') {
      for (const candidate of ['/Applications/Codex.app/Contents/Resources/codex', '/Applications/ChatGPT.app/Contents/Resources/codex']) {
        if (this.exists(candidate))
          return candidate
      }
    }
    return this.platform === 'win32' ? 'codex.exe' : 'codex'
  }

  private isAppInstalled(target: AgentLaunchTarget): boolean {
    if (this.platform !== 'darwin')
      return false
    const bundle = `${macAppNames[target]}.app`
    return ['/Applications', posix.join(this.homeDir, 'Applications')].some(directory =>
      this.exists(posix.join(directory, bundle))
      || (target === 'codex' && this.exists(posix.join(directory, 'ChatGPT.app/Contents/Frameworks/Codex Framework.framework'))),
    )
  }

  /** Collect read-only progress across Paseo, Orca, Codex, and Antigravity alongside recent receipts. */
  async snapshot(): Promise<AgentProgressSnapshot> {
    const checkedAt = new Date(this.now()).toISOString()
    if (this.options.hostEnvironment().kind !== 'local') {
      const unavailable: AgentHarnessStatus[] = (['paseo', 'orca', 'codex', 'antigravity'] as const).map(id => summarizeHarness(
        id,
        macAppNames[id],
        'offline',
        false,
        false,
        false,
        [],
        'Local host is required to inspect agent progress.',
      ))
      return { version: 1, checkedAt, harnesses: unavailable, sessions: [], receipts: [] }
    }

    const [projects, workDomains, { receipts, links }] = await Promise.all([
      this.options.getProjects().catch(() => []),
      this.options.getWorkDomains().catch(() => undefined),
      this.readHistory(),
    ])

    const [paseo, orca, codex, antigravity] = await Promise.allSettled([
      this.collectPaseo(projects, workDomains),
      this.collectOrca(projects, workDomains),
      this.collectCodex(projects, workDomains),
      this.collectAntigravity(projects, workDomains),
    ])

    const entries: Array<{ id: AgentHarnessId, name: string, result: PromiseSettledResult<{ status: AgentHarnessStatus, sessions: AgentProgressSession[] }> }> = [
      { id: 'paseo', name: 'Paseo', result: paseo },
      { id: 'orca', name: 'Orca', result: orca },
      { id: 'codex', name: 'Codex', result: codex },
      { id: 'antigravity', name: 'Antigravity', result: antigravity },
    ]

    const harnesses: AgentHarnessStatus[] = []
    const sessions: AgentProgressSession[] = []
    for (const entry of entries) {
      if (entry.result.status === 'fulfilled') {
        harnesses.push(entry.result.value.status)
        sessions.push(...entry.result.value.sessions)
      }
      else {
        const installed = this.isAppInstalled(entry.id)
        harnesses.push(summarizeHarness(
          entry.id,
          entry.name,
          'error',
          installed,
          false,
          installed && this.platform === 'darwin',
          [],
          entry.result.reason instanceof Error ? entry.result.reason.message : 'Unable to inspect harness.',
        ))
      }
    }

    // A project, directory or branch may host several unrelated conversations.
    for (const session of sessions) {
      const match = links.find(link => link.target === session.harness && link.sessionId === session.id)
      if (match)
        session.workItem = match.workItem
    }

    sessions.sort((left, right) => {
      const rankDelta = stateRank[left.state] - stateRank[right.state]
      if (rankDelta !== 0)
        return rankDelta
      return (right.updatedAt ?? '').localeCompare(left.updatedAt ?? '')
    })

    const installedExtraApps = extraAppSchema.options.filter(id => this.isAppInstalled(id))
    return agentProgressSnapshotSchema.parse({ version: 1, checkedAt, harnesses, installedExtraApps, sessions, receipts, links })
  }

  /** Record a dispatch or launch receipt in the local OS data directory without storing prompts. */
  async recordReceipt(input: RecordHandoffReceiptRequest): Promise<HandoffReceipt> {
    const request = recordHandoffReceiptRequestSchema.parse(input)
    const [projects, workDomains] = await Promise.all([
      this.options.getProjects().catch(() => []),
      this.options.getWorkDomains().catch(() => undefined),
    ])
    const project = request.projectId ? projects.find(candidate => candidate.id === request.projectId) : undefined
    const cwd = request.cwd ?? project?.path
    let domain: ClassifiedWorkbenchDomain = 'unclassified'
    if (project)
      domain = resolveProjectDomain(project, workDomains, this.homeDir)
    else if (cwd)
      domain = resolvePathDomain(cwd, projects, workDomains, this.homeDir).domain

    const receipt = handoffReceiptSchema.parse({
      id: randomUUID(),
      target: request.target,
      mode: request.mode,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.projectName ?? project?.name ? { projectName: request.projectName ?? project?.name } : {}),
      ...(cwd ? { cwd } : {}),
      domain,
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      ...(request.branchName ? { branchName: request.branchName } : {}),
      ...(request.profileName ? { profileName: request.profileName } : {}),
      contextTransferred: request.contextTransferred,
      createdAt: new Date(this.now()).toISOString(),
      ...(request.workItem ? { workItem: request.workItem } : {}),
    })

    await this.enqueueWrite(async () => {
      const { receipts: existing, links } = await this.readHistory()
      const link = receiptLink(receipt)
      const next = [receipt, ...existing.filter(item => item.id !== receipt.id)].slice(0, maxReceipts)
      await writeJsonAtomic(this.receiptsPath, { version: 1, receipts: next, links: link ? replaceLink(links, link) : links })
    })
    return receipt
  }

  /** Safely open a known local application, registered project, or specific session with `shell: false`. */
  async open(input: AgentProgressOpenRequest): Promise<AgentProgressOpenResult> {
    if (this.options.hostEnvironment().kind !== 'local')
      throw new AgentProgressError('Launching local applications requires a local host.', 403, 'LOCAL_DIRECTORY_UNAVAILABLE')
    const request = agentProgressOpenRequestSchema.parse(input)

    let project: ProjectRecord | undefined
    if (request.projectId) {
      try {
        project = await this.options.getProject(request.projectId)
      }
      catch {
        throw new AgentProgressError('Selected project was not found.', 404, 'PROJECT_NOT_FOUND')
      }
      if (!project)
        throw new AgentProgressError('Selected project was not found.', 404, 'PROJECT_NOT_FOUND')
      await assertCommandWorkingDirectory(project.path, project.path)
    }

    try {
      if (request.target === 'paseo' && request.sessionId) {
        try {
          await this.execCommand(resolvePaseoBinary(this.platform, this.exists), ['agent', 'open', request.sessionId], { timeoutMs: 10_000 })
          return { ok: true, target: request.target, mode: 'session', sessionId: request.sessionId }
        }
        catch {
          if (this.platform === 'darwin') {
            await this.execCommand('/usr/bin/open', ['-a', macAppNames.paseo], { timeoutMs: 10_000 })
            return { ok: true, target: request.target, mode: 'application' }
          }
          throw new AgentProgressError('Could not open Paseo session.', 502, 'OPEN_FAILED')
        }
      }

      if (request.target === 'codex' && request.sessionId) {
        if (this.platform === 'darwin' && uuidPattern.test(request.sessionId)) {
          try {
            await this.execCommand('/usr/bin/open', ['--', `codex://threads/${request.sessionId}`], { timeoutMs: 10_000 })
            return { ok: true, target: request.target, mode: 'session', sessionId: request.sessionId }
          }
          catch {
            try {
              await this.execCommand('/usr/bin/open', ['-b', 'com.openai.codex'], { timeoutMs: 10_000 })
            }
            catch {
              await this.execCommand('/usr/bin/open', ['-a', macAppNames.codex], { timeoutMs: 10_000 })
            }
            return { ok: true, target: request.target, mode: 'application' }
          }
        }
      }

      if (project) {
        if (request.target === 'codex') {
          await this.execCommand(this.resolveCodexBinary(), ['app', project.path], { timeoutMs: 10_000 })
          return { ok: true, target: request.target, mode: 'project', projectId: project.id }
        }
        if (this.platform === 'darwin' && ['cursor', 'vscode', 'ghostty'].includes(request.target)) {
          await this.execCommand('/usr/bin/open', ['-a', macAppNames[request.target], '--', project.path], { timeoutMs: 10_000 })
          return { ok: true, target: request.target, mode: 'project', projectId: project.id }
        }
      }

      if (this.platform !== 'darwin')
        throw new AgentProgressError(`Launching ${macAppNames[request.target]} is currently supported on macOS only.`, 400, 'UNSUPPORTED_PLATFORM')

      if (request.target === 'codex') {
        try {
          await this.execCommand('/usr/bin/open', ['-b', 'com.openai.codex'], { timeoutMs: 10_000 })
        }
        catch {
          await this.execCommand('/usr/bin/open', ['-a', macAppNames.codex], { timeoutMs: 10_000 })
        }
      }
      else {
        await this.execCommand('/usr/bin/open', ['-a', macAppNames[request.target]], { timeoutMs: 10_000 })
      }
      return { ok: true, target: request.target, mode: 'application' }
    }
    catch (error) {
      if (error instanceof AgentProgressError)
        throw error
      throw new AgentProgressError(`Could not open ${macAppNames[request.target]}.`, 502, 'OPEN_FAILED')
    }
  }

  private async collectPaseo(projects: ProjectRecord[], workDomains?: WorkbenchDomainsConfig): Promise<{ status: AgentHarnessStatus, sessions: AgentProgressSession[] }> {
    const appInstalled = this.isAppInstalled('paseo')
    try {
      const { stdout } = await this.execCommand(resolvePaseoBinary(this.platform, this.exists), ['ls', '--global', '--json'], { timeoutMs: cliTimeoutMs })
      const raw = JSON.parse(stdout || '[]') as unknown
      const rows = Array.isArray(raw) ? raw : []
      const sessions: AgentProgressSession[] = []
      for (const entry of rows) {
        if (!entry || typeof entry !== 'object')
          continue
        const record = entry as Record<string, unknown>
        const id = optionalString(record.id, 256)
        if (!id)
          continue
        const rawCwd = optionalString(record.cwd, 4096)
        const cwd = rawCwd ? normalizeDomainPath(rawCwd, this.homeDir) : undefined
        const matched = resolvePathDomain(cwd, projects, workDomains, this.homeDir)
        const title = optionalString(record.name ?? record.title, 300) ?? id.slice(0, 8)
        const provider = optionalString(record.provider, 200)
        const branch = optionalString(record.branch ?? record.gitBranch, 256)
        const workspaceId = optionalString(record.workspaceId, 256)
        const updatedAt = optionalString(record.updatedAt ?? record.createdAt, 64)
        sessions.push({
          harness: 'paseo',
          id,
          title,
          state: mapPaseoState(record.status, record.waitingOn),
          ...(provider ? { provider } : {}),
          ...(cwd ? { cwd } : {}),
          ...(branch ? { branch } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(matched.project ? { projectId: matched.project.id, ...(matched.project.name ? { projectName: matched.project.name } : {}) } : {}),
          domain: matched.domain,
          ...(updatedAt ? { updatedAt } : {}),
          canOpenSession: true,
        })
      }
      return {
        status: summarizeHarness('paseo', 'Paseo', 'available', true, true, appInstalled, sessions),
        sessions,
      }
    }
    catch (error) {
      const missing = isMissingBinary(error) && !appInstalled
      return {
        status: summarizeHarness(
          'paseo',
          'Paseo',
          missing ? 'missing' : 'offline',
          !missing,
          false,
          appInstalled,
          [],
          missing ? 'Paseo CLI was not found.' : 'Paseo daemon is not reachable.',
        ),
        sessions: [],
      }
    }
  }

  private async collectOrca(projects: ProjectRecord[], workDomains?: WorkbenchDomainsConfig): Promise<{ status: AgentHarnessStatus, sessions: AgentProgressSession[] }> {
    const binary = this.resolveOrcaBinary()
    const appInstalled = this.isAppInstalled('orca')
    try {
      const statusResult = await this.execCommand(binary, ['status', '--json'], { timeoutMs: cliTimeoutMs })
      const parsed = JSON.parse(statusResult.stdout || '{}') as { result?: { app?: { running?: boolean }, runtime?: { reachable?: boolean } }, ok?: boolean }
      const reachable = parsed?.result?.runtime?.reachable === true
      if (!reachable) {
        return {
          status: summarizeHarness(
            'orca',
            'Orca',
            'offline',
            true,
            false,
            appInstalled,
            [],
            'Orca is installed but not running.',
          ),
          sessions: [],
        }
      }
      const listResult = await this.execCommand(binary, ['agent', 'list', '--json'], { timeoutMs: cliTimeoutMs })
      const agents = extractOrcaAgents(JSON.parse(listResult.stdout || '[]'))
      const sessions: AgentProgressSession[] = []
      for (const record of agents) {
        const id = optionalString(record.sessionId ?? record.id ?? record.orcaSessionId, 256)
        if (!id)
          continue
        const rawCwd = optionalString(record.cwd ?? record.worktreePath ?? record.path, 4096)
        const cwd = rawCwd ? normalizeDomainPath(rawCwd, this.homeDir) : undefined
        const matched = resolvePathDomain(cwd, projects, workDomains, this.homeDir)
        const title = optionalString(record.title ?? record.name, 300) ?? id.slice(0, 12)
        const provider = optionalString(record.provider ?? record.agent ?? record.model, 200)
        const branch = optionalString(record.branch, 256)
        const workspaceId = optionalString(record.worktreeId ?? record.workspaceId, 256)
        const updatedAt = optionalString(record.updatedAt ?? record.lastActivityAt, 64)
        sessions.push({
          harness: 'orca',
          id,
          title,
          state: mapOrcaState(record.state ?? record.status),
          ...(provider ? { provider } : {}),
          ...(cwd ? { cwd } : {}),
          ...(branch ? { branch } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(matched.project ? { projectId: matched.project.id, ...(matched.project.name ? { projectName: matched.project.name } : {}) } : {}),
          domain: matched.domain,
          ...(updatedAt ? { updatedAt } : {}),
          canOpenSession: false,
        })
      }
      return {
        status: summarizeHarness('orca', 'Orca', 'available', true, true, appInstalled, sessions),
        sessions,
      }
    }
    catch (error) {
      const missing = isMissingBinary(error) && !appInstalled
      return {
        status: summarizeHarness(
          'orca',
          'Orca',
          missing ? 'missing' : 'offline',
          !missing,
          false,
          appInstalled,
          [],
          missing ? 'Orca was not detected.' : 'Orca runtime is not reachable.',
        ),
        sessions: [],
      }
    }
  }

  private async collectCodex(projects: ProjectRecord[], workDomains?: WorkbenchDomainsConfig): Promise<{ status: AgentHarnessStatus, sessions: AgentProgressSession[] }> {
    const appInstalled = this.isAppInstalled('codex')
    const sessionsRoot = join(this.codexHome, 'sessions')
    const cutoff = this.now() - codexWindowMs
    const candidates: Array<{ path: string, mtimeMs: number }> = []

    const visit = async (directory: string): Promise<void> => {
      let entries
      try {
        entries = await this.readDir(directory)
      }
      catch {
        return
      }
      for (const entry of entries) {
        const child = join(directory, entry.name)
        if (entry.isDirectory()) {
          await visit(child)
        }
        else if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) {
          try {
            const info = await this.stat(child)
            if (info.mtimeMs >= cutoff)
              candidates.push({ path: child, mtimeMs: info.mtimeMs })
          }
          catch {}
        }
      }
    }

    await visit(sessionsRoot)
    const selected = candidates.sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, maxCodexRollouts)
    const sessions: AgentProgressSession[] = []
    for (const item of selected) {
      const parsed = await this.inspectCodexRollout(item.path, item.mtimeMs, appInstalled, projects, workDomains)
      if (parsed)
        sessions.push(parsed)
    }

    const installed = appInstalled || this.exists(this.codexHome)
    return {
      status: summarizeHarness(
        'codex',
        'Codex',
        installed ? 'available' : 'missing',
        installed,
        installed,
        appInstalled,
        sessions,
        installed ? undefined : 'Codex sessions directory was not found.',
      ),
      sessions,
    }
  }

  private readonly turnStates = new Map<string, { size: number, mtimeMs: number, state: AgentProgressState }>()

  // Long turns can contain megabytes of tool output after task_started. Read backwards
  // until a lifecycle event, retaining only the state and file metadata between polls.
  private async codexTurnState(file: AgentProgressFileHandle, id: string, size: number, mtimeMs: number): Promise<AgentProgressState> {
    const cached = this.turnStates.get(id)
    if (cached?.size === size && cached.mtimeMs === mtimeMs)
      return cached.state
    const block = Buffer.alloc(Math.min(size, 256 * 1024))
    let suffix = ''
    const remember = (state: AgentProgressState): AgentProgressState => {
      if (this.turnStates.size >= maxCodexRollouts * 2)
        this.turnStates.clear()
      this.turnStates.set(id, { size, mtimeMs, state })
      return state
    }
    const limit = Math.max(0, size - 8 * 1024 * 1024)
    for (let end = size; end > limit;) {
      const start = Math.max(limit, end - block.length)
      const { bytesRead } = await file.read(block, 0, end - start, start)
      if (bytesRead !== end - start)
        break
      const lines = (block.toString('utf8', 0, bytesRead) + suffix).split('\n')
      suffix = start ? lines.shift()!.slice(0, block.length) : ''
      end = start
      for (const line of lines.reverse()) {
        if (!line.includes('event_msg') || !/task_started|task_complete|turn_aborted|turn_failed/.test(line))
          continue
        try {
          const record = JSON.parse(line) as { type?: unknown, payload?: { type?: unknown } }
          if (record.type !== 'event_msg')
            continue
          switch (record.payload?.type) {
            case 'task_started': return remember('running')
            case 'task_complete': return remember('completed')
            case 'turn_aborted':
            case 'turn_failed': return remember('error')
          }
        }
        catch {}
      }
    }
    return remember('idle')
  }

  private async inspectCodexRollout(
    path: string,
    mtimeMs: number,
    appInstalled: boolean,
    projects: ProjectRecord[],
    workDomains?: WorkbenchDomainsConfig,
  ): Promise<AgentProgressSession | undefined> {
    let file: AgentProgressFileHandle | undefined
    try {
      file = await this.openFile(path)
      const info = await file.stat()
      if (info.size <= 0)
        return undefined
      const headSize = Math.min(info.size, 64 * 1024)
      const head = Buffer.alloc(headSize)
      await file.read(head, 0, headSize, 0)
      const metadataLine = head.toString('utf8').split('\n').find(line => line.trim())
      if (!metadataLine)
        return undefined
      const metadata = JSON.parse(metadataLine) as {
        payload?: {
          id?: unknown
          session_id?: unknown
          cwd?: unknown
          originator?: unknown
          git?: { branch?: unknown }
        }
      }
      const id = optionalString(metadata.payload?.id ?? metadata.payload?.session_id, 256)
      if (!id)
        return undefined
      const rawCwd = optionalString(metadata.payload?.cwd, 4096)
      const cwd = rawCwd ? normalizeDomainPath(rawCwd, this.homeDir) : undefined
      const matched = resolvePathDomain(cwd, projects, workDomains, this.homeDir)
      const branch = optionalString(metadata.payload?.git?.branch, 256)
      const originator = optionalString(metadata.payload?.originator, 120)

      const state = await this.codexTurnState(file, id, info.size, mtimeMs)
      const folderLabel = cwd ? basename(cwd) : undefined
      const title = folderLabel && branch
        ? `${folderLabel} (${branch})`
        : folderLabel ?? `Codex ${id.slice(0, 8)}`
      return {
        harness: 'codex',
        id,
        title,
        state,
        ...(originator ? { provider: originator } : {}),
        ...(cwd ? { cwd } : {}),
        ...(branch ? { branch } : {}),
        ...(matched.project ? { projectId: matched.project.id, ...(matched.project.name ? { projectName: matched.project.name } : {}) } : {}),
        domain: matched.domain,
        updatedAt: new Date(mtimeMs).toISOString(),
        canOpenSession: appInstalled && uuidPattern.test(id),
      }
    }
    catch {
      return undefined
    }
    finally {
      await file?.close().catch(() => {})
    }
  }

  private async collectAntigravity(projects: ProjectRecord[], workDomains?: WorkbenchDomainsConfig): Promise<{ status: AgentHarnessStatus, sessions: AgentProgressSession[] }> {
    const appInstalled = this.isAppInstalled('antigravity')
    try {
      const { stdout } = await this.execCommand(this.resolveAntigravityBinary(), ['conversations', 'list', '--sort', 'age', '--limit', '0'], { timeoutMs: cliTimeoutMs })
      const parsed: AgentProgressSession[] = []
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim()
        const match = antigravityRowPattern.exec(line)
        if (!match)
          continue
        const id = match[1]!
        const updatedAt = parseLocalTimestamp(match[2]!)
        const state = mapAntigravityState(match[3]!)
        const rawTitle = match[4]!.trim()
        const untitled = !rawTitle || rawTitle === '(untitled)'
        const matched = resolvePathDomain(undefined, projects, workDomains, this.homeDir)
        parsed.push({
          harness: 'antigravity',
          id,
          title: untitled ? `Antigravity ${id.slice(0, 8)}` : rawTitle.slice(0, 300),
          state,
          provider: 'antigravity',
          domain: matched.domain,
          ...(updatedAt ? { updatedAt } : {}),
          canOpenSession: false,
        })
      }
      // Prefer active or titled recent conversations over older untitled stubs.
      parsed.reverse()
      const prioritized = parsed.filter(item => item.state === 'running' || item.state === 'waiting' || !item.title.startsWith('Antigravity '))
      const sessions = (prioritized.length ? prioritized : parsed).slice(0, maxAntigravityConversations)
      return {
        status: summarizeHarness('antigravity', 'Antigravity', 'available', true, true, appInstalled, sessions),
        sessions,
      }
    }
    catch (error) {
      const missing = isMissingBinary(error) && !appInstalled
      return {
        status: summarizeHarness(
          'antigravity',
          'Antigravity',
          missing ? 'missing' : 'offline',
          !missing,
          false,
          appInstalled,
          [],
          missing ? 'Antigravity CLI (agy) was not found.' : 'Unable to read Antigravity conversations.',
        ),
        sessions: [],
      }
    }
  }

  /** Persist exact session links independently of the bounded list of recent launches. */
  async changeWorkSession(input: WorkSessionChange): Promise<void> {
    if (this.options.hostEnvironment().kind !== 'local')
      throw new AgentProgressError('Session links require a local host.', 403)
    const { sourceRef, title, session } = workSessionChangeSchema.parse(input)
    const sourceKey = workItemSourceKey(sourceRef)
    if (session) {
      const snapshot = await this.snapshot()
      if (!snapshot.sessions.some(entry => entry.canOpenSession && entry.harness === session.target && entry.id === session.sessionId))
        throw new AgentProgressError('Session unavailable. Refresh and try again.', 404)
    }
    await this.enqueueWrite(async () => {
      const { receipts, links } = await this.readHistory()
      if (session && links.some(link => link.target === session.target && link.sessionId === session.sessionId && link.workItem.sourceKey !== sourceKey))
        throw new AgentProgressError('Session already linked to another item.', 400)
      const next = session
        ? replaceLink(links, linkSchema.parse({ ...session, workItem: { sourceKey, title, integrationId: sourceRef.instanceId } }))
        : links.filter(link => link.workItem.sourceKey !== sourceKey)
      await writeJsonAtomic(this.receiptsPath, { version: 1, receipts, links: next })
    })
  }

  private async readHistory(): Promise<{ receipts: HandoffReceipt[], links: SessionLink[] }> {
    try {
      const content = await this.readFile(this.receiptsPath)
      const { receipts, links } = receiptsFileSchema.parse(JSON.parse(content))
      // Import exact dispatches once. An explicitly empty list must survive a restart.
      return { receipts, links: links ?? receipts.reduceRight<SessionLink[]>((all, receipt) => {
        const link = receiptLink(receipt)
        return link ? replaceLink(all, link) : all
      }, []) }
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { receipts: [], links: [] }
      throw new AgentProgressError('Unable to read local handoff history.', 502)
    }
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeTail.then(task)
    this.writeTail = next.then(() => {}, () => {})
    return next
  }
}
