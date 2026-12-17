import type { Buffer } from 'node:buffer'
import type { Stats } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readlink, realpath, rename, symlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { acquireProfileLease, canonicalProfilePath, inspectProfileMigrationGuard } from './profile-lease'
import { syncDirectory } from './sync-directory'
import { parseJsoncDocument } from './user-config'

/** Explicit local roots. Electron browser profiles are never migration sources. */
export interface ProfileMigrationPaths { sourceData: string, sourceConfig: string, target: string }
/** Options for excluding legacy runtime entries or resolving unfinished run/task records in the migrated copy. */
export interface ProfileMigrationOptions {
  excludeEntries?: string[]
  markUnfinishedInterrupted?: boolean
}
interface Entry { path: string, kind: 'file' | 'directory' | 'symlink', bytes: number, mode: number, sha256?: string, link?: string }
/** Review metadata contains filenames and hashes, never configuration contents or credentials. */
export interface ProfileMigrationPreview {
  version: 1
  paths: ProfileMigrationPaths
  options?: ProfileMigrationOptions
  revision: string
  sourceRevision: string
  targetRevision: string
  runtime: Entry[]
  config: Entry[]
  target: Entry[]
  excluded: string[]
  blockers: string[]
  notices: string[]
  bytes: number
}
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const journalSchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  paths: z.object({ sourceData: z.string(), sourceConfig: z.string(), target: z.string() }).strict(),
  revision: digest,
  sourceRevision: digest,
  targetRevision: digest,
  hadTarget: z.boolean(),
  installedRevision: digest.optional(),
  phase: z.enum(['copying', 'prepared', 'target-saved', 'installed', 'complete', 'rolled-back', 'aborted']),
}).strict()
type Journal = z.infer<typeof journalSchema>
/** A transaction directory contains the source snapshot, prior candidate and durable recovery journal. */
export interface ProfileMigrationReceipt { version: 1, transaction: string, phase: Journal['phase'], alreadyApplied?: boolean }
/** Data-only recovery approval binds the journal and every directory recovery may preserve or restore. */
export interface ProfileRecoveryPreview {
  version: 1
  transaction: string
  paths: ProfileMigrationPaths
  phase: Journal['phase']
  revision: string
  reviewRevision: string
}
/** A copy that reached its journal retains a discoverable recovery location, including after automatic rollback. */
export class ProfileMigrationRecoveryError extends Error {
  readonly transaction: string
  constructor(transaction: string, cause: unknown) {
    super(`Profile migration requires recovery at ${transaction}`, { cause })
    this.transaction = transaction
  }
}

