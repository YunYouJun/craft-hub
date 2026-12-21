import type { GhCommandRunner } from '../src/index'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createGitHubProjectsPlugin } from '../src/index'

function jsonStdout(payload: unknown): { stdout: string, stderr: string } {
  return { stdout: JSON.stringify(payload), stderr: '' }
}

const sampleSnapshot = {
  data: {
    viewer: {
      login: 'octocat',
      name: 'Octo Cat',
      projectsV2: {
        nodes: [{
          id: 'PVT_user_1',
          number: 1,
          title: 'Personal Roadmap',
          url: 'https://github.com/users/octocat/projects/1',
          closed: false,
          fields: {
            nodes: [
              { id: 'F_status', name: 'Status', options: [{ id: 'opt_todo', name: 'Todo' }, { id: 'opt_doing', name: 'In Progress' }, { id: 'opt_done', name: 'Done' }] },
              { id: 'F_priority', name: 'Priority', options: [{ id: 'p_high', name: 'P0' }, { id: 'p_low', name: 'P2' }] },
              { id: 'F_size', name: 'Size', options: [{ id: 's_s', name: 'S' }] },
            ],
          },
          items: {
            totalCount: 2,
            pageInfo: { hasNextPage: false },
            nodes: [
              {
                id: 'PVTI_1',
                isArchived: false,
                updatedAt: '2026-12-20T10:00:00Z',
                fieldValues: {
                  nodes: [
                    { name: 'Todo', optionId: 'opt_todo', field: { id: 'F_status', name: 'Status' } },
                    { name: 'P0', optionId: 'p_high', field: { id: 'F_priority', name: 'Priority' } },
                    { name: 'S', optionId: 's_s', field: { id: 'F_size', name: 'Size' } },
                  ],
                },
                content: {
                  __typename: 'Issue',
                  id: 'I_1',
                  number: 42,
                  title: 'Add board view',
                  url: 'https://github.com/octocat/demo/issues/42',
                  state: 'OPEN',
                  updatedAt: '2026-12-20T10:00:00Z',
                  body: 'Build a clean kanban view.\n\nAccepts status filter.',
                  author: { login: 'octocat' },
                  repository: { id: 'R_1', nameWithOwner: 'octocat/demo' },
                  assignees: { nodes: [] },
                  labels: { nodes: [{ name: 'enhancement' }] },
                },
              },
              {
                id: 'PVTI_2',
                isArchived: false,
                updatedAt: '2026-12-20T11:00:00Z',
                fieldValues: { nodes: [] },
                content: {
                  __typename: 'DraftIssue',
                  id: 'DI_2',
                  title: 'Explore ideas',
                  body: 'Rough draft',
                  updatedAt: '2026-12-20T11:00:00Z',
                  creator: { login: 'octocat' },
                  assignees: { nodes: [] },
                },
              },
            ],
          },
        }],
      },
      organizations: {
        nodes: [{
          login: 'example-org',
          projectsV2: {
            nodes: [{
              id: 'PVT_org_2',
              number: 2,
              title: 'Team Board',
              url: 'https://github.com/orgs/example-org/projects/2',
              closed: false,
              fields: {
                nodes: [
                  { id: 'F_org_status', name: 'Status', options: [{ id: 'org_review', name: 'In Review' }, { id: 'org_done', name: 'Done' }] },
                ],
              },
              items: {
                totalCount: 2,
                pageInfo: { hasNextPage: true },
                nodes: [
                  {
                    id: 'PVTI_3',
                    isArchived: false,
                    updatedAt: '2026-12-20T12:00:00Z',
                    fieldValues: { nodes: [{ name: 'In Review', optionId: 'org_review', field: { id: 'F_org_status', name: 'Status' } }] },
                    content: {
                      __typename: 'PullRequest',
                      id: 'PR_3',
                      number: 7,
                      title: 'Refine API',
                      url: 'https://github.com/example-org/api/pull/7',
                      state: 'OPEN',
                      isDraft: false,
                      updatedAt: '2026-12-20T12:00:00Z',
                      body: 'PR body',
                      author: { login: 'teammate' },
                      repository: { id: 'R_2', nameWithOwner: 'example-org/api' },
                      assignees: { nodes: [{ login: 'octocat', name: 'Octo Cat', url: 'https://github.com/octocat' }] },
                      labels: { nodes: [] },
                    },
                  },
                  {
                    id: 'PVTI_4',
                    isArchived: false,
                    updatedAt: '2026-12-20T13:00:00Z',
                    fieldValues: { nodes: [{ name: 'Done', optionId: 'org_done', field: { id: 'F_org_status', name: 'Status' } }] },
                    content: {
                      __typename: 'Issue',
                      id: 'I_4',
                      number: 9,
                      title: 'Someone else task',
                      url: 'https://github.com/example-org/api/issues/9',
                      state: 'CLOSED',
                      updatedAt: '2026-12-20T13:00:00Z',
                      body: 'Done body',
                      author: { login: 'teammate' },
                      repository: { id: 'R_2', nameWithOwner: 'example-org/api' },
                      assignees: { nodes: [{ login: 'teammate', name: 'Team Mate' }] },
                      labels: { nodes: [] },
                    },
                  },
                ],
              },
            }],
          },
        }],
      },
    },
  },
}

