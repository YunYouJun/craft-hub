import type { HandoffWorkItemRef } from './agent-progress'
import type { HostEnvironment } from './host-environment'
import type { ProjectRecord } from './types'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { handoffWorkItemRefSchema, resolvePaseoBinary } from './agent-progress'
import { assertCommandWorkingDirectory } from './path-security'

const execute = promisify(execFile)

/** Runner for invoking the local `paseo` CLI with `shell: false`. */
export type PaseoCommandRunner = (args: string[], options?: { timeoutMs?: number }) => Promise<{ stdout: string, stderr: string }>

/** Display-safe Paseo agent profile summary read from local `config.json`. */
export const paseoAgentProfileSummarySchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  provider: z.string().min(1).max(200),
  model: z.string().min(1).max(200).optional(),
  modeId: z.string().min(1).max(200).optional(),
  thinkingOptionId: z.string().min(1).max(200).optional(),
  notes: z.string().max(1000).optional(),
}).strict()

/** Availability and local agent profiles exposed by the Paseo CLI on this host. */
export const paseoStatusSchema = z.object({
  available: z.boolean(),
  version: z.string().min(1).max(120).optional(),
  profiles: z.array(paseoAgentProfileSummarySchema),
  reason: z.string().max(500).optional(),
}).strict()

const gitBranchRefSchema = z.string().trim().min(1).max(120).regex(/^[\w.-]+(?:\/[\w.-]+)*$/, 'Invalid git branch name').refine(
  value => !value.startsWith('-') && !value.includes('..'),
  'Invalid git branch name',
)

/** Explicitly confirmed request to launch a Paseo agent session for a trusted local project. */
export const paseoDispatchRequestSchema = z.object({
  projectId: z.string().min(1).max(256),
  confirmed: z.literal(true),
  prompt: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(200).optional(),
  profileId: z.string().trim().min(1).max(200).optional(),
  workspaceMode: z.enum(['worktree', 'local']).default('worktree'),
  branchName: gitBranchRefSchema.optional(),
  baseBranch: gitBranchRefSchema.optional(),
  openInDesktop: z.boolean().default(true),
  workItem: handoffWorkItemRefSchema.optional(),
}).strict()

/** Result returned after launching an agent session via the local Paseo CLI. */
export const paseoDispatchResultSchema = z.object({
  ok: z.literal(true),
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  workspaceMode: z.enum(['worktree', 'local']),
  branchName: z.string().min(1).optional(),
  profileId: z.string().min(1).optional(),
  profileName: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  workspaceId: z.string().min(1).optional(),
  openedInDesktop: z.boolean(),
}).strict()

/** Display-safe Paseo agent profile metadata. */
export type PaseoAgentProfileSummary = z.infer<typeof paseoAgentProfileSummarySchema>
/** Local Paseo availability and profile discovery result. */
export type PaseoStatus = z.infer<typeof paseoStatusSchema>
/** Confirmed dispatch request sent from the workbench handoff dialog. */
export type PaseoDispatchRequest = z.infer<typeof paseoDispatchRequestSchema>
/** Receipt returned after Paseo launches an agent session. */
export type PaseoDispatchResult = z.infer<typeof paseoDispatchResultSchema>

interface StoredPaseoProfile extends PaseoAgentProfileSummary {
  systemPrompt?: string
}

/** Structured error raised when a Paseo dispatch request is rejected or fails. */
export class PaseoDispatchError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 502,
    readonly code?: string,
  ) {
    super(message)
  }
}

export interface PaseoDispatchOptions {
  getProject: (id: string) => Promise<ProjectRecord>
  hostEnvironment: () => HostEnvironment
  paseoHome?: string
  runPaseo?: PaseoCommandRunner
  readConfigFile?: (path: string) => Promise<string>
  onDispatched?: (event: { project: ProjectRecord, result: PaseoDispatchResult, workItem?: HandoffWorkItemRef }) => Promise<void>
}

