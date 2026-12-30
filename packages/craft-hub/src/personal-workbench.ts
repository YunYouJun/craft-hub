import type { SoftwareCatalogItem } from './software-catalog'
import { z } from 'zod'

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
}

/** Validate the supported Raycast command-deeplink subset without passing arguments or launch context. */
export function isRaycastCommandUrl(value: string): boolean {
  if (hasControlCharacters(value) || !/^raycast:\/\/extensions\/[^/?#]+\/[^/?#]+\/[^/?#]+$/.test(value))
    return false
  try {
    const url = new URL(value)
    return url.protocol === 'raycast:'
      && url.hostname === 'extensions'
      && !url.username && !url.password && !url.port && !url.search && !url.hash
      && /^\/[\w-]{1,128}\/[\w-]{1,128}\/[\w-]{1,128}$/.test(url.pathname)
  }
  catch {
    return false
  }
}

const toolLaunchSchema = z.discriminatedUnion('application', [
  z.object({
    application: z.literal('raycast'),
    commandUrl: z.string().max(4096).refine(isRaycastCommandUrl, 'Raycast command URLs must use raycast://extensions/owner/extension/command without parameters').optional(),
  }).strict(),
  z.object({ application: z.literal('paseo') }).strict(),
  z.object({ application: z.literal('orca') }).strict(),
  z.object({ application: z.literal('codex') }).strict(),
  z.object({ application: z.literal('antigravity') }).strict(),
  z.object({ application: z.literal('cursor') }).strict(),
  z.object({ application: z.literal('vscode') }).strict(),
  z.object({ application: z.literal('ghostty') }).strict(),
  z.object({ application: z.literal('t3code') }).strict(),
])

/** Explicit domain assignment used to separate work and personal contexts. */
export const workbenchDomainSchema = z.enum(['work', 'personal'])

/** Active domain filter shared across overview, activity, and tools. */
export const workbenchDomainViewSchema = z.enum(['all', 'work', 'personal'])

/** Path-prefix rule assigning matching local directories to a work or personal domain. */
export const workbenchDomainPathRuleSchema = z.object({
  prefix: z.string().trim().min(1).max(4096).refine(value => !value.includes('\0'), 'Path prefix cannot contain NUL'),
  domain: workbenchDomainSchema,
}).strict()

/** Machine-local, user-controlled domain view preference and classification rules. */
export const workbenchDomainsConfigSchema = z.object({
  activeView: workbenchDomainViewSchema.default('all'),
  integrations: z.record(z.string().trim().min(1).max(128), workbenchDomainSchema).optional(),
  projects: z.record(z.string().trim().min(1).max(128), workbenchDomainSchema).optional(),
  pathPrefixes: z.array(workbenchDomainPathRuleSchema).max(100).optional(),
}).strict()

const toolWebsiteUrlSchema = z.string().max(4096).refine(value => !hasControlCharacters(value), 'Tool URLs must use HTTPS without credentials or control characters').pipe(z.string().trim().min(1).max(4096).url().refine((value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  }
  catch {
    return false
  }
}, 'Tool URLs must use HTTPS without credentials or control characters'))

/** Validate a website shortcut or known application handoff with a required browser fallback. */
export const personalWorkbenchToolSchema = z.object({
  id: z.string().trim().min(1).max(128).refine(value => !value.includes('\0'), 'Tool identifier cannot contain NUL'),
  title: z.string().trim().min(1).max(128).refine(value => !value.includes('\0'), 'Tool title cannot contain NUL'),
  url: toolWebsiteUrlSchema,
  downloadUrl: toolWebsiteUrlSchema.optional(),
  repositoryUrl: toolWebsiteUrlSchema.optional(),
  iconUrl: toolWebsiteUrlSchema.optional(),
  macosIconUrl: toolWebsiteUrlSchema.optional(),
  iconStyle: z.enum(['original', 'rounded']).optional(),
  iconScale: z.number().min(0.5).max(1.5).optional(),
  group: z.string().trim().min(1).max(64).refine(value => !value.includes('\0'), 'Tool group cannot contain NUL'),
  description: z.string().trim().max(512).refine(value => !value.includes('\0'), 'Tool description cannot contain NUL').optional(),
  domain: workbenchDomainViewSchema.optional(),
  launch: toolLaunchSchema.optional(),
}).strict()

/** Validate personal home links, project pins and task display preferences without Node dependencies. */
export const personalWorkbenchHomeSchema = z.object({
  tools: z.array(personalWorkbenchToolSchema).max(100).refine(tools => new Set(tools.map(tool => tool.id)).size === tools.length, 'Tool identifiers must be unique'),
  pinnedProjectIds: z.array(z.string().trim().min(1).max(128).refine(value => !value.includes('\0'), 'Pinned project identifier cannot contain NUL')).max(200).refine(ids => new Set(ids).size === ids.length, 'Pinned project identifiers must be unique').optional(),
  workItems: z.object({
    groupByList: z.boolean(),
    density: z.enum(['comfortable', 'compact']),
    showEmptyLists: z.boolean(),
  }).strict().optional(),
  workDomains: workbenchDomainsConfigSchema.optional(),
}).strict()

/** One grouped tool entry with HTTPS website, download and source links and an optional application launcher. */
export type PersonalWorkbenchTool = z.infer<typeof personalWorkbenchToolSchema>

/** Stable website identity for software favorites; download destinations distinguish catalog variants. */
export function softwareWebsiteIdentity(value: string): string {
  try {
    const url = new URL(value)
    url.hostname = url.hostname.replace(/^www\./, '')
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    url.hash = ''
    return url.href
  }
  catch { return value }
}

/** Find an existing custom or catalog favorite without merging separately downloadable variants. */
export function findSoftwareFavorite(tools: PersonalWorkbenchTool[], item: Pick<SoftwareCatalogItem, 'url' | 'downloadUrl'>): PersonalWorkbenchTool | undefined {
  return tools.find(tool => softwareWebsiteIdentity(tool.url) === softwareWebsiteIdentity(item.url)
    && (!tool.id.startsWith('software:') || softwareWebsiteIdentity(tool.downloadUrl || tool.url) === softwareWebsiteIdentity(item.downloadUrl || item.url)))
}

/** Convert validated catalog metadata to a portable favorite; clients cannot supply executable launch recipes. */
export function createSoftwareFavorite(item: SoftwareCatalogItem, locale: 'en' | 'zh-CN', id: string): PersonalWorkbenchTool {
  const text = (value: { en: string, zh?: string }): string => locale === 'zh-CN' ? value.zh || value.en : value.en
  const launch = personalWorkbenchToolLaunchForUrl(item.url)
  return personalWorkbenchToolSchema.parse({
    id,
    title: text(item.title).slice(0, 128),
    group: text(item.group.title).slice(0, 64),
    url: item.url,
    ...(launch ? { launch } : {}),
    ...(item.downloadUrl ? { downloadUrl: item.downloadUrl } : {}),
    ...(item.repositoryUrl ? { repositoryUrl: item.repositoryUrl } : {}),
    ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
    ...(item.macosIconUrl ? { macosIconUrl: item.macosIconUrl } : {}),
    ...(item.iconStyle ? { iconStyle: item.iconStyle } : {}),
    ...(item.iconScale !== undefined ? { iconScale: item.iconScale } : {}),
    ...(item.description ? { description: item.description.slice(0, 512) } : {}),
  })
}
/** Supported application launch presets without automatic project or task context. */
export type PersonalWorkbenchToolLaunch = z.infer<typeof toolLaunchSchema>
/** Fixed local application identifier supported by personal workbench launchers. */
export type WorkbenchToolApplication = PersonalWorkbenchToolLaunch['application']
/** Explicit classification assigned to an integration, project, or directory rule. */
export type WorkbenchDomain = z.infer<typeof workbenchDomainSchema>
/** Selected domain view filter; `all` displays every domain including unclassified items. */
export type WorkbenchDomainView = z.infer<typeof workbenchDomainViewSchema>
/** Resolved classification including items that have not been assigned yet. */
export type ClassifiedWorkbenchDomain = WorkbenchDomain | 'unclassified'
/** Persisted domain view and classification rules under `workbench.home.workDomains`. */
export type WorkbenchDomainsConfig = z.infer<typeof workbenchDomainsConfigSchema>
/** Personal shortcuts, project pins and task display preferences stored in the operating-system data directory. */
export type PersonalWorkbenchHome = z.infer<typeof personalWorkbenchHomeSchema>

const canonicalToolLaunchUrls: Readonly<Record<string, PersonalWorkbenchToolLaunch['application']>> = Object.freeze({
  'https://ghostty.org': 'ghostty',
  'https://paseo.sh': 'paseo',
  'https://www.onorca.dev': 'orca',
  'https://antigravity.google': 'antigravity',
  'https://cursor.com': 'cursor',
  'https://code.visualstudio.com': 'vscode',
  'https://t3.codes': 't3code',
})

/** Infer a fixed launcher only for canonical tool homepages, with an optional single trailing slash. */
export function personalWorkbenchToolLaunchForUrl(url: string): PersonalWorkbenchToolLaunch | undefined {
  const normalized = url.endsWith('/') && !url.slice(0, -1).endsWith('/') ? url.slice(0, -1) : url
  const application = Object.hasOwn(canonicalToolLaunchUrls, normalized) ? canonicalToolLaunchUrls[normalized] : undefined
  return application ? { application } as PersonalWorkbenchToolLaunch : undefined
}

/** Normalize a local directory or path prefix for boundary-aligned domain matching. */
export function normalizeDomainPath(value: string, homeDir?: string): string {
  const trimmed = value.trim()
  if (!trimmed)
    return ''
  let normalized = trimmed.replaceAll('\\', '/')
  if (homeDir) {
    const cleanHome = homeDir.replaceAll('\\', '/').replace(/\/+$/, '')
    if (normalized === '~')
      normalized = cleanHome
    else if (normalized.startsWith('~/'))
      normalized = `${cleanHome}${normalized.slice(1)}`
  }
  if (normalized.length > 1)
    normalized = normalized.replace(/\/+$/, '')
  return normalized
}

function matchesPathPrefix(target: string, prefix: string): boolean {
  if (!target || !prefix)
    return false
  if (prefix === '/')
    return target.startsWith('/')
  return target === prefix || target.startsWith(`${prefix}/`)
}

function longestMatchingPathRule(
  target: string,
  config?: WorkbenchDomainsConfig,
  homeDir?: string,
): WorkbenchDomain | undefined {
  if (!target || !config?.pathPrefixes?.length)
    return undefined
  let bestLength = -1
  let bestDomain: WorkbenchDomain | undefined
  for (const rule of config.pathPrefixes) {
    const prefix = normalizeDomainPath(rule.prefix, homeDir)
    if (matchesPathPrefix(target, prefix) && prefix.length > bestLength) {
      bestLength = prefix.length
      bestDomain = rule.domain
    }
  }
  return bestDomain
}

/** Resolve the explicit work/personal classification for an integration ID. */
export function resolveIntegrationDomain(integrationId: string, config?: WorkbenchDomainsConfig): ClassifiedWorkbenchDomain {
  const mapped = config?.integrations && Object.hasOwn(config.integrations, integrationId)
    ? config.integrations[integrationId]
    : undefined
  return mapped ?? 'unclassified'
}

/** Resolve the work/personal classification for a project, preferring explicit ID rules over path prefixes. */
export function resolveProjectDomain(
  project: { id: string, path?: string },
  config?: WorkbenchDomainsConfig,
  homeDir?: string,
): ClassifiedWorkbenchDomain {
  const explicit = config?.projects && Object.hasOwn(config.projects, project.id)
    ? config.projects[project.id]
    : undefined
  if (explicit)
    return explicit
  if (!project.path)
    return 'unclassified'
  return longestMatchingPathRule(normalizeDomainPath(project.path, homeDir), config, homeDir) ?? 'unclassified'
}

/** Match a working directory to the deepest registered project and resolve its domain classification. */
export function resolvePathDomain(
  cwd: string | undefined,
  projects: ReadonlyArray<{ id: string, name?: string, path: string }>,
  config?: WorkbenchDomainsConfig,
  homeDir?: string,
): { domain: ClassifiedWorkbenchDomain, project?: { id: string, name?: string } } {
  const normalizedCwd = cwd ? normalizeDomainPath(cwd, homeDir) : ''
  if (!normalizedCwd)
    return { domain: 'unclassified' }
  let matchedProject: { id: string, name?: string, path: string } | undefined
  let bestLength = -1
  for (const project of projects) {
    const normalizedProject = normalizeDomainPath(project.path, homeDir)
    if (matchesPathPrefix(normalizedCwd, normalizedProject) && normalizedProject.length > bestLength) {
      bestLength = normalizedProject.length
      matchedProject = project
    }
  }
  if (matchedProject) {
    return {
      domain: resolveProjectDomain(matchedProject, config, homeDir),
      project: { id: matchedProject.id, ...(matchedProject.name ? { name: matchedProject.name } : {}) },
    }
  }
  return { domain: longestMatchingPathRule(normalizedCwd, config, homeDir) ?? 'unclassified' }
}

/** Return whether an item with a resolved domain should appear in the active view. */
export function matchesWorkbenchDomainView(
  domain: ClassifiedWorkbenchDomain,
  view: WorkbenchDomainView,
  options: { includeUnclassified?: boolean } = {},
): boolean {
  if (view === 'all')
    return true
  if (domain === 'unclassified')
    return options.includeUnclassified === true
  return domain === view
}

/** Return whether a tool favorite belongs in the active domain view; unassigned or `all` tools remain visible. */
export function toolMatchesWorkbenchDomainView(
  tool: Pick<PersonalWorkbenchTool, 'domain'>,
  view: WorkbenchDomainView,
): boolean {
  if (view === 'all' || !tool.domain || tool.domain === 'all')
    return true
  return tool.domain === view
}

/** Outcome of a user-initiated tool handoff; Craft Hub does not transfer project or task context automatically. */
export interface WorkbenchToolOpenResult {
  destination: 'application' | 'website'
  application?: PersonalWorkbenchToolLaunch['application']
  contextTransferred: false
  fallbackReason?: 'unsupported-platform' | 'application-unavailable'
}

/** Editable tool destinations suggested for a newly opened personal workbench. */
export const defaultPersonalWorkbenchTools: ReadonlyArray<Readonly<PersonalWorkbenchTool>> = Object.freeze([
  Object.freeze({ id: 'raycast', title: 'Raycast', url: 'https://www.raycast.com/', group: 'Work tools', description: 'Launch tools and installed Raycast commands', launch: Object.freeze({ application: 'raycast' as const }) }),
  Object.freeze({ id: 'orca', title: 'Orca', url: 'https://www.onorca.dev/', group: 'Work tools', description: 'Continue agent work in Orca; project context is not transferred', launch: Object.freeze({ application: 'orca' as const }) }),
  Object.freeze({ id: 'chatgpt', title: 'ChatGPT', url: 'https://chatgpt.com/', group: 'AI Tools' }),
  Object.freeze({ id: 'claude', title: 'Claude', url: 'https://claude.ai/', group: 'AI Tools' }),
])

/** Return independent default preferences for runtime or browser consumers. */
export function createDefaultPersonalWorkbenchHome(): PersonalWorkbenchHome {
  return { tools: defaultPersonalWorkbenchTools.map(tool => ({ ...tool, ...(tool.launch ? { launch: { ...tool.launch } } : {}) })) }
}

export { homeConnectionAction, homeWorkGroups, homeWorkSources } from './home-work-sources'
export type { HomeWorkGroup, HomeWorkSource } from './home-work-sources'
export { focusCandidates, rankTodayFocus } from './today-focus'
export type { FocusEntry, RankedFocus } from './today-focus'
