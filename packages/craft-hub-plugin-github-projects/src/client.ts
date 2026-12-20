import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/** Runner interface for invoking the local `gh` CLI with `shell: false`. */
export type GhCommandRunner = (args: string[]) => Promise<{ stdout: string, stderr: string }>

export interface GhViewer {
  login: string
  name?: string | null
}

export interface GhProjectOption {
  id: string
  name: string
  color?: string | null
}

export interface GhProjectSingleSelectField {
  id: string
  name: string
  options: GhProjectOption[]
}

export interface GhProjectFieldValue {
  field?: { id?: string | null, name?: string | null } | null
  name?: string | null
  optionId?: string | null
  date?: string | null
  text?: string | null
}

export interface GhProjectActor {
  login: string
  name?: string | null
  url?: string | null
}

export interface GhProjectContent {
  __typename: 'Issue' | 'PullRequest' | 'DraftIssue' | string
  id: string
  number?: number | null
  title: string
  url?: string | null
  state?: string | null
  isDraft?: boolean | null
  updatedAt?: string | null
  body?: string | null
  author?: { login?: string | null } | null
  creator?: { login?: string | null } | null
  repository?: { id: string, nameWithOwner: string } | null
  assignees?: { nodes?: Array<GhProjectActor | null> | null } | null
  labels?: { nodes?: Array<{ name: string } | null> | null } | null
}

export interface GhProjectItem {
  id: string
  isArchived: boolean
  updatedAt: string
  fieldValues?: { nodes?: Array<GhProjectFieldValue | null> | null } | null
  content?: GhProjectContent | null
}

export interface GhProject {
  id: string
  number: number
  title: string
  url: string
  closed: boolean
  ownerType: 'user' | 'organization'
  ownerLogin: string
  fields: GhProjectSingleSelectField[]
  items: GhProjectItem[]
  hasNextPage: boolean
}

export interface GhProjectsSnapshot {
  viewer: GhViewer
  projects: GhProject[]
  partial: boolean
}

export interface GhProjectItemDetail {
  viewer: GhViewer
  project: Omit<GhProject, 'items' | 'hasNextPage'>
  item: GhProjectItem
}

export type GhConnectionCheck
  = | { state: 'connected', viewer: GhViewer }
    | { state: 'missing-cli' }
    | { state: 'unauthenticated' }
    | { state: 'missing-scope' }
    | { state: 'error', message: string }

interface RawProjectNode {
  id: string
  number: number
  title: string
  url: string
  closed: boolean
  fields?: { nodes?: Array<Partial<GhProjectSingleSelectField> | null> | null } | null
  items?: {
    totalCount?: number
    pageInfo?: { hasNextPage?: boolean } | null
    nodes?: Array<GhProjectItem | null> | null
  } | null
}

interface RawGraphQlResponse<T> {
  data?: T
  errors?: Array<{ message?: string, type?: string }>
}

const projectFieldsFragment = `
  id
  number
  title
  url
  closed
  fields(first: 30) {
    nodes {
      ... on ProjectV2SingleSelectField {
        id
        name
        options { id name color }
      }
    }
  }
`

const itemFieldsFragment = `
  id
  isArchived
  updatedAt
  fieldValues(first: 20) {
    nodes {
      ... on ProjectV2ItemFieldSingleSelectValue {
        name
        optionId
        field { ... on ProjectV2FieldCommon { id name } }
      }
      ... on ProjectV2ItemFieldDateValue {
        date
        field { ... on ProjectV2FieldCommon { id name } }
      }
      ... on ProjectV2ItemFieldTextValue {
        text
        field { ... on ProjectV2FieldCommon { id name } }
      }
    }
  }
  content {
    __typename
    ... on Issue {
      id
      number
      title
      url
      state
      updatedAt
      body
      author { login }
      repository { id nameWithOwner }
      assignees(first: 10) { nodes { login name url } }
      labels(first: 10) { nodes { name } }
    }
    ... on PullRequest {
      id
      number
      title
      url
      state
      isDraft
      updatedAt
      body
      author { login }
      repository { id nameWithOwner }
      assignees(first: 10) { nodes { login name url } }
      labels(first: 10) { nodes { name } }
    }
    ... on DraftIssue {
      id
      title
      body
      updatedAt
      creator { login }
      assignees(first: 10) { nodes { login name url } }
    }
  }
`

const connectionQuery = `
query {
  viewer {
    login
    name
    projectsV2(first: 1) { totalCount }
  }
}
`

const discoverProjectsQuery = `
query {
  viewer {
    login
    name
    projectsV2(first: 20, query: "is:open") {
      nodes { id number title url closed }
    }
    organizations(first: 20) {
      nodes {
        login
        projectsV2(first: 20, query: "is:open") {
          nodes { id number title url closed }
        }
      }
    }
  }
}
`

