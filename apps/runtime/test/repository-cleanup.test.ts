import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { repositoryCleanup } from '../src/repository-cleanup'

// The native cleanup adapter uses /usr/bin/git and POSIX directory links.
describe.skipIf(process.platform === 'win32')('native repository cleanup', () => {
  let root: string
  let path: string
  const trash = vi.fn(async (_path: string) => {})
  const catalog = async (): Promise<{ path: string }[]> => []
  function git(...args: string[]): void {
    execFileSync('/usr/bin/git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { cwd: path, stdio: 'ignore' })
  }
  function preview(): Record<string, unknown> {
    return { action: 'cleanup-preview', root, path }
  }

  beforeEach(async () => {
    trash.mockClear()
    root = await realpath(await mkdtemp(join(tmpdir(), 'review repo ')))
    path = join(root, 'checkout')
    await mkdir(path)
    git('init', '-b', 'main')
    await writeFile(join(path, '.gitignore'), 'build/\n')
    git('add', '.gitignore')
    git('commit', '-m', 'initial')
    git('remote', 'add', 'origin', join(root, 'remote'))
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('branch', '--set-upstream-to=origin/main')
  })

  afterEach(async () => rm(root, { recursive: true, force: true }))

  it('requires explicit confirmation for old history and rechecks the worktree', async () => {
    git('commit', '--allow-empty', '-m', 'local')
    git('reset', '--soft', 'origin/main')
    await mkdir(join(path, 'build'))
    await writeFile(join(path, 'build', 'data'), 'keep')
    const report = await repositoryCleanup(preview(), catalog, trash)
    expect(report.historyObjects).toBeGreaterThan(0)
    expect(report.ignored).toBeGreaterThan(0)
    expect(report.review).toBeTruthy()
    const move = { ...preview(), action: 'cleanup-trash', review: report.review, confirmed: true }
    await expect(repositoryCleanup(move, catalog, trash)).rejects.toThrow()
    const accepted = { ...move, acceptLocalData: true }
    await expect(repositoryCleanup({ ...accepted, review: 'stale' }, catalog, trash)).rejects.toThrow()
    await expect(repositoryCleanup({ ...accepted, confirmed: false }, catalog, trash)).rejects.toThrow()
    expect(trash).not.toHaveBeenCalled()
    expect((await repositoryCleanup(accepted, catalog, trash)).moved).toBe(true)
    await writeFile(join(path, 'new'), 'work')
    await expect(repositoryCleanup(accepted, catalog, trash)).rejects.toThrow()
    expect(trash).toHaveBeenCalledExactlyOnceWith(path)
  }, 30000)

  it('protects other branches, stashes, registered projects and nested checkouts', async () => {
    git('switch', '-c', 'other')
    git('commit', '--allow-empty', '-m', 'local')
    git('switch', 'main')
    await writeFile(join(path, 'file'), 'work')
    git('stash', 'push', '-u')
    await mkdir(join(path, 'build', '.git'), { recursive: true })
    const result = await repositoryCleanup(preview(), async () => [{ path }], trash)
    expect(result.blockers).toEqual(expect.arrayContaining(['stash', 'registered', 'linked', 'local-commits']))
    expect(result.review).toBeUndefined()
    expect(trash).not.toHaveBeenCalled()
  }, 30000)

  it('rejects aliases, scan roots and out-of-scope checkouts', async () => {
    const alias = join(root, 'alias')
    await symlink(path, alias)
    for (const input of [{ path: alias }, { root: path }, { root: join(root, 'other') }])
      await expect(repositoryCleanup({ ...preview(), ...input }, catalog, trash)).rejects.toThrow()
    expect(trash).not.toHaveBeenCalled()
  })
})
