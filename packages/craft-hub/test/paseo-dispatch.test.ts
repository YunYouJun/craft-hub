import type { ProjectRecord } from '../src/types'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeHostEnvironment } from '../src/host-environment'
import { PaseoDispatchError, PaseoDispatchService } from '../src/paseo-dispatch'
import { CraftHubRuntime } from '../src/runtime'
import { startCraftHubServer } from '../src/server'

const sampleConfig = JSON.stringify({
  daemon: {
    auth: { password: 'super-secret-bcrypt-hash' },
    agentProfiles: [
      {
        id: 'codex-auto-worker',
        name: 'Autonomous Worker (Codex)',
        provider: 'codex',
        model: 'gpt-6.3-astra',
        modeId: 'auto-review',
        thinkingOptionId: 'high',
        systemPrompt: 'Work autonomously in this worktree.',
        notes: 'Use for isolated issue tasks.',
      },
    ],
  },
})

describe('paseo dispatch service', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  })

  async function project(trust: 'trusted' | 'untrusted'): Promise<ProjectRecord> {
    const dir = await mkdtemp(join(tmpdir(), 'craft-hub-paseo-proj-'))
    dirs.push(dir)
    return { id: 'proj-1', name: 'Demo', path: dir, trust, addedAt: '2026-12-20T00:00:00Z' }
  }

  it('discovers profiles without leaking daemon auth secrets and reports missing binary cleanly', async () => {
    const svc = new PaseoDispatchService({
      getProject: async () => project('trusted'),
      hostEnvironment: () => describeHostEnvironment('local'),
      readConfigFile: async () => sampleConfig,
      runPaseo: async () => ({ stdout: '0.22.1\n', stderr: '' }),
    })
    const status = await svc.status()
    expect(status).toEqual({
      available: true,
      version: '0.22.1',
      profiles: [{
        id: 'codex-auto-worker',
        name: 'Autonomous Worker (Codex)',
        provider: 'codex',
        model: 'gpt-6.3-astra',
        modeId: 'auto-review',
        thinkingOptionId: 'high',
        notes: 'Use for isolated issue tasks.',
      }],
    })
    expect(JSON.stringify(status)).not.toContain('super-secret')
    expect(JSON.stringify(status)).not.toContain('systemPrompt')

    const missing = new PaseoDispatchService({
      getProject: async () => project('trusted'),
      hostEnvironment: () => describeHostEnvironment('local'),
      readConfigFile: async () => sampleConfig,
      runPaseo: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
    })
    const missingStatus = await missing.status()
    expect(missingStatus.available).toBe(false)
    expect(missingStatus.reason).toContain('not found')
  })

  it('enforces local host, project trust, and safe branch names before invoking paseo', async () => {
    const runPaseo = vi.fn(async () => ({ stdout: '{}', stderr: '' }))
    const untrusted = await project('untrusted')
    const svc = new PaseoDispatchService({
      getProject: async () => untrusted,
      hostEnvironment: () => describeHostEnvironment('local'),
      readConfigFile: async () => sampleConfig,
      runPaseo,
    })

    await expect(svc.dispatch({
      projectId: untrusted.id,
      confirmed: true,
      prompt: 'Fix #1',
      workspaceMode: 'worktree',
      openInDesktop: true,
    })).rejects.toMatchObject({ statusCode: 403, code: 'PROJECT_UNTRUSTED' })
    expect(runPaseo).not.toHaveBeenCalled()

    const hosted = new PaseoDispatchService({
      getProject: async () => project('trusted'),
      hostEnvironment: () => describeHostEnvironment('hosted'),
      readConfigFile: async () => sampleConfig,
      runPaseo,
    })
    await expect(hosted.dispatch({
      projectId: 'proj-1',
      confirmed: true,
      prompt: 'Fix #1',
      workspaceMode: 'worktree',
      openInDesktop: true,
    })).rejects.toBeInstanceOf(PaseoDispatchError)

    const trusted = await project('trusted')
    const trustedSvc = new PaseoDispatchService({
      getProject: async () => trusted,
      hostEnvironment: () => describeHostEnvironment('local'),
      readConfigFile: async () => sampleConfig,
      runPaseo,
    })
    await expect(trustedSvc.dispatch({
      projectId: trusted.id,
      confirmed: true,
      prompt: 'Fix #1',
      workspaceMode: 'worktree',
      branchName: '--evil-flag',
      openInDesktop: true,
    })).rejects.toThrow()
    await expect(trustedSvc.dispatch({
      projectId: trusted.id,
      confirmed: true,
      prompt: 'Fix #1',
      workspaceMode: 'worktree',
      branchName: '../traversal',
      openInDesktop: true,
    })).rejects.toThrow()
    expect(runPaseo).not.toHaveBeenCalled()
  })

  it('launches a worktree agent with profile settings and opens it in Paseo Desktop', async () => {
    const trusted = await project('trusted')
    const runPaseo = vi.fn(async (args: string[]) => {
      if (args[0] === 'run')
        return { stdout: JSON.stringify({ agentId: 'agent_123', workspaceId: 'wks_456' }), stderr: '' }
      return { stdout: '', stderr: '' }
    })
    const svc = new PaseoDispatchService({
      getProject: async () => trusted,
      hostEnvironment: () => describeHostEnvironment('local'),
      readConfigFile: async () => sampleConfig,
      runPaseo,
    })

    const result = await svc.dispatch({
      projectId: trusted.id,
      confirmed: true,
      title: 'Issue 42',
      prompt: 'Implement board view',
      profileId: 'codex-auto-worker',
      workspaceMode: 'worktree',
      branchName: 'issue-42',
      openInDesktop: true,
    })

    expect(result).toEqual({
      ok: true,
      projectId: trusted.id,
      projectName: 'Demo',
      workspaceMode: 'worktree',
      branchName: 'issue-42',
      profileId: 'codex-auto-worker',
      profileName: 'Autonomous Worker (Codex)',
      agentId: 'agent_123',
      workspaceId: 'wks_456',
      openedInDesktop: true,
    })
    expect(runPaseo).toHaveBeenNthCalledWith(1, [
      'run',
      '--no-wait',
      '--json',
      '--cwd',
      trusted.path,
      '--title',
      'Issue 42',
      '--provider',
      'codex/gpt-6.3-astra',
      '--mode',
      'auto-review',
      '--thinking',
      'high',
      '--new-workspace',
      'worktree',
      '--worktree-mode',
      'branch-off',
      '--new-branch',
      'issue-42',
      '--',
      '[Profile instructions]\nWork autonomously in this worktree.\n\nImplement board view',
    ], { timeoutMs: 60_000 })
    expect(runPaseo).toHaveBeenNthCalledWith(2, ['agent', 'open', 'agent_123'], { timeoutMs: 10_000 })
  })

  it('exposes /api/paseo/status and /api/paseo/dispatch with same-origin and trust enforcement', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'craft-hub-paseo-data-'))
    const configDir = await mkdtemp(join(tmpdir(), 'craft-hub-paseo-cfg-'))
    const projDir = await mkdtemp(join(tmpdir(), 'craft-hub-paseo-repo-'))
    dirs.push(dataDir, configDir, projDir)

    const runtime = new CraftHubRuntime({ dataDir, configDir })
    const added = await runtime.projects.add(projDir)
    vi.spyOn(runtime.paseoDispatch, 'status').mockResolvedValue({ available: true, version: '0.22.1', profiles: [] })
    const server = await startCraftHubServer({ runtime, host: '127.0.0.1', port: 0 })
    try {
      const origin = server.url.replace(/\/$/, '')
      const statusRes = await fetch(`${origin}/api/paseo/status`)
      expect(statusRes.status).toBe(200)
      expect(await statusRes.json()).toEqual({ available: true, version: '0.22.1', profiles: [] })

      const crossSiteRes = await fetch(`${origin}/api/paseo/dispatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'origin': 'https://evil.example' },
        body: JSON.stringify({ projectId: added.id, confirmed: true, prompt: 'test' }),
      })
      expect(crossSiteRes.status).toBe(403)

      const untrustedRes = await fetch(`${origin}/api/paseo/dispatch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'origin': origin },
        body: JSON.stringify({ projectId: added.id, confirmed: true, prompt: 'test' }),
      })
      expect(untrustedRes.status).toBe(403)
      expect(await untrustedRes.json()).toMatchObject({ code: 'PROJECT_UNTRUSTED' })
    }
    finally {
      await server.close()
    }
  })
})