function sampleItemDetail(optionId = 'opt_todo', optionName = 'Todo'): unknown {
  return {
    data: {
      viewer: { login: 'octocat', name: 'Octo Cat' },
      node: {
        id: 'PVTI_1',
        isArchived: false,
        updatedAt: '2026-12-20T10:00:00Z',
        project: {
          id: 'PVT_user_1',
          number: 1,
          title: 'Personal Roadmap',
          url: 'https://github.com/users/octocat/projects/1',
          closed: false,
          owner: { __typename: 'User', login: 'octocat' },
          fields: {
            nodes: [
              { id: 'F_status', name: 'Status', options: [{ id: 'opt_todo', name: 'Todo' }, { id: 'opt_doing', name: 'In Progress' }, { id: 'opt_done', name: 'Done' }] },
            ],
          },
        },
        fieldValues: { nodes: [{ name: optionName, optionId, field: { id: 'F_status', name: 'Status' } }] },
        content: {
          __typename: 'Issue',
          id: 'I_1',
          number: 42,
          title: 'Add board view',
          url: 'https://github.com/octocat/demo/issues/42',
          state: 'OPEN',
          updatedAt: '2026-12-20T10:00:00Z',
          body: 'Line 1\n\nLine 2 full body',
          author: { login: 'octocat' },
          repository: { id: 'R_1', nameWithOwner: 'octocat/demo' },
          assignees: { nodes: [] },
          labels: { nodes: [{ name: 'enhancement' }] },
        },
      },
    },
  }
}