const durable = new Set([
  'projects.json',
  'workspace-state.json',
  'workspace-bindings.json',
  'owner-scope-state.json',
  'settings.json',
  'settings.schema.json',
  'settings.last-good.json',
  'settings-backups',
  'plugins.json',
  'plugins',
  'plugin-data',
  'host-extensions.json',
  'integrations',
  'integration-state',
  'runs',
  'agent-tasks',
  'work-item-projects.json',
  'document-spaces.json',
  'software-sources.v1.json',
  'setup-profile.v1.json',
  'personal-git-sync.json',
  'team-git-sync.json',
  'personal-config-repository.json',
  'dotfiles-manager.json',
  'workspace-subscriptions.json',
  'user-config-last-good',
  'migration-backups',
])
const browserOrTransient = /^(?:Cache|Code Cache|GPUCache|Dawn.*Cache|GraphiteDawnCache|Crashpad|blob_storage|IndexedDB|Local Storage|Session Storage|Service Worker|Network|Cookies(?:-journal)?|Local State|Preferences|TransportSecurity|Trust Tokens(?:-journal)?|Network Persistent State|Shared Dictionary|shared_proto_db|Singleton.*|\.DS_Store|chrome_debug\.log|logs|desktop-update\.json|window-state\.json|codex-hook-.*|.*\.lock(?:\.sqlite(?:-journal)?)?)$/
// Chromium owns these exact profile names and SQLite companions. The native WebKit profile must
// start fresh; excluded browser state remains untouched at the source. See native-profile-migration.md.
const chromiumStorage = /^(?:(?:DIPS|SharedStorage|declarative_performance_observer\.db)(?:-(?:journal|wal|shm))?|WebStorage|DevToolsActivePort|Extension State|GPUPersistentCache)$/
// ImportantFileWriter uses .<bundle-id>.<basename>.<mkstemp six-character suffix> on macOS.
// Only these two already-excluded network stores qualify; arbitrary hidden files/backups do not.
const chromiumNetworkTemporary = /^\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.(?:Network Persistent State|TransportSecurity)\.[A-Za-z0-9]{6}$/
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** Non-blocking notice emitted when an encrypted personal-cloud device identity is excluded from migration. */
export const personalCloudReauthNotice = 'The encrypted device identity (personal-cloud-device.json) is excluded from migration; sign in to Personal Cloud again on the native host.'
const inside = (root: string, path: string): boolean => path === root || path.startsWith(root + sep)
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    throw error
  }
}
async function normalize(paths: ProfileMigrationPaths): Promise<ProfileMigrationPaths> {
  const [sourceData, sourceConfig, target] = await Promise.all([paths.sourceData, paths.sourceConfig, paths.target].map(canonicalProfilePath))
  const all = [sourceData!, sourceConfig!, target!]
  if (all.some(path => dirname(path) === path) || all.some((path, index) => all.some((other, otherIndex) => index !== otherIndex && inside(path, other))))
    throw new Error('Migration roots must be separate, non-overlapping directories')
  return { sourceData: sourceData!, sourceConfig: sourceConfig!, target: target! }
}
async function bytes(path: string, expected?: Stats): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0))
  try {
    const current = await file.stat()
    if (!current.isFile() || current.nlink !== 1 || current.size > 256 * 1024 * 1024
      || (expected && (current.ino !== expected.ino || current.dev !== expected.dev || current.size !== expected.size))) {
      throw new Error('A migration file changed, is linked or exceeds 256 MiB')
    }
    return await file.readFile()
  }
  finally { await file.close() }
}
function parseJson(content: string, label: string): any {
  try {
    return JSON.parse(content)
  }
  catch { throw new Error(`Invalid migration JSON: ${label}`) }
}
async function snapshot(root: string, select?: (name: string) => boolean): Promise<Entry[]> {
  if (!await exists(root))
    return []
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('Migration roots must be real directories')
  const entries: Entry[] = []
  let total = 0
  async function visit(path: string): Promise<void> {
    const local = relative(root, path)
    const stat = await lstat(path)
    const entry: Entry = { path: local.split(sep).join('/'), kind: 'directory', mode: stat.mode & 0o777, bytes: 0 }
    if (stat.isSymbolicLink()) {
      const link = await readlink(path)
      const destination = await realpath(path)
      if (isAbsolute(link) || !inside(join(root, local.split(sep)[0]!), destination))
        throw new Error(`Migration cannot copy an external, absolute or cross-section link: ${entry.path}`)
      entry.kind = 'symlink'
      entry.link = link
    }
    else if (stat.isFile()) {
      entry.kind = 'file'
      entry.bytes = stat.size
      total += stat.size
      if (total > 2 * 1024 * 1024 * 1024)
        throw new Error('Migration snapshot exceeds 2 GiB')
      entry.sha256 = createHash('sha256').update(await bytes(path, stat)).digest('hex')
    }
    else if (!stat.isDirectory()) {
      throw new Error(`Migration cannot copy a special file: ${entry.path}`)
    }
    entries.push(entry)
    if (entries.length > 50_000)
      throw new Error('Migration snapshot exceeds 50,000 entries')
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort())
        await visit(join(path, name))
    }
  }
  for (const name of (await readdir(root)).sort()) {
    if (!select || select(name))
      await visit(join(root, name))
  }
  return entries
}
async function writePrivate(path: string, data: Uint8Array | string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const file = await open(path, 'wx', mode)
  try {
    await file.writeFile(data)
    await file.sync()
  }
  finally { await file.close() }
}
async function journalWrite(transaction: string, journal: Journal): Promise<void> {
  const temporary = join(transaction, `journal-${randomUUID()}.tmp`)
  await writePrivate(temporary, `${JSON.stringify(journal, null, 2)}\n`)
  await rename(temporary, join(transaction, 'journal.json'))
  await syncDirectory(transaction)
}
async function copyEntries(root: string, destination: string, entries: Entry[]): Promise<void> {
  await mkdir(destination, { recursive: true, mode: 0o700 })
  for (const entry of entries) {
    const source = join(root, entry.path)
    const target = join(destination, entry.path)
    if (entry.kind === 'directory') {
      await mkdir(target, { recursive: true, mode: 0o700 })
    }
    else if (entry.kind === 'symlink') {
      if (await readlink(source) !== entry.link)
        throw new Error('A migration link changed')
      await symlink(entry.link!, target)
    }
    else {
      const content = await bytes(source)
      if (createHash('sha256').update(content).digest('hex') !== entry.sha256)
        throw new Error('A migration file changed')
      await writePrivate(target, content, 0o600 | (entry.mode & 0o100))
    }
  }
  for (const entry of entries.filter(item => item.kind === 'directory').reverse())
    await syncDirectory(join(destination, entry.path))
  await syncDirectory(destination)
}