const defaultPaseoRunner: PaseoCommandRunner = async (args, options) => {
  const result = await execute(resolvePaseoBinary(), args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: options?.timeoutMs ?? 60_000,
    shell: false,
  })
  return { stdout: result.stdout, stderr: result.stderr }
}

function slugifyBranchSegment(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  return slug || 'task'
}

function parseOptionalString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : undefined
}

function parseProfilesFromConfig(raw: string): StoredPaseoProfile[] {
  const parsed = JSON.parse(raw) as { daemon?: { agentProfiles?: unknown } }
  const entries = parsed?.daemon?.agentProfiles
  if (!Array.isArray(entries))
    return []
  const profiles: StoredPaseoProfile[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object')
      continue
    const record = entry as Record<string, unknown>
    const id = parseOptionalString(record.id, 200)
    const name = parseOptionalString(record.name, 200)
    const provider = parseOptionalString(record.provider, 200)
    if (!id || !name || !provider)
      continue
    const model = parseOptionalString(record.model, 200)
    const modeId = parseOptionalString(record.modeId, 200)
    const thinkingOptionId = parseOptionalString(record.thinkingOptionId, 200)
    const notes = parseOptionalString(record.notes, 1000)
    const systemPrompt = parseOptionalString(record.systemPrompt, 8000)
    profiles.push({
      id,
      name,
      provider,
      ...(model ? { model } : {}),
      ...(modeId ? { modeId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
      ...(notes ? { notes } : {}),
      ...(systemPrompt ? { systemPrompt } : {}),
    })
  }
  return profiles
}

function toSummary(profile: StoredPaseoProfile): PaseoAgentProfileSummary {
  const { systemPrompt: _systemPrompt, ...summary } = profile
  return summary
}

function extractLaunchIds(stdout: string): { agentId?: string, workspaceId?: string } {
  const trimmed = stdout.trim()
  if (!trimmed)
    return {}
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const agentObj = parsed.agent && typeof parsed.agent === 'object' ? parsed.agent as Record<string, unknown> : undefined
    const workspaceObj = parsed.workspace && typeof parsed.workspace === 'object' ? parsed.workspace as Record<string, unknown> : undefined
    const agentId = parseOptionalString(parsed.agentId ?? parsed.id ?? agentObj?.id, 200)
    const workspaceId = parseOptionalString(parsed.workspaceId ?? workspaceObj?.id ?? agentObj?.workspaceId, 200)
    return { ...(agentId ? { agentId } : {}), ...(workspaceId ? { workspaceId } : {}) }
  }
  catch {
    return {}
  }
}

/**
 * Local Paseo CLI discovery and trusted-project dispatch service.
 * Never returns credentials from Paseo config and always executes with `shell: false`.
 */
export class PaseoDispatchService {
  private readonly paseoHome: string
  private readonly runPaseo: PaseoCommandRunner
  private readonly readConfigFile: (path: string) => Promise<string>

  constructor(private readonly options: PaseoDispatchOptions) {
    this.paseoHome = options.paseoHome ?? join(homedir(), '.paseo')
    this.runPaseo = options.runPaseo ?? defaultPaseoRunner
    this.readConfigFile = options.readConfigFile ?? (path => readFile(path, 'utf8'))
  }

  private async loadProfiles(): Promise<StoredPaseoProfile[]> {
    try {
      const content = await this.readConfigFile(join(this.paseoHome, 'config.json'))
      return parseProfilesFromConfig(content)
    }
    catch {
      return []
    }
  }

  /** Inspect whether the local `paseo` CLI is reachable and return display-safe agent profiles. */
  async status(): Promise<PaseoStatus> {
    if (this.options.hostEnvironment().kind !== 'local')
      return { available: false, profiles: [], reason: 'Paseo dispatch requires a local host.' }
    const profiles = (await this.loadProfiles()).map(toSummary)
    try {
      const result = await this.runPaseo(['--version'], { timeoutMs: 10_000 })
      const version = parseOptionalString(result.stdout || result.stderr, 120)
      return { available: true, ...(version ? { version } : {}), profiles }
    }
    catch (error) {
      const missing = Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT')
      return {
        available: false,
        profiles,
        reason: missing ? 'Paseo CLI (paseo) was not found in PATH.' : 'Paseo CLI is unavailable.',
      }
    }
  }

  /** Launch a new Paseo agent session inside an explicitly trusted local project directory. */
  async dispatch(input: PaseoDispatchRequest): Promise<PaseoDispatchResult> {
    if (this.options.hostEnvironment().kind !== 'local')
      throw new PaseoDispatchError('Paseo dispatch requires a connected local host.', 403, 'LOCAL_DIRECTORY_UNAVAILABLE')
    const request = paseoDispatchRequestSchema.parse(input)
    let project: ProjectRecord
    try {
      project = await this.options.getProject(request.projectId)
    }
    catch {
      throw new PaseoDispatchError('Selected project was not found.', 404, 'PROJECT_NOT_FOUND')
    }
    if (project.trust !== 'trusted')
      throw new PaseoDispatchError('Project must be trusted before dispatching to Paseo.', 403, 'PROJECT_UNTRUSTED')
    await assertCommandWorkingDirectory(project.path, project.path)

    const profiles = await this.loadProfiles()
    const profile = request.profileId ? profiles.find(candidate => candidate.id === request.profileId) : undefined
    if (request.profileId && !profile)
      throw new PaseoDispatchError(`Unknown Paseo profile: ${request.profileId}`, 400, 'PROFILE_NOT_FOUND')

    const args = ['run', '--no-wait', '--json', '--cwd', project.path]
    if (request.title)
      args.push('--title', request.title)
    if (profile) {
      args.push('--provider', profile.model ? `${profile.provider}/${profile.model}` : profile.provider)
      if (profile.modeId)
        args.push('--mode', profile.modeId)
      if (profile.thinkingOptionId)
        args.push('--thinking', profile.thinkingOptionId)
    }

    let branchName: string | undefined
    if (request.workspaceMode === 'worktree') {
      branchName = request.branchName ?? `craft-hub/${slugifyBranchSegment(request.title ?? project.name)}-${randomBytes(3).toString('hex')}`
      args.push('--new-workspace', 'worktree', '--worktree-mode', 'branch-off', '--new-branch', branchName)
      if (request.baseBranch)
        args.push('--base', request.baseBranch)
    }
    else {
      args.push('--new-workspace', 'local')
    }

    const prompt = profile?.systemPrompt
      ? `[Profile instructions]\n${profile.systemPrompt}\n\n${request.prompt}`
      : request.prompt
    args.push('--', prompt)

    let stdout = ''
    try {
      const result = await this.runPaseo(args, { timeoutMs: 60_000 })
      stdout = result.stdout
    }
    catch (error) {
      const detail = error && typeof error === 'object'
        ? [(error as { stderr?: string }).stderr, (error as { message?: string }).message].filter(Boolean).join(' ').trim()
        : String(error)
      throw new PaseoDispatchError(detail || 'Failed to launch agent in Paseo.', 502, 'PASEO_LAUNCH_FAILED')
    }

    const { agentId, workspaceId } = extractLaunchIds(stdout)
    let openedInDesktop = false
    if (request.openInDesktop && agentId) {
      try {
        await this.runPaseo(['agent', 'open', agentId], { timeoutMs: 10_000 })
        openedInDesktop = true
      }
      catch {
        openedInDesktop = false
      }
    }

    const receipt = paseoDispatchResultSchema.parse({
      ok: true,
      projectId: project.id,
      projectName: project.name,
      workspaceMode: request.workspaceMode,
      ...(branchName ? { branchName } : {}),
      ...(profile ? { profileId: profile.id, profileName: profile.name } : {}),
      ...(agentId ? { agentId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      openedInDesktop,
    })
    if (this.options.onDispatched) {
      await this.options.onDispatched({ project, result: receipt, ...(request.workItem ? { workItem: request.workItem } : {}) }).catch(() => {})
    }
    return receipt
  }
}
