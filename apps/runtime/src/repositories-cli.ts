import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { CraftHubStore } from 'craft-hub'
import { repositoryCleanup } from './repository-cleanup.ts'
import { WorkstationProjects, workstationProjects } from './workstation-projects.ts'

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    'root': { type: 'string' },
    'host': { type: 'string' },
    'status': { type: 'string' },
    'apply': { type: 'string' },
    'cleanup': { type: 'string' },
    'trash': { type: 'string' },
    'accept-local-data': { type: 'boolean' },
    'help': { type: 'boolean' },
  } })
  if (values.help) {
    printLine('repos [--root DIR] [--host DOMAIN] [--status behind|ahead|clean|staged|unstaged|untracked|stashes|no-upstream|detached|empty|failed] [--apply REVIEW_ID] (only for --status behind)')
    printLine('repos [--root DIR] --cleanup PATH [--trash REVIEW_ID [--accept-local-data]]')
    return
  }
  if (values.apply !== undefined && (values.status !== 'behind' || !values.apply))
    throw new Error('Only a reviewed --status behind plan can be applied')
  const root = resolve(values.root ?? join(homedir(), 'repos'))
  const profile = join(homedir(), 'Library/Application Support/Craft Hub Native/runtime')
  const store = new CraftHubStore(profile)
  if (values.cleanup !== undefined || values.trash !== undefined || values['accept-local-data']) {
    if (!values.cleanup || values.apply !== undefined || values.status !== undefined || values.host !== undefined)
      throw new Error('Cleanup requires one explicit path without filters or --apply')
    const result = await repositoryCleanup({
      action: values.trash === undefined ? 'cleanup-preview' : 'cleanup-trash',
      root,
      path: resolve(values.cleanup),
      confirmed: values.trash !== undefined,
      review: values.trash,
      acceptLocalData: values['accept-local-data'],
    }, () => store.listProjects())
    printLine(JSON.stringify(result))
    return
  }
  const directory = import.meta.url.endsWith('.ts')
    ? '/Applications/Craft Hub.app/Contents/Resources/app/apps/runtime/workstation-runtime'
    : fileURLToPath(new URL('../workstation-runtime', import.meta.url))
  const service = new WorkstationProjects(async (id) => {
    const project = (await store.listProjects()).find(entry => entry.id === id)
    if (!project)
      throw new Error('Project not registered')
    return project
  }, workstationProjects(directory))
  const report = await service.execute({ action: 'scan', root })
  if (!('repositories' in report))
    throw new Error('Scan failed')
  const catalog = new Map((await store.listProjects()).map(project => [project.path, project]))
  const repositories = report.repositories
    .filter(row => (!values.host || row.host === values.host.toLowerCase()) && (!values.status || row.states.includes(values.status)))
    .map((row) => {
      const project = catalog.get(row.path)
      const eligible = project?.trust === 'trusted' && !!row.branch && !!row.upstream && row.states.join() === 'behind'
      return { ...row, projectId: project?.id, trust: project?.trust ?? 'unregistered', eligible }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
  const targets = repositories.filter(row => row.eligible)
  const review = values.status === 'behind' && targets.length
    ? createHash('sha256').update(JSON.stringify({ root, host: values.host, targets })).digest('hex')
    : undefined
  if (values.apply === undefined) {
    printLine(JSON.stringify({ root, matched: repositories.length, eligible: targets.length, review, repositories }))
    return
  }
  if (!review || values.apply !== review)
    throw new Error('Plan changed or no eligible targets. Review again.')
  const results = []
  for (const { projectId, path, branch, upstream } of targets) {
    try {
      const result = await service.execute({ action: 'pull', confirmed: true, behindOnly: true, projectId, path, branch, upstream })
      results.push({ path, ...result })
    }
    catch (error) {
      results.push({ path, error: error instanceof Error ? error.message : 'Pull failed' })
      process.exitCode = 1
    }
  }
  printLine(JSON.stringify({ results, skipped: repositories.filter(row => !row.eligible) }))
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
})

function printLine(line: string): void {
  process.stdout.write(`${line}\n`)
}