/** Inspect only: no runtime startup, plugin imports, trust changes, file writes or account requests. */
export async function previewProfileMigration(input: ProfileMigrationPaths, options?: ProfileMigrationOptions): Promise<ProfileMigrationPreview> {
  const paths = await normalize(input)
  const normalizedOptions = normalizeOptions(options)
  const explicitExclusions = new Set(normalizedOptions?.excludeEntries)
  if (!await exists(paths.sourceData))
    throw new Error('The source runtime data directory does not exist')
  const names = (await readdir(paths.sourceData)).sort()
  const excluded = names.filter(name => !durable.has(name))
  const blockers = excluded
    .filter(name => name !== 'personal-cloud-device.json' && !browserOrTransient.test(name) && !chromiumStorage.test(name) && !chromiumNetworkTemporary.test(name) && !explicitExclusions.has(name))
    .map(name => `Unclassified runtime entry needs a migration policy: ${name}`)
  const notices = excluded.includes('personal-cloud-device.json') ? [personalCloudReauthNotice] : []
  for (const root of leasePaths(paths)) {
    const guard = await inspectProfileMigrationGuard(root)
    if (guard)
      blockers.push('A pending or retained device identity migration must be recovered before copying this profile.')
  }
  const [runtime, config, target] = await Promise.all([
    snapshot(paths.sourceData, name => durable.has(name)),
    snapshot(paths.sourceConfig),
    snapshot(paths.target),
  ])
  for (const entry of runtime.filter(item => item.kind === 'file' && ((item.path.endsWith('.json') && !item.path.includes('/')) || /^(?:runs|agent-tasks)\/[^/]+\.json$/.test(item.path)))) {
    const value = parseJson((await bytes(join(paths.sourceData, entry.path))).toString('utf8'), entry.path)
    if (/^(?:runs|agent-tasks)\//.test(entry.path) && ['running', 'queued', 'pending'].includes(value?.status)) {
      if (normalizedOptions?.markUnfinishedInterrupted)
        notices.push(`Unfinished operation will be marked failed in migrated copy: ${entry.path}`)
      else
        blockers.push(`An unfinished operation needs recovery before migration: ${entry.path}`)
    }
    if (entry.path === 'projects.json' && (!Array.isArray(value) || value.some(project => !project || typeof project.id !== 'string' || typeof project.path !== 'string' || !isAbsolute(project.path) || !['trusted', 'untrusted'].includes(project.trust))))
      blockers.push('The project registry is invalid; preserve and repair it before migration.')
  }
  // Validate portable document syntax without instantiating services that could repair or rewrite the source.
  for (const entry of config.filter(item => item.kind === 'file' && /^(?:config|owner-scopes|workspaces\/[^/]+)\.(?:jsonc|yaml)$/.test(item.path))) {
    const content = (await bytes(join(paths.sourceConfig, entry.path))).toString('utf8')
    try {
      const value = entry.path.endsWith('.jsonc') ? parseJsoncDocument(content) : parseYaml(content)
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1)
        throw new Error('Unsupported configuration document')
    }
    catch { blockers.push(`Invalid portable configuration needs repair before migration: ${entry.path}`) }
  }
  const capture = target.find(entry => entry.path === 'native/capture-draft.json' && entry.kind === 'file')
  if (capture && parseJson((await bytes(join(paths.target, capture.path))).toString('utf8'), capture.path)?.requestID)
    blockers.push('Resolve the native capture retry identity before replacing its runtime profile.')
  const sourceRevision = hash({ paths, runtime, config, excluded, ...(normalizedOptions ? { options: normalizedOptions } : {}) })
  const targetRevision = hash(target)
  return {
    version: 1,
    paths,
    ...(normalizedOptions ? { options: normalizedOptions } : {}),
    revision: hash({ sourceRevision, targetRevision, blockers, notices }),
    sourceRevision,
    targetRevision,
    runtime,
    config,
    target,
    excluded,
    blockers,
    notices,
    bytes: [...runtime, ...config, ...target].reduce((sum, entry) => sum + entry.bytes, 0),
  }
}

