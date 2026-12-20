import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const run = promisify(execFile)
type Catalog = () => Promise<readonly { path: string }[]>

interface CleanupResult {
  path: string
  head: string
  upstream: string
  localCommits: number
  ignored: number
  historyObjects: number
  blockers: string[]
  review?: string
  moved: boolean
}

function inside(root: string, path: string): boolean {
  const part = relative(root, path)
  return !!part && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

async function moveToTrash(path: string): Promise<void> {
  await run('/usr/bin/trash', [path], { shell: false, timeout: 30000 })
  if (await lstat(path).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT'))
    throw new Error('Could not verify the move to Trash')
}

// Never follow links or move another checkout hidden inside an ignored directory.
async function nestedCheckout(path: string): Promise<boolean> {
  const pending = [path]
  while (pending.length) {
    const dir = pending.pop()!
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === '.git') {
        if (dir !== path)
          return true
      }
      else if (entry.isDirectory()) {
        pending.push(join(dir, entry.name))
      }
    }
  }
  return false
}

/** Review one local checkout. A write always repeats the inspection against the same directory and refs. */
export async function repositoryCleanup(input: Record<string, unknown>, catalog: Catalog, trash = moveToTrash): Promise<CleanupResult> {
  const { path, root } = input
  if (typeof path !== 'string' || typeof root !== 'string' || !isAbsolute(root) || !inside(root, path)
    || await realpath(path) !== path || await realpath(root) !== root || !(await lstat(join(path, '.git'))).isDirectory()
    || path.split(sep).some(part => ['.git', '.trash'].includes(part.toLowerCase()))) {
    throw new Error('Select a standalone checkout below the scan root')
  }
  const directory = await lstat(path)
  const git = async (...args: string[]): Promise<string> => {
    const { stdout } = await run('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], {
      cwd: path,
      shell: false,
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
      env: { HOME: homedir(), PATH: '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
    })
    return stdout.trimEnd()
  }
  if (await git('rev-parse', '--show-toplevel') !== path)
    throw new Error('Unexpected checkout root')
  const blockers: string[] = []
  const localKeys = await git('config', '--local', '--includes', '--name-only', '--list')
  if (localKeys.split('\n').some(key => key.startsWith('filter.')))
    throw new Error('Local Git filters require manual review')
  const readStatus = (): Promise<string> => git('status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal')
  const rawStatus = await readStatus()
  const status = rawStatus.split('\0').filter(Boolean)
  const ignored = status.filter(line => line.startsWith('!! ')).length
  if (status.length > ignored || (await git('ls-files', '-v', '-z')).split('\0').some(line => line && !line.startsWith('H ')))
    blockers.push('changes')
  if (await git('stash', 'list', '--format=%H'))
    blockers.push('stash')
  if ((await git('worktree', 'list', '--porcelain')).split('\n').filter(line => line.startsWith('worktree ')).length !== 1
    || (await readdir(join(path, '.git'))).some(name => ['modules', 'worktrees', 'index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-apply', 'rebase-merge'].includes(name))
    || await nestedCheckout(path)) {
    blockers.push('linked')
  }
  const head = await git('rev-parse', '--verify', 'HEAD')
  const upstream = await git('rev-parse', '--abbrev-ref', '@{upstream}').catch(() => '')
  if (!upstream || !(await git('for-each-ref', '--format=%(refname)', 'refs/remotes')))
    blockers.push('no-upstream')
  const localCommits = Number(await git('rev-list', '--count', 'HEAD', '--branches', '--tags', '--not', '--remotes'))
  if (localCommits)
    blockers.push('local-commits')
  const refs = await git('show-ref', '--head')
  const history = (await git('fsck', '--no-reflogs', '--unreachable', '--no-progress')).split('\n').filter(Boolean).sort()
  const projects = await catalog()
  if (projects.some(project => project.path === path || inside(path, project.path)))
    blockers.push('registered')
  if ([homedir(), process.cwd(), process.execPath].some(item => path === item || inside(path, item)))
    blockers.push('in-use')
  const snapshot = { path, head, upstream, localCommits, ignored, historyObjects: history.length, blockers }
  const review = blockers.length
    ? undefined
    : createHash('sha256')
        .update(JSON.stringify({ root, snapshot, refs, history, status, ino: directory.ino, birth: directory.birthtimeMs }))
        .digest('hex')
  if (input.action === 'cleanup-preview')
    return { ...snapshot, review, moved: false }
  if (input.action !== 'cleanup-trash' || input.confirmed !== true || !review || input.review !== review
    || ((ignored || history.length) && input.acceptLocalData !== true)) {
    throw new Error('Cleanup blocked or changed. Review the checkout and local data again.')
  }
  if (await readStatus() !== rawStatus || await git('show-ref', '--head') !== refs
    || await realpath(path) !== path || (await lstat(path)).ino !== directory.ino) {
    throw new Error('Checkout changed')
  }
  await trash(path)
  return { ...snapshot, moved: true }
}
