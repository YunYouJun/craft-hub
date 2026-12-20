import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, expect, it, vi } from 'vitest'
import { installWorkstationLauncher, WorkstationProjects, workstationProjects } from '../src/workstation-projects'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'workstation projects ')))
  roots.push(path)
  return path
}

it('scans without registration and rejects unreviewed, untrusted and stale pull requests', async () => {
  const path = await fixture()
  await mkdir(join(path, '.git'))
  const row = { path, branch: 'main', upstream: 'origin/main' }
  const lookup = vi.fn(async () => ({ path, trust: 'untrusted' }))
  const run = vi.fn(async (root: string, pull: boolean) => ({ root, repositories: [{ ...row, staged: 2, behind: 3, status: pull ? 'updated' : undefined }] }))
  const service = new WorkstationProjects(lookup, run)
  expect(await service.execute({ action: 'scan', root: path })).toMatchObject({ repositories: [{ ...row, state: { staged: 2, behind: 3, failed: false } }] })
  expect(lookup).not.toHaveBeenCalled()
  const request = { ...row, action: 'pull', projectId: 'repo', confirmed: true }
  await expect(service.execute({ ...request, confirmed: false })).rejects.toThrow('confirm')
  await expect(service.execute(request)).rejects.toThrow('trusted')
  lookup.mockResolvedValue({ path, trust: 'trusted' })
  await expect(service.execute({ ...request, branch: 'changed' })).rejects.toThrow('changed')
  await expect(service.execute({ ...request, path: join(path, 'other') })).rejects.toThrow('trusted')
  lookup.mockResolvedValueOnce({ path, trust: 'trusted' }).mockResolvedValueOnce({ path, trust: 'untrusted' })
  await expect(service.execute(request)).rejects.toThrow('trusted')
  expect(run.mock.calls.every(([, pull]) => !pull)).toBe(true)
  expect(await service.execute(request)).toEqual({ status: 'updated' })
  expect(run).toHaveBeenLastCalledWith(path, true)
  expect(service.busy).toBe(false)
})

it.runIf(process.env.CRAFT_HUB_TEST_WORKSTATION)('uses the packaged CLI to fast-forward only the reviewed checkout and skip dirty work', async () => {
  const root = await fixture()
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', ...args], { cwd, shell: false, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(root, 'init', '-b', 'main', 'source')
  const source = join(root, 'source')
  git(source, 'commit', '--allow-empty', '-m', 'first')
  git(root, 'clone', source, 'checkout')
  const path = join(root, 'checkout')
  git(source, 'commit', '--allow-empty', '-m', 'second')
  const service = new WorkstationProjects(async () => ({ path, trust: 'trusted' }), workstationProjects(process.env.CRAFT_HUB_TEST_WORKSTATION!))
  const report = await service.execute({ action: 'scan', root })
  expect(report).toMatchObject({ repositories: expect.arrayContaining([expect.objectContaining({ path })]) })
  const request = { action: 'pull', projectId: 'repo', path, branch: 'main', upstream: 'origin/main', confirmed: true }
  expect(await service.execute(request)).toEqual({ status: 'updated' })
  expect(git(path, 'rev-parse', 'HEAD')).toEqual(git(source, 'rev-parse', 'HEAD'))
  expect(await service.execute(request)).toEqual({ status: 'unchanged' })
  await writeFile(join(path, 'untracked'), 'keep')
  expect(await service.execute(request)).toEqual({ status: 'skipped' })
}, 30000)

it.skipIf(process.platform === 'win32')('installs a terminal link only on explicit request and preserves an existing executable', async () => {
  const home = await fixture()
  const directory = join(home, 'engine')
  const cli = join(directory, 'dist/cli.js')
  const target = join(home, '.local/bin/workstation')
  await mkdir(join(directory, 'dist'), { recursive: true })
  await writeFile(cli, '', { mode: 0o755 })
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@yunyoujun/workstation', version: '0.1.0' }))
  await writeFile(join(directory, 'runtime.json'), JSON.stringify({ schemaVersion: 1, revision: 'a'.repeat(40), version: '0.1.0' }))
  const service = new WorkstationProjects(vi.fn(), vi.fn(), () => installWorkstationLauncher(directory, home))
  await expect(service.execute({ action: 'install' })).rejects.toThrow()
  await expect(realpath(target)).rejects.toThrow()
  await service.execute({ action: 'install', confirmed: true })
  await service.execute({ action: 'install', confirmed: true })
  expect(await realpath(target)).toEqual(cli)
  await rm(target)
  await writeFile(target, 'preserve')
  await expect(service.execute({ action: 'install', confirmed: true })).rejects.toThrow('preserved')
  expect(await readFile(target, 'utf8')).toEqual('preserve')
})

it('keeps simultaneous filters and rechecks behind-only updates before a write', async () => {
  const root = await fixture()
  const path = join(root, 'github.com', 'team', 'repo')
  await mkdir(join(path, '.git'), { recursive: true })
  const row = { path, branch: 'main', upstream: 'origin/main', behind: 2, unstaged: 1 }
  const run = vi.fn(async (root: string, pull: boolean) => ({ root, repositories: [{ ...row, status: pull ? 'updated' : undefined }] }))
  const service = new WorkstationProjects(async () => ({ path, trust: 'trusted' }), run)
  expect(await service.execute({ action: 'scan', root })).toMatchObject({ repositories: [{ host: 'github.com', states: ['unstaged', 'behind'] }] })
  const input = { action: 'pull', confirmed: true, behindOnly: true, projectId: 'id', ...row }
  expect(await service.execute(input)).toEqual({ status: 'skipped' })
  row.unstaged = 0
  row.behind = 0
  expect(await service.execute(input)).toEqual({ status: 'skipped' })
  expect(run.mock.calls.every(([, pull]) => !pull)).toBe(true)
  row.behind = 2
  expect(await service.execute(input)).toEqual({ status: 'updated' })
})