function normalizeOptions(options?: ProfileMigrationOptions): ProfileMigrationOptions | undefined {
  const excludeEntries = [...new Set(options?.excludeEntries ?? [])].sort()
  for (const entry of excludeEntries) {
    if (!entry || entry === '.' || entry === '..' || /[/\\\0]/.test(entry) || durable.has(entry))
      throw new Error(`Invalid migration exclusion entry: ${entry}`)
  }
  const markUnfinishedInterrupted = options?.markUnfinishedInterrupted === true
  if (!excludeEntries.length && !markUnfinishedInterrupted)
    return undefined
  return {
    ...(excludeEntries.length ? { excludeEntries } : {}),
    ...(markUnfinishedInterrupted ? { markUnfinishedInterrupted: true } : {}),
  }
}

async function markUnfinishedOperationsFailed(runtimeDir: string, entries: Entry[]): Promise<void> {
  const finishedAt = new Date().toISOString()
  for (const entry of entries) {
    if (entry.kind !== 'file' || !/^(?:runs|agent-tasks)\/[^/]+\.json$/.test(entry.path))
      continue
    const filePath = join(runtimeDir, entry.path)
    const content = parseJson((await bytes(filePath)).toString('utf8'), entry.path)
    if (!content || typeof content !== 'object' || Array.isArray(content) || !['running', 'queued', 'pending'].includes(content.status))
      continue
    const updated = { ...content, status: 'failed', finishedAt: content.finishedAt ?? finishedAt }
    const temporary = `${filePath}.${randomUUID()}.tmp`
    await writePrivate(temporary, `${JSON.stringify(updated, null, 2)}\n`, 0o600 | (entry.mode & 0o100))
    await rename(temporary, filePath)
  }
}

function leasePaths(paths: ProfileMigrationPaths): string[] {
  return [paths.sourceData, paths.sourceConfig, paths.target, join(paths.target, 'runtime'), join(paths.target, 'config')]
}
async function relocatePlugins(path: string, source: string, target: string): Promise<void> {
  if (!await exists(path))
    return
  const content = parseJson((await bytes(path)).toString('utf8'), 'plugins.json')
  for (const plugin of [...(content.installed ?? []), ...(content.linked ?? [])]) {
    if (typeof plugin.packagePath === 'string' && isAbsolute(plugin.packagePath)) {
      const canonical = await canonicalProfilePath(plugin.packagePath)
      if (inside(source, canonical))
        plugin.packagePath = join(target, relative(source, canonical))
    }
  }
  const temporary = `${path}.${randomUUID()}.tmp`
  await writePrivate(temporary, `${JSON.stringify(content, null, 2)}\n`)
  await rename(temporary, path)
}