const projectDetailQuery = `
query($projectId: ID!) {
  node(id: $projectId) {
    ... on ProjectV2 {
      ${projectFieldsFragment}
      items(first: 50) {
        totalCount
        pageInfo { hasNextPage }
        nodes {
          ${itemFieldsFragment}
        }
      }
    }
  }
}
`

const projectItemDetailQuery = `
query($itemId: ID!) {
  viewer { login name }
  node(id: $itemId) {
    ... on ProjectV2Item {
      project {
        ${projectFieldsFragment}
        owner {
          __typename
          ... on User { login }
          ... on Organization { login }
        }
      }
      ${itemFieldsFragment}
    }
  }
}
`

const updateStatusMutation = `
mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
  updateProjectV2ItemFieldValue(
    input: {
      projectId: $projectId
      itemId: $itemId
      fieldId: $fieldId
      value: { singleSelectOptionId: $optionId }
    }
  ) {
    projectV2Item { id }
  }
}
`

const controlChars = (value: string): boolean => Array.from(value).some(ch => ch.charCodeAt(0) < 32 || (ch.charCodeAt(0) >= 127 && ch.charCodeAt(0) <= 159))

function assertGraphQlId(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 512 || controlChars(trimmed))
    throw new Error(`Invalid ${label}`)
  return trimmed
}

function normalizeFields(raw: RawProjectNode['fields']): GhProjectSingleSelectField[] {
  const result: GhProjectSingleSelectField[] = []
  for (const field of raw?.nodes ?? []) {
    if (!field?.id || !field.name || !Array.isArray(field.options))
      continue
    result.push({
      id: field.id,
      name: field.name,
      options: field.options.filter((opt): opt is GhProjectOption => Boolean(opt?.id && opt.name)),
    })
  }
  return result
}

function errorText(error: unknown): string {
  if (!error || typeof error !== 'object')
    return String(error)
  const record = error as { message?: string, stderr?: string, stdout?: string }
  return [record.message, record.stderr, record.stdout].filter(Boolean).join('\n')
}

function isMissingCli(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT')
}

function isUnauthenticatedMessage(message: string): boolean {
  return /gh auth login|not logged into|http 401|bad credentials|authentication required|failed to authenticate/i.test(message)
}

function isMissingScopeMessage(message: string): boolean {
  return /insufficient_scopes|read:project|missing required scopes|token does not have.*project/i.test(message)
}

export const defaultGhRunner: GhCommandRunner = async (args) => {
  const result = await execute('gh', args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30_000,
    shell: false,
  })
  return { stdout: result.stdout, stderr: result.stderr }
}

export interface GhProjectsClient {
  checkConnection: () => Promise<GhConnectionCheck>
  fetchProjectsSnapshot: () => Promise<GhProjectsSnapshot>
  fetchProjectItem: (itemId: string) => Promise<GhProjectItemDetail>
  updateItemStatus: (input: { projectId: string, itemId: string, fieldId: string, optionId: string }) => Promise<void>
}

