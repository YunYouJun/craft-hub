import type { HostEnvironment } from '../src/host-environment'
import type { ProjectRecord } from '../src/types'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProgressError, AgentProgressService } from '../src/agent-progress'
import { CraftHubRuntime } from '../src/runtime'
import { startCraftHubServer } from '../src/server'

const localHost: HostEnvironment = {
  kind: 'local',
  capabilities: { localProjectDirectories: true, localGitSync: true },
}

const projects: ProjectRecord[] = [
  { id: 'personal-app', name: 'Personal App', path: '/Users/alice/repos/personal/app', trust: 'trusted', addedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'work-api', name: 'Work API', path: '/Users/alice/repos/work/api', trust: 'untrusted', addedAt: '2026-12-01T00:00:00.000Z' },
]

describe('agent progress service', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'craft-hub-agent-progress-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('aggregates Paseo, Orca (offline), Codex, and Antigravity sessions with project and domain mapping', async () => {
    const now = Date.parse('2026-12-21T04:00:00.000Z')
    const codexLine = JSON.stringify({
      type: 'session_meta',
      payload: {
        id: '123e4567-e89b-42d3-a456-426614174000',
        cwd: '/Users/alice/repos/work/api',
        originator: 'Codex Desktop',
        git: { branch: 'feat/auth' },
      },
    })
    const codexEvent = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } })
    const codexPayload = Buffer.from(`${codexLine}\n${JSON.stringify({ type: 'user_message', text: 'SECRET_PROMPT_DO_NOT_LEAK' })}\n${codexEvent}\n${'x'.repeat(310_000)}\n`, 'utf8')

    const execCommand = vi.fn(async (command: string, args: string[]) => {
      if (command.includes('paseo') && args[0] === 'ls') {
        return {
          stdout: JSON.stringify([
            {
              id: 'paseo-agent-1',
              name: 'Refactor board view',
              provider: 'codex/gpt-6',
              status: 'running',
              waitingOn: 1,
              cwd: '~/repos/personal/app',
              branch: 'issue-42',
              workspaceId: 'wks_1',
              updatedAt: '2026-12-21T03:55:00.000Z',
            },
          ]),
          stderr: '',
        }
      }
      if (command.includes('orca') && args[0] === 'status')
        return { stdout: JSON.stringify({ ok: true, result: { app: { running: false }, runtime: { reachable: false } } }), stderr: '' }
      if (command.includes('agy') && args[0] === 'conversations') {
        return {
          stdout: [
            'Saved conversations: 2 (total 1.0 MB)',
            '',
            'ID                                    SIZE    MODIFIED          STATUS   TITLE',
            '11111111-1111-4111-8111-111111111111  1.2 MB  2026-12-21 11:20  running  Plan domain views',
            '22222222-2222-4222-8222-222222222222  0.4 MB  2026-12-21 10:00  idle     (untitled)',
          ].join('\n'),
          stderr: '',
        }
      }
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`)
    })

    let desktopApps = true
    const service = new AgentProgressService({
      dataDir,
      getProjects: async () => projects,
      getProject: async (id) => {
        const found = projects.find(p => p.id === id)
        if (!found)
          throw new Error('Not found')
        return found
      },
      getWorkDomains: async () => ({
        activeView: 'all',
        projects: { 'personal-app': 'personal', 'work-api': 'work' },
      }),
      hostEnvironment: () => localHost,
      platform: 'darwin',
      homeDir: '/Users/alice',
      codexHome: '/Users/alice/.codex',
      exists: path => (desktopApps && path.endsWith('.app')) || path.endsWith('/bin/paseo') || path.endsWith('/bin/orca') || path.endsWith('/agy'),
      execCommand,
      readDir: async path => path === join('/Users/alice/.codex', 'sessions')
        ? [{ name: 'rollout-2026-12-21.jsonl', isDirectory: () => false, isFile: () => true }]
        : [],
      stat: async () => ({ mtimeMs: now - 60_000 }),
      openFile: async () => ({
        stat: async () => ({ size: codexPayload.byteLength }),
        read: async (target, offset, length, position) => {
          const bytesRead = codexPayload.copy(target, offset, position, position + length)
          return { bytesRead }
        },
        close: async () => {},
      }),
      now: () => now,
    })

    await service.recordReceipt({
      target: 'paseo',
      mode: 'dispatch',
      projectId: 'personal-app',
      sessionId: 'paseo-agent-1',
      branchName: 'issue-42',
      contextTransferred: true,
      workItem: {
        title: 'Issue 42',
        url: 'https://github.com/example/app/issues/42',
        sourceKey: '["github-projects","github-projects","alice","repo:example/app","issue","I_42"]',
        integrationId: 'github-projects',
        viewId: 'board',
      },
    })

    const snapshot = await service.snapshot()
    expect(snapshot.harnesses.find(h => h.id === 'paseo')).toMatchObject({ state: 'available', waitingCount: 1, sessionCount: 1 })
    expect(snapshot.harnesses.find(h => h.id === 'orca')).toMatchObject({ state: 'offline', installed: true, reachable: false, canLaunchApp: true })
    expect(snapshot.harnesses.find(h => h.id === 'codex')).toMatchObject({ state: 'available', runningCount: 1 })
    expect(snapshot.harnesses.find(h => h.id === 'antigravity')).toMatchObject({ state: 'available', runningCount: 1 })

    const paseoSession = snapshot.sessions.find(s => s.harness === 'paseo')!
    expect(paseoSession).toMatchObject({ state: 'waiting', projectId: 'personal-app', domain: 'personal', canOpenSession: true })
    expect(paseoSession.workItem?.title).toBe('Issue 42')

    const codexSession = snapshot.sessions.find(s => s.harness === 'codex')!
    expect(codexSession).toMatchObject({ title: 'api (feat/auth)', state: 'running', projectId: 'work-api', domain: 'work', canOpenSession: true })
    expect(JSON.stringify(snapshot)).not.toContain('SECRET_PROMPT_DO_NOT_LEAK')

    const agySessions = snapshot.sessions.filter(s => s.harness === 'antigravity')
    expect(agySessions).toHaveLength(1)
    expect(agySessions[0]).toMatchObject({ title: 'Plan domain views', state: 'running', canOpenSession: false })

    desktopApps = false
    const cliOnly = await service.snapshot()
    expect(cliOnly.installedExtraApps).toEqual([])
    expect(cliOnly.sessions.find(s => s.harness === 'paseo')?.canOpenSession).toBe(true)
    expect(cliOnly.sessions.find(s => s.harness === 'codex')?.canOpenSession).toBe(false)
  })

  it('retains explicit session links through restart and receipt eviction without guessing from a shared branch', async () => {
    const sourceRef = { providerId: 'tasks', instanceId: 'tasks', accountId: 'alice', containerId: 'shared:list', kind: 'task', itemId: '1' }
    const workItem = { title: 'Test', sourceKey: JSON.stringify(Object.values(sourceRef)) }
    const session = { target: 'paseo' as const, sessionId: 'first' }
    const rows = ['first', 'second'].map(id => ({ id, branch: 'main', cwd: '/project', status: 'running' }))
    const create = (local = true) => new AgentProgressService({
      dataDir,
      getProjects: async () => [],
      getProject: async () => projects[0]!,
      getWorkDomains: async () => undefined,
      hostEnvironment: () => local ? localHost : { ...localHost, kind: 'hosted' },
      platform: 'darwin',
      exists: () => false,
      readDir: async () => [],
      execCommand: async (_, args) => ({ stdout: args[0] === 'ls' ? JSON.stringify(rows) : '[]', stderr: '' }),
    })
    const service = create()
    const change = { sourceRef, title: 'Test', session }
    await expect(create(false).changeWorkSession(change)).rejects.toThrow()
    await expect(service.changeWorkSession({ ...change, session: { ...session, sessionId: 'missing' } })).rejects.toThrow()
    await service.recordReceipt({ target: 'paseo', mode: 'open', cwd: '/project', branchName: 'main', workItem, contextTransferred: false })
    expect((await service.snapshot()).sessions.every(entry => !entry.workItem)).toBe(true)
    await service.changeWorkSession(change)
    await expect(service.changeWorkSession({ ...change, sourceRef: { ...sourceRef, accountId: 'other' } })).rejects.toThrow()
    const restored = await create().snapshot()
    expect(restored.sessions.find(entry => entry.id === 'first')?.workItem).toMatchObject(workItem)
    expect(restored.sessions.find(entry => entry.id === 'second')?.workItem).toBeUndefined()
    await service.recordReceipt({ target: 'paseo', mode: 'dispatch', workItem, sessionId: 'second', contextTransferred: true })
    for (let i = 0; i < 100; i++)
      await service.recordReceipt({ target: 'codex', mode: 'open', contextTransferred: false })
    rows.length = 0
    expect((await create().snapshot()).links).toMatchObject([{ sessionId: 'second', workItem }])
    await service.changeWorkSession({ ...change, session: null })
    expect((await create().snapshot()).links).toEqual([])
  })

  it('parses reachable Orca agents and guards launch validation and non-local hosts', async () => {
    const execCommand = vi.fn(async (command: string, args: string[]) => {
      if (command.includes('orca') && args[0] === 'status')
        return { stdout: JSON.stringify({ ok: true, result: { runtime: { reachable: true } } }), stderr: '' }
      if (command.includes('orca') && args[0] === 'agent') {
        return {
          stdout: JSON.stringify({
            result: {
              agents: [{ id: 'orca_session_id:abc', title: 'Fix tests', state: 'blocked', cwd: '/Users/alice/repos/work/api' }],
            },
          }),
          stderr: '',
        }
      }
      return { stdout: '', stderr: '' }
    })

    const installed = new Set(['/Applications/Orca.app', '/Applications/ChatGPT.app', '/Applications/T3 Code.app', '/Applications/Visual Studio Code.app', '/Users/alice/Applications/Ghostty.app'])
    const local = new AgentProgressService({
      dataDir,
      getProjects: async () => projects,
      getProject: async (id) => {
        const found = projects.find(p => p.id === id)
        if (!found)
          throw new Error('Not found')
        return found
      },
      getWorkDomains: async () => undefined,
      hostEnvironment: () => localHost,
      platform: 'darwin',
      homeDir: '/Users/alice',
      exists: path => installed.has(path),
      execCommand,
      readDir: async () => [],
    })

    const snapshot = await local.snapshot()
    expect(snapshot.installedExtraApps).toEqual(['vscode', 'ghostty'])
    expect(snapshot.harnesses.find(h => h.id === 'codex')?.canLaunchApp).toBe(false)
    installed.add('/Users/alice/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework')
    expect((await local.snapshot()).harnesses.find(h => h.id === 'codex')?.canLaunchApp).toBe(true)
    expect(snapshot.harnesses.find(h => h.id === 'orca')).toMatchObject({ state: 'available', reachable: true, waitingCount: 1 })
    expect(snapshot.sessions.find(s => s.harness === 'orca')).toMatchObject({ state: 'waiting', title: 'Fix tests', projectId: 'work-api' })

    await expect(local.open({ target: 'paseo', sessionId: 'agent-123' })).resolves.toEqual({
      ok: true,
      target: 'paseo',
      mode: 'session',
      sessionId: 'agent-123',
    })
    expect(execCommand).toHaveBeenCalledWith(expect.stringContaining('paseo'), ['agent', 'open', 'agent-123'], { timeoutMs: 10_000 })

    await expect(local.open({ target: 'paseo', sessionId: '--danger' })).rejects.toThrow()
    await expect(local.open({ target: 'codex', projectId: 'missing' })).rejects.toThrow(AgentProgressError)

    const remote = new AgentProgressService({
      dataDir,
      getProjects: async () => [],
      getProject: async () => { throw new Error('missing') },
      getWorkDomains: async () => undefined,
      hostEnvironment: () => ({ kind: 'hosted', capabilities: { localProjectDirectories: false, localGitSync: false } }),
    })
    await expect(remote.open({ target: 'paseo' })).rejects.toMatchObject({ statusCode: 403 })
    expect((await remote.snapshot()).sessions).toEqual([])
  })

  it('enforces same-origin JSON checks on agent-progress HTTP endpoints', async () => {
    const runtime = new CraftHubRuntime({ dataDir, hostEnvironment: 'local' })
    const server = await startCraftHubServer({ host: '127.0.0.1', port: 0, runtime })
    try {
      const rejectedCrossSite = await fetch(`${server.url}/api/agent-progress`, {
        headers: { 'sec-fetch-site': 'cross-site' },
      })
      expect(rejectedCrossSite.status).toBe(403)

      const rejectedQuery = await fetch(`${server.url}/api/agent-progress?foo=bar`)
      expect(rejectedQuery.status).toBe(400)

      const okReceipt = await fetch(`${server.url}/api/agent-progress/receipts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          target: 'paseo',
          mode: 'open',
          contextTransferred: false,
          workItem: { title: 'Test item' },
        }),
      })
      expect(okReceipt.status).toBe(201)
      const receipt = await okReceipt.json() as { domain: string, contextTransferred: boolean }
      expect(receipt.domain).toBe('unclassified')
      expect(receipt.contextTransferred).toBe(false)
    }
    finally {
      await server.close()
    }
  })
})