async function installProfileCopy(transaction: string, journal: Journal, preview: ProfileMigrationPreview, assertHostsStopped: () => Promise<void>, onPhase?: (phase: Journal['phase']) => Promise<void>): Promise<void> {
  const { paths, revision } = journal
  const stage = join(transaction, 'stage')
  await copyEntries(paths.sourceData, join(transaction, 'source/runtime'), preview.runtime)
  await copyEntries(paths.sourceConfig, join(transaction, 'source/config'), preview.config)
  await copyEntries(paths.sourceData, join(stage, 'runtime'), preview.runtime)
  await copyEntries(paths.sourceConfig, join(stage, 'config'), preview.config)
  // Keep candidate-only Node installations, drafts and other native state; archive its old runtime/config separately.
  await copyEntries(paths.target, stage, preview.target.filter(entry => !['runtime', 'config', '.migration-receipt.json'].includes(entry.path.split('/')[0]!)))
  await relocatePlugins(join(stage, 'runtime/plugins.json'), paths.sourceData, join(paths.target, 'runtime'))
  if (preview.options?.markUnfinishedInterrupted)
    await markUnfinishedOperationsFailed(join(stage, 'runtime'), preview.runtime)
  await writePrivate(join(stage, '.migration-receipt.json'), `${JSON.stringify({ version: 1, revision, transaction })}\n`)
  await syncDirectory(join(transaction, 'source'))
  await syncDirectory(stage)
  journal.installedRevision = hash(await snapshot(stage))
  const rechecked = await previewProfileMigration(paths, preview.options)
  if (rechecked.revision !== revision)
    throw new Error('Source or candidate changed while preparing the migration')
  await assertHostsStopped()
  journal.phase = 'prepared'
  await journalWrite(transaction, journal)
  await onPhase?.(journal.phase)
  if (journal.hadTarget)
    await rename(paths.target, join(transaction, 'previous'))
  await syncDirectory(dirname(paths.target))
  journal.phase = 'target-saved'
  await journalWrite(transaction, journal)
  await onPhase?.(journal.phase)
  await rename(stage, paths.target)
  await syncDirectory(dirname(paths.target))
  journal.phase = 'installed'
  await journalWrite(transaction, journal)
  await onPhase?.(journal.phase)
  if (hash(await snapshot(paths.target)) !== journal.installedRevision)
    throw new Error('Installed candidate did not match the staged snapshot')
}