/** Typed wrapper around local `gh api graphql` calls for GitHub Projects v2. */
export function createGitHubProjectsClient(runGh: GhCommandRunner = defaultGhRunner): GhProjectsClient {
  async function graphql<T>(query: string, variables: Record<string, string> = {}): Promise<T> {
    const args = ['api', 'graphql', '-f', `query=${query}`]
    for (const [key, value] of Object.entries(variables))
      args.push('-f', `${key}=${value}`)
    const { stdout } = await runGh(args)
    const parsed = JSON.parse(stdout) as RawGraphQlResponse<T>
    if (parsed.errors?.length) {
      const messages = parsed.errors.map(err => err.message ?? err.type ?? 'GraphQL error').join('; ')
      if (isMissingScopeMessage(messages))
        throw new Error(`INSUFFICIENT_SCOPES: ${messages}`)
      if (isUnauthenticatedMessage(messages))
        throw new Error(`UNAUTHENTICATED: ${messages}`)
      // Partial responses with data (e.g. an inaccessible org project) still work for readable projects.
      if (!parsed.data)
        throw new Error(messages)
    }
    if (!parsed.data)
      throw new Error('GitHub GraphQL response returned no data.')
    return parsed.data
  }

  async function checkConnection(): Promise<GhConnectionCheck> {
    try {
      const data = await graphql<{ viewer?: GhViewer | null }>(connectionQuery)
      if (!data.viewer?.login)
        return { state: 'unauthenticated' }
      return { state: 'connected', viewer: { login: data.viewer.login, name: data.viewer.name } }
    }
    catch (error) {
      if (isMissingCli(error))
        return { state: 'missing-cli' }
      const message = errorText(error)
      if (isMissingScopeMessage(message))
        return { state: 'missing-scope' }
      if (isUnauthenticatedMessage(message))
        return { state: 'unauthenticated' }
      return { state: 'error', message: message.trim() || 'Unable to reach GitHub.' }
    }
  }

  async function fetchProjectsSnapshot(): Promise<GhProjectsSnapshot> {
    const discovered = await graphql<{
      viewer?: {
        login: string
        name?: string | null
        projectsV2?: { nodes?: Array<RawProjectNode | null> | null } | null
        organizations?: {
          nodes?: Array<{
            login: string
            projectsV2?: { nodes?: Array<RawProjectNode | null> | null } | null
          } | null> | null
        } | null
      } | null
    }>(discoverProjectsQuery)
    if (!discovered.viewer?.login)
      throw new Error('UNAUTHENTICATED: Sign in with gh auth login -s project.')

    const seen = new Set<string>()
    const shells: Array<{ node: RawProjectNode, ownerType: 'user' | 'organization', ownerLogin: string }> = []
    const pushShell = (node: RawProjectNode | null | undefined, ownerType: 'user' | 'organization', ownerLogin: string): void => {
      if (!node || !node.id || node.closed || seen.has(node.id))
        return
      seen.add(node.id)
      shells.push({ node, ownerType, ownerLogin })
    }
    for (const node of discovered.viewer.projectsV2?.nodes ?? [])
      pushShell(node, 'user', discovered.viewer.login)
    for (const org of discovered.viewer.organizations?.nodes ?? []) {
      if (!org?.login)
        continue
      for (const node of org.projectsV2?.nodes ?? [])
        pushShell(node, 'organization', org.login)
    }

    let partial = false
    let failedCount = 0
    let firstError: unknown
    const projects = await Promise.all(shells.map(async ({ node, ownerType, ownerLogin }): Promise<GhProject> => {
      try {
        const detail = await graphql<{ node?: RawProjectNode | null }>(projectDetailQuery, {
          projectId: assertGraphQlId(node.id, 'project ID'),
        })
        const resolved = detail.node ?? node
        const hasNextPage = Boolean(resolved.items?.pageInfo?.hasNextPage)
        if (hasNextPage)
          partial = true
        return {
          id: resolved.id,
          number: resolved.number,
          title: resolved.title,
          url: resolved.url,
          closed: resolved.closed,
          ownerType,
          ownerLogin,
          fields: normalizeFields(resolved.fields),
          items: (resolved.items?.nodes ?? []).filter((item): item is GhProjectItem => Boolean(item?.id && item.content)),
          hasNextPage,
        }
      }
      catch (error) {
        failedCount++
        firstError ??= error
        partial = true
        return {
          id: node.id,
          number: node.number,
          title: node.title,
          url: node.url,
          closed: node.closed,
          ownerType,
          ownerLogin,
          fields: [],
          items: [],
          hasNextPage: false,
        }
      }
    }))
    if (shells.length > 0 && failedCount === shells.length)
      throw firstError

    return {
      viewer: { login: discovered.viewer.login, name: discovered.viewer.name },
      projects,
      partial,
    }
  }

  async function fetchProjectItem(itemId: string): Promise<GhProjectItemDetail> {
    const validItemId = assertGraphQlId(itemId, 'project item ID')
    const data = await graphql<{
      viewer?: GhViewer | null
      node?: (GhProjectItem & {
        project?: (RawProjectNode & {
          owner?: { __typename?: string, login?: string | null } | null
        }) | null
      }) | null
    }>(projectItemDetailQuery, { itemId: validItemId })
    if (!data.viewer?.login)
      throw new Error('UNAUTHENTICATED: Sign in with gh auth login -s project.')
    const node = data.node
    if (!node?.id || !node.project?.id || !node.content)
      throw new Error('GitHub Project item was not found or is inaccessible.')
    const ownerType = node.project.owner?.__typename === 'Organization' ? 'organization' : 'user'
    const ownerLogin = node.project.owner?.login ?? data.viewer.login
    return {
      viewer: { login: data.viewer.login, name: data.viewer.name },
      project: {
        id: node.project.id,
        number: node.project.number,
        title: node.project.title,
        url: node.project.url,
        closed: node.project.closed,
        ownerType,
        ownerLogin,
        fields: normalizeFields(node.project.fields),
      },
      item: {
        id: node.id,
        isArchived: node.isArchived,
        updatedAt: node.updatedAt,
        fieldValues: node.fieldValues,
        content: node.content,
      },
    }
  }

  async function updateItemStatus(input: { projectId: string, itemId: string, fieldId: string, optionId: string }): Promise<void> {
    await graphql(updateStatusMutation, {
      projectId: assertGraphQlId(input.projectId, 'project ID'),
      itemId: assertGraphQlId(input.itemId, 'project item ID'),
      fieldId: assertGraphQlId(input.fieldId, 'status field ID'),
      optionId: assertGraphQlId(input.optionId, 'status option ID'),
    })
  }

  return {
    checkConnection,
    fetchProjectsSnapshot,
    fetchProjectItem,
    updateItemStatus,
  }
}