describe('github-projects host plugin', () => {
  it('classifies connection states cleanly', async () => {
    const missing = createGitHubProjectsPlugin({
      runGh: async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }) },
    })
    expect(await missing.integrationProviders![0]!.connectionStatus({})).toEqual({
      connected: false,
      message: 'Install the GitHub CLI (gh) and run gh auth login -s project.',
    })

    const unauth = createGitHubProjectsPlugin({
      runGh: async () => { throw new Error('To get started with GitHub CLI, please run: gh auth login') },
    })
    expect(await unauth.integrationProviders![0]!.connectionStatus({})).toEqual({
      connected: false,
      message: 'Sign in to GitHub with gh auth login -s project to load your Projects.',
    })

    const noScope = createGitHubProjectsPlugin({
      runGh: async () => jsonStdout({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'missing required scopes [read:project]' }] }),
    })
    expect(await noScope.integrationProviders![0]!.connectionStatus({})).toEqual({
      connected: false,
      message: 'Grant project scope with gh auth refresh -s project to read and update Projects.',
    })

    const connected = createGitHubProjectsPlugin({
      runGh: async () => jsonStdout({ data: { viewer: { login: 'octocat', name: 'Octo Cat' } } }),
    })
    expect(await connected.integrationProviders![0]!.connectionStatus({})).toEqual({
      connected: true,
      accountLabel: 'Octo Cat (@octocat)',
      session: {
        cacheKey: createHash('sha256').update('octocat').digest('hex'),
        cacheReads: true,
      },
      links: [{ title: 'GitHub Projects', url: 'https://github.com/octocat?tab=projects' }],
    })
  })

  it('lists personal and org projects with status order, membership, and keyword search', async () => {
    const userProject = sampleSnapshot.data.viewer.projectsV2.nodes[0]!
    const orgProject = sampleSnapshot.data.viewer.organizations.nodes[0]!.projectsV2.nodes[0]!
    const runGh = vi.fn<GhCommandRunner>(async (args) => {
      if (args.includes('p0=PVT_user_1') && args.includes('p1=PVT_org_2'))
        return jsonStdout({ data: { p0: userProject, p1: orgProject } })
      if (args.includes('projectId=PVT_user_1'))
        return jsonStdout({ data: { node: userProject } })
      if (args.includes('projectId=PVT_org_2'))
        return jsonStdout({ data: { node: orgProject } })
      return jsonStdout({
        data: {
          viewer: {
            login: 'octocat',
            name: 'Octo Cat',
            projectsV2: { nodes: [{ id: userProject.id, number: userProject.number, title: userProject.title, url: userProject.url, closed: false }] },
            organizations: { nodes: [{ login: 'example-org', projectsV2: { nodes: [{ id: orgProject.id, number: orgProject.number, title: orgProject.title, url: orgProject.url, closed: false }] } }] },
          },
        },
      })
    })
    const plugin = createGitHubProjectsPlugin({ runGh })
    const adapter = plugin.integrationProviders![0]!.workItems!

    const page = await adapter.list({ integrationId: 'github-projects', locale: 'en' }, {})
    // Discover + 1 batched detail call for both projects.
    expect(runGh).toHaveBeenCalledTimes(2)
    expect(page.currentUser).toEqual({ id: 'octocat', label: 'Octo Cat' })
    expect(page.coverage).toBe('partial')
    expect(page.collections).toEqual([
      { id: 'PVT_user_1', title: 'Personal Roadmap' },
      { id: 'PVT_org_2', title: 'example-org / Team Board' },
    ])
    expect(page.items).toHaveLength(4)

    const issue = page.items[0]!
    expect(issue.sourceRef).toEqual({
      providerId: 'github-projects',
      instanceId: 'github-projects',
      accountId: 'octocat',
      containerId: 'repo:octocat/demo',
      kind: 'issue',
      itemId: 'PVTI_1',
    })
    expect(issue.personalMembership).toEqual({ accountId: 'octocat', relation: 'owned' })
    expect(issue.priority).toEqual({ label: 'P0', tone: 'danger' })
    expect(issue.status).toBe('opt_todo')
    expect(issue.statusLabel).toBe('Todo')
    expect(issue.statusCategory).toBe('open')
    expect(issue.metadata?.statusOrder).toBe(JSON.stringify([
      { id: 'opt_todo', name: 'Todo' },
      { id: 'opt_doing', name: 'In Progress' },
      { id: 'opt_done', name: 'Done' },
    ]))

    const draft = page.items[1]!
    expect(draft.sourceRef?.kind).toBe('draft')
    expect(draft.status).toBe('__none__')
    expect(draft.statusLabel).toBe('No Status')

    const pr = page.items[2]!
    expect(pr.sourceRef?.kind).toBe('pull-request')
    expect(pr.personalMembership).toEqual({ accountId: 'octocat', relation: 'assigned' })
    expect(pr.statusCategory).toBe('review')

    const other = page.items[3]!
    expect(other.personalMembership).toEqual({ accountId: 'octocat', relation: 'unknown' })
    expect(other.statusCategory).toBe('done')

    const searched = await adapter.search({ integrationId: 'github-projects', locale: 'en' }, { keyword: 'refine' })
    expect(searched.items.map(item => item.id)).toEqual(['PVTI_3'])
  })

  it('returns full body on get, excludes current status in transitions, and requires confirmation on update', async () => {
    const runGh = vi.fn<GhCommandRunner>(async (args) => {
      const joined = args.join(' ')
      if (joined.includes('updateProjectV2ItemFieldValue'))
        return jsonStdout({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'PVTI_1' } } } })
      if (runGh.mock.calls.some(call => call.join(' ').includes('updateProjectV2ItemFieldValue')))
        return jsonStdout(sampleItemDetail('opt_doing', 'In Progress'))
      return jsonStdout(sampleItemDetail('opt_todo', 'Todo'))
    })
    const plugin = createGitHubProjectsPlugin({ runGh })
    const adapter = plugin.integrationProviders![0]!.workItems!

    const detail = await adapter.get!({ integrationId: 'github-projects' }, { itemId: 'PVTI_1' })
    expect(detail.description).toBe('Line 1\n\nLine 2 full body')

    const transitionPage = await adapter.transitions!({ integrationId: 'github-projects' }, { itemId: 'PVTI_1' })
    expect(transitionPage).toEqual({
      currentStatus: 'opt_todo',
      transitions: [
        { id: 'opt_doing', title: 'In Progress', fromStatus: 'opt_todo', toStatus: 'opt_doing', requiredFields: [] },
        { id: 'opt_done', title: 'Done', fromStatus: 'opt_todo', toStatus: 'opt_done', requiredFields: [] },
      ],
    })

    await expect(adapter.updateStatus!({ integrationId: 'github-projects', confirmed: false }, { itemId: 'PVTI_1', status: 'opt_doing' })).rejects.toThrow('Confirm')

    const updated = await adapter.updateStatus!({ integrationId: 'github-projects', confirmed: true }, { itemId: 'PVTI_1', transitionId: 'opt_doing', status: 'opt_doing' })
    expect(updated.status).toBe('opt_doing')
    expect(updated.statusLabel).toBe('In Progress')
    expect(updated.statusCategory).toBe('active')

    // get + transitions shared 1 cached fetchProjectItem, then updateStatus ran mutation + fresh get.
    const itemFetches = runGh.mock.calls.filter(call => call[0].includes('itemId=PVTI_1') && !call[0].join(' ').includes('updateProjectV2ItemFieldValue'))
    expect(itemFetches).toHaveLength(2)

    const [mutationArgs] = runGh.mock.calls.find(call => call[0].join(' ').includes('updateProjectV2ItemFieldValue'))!
    expect(mutationArgs).toContain('projectId=PVT_user_1')
    expect(mutationArgs).toContain('itemId=PVTI_1')
    expect(mutationArgs).toContain('fieldId=F_status')
    expect(mutationArgs).toContain('optionId=opt_doing')
  })

  it('classifies deprecated statuses as cancelled so they do not rank in Today Focus', async () => {
    const plugin = createGitHubProjectsPlugin({
      runGh: async () => jsonStdout(sampleItemDetail('opt_deprecated', 'Deprecated')),
    })
    const adapter = plugin.integrationProviders![0]!.workItems!
    const detail = await adapter.get!({ integrationId: 'github-projects' }, { itemId: 'PVTI_1' })
    expect(detail.statusCategory).toBe('cancelled')
  })
})