/** Copy a reviewed profile without modifying its source. The caller must also check older, non-cooperating hosts. */
export async function applyProfileMigration(input: ProfileMigrationPaths, revision: string, assertHostsStopped: () => Promise<void>, onPhase?: (phase: Journal['phase']) => Promise<void>, options?: ProfileMigrationOptions): Promise<ProfileMigrationReceipt> {
  const paths = await normalize(input)
  const lease = await acquireProfileLease(leasePaths(paths), 'migration')
  let transaction: string | undefined
  let journal: Journal | undefined
  try {
    await assertHostsStopped()
    const receiptPath = join(paths.target, '.migration-receipt.json')
    if (await exists(receiptPath)) {
      const receipt = parseJson((await bytes(receiptPath)).toString('utf8'), '.migration-receipt.json')
      if (receipt?.version === 1 && receipt.revision === revision && typeof receipt.transaction === 'string') {
        const completed = await readJournal(receipt.transaction)
        if (completed.phase !== 'complete' || completed.revision !== revision || JSON.stringify(completed.paths) !== JSON.stringify(paths))
          throw new Error('Migration receipt requires journal recovery before repeating the operation')
        return { version: 1, transaction: receipt.transaction, phase: 'complete', alreadyApplied: true }
      }
    }
    const preview = await previewProfileMigration(paths, options)
    if (preview.revision !== revision || preview.blockers.length)
      throw new Error('Migration review changed or has unresolved blockers; run preflight again')
    const id = randomUUID()
    transaction = join(dirname(paths.target), `.${basename(paths.target)}.migration-${id}`)
    await mkdir(transaction, { mode: 0o700 })
    await syncDirectory(dirname(transaction))
    journal = { version: 1, id, paths, revision, sourceRevision: preview.sourceRevision, targetRevision: preview.targetRevision, hadTarget: await exists(paths.target), phase: 'copying' }
    await journalWrite(transaction, journal)
    await installProfileCopy(transaction, journal, preview, assertHostsStopped, onPhase)
    journal.phase = 'complete'
    await journalWrite(transaction, journal)
    return { version: 1, transaction, phase: journal.phase }
  }
  catch (error) {
    if (transaction && journal) {
      try {
        if (['target-saved', 'installed'].includes(journal.phase))
          await restorePrevious(transaction, journal)
      }
      catch (restoreError) { throw new ProfileMigrationRecoveryError(transaction, restoreError) }
      throw new ProfileMigrationRecoveryError(transaction, error)
    }
    throw error
  }
  finally { lease.release() }
}

async function readJournal(transaction: string): Promise<Journal> {
  const directory = await lstat(transaction)
  const info = await lstat(join(transaction, 'journal.json'))
  if (!directory.isDirectory() || directory.isSymbolicLink() || !info.isFile() || info.size > 64 * 1024
    || (process.getuid && (directory.uid !== process.getuid() || info.uid !== process.getuid() || (directory.mode & 0o077) !== 0 || (info.mode & 0o077) !== 0))) {
    throw new Error('Migration journal must be private regular metadata')
  }
  const parsed = journalSchema.safeParse(parseJson((await bytes(join(transaction, 'journal.json'))).toString('utf8'), 'journal.json'))
  if (!parsed.success)
    throw new Error('Invalid migration journal format')
  const journal = parsed.data
  if (await canonicalProfilePath(transaction) !== join(dirname(journal.paths.target), `.${basename(journal.paths.target)}.migration-${journal.id}`)) {
    throw new Error('Invalid migration journal location')
  }
  const paths = await normalize(journal.paths)
  if (JSON.stringify(paths) !== JSON.stringify(journal.paths))
    throw new Error('Migration root identity changed')
  return journal
}
async function restorePrevious(transaction: string, journal: Journal): Promise<void> {
  const previous = join(transaction, 'previous')
  if (journal.hadTarget && (!await exists(previous) || hash(await snapshot(previous)) !== journal.targetRevision))
    throw new Error('The saved candidate changed; preserve all migration directories for manual recovery')
  if (await exists(journal.paths.target))
    await rename(journal.paths.target, join(transaction, `returned-candidate-${randomUUID()}`))
  if (journal.hadTarget)
    await rename(previous, journal.paths.target)
  await syncDirectory(dirname(journal.paths.target))
  journal.phase = 'rolled-back'
  await journalWrite(transaction, journal)
}

/** Read the current candidate revision before explicitly archiving it and restoring its saved predecessor. */
export async function previewProfileRollback(transaction: string): Promise<{ revision: string, phase: Journal['phase'], paths: ProfileMigrationPaths }> {
  const journal = await readJournal(transaction)
  return { revision: hash(await snapshot(journal.paths.target)), phase: journal.phase, paths: journal.paths }
}
async function dataRecoveryReview(transaction: string, journal: Journal): Promise<ProfileRecoveryPreview> {
  const directory = async (path: string): Promise<{ exists: boolean, entries: Entry[] }> => ({ exists: await exists(path), entries: await snapshot(path) })
  const [candidate, previous, stage] = await Promise.all([
    directory(journal.paths.target),
    directory(join(transaction, 'previous')),
    directory(join(transaction, 'stage')),
  ])
  return { version: 1, transaction: await canonicalProfilePath(transaction), paths: journal.paths, phase: journal.phase, revision: hash(candidate.entries), reviewRevision: hash({ journal, candidate, previous, stage }) }
}
/** Review data-only recovery without taking a write lease, touching identity storage or mutating a journal. */
export async function previewProfileRecovery(transaction: string): Promise<ProfileRecoveryPreview> {
  return dataRecoveryReview(transaction, await readJournal(transaction))
}
async function checkDataRecoveryReview(transaction: string, journal: Journal, expectedReview?: string): Promise<void> {
  if (expectedReview !== undefined && (await dataRecoveryReview(transaction, journal)).reviewRevision !== expectedReview)
    throw new Error('Recovery review changed; inspect the transaction again')
}
/** Roll back without deleting either the Electron source or edits made after migration. */
export async function rollbackProfileMigration(transaction: string, revision: string, assertHostsStopped: () => Promise<void>, expectedReview?: string): Promise<ProfileMigrationReceipt> {
  const before = await readJournal(transaction)
  const lease = await acquireProfileLease(leasePaths(before.paths), 'migration')
  try {
    const journal = await readJournal(transaction)
    if (JSON.stringify(journal.paths) !== JSON.stringify(before.paths))
      throw new Error('Migration journal roots changed while acquiring its lease')
    await assertHostsStopped()
    await checkDataRecoveryReview(transaction, journal, expectedReview)
    if (journal.phase === 'rolled-back')
      return { version: 1, transaction, phase: journal.phase, alreadyApplied: true }
    if (!['complete', 'installed', 'target-saved'].includes(journal.phase) || hash(await snapshot(journal.paths.target)) !== revision)
      throw new Error('Rollback review changed or this transaction has not installed a candidate')
    await restorePrevious(transaction, journal)
    return { version: 1, transaction, phase: journal.phase }
  }
  finally { lease.release() }
}

/** Reconcile a process interruption from verified filesystem state, preserving all ambiguous candidates. */
export async function recoverProfileMigration(transaction: string, assertHostsStopped: () => Promise<void>, expectedReview?: string): Promise<ProfileMigrationReceipt> {
  const before = await readJournal(transaction)
  const lease = await acquireProfileLease(leasePaths(before.paths), 'migration')
  try {
    const journal = await readJournal(transaction)
    if (JSON.stringify(journal.paths) !== JSON.stringify(before.paths))
      throw new Error('Migration journal roots changed while acquiring its lease')
    await assertHostsStopped()
    await checkDataRecoveryReview(transaction, journal, expectedReview)
    if (['complete', 'rolled-back', 'aborted'].includes(journal.phase))
      return { version: 1, transaction, phase: journal.phase, alreadyApplied: true }
    const previous = await exists(join(transaction, 'previous'))
    const target = await exists(journal.paths.target)
    const stage = await exists(join(transaction, 'stage'))
    const current = hash(await snapshot(journal.paths.target))
    if (!stage && target && current === journal.installedRevision) {
      journal.phase = 'complete'
    }
    else if (!target && (previous || !journal.hadTarget) && ['prepared', 'target-saved', 'installed'].includes(journal.phase)) {
      await restorePrevious(transaction, journal)
      return { version: 1, transaction, phase: journal.phase }
    }
    else if (!previous && current === journal.targetRevision) {
      journal.phase = ['copying', 'prepared'].includes(journal.phase) ? 'aborted' : 'rolled-back'
    }
    else { throw new Error('Migration recovery is ambiguous; preserve all directories and review them manually') }
    await journalWrite(transaction, journal)
    return { version: 1, transaction, phase: journal.phase }
  }
  finally { lease.release() }
}
