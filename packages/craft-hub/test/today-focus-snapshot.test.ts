import type { IntegrationConnectionForm, IntegrationConnectionStatus, IntegrationEntityPage, ResolvedIntegrationContribution } from '../src/integrations'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { homeWorkSources } from '../src/home-work-sources'
import { CraftHubRuntime } from '../src/runtime'
import { startCraftHubServer } from '../src/server'
import { focusCandidates, rankTodayFocus } from '../src/today-focus'
import { todayFocusSnapshot } from '../src/today-focus-snapshot'
import { personalActiveWork } from '../src/work-items'

const fixtures: { root: string, runtime: CraftHubRuntime }[] = []
afterEach(async () => {
  for (const { root, runtime } of fixtures.splice(0)) {
    await runtime.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function fixture(session?: IntegrationConnectionStatus['session']) {
  const root = await mkdtemp(join(tmpdir(), 'craft-hub-today-focus-'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'test', scripts: { hello: 'node -e "console.log(1)"' } }))
  let connected = true
  let fail = false
  const forms: IntegrationConnectionForm[] = [{ id: 'oauth', title: 'Account', submitLabel: 'Connect', fields: [] }]
  const connect = vi.fn(async (): Promise<IntegrationConnectionStatus> => ({ connected: false, authorizationUrl: 'https://example.com/?state=private-state' }))
  const page: IntegrationEntityPage = {
    currentUser: { id: 'me' },
    coverage: 'partial',
    nextCursor: 'next-private-cursor',
    items: [
      { id: 'urgent', title: 'Review proposal', url: 'https://example.com/tasks/urgent', important: true, statusCategory: 'open', assignees: [{ id: 'me', label: 'Me' }] },
      { id: 'done', title: 'Completed', statusCategory: 'done', assignees: [{ id: 'me', label: 'Me' }] },
      { id: 'other', title: 'Another account', assignees: [{ id: 'other', label: 'Other' }] },
    ],
  }
  const list = vi.fn(async () => {
    if (fail)
      throw new Error('Private provider diagnostic')
    return structuredClone(page)
  })
  const write = vi.fn(async () => ({ id: 'urgent', title: 'Updated' }))
  const runtime = new CraftHubRuntime({ dataDir: join(root, 'data'), configDir: join(root, 'config'), plugins: [{
    id: 'fixture',
    integrations: [{ id: 'tasks', provider: { id: 'tasks', requires: '^1.0.0' }, actions: [
      { id: 'connect', title: 'Connect', operation: 'connection.update', effect: 'local-write', confirmation: 'always' },
      { id: 'status', title: 'Status', operation: 'connection.status', effect: 'remote-read', confirmation: 'never' },
      { id: 'list', title: 'Tasks', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never' },
      { id: 'update', title: 'Update', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always' },
    ], views: [{ id: 'todos', title: 'Todos', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global', blocks: [
      { id: 'status', type: 'connection-status', actionId: 'status' },
      { id: 'list', type: 'entity-list', actionId: 'list', input: { query: 'private-source-query' } },
    ] }] }],
    integrationProviders: [{ id: 'tasks', apiVersion: '1.0.0', connectionStatus: async () => ({ connected, forms, session }), connection: {
      update: connect,
      complete: async () => {
        connected = true
        return { connected }
      },
    }, workItems: {
      list,
      search: async () => ({ items: [] }),
      updateStatus: write,
    } }],
  }] })
  fixtures.push({ root, runtime })
  return { root, runtime, list, write, page, forms, connect, disconnect: () => connected = false, offline: () => fail = true }
}

it('shares web ranking and personal-account filtering while keeping source inputs and cursors out of the snapshot', async () => {
  const f = await fixture()
  const now = Date.parse('2026-10-22T00:00:00Z')
  const project = await f.runtime.addProject(f.root)
  const command = (await f.runtime.capabilities(project.id)).find(item => item.kind === 'command')!
  const snapshot = await todayFocusSnapshot(f.runtime, 'en', now)
  expect(snapshot).toMatchObject({ version: 1, sourceCount: 1, total: 1, sources: [{ state: 'loaded', complete: false, cached: false, count: 1 }], items: [{ title: 'Review proposal', path: '/integrations/tasks/todos', reasons: ['Marked important'] }] })
  const source = homeWorkSources((await f.runtime.integrationContributions()).integrations, 'en')[0]!
  const webRanked = rankTodayFocus(personalActiveWork(f.page).map(item => ({ item, source })), now, false)
  expect(snapshot.items.map(item => item.title)).toEqual(webRanked.map(entry => entry.item.title))
  expect(snapshot.candidates[0]!.reasons).toEqual(focusCandidates(webRanked)[0]!.reasons)
  expect(snapshot.items[0]!.key).toBe(snapshot.candidates[0]!.key)
  expect(snapshot.items[0]!.key).toMatch(/^[a-f0-9]{64}$/)
  expect(snapshot.items[0]).toMatchObject({ sourceKey: snapshot.sources[0]!.key, statusCategory: 'open' })
  expect(snapshot.sources[0]!.browser).toMatchObject({ projectMode: false, items: [{ title: 'Review proposal', categories: ['important'] }] })
  expect(snapshot.sources[0]!.browser!.items[0]!.key).toMatch(/^[a-f0-9]{64}$/)
  expect(snapshot.items[0]!.actionTarget).toMatchObject({ integrationId: 'tasks', readOnly: false, item: { id: 'urgent', url: 'https://example.com/tasks/urgent', statusCategory: 'open' } })
  expect(snapshot.items[0]!.url).toBe('https://example.com/tasks/urgent')
  expect(snapshot.items[0]!.actionTarget).toEqual(snapshot.sources[0]!.browser!.items[0]!.actionTarget)
  expect(snapshot.candidates[0]).not.toHaveProperty('actionTarget')
  expect(JSON.stringify(snapshot)).not.toMatch(/private-source-query|next-private-cursor|Another account|Completed/)
  expect(f.list).toHaveBeenCalledTimes(1)
  expect(f.write).not.toHaveBeenCalled()
  expect((await f.runtime.projects.get(project.id)).trust).toBe('untrusted')
  await expect(f.runtime.run(project.id, command.id)).rejects.toThrow('untrusted')
})

it('does not read a disconnected source and does not retain a previous account snapshot after disconnect', async () => {
  const f = await fixture()
  expect((await todayFocusSnapshot(f.runtime, 'en')).total).toBe(1)
  f.disconnect()
  const snapshot = await todayFocusSnapshot(f.runtime, 'en')
  expect(snapshot).toMatchObject({ total: 0, items: [], candidates: [], sources: [{ state: 'disconnected', count: 0 }] })
  expect(snapshot.sources[0]!.browser).toBeUndefined()
  expect(f.list).toHaveBeenCalledTimes(1)
  expect(f.connect).not.toHaveBeenCalled()
})

it('offers a shortcut only on a live snapshot with one unambiguous fieldless OAuth form', async () => {
  const f = await fixture()
  f.disconnect()
  const shortcut = async (cacheOnly = false) => (await todayFocusSnapshot(f.runtime, 'en', Date.now(), { cacheOnly })).sources[0]!.oauth
  expect(await shortcut(true)).toBeUndefined()
  const form = f.forms[0]!
  f.forms.push(form)
  expect(await shortcut()).toBeUndefined()
  f.forms.pop()
  form.fields.push({ id: 'account', label: 'Account', type: 'text' })
  expect(await shortcut()).toBeUndefined()
  expect(f.connect).not.toHaveBeenCalled()
})

it('exposes only an expired grant shortcut on Home and returns a scan solely to the confirmed request', async () => {
  const f = await fixture({ renewal: 'failed' })
  f.disconnect()
  const form = f.forms[0]!
  form.id = 'qr-code'
  const challengeImage = 'data:image/png;base64,aW1hZ2U='
  const challengeExpiresAt = new Date(Date.now() + 60_000).toISOString()
  f.connect.mockResolvedValue({ connected: false, forms: [{ ...form, challengeImage, challengeExpiresAt }] })
  const today = () => todayFocusSnapshot(f.runtime, 'zh-CN')
  expect((await todayFocusSnapshot(f.runtime, 'zh-CN', Date.now(), { cacheOnly: true })).sources[0]!.oauth).toBeUndefined()
  f.forms.push({ ...form, id: 'oauth' })
  expect((await today()).sources[0]!.oauth).toBeUndefined()
  f.forms.pop()
  const shortcut = (await today()).sources[0]!.oauth!
  expect(shortcut).toMatchObject({ action: 'connect', status: 'status', method: 'qr-code', reauthorize: true })
  const input = { method: shortcut.method, locale: 'zh-CN' }
  const options = { integrationId: 'tasks', actionId: shortcut.action, reviewedConnection: shortcut.revision, input }
  await expect(f.runtime.invokeIntegrationAction(options)).rejects.toThrow()
  await expect(f.runtime.invokeIntegrationAction({ ...options, confirmed: true, input: { ...input, method: 'oauth' } })).rejects.toThrow()
  expect(f.connect).not.toHaveBeenCalled()
  const app = await startCraftHubServer({ port: 0, runtime: f.runtime })
  try {
    const web = await fetch(`${app.url}/api/integrations/tasks/actions/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { locale: 'zh-CN' } }),
    })
    expect(web.headers.get('cache-control')).toContain('no-store')
    expect(await web.json()).toMatchObject({ connected: false, reviewRevision: shortcut.revision, forms: [{ id: 'qr-code' }] })
    const response = await fetch(`${app.url}/api/integrations/tasks/actions/connect?presentation=workbench-v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmed: true, input, reviewedConnection: shortcut.revision, reviewedAction: { operation: 'connection.update', effect: 'local-write' } }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(await response.json()).toMatchObject({ kind: 'connection', connection: { forms: [{ challengeImage, challengeExpiresAt }] } })
    form.challengeExpiresAt = challengeExpiresAt
    expect(JSON.stringify(await today())).not.toContain(challengeImage)
    form.challengeImage = challengeImage
    expect((await today()).sources[0]!.state).toBe('error')
    expect(f.connect).toHaveBeenCalledOnce()
  }
  finally {
    await app.close()
  }
})

it('binds explicit OAuth approval to the current form and a single browser return', async () => {
  const f = await fixture()
  f.disconnect()
  const snapshot = await todayFocusSnapshot(f.runtime, 'en')
  expect(JSON.stringify(snapshot)).not.toContain('private-state')
  const oauth = snapshot.sources[0]!.oauth!
  expect(oauth).toEqual({ action: 'connect', status: 'status', revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  const start = () => f.runtime.invokeIntegrationAction({
    integrationId: 'tasks',
    actionId: oauth.action,
    confirmed: true,
    reviewedConnection: oauth.revision,
    reviewedAction: { operation: 'connection.update', effect: 'local-write' },
    input: { method: 'oauth', locale: 'en' },
    callbackUrl: 'http://127.0.0.1/api/integrations/tasks/callback',
  })
  f.forms[0]!.title = 'Changed'
  await expect(start()).rejects.toThrow()
  expect(f.connect).not.toHaveBeenCalled()
  f.forms[0]!.title = 'Account'
  await expect(start()).resolves.toMatchObject({ authorizationUrl: expect.any(String) })
  await expect(f.runtime.completeIntegrationConnection('tasks', { state: 'wrong' })).rejects.toThrow()
  await f.runtime.completeIntegrationConnection('tasks', { state: 'private-state', code: 'ok' })
  await expect(f.runtime.completeIntegrationConnection('tasks', { state: 'private-state' })).rejects.toThrow()
  f.disconnect()
  await start()
  const expired = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000)
  try {
    await expect(f.runtime.completeIntegrationConnection('tasks', { state: 'private-state', code: 'ok' })).rejects.toThrow()
  }
  finally {
    expired.mockRestore()
  }
  expect(f.list).not.toHaveBeenCalled()
})

it('reports unavailable sources without leaking provider errors or treating them as complete empty results', async () => {
  const f = await fixture()
  f.offline()
  const snapshot = await todayFocusSnapshot(f.runtime, 'zh-CN')
  expect(snapshot).toMatchObject({ total: 0, sources: [{ state: 'error', complete: false }] })
  expect(JSON.stringify(snapshot)).not.toContain('Private provider diagnostic')
})

it('bounds source reads and concurrency, and retains a visible scope count for omitted sources', async () => {
  const contributions = Array.from({ length: 45 }, (_, index): ResolvedIntegrationContribution => ({
    id: `source-${index}`,
    pluginId: 'fixture',
    source: 'host:fixture',
    provider: { id: 'tasks', requires: '^1.0.0' },
    providerVersion: '1.0.0',
    actions: [{ id: 'list', title: 'List', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' }],
    views: [{ id: 'tasks', title: 'Tasks', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global', blocks: [{ id: 'items', type: 'entity-list', actionId: 'list' }] }],
  }))
  let active = 0
  let peak = 0
  const invoke = vi.fn(async () => {
    active++
    peak = Math.max(active, peak)
    await new Promise(resolve => setTimeout(resolve, 1))
    active--
    return { items: [], coverage: 'complete' as const }
  })
  const snapshot = await todayFocusSnapshot({ integrationContributions: async () => ({ integrations: contributions, diagnostics: [] }), invokeIntegrationAction: invoke }, 'en')
  expect(snapshot.sourceCount).toBe(45)
  expect(snapshot.sources).toHaveLength(40)
  expect(invoke).toHaveBeenCalledTimes(40)
  expect(peak).toBe(4)
})

it('refreshes the native work list after the browser returns to the local API', async () => {
  const f = await fixture()
  f.disconnect()
  const app = await startCraftHubServer({ port: 0, runtime: f.runtime })
  try {
    const today = () => fetch(`${app.url}/api/workbench/today?locale=en`).then(response => response.json())
    const { action, status, revision } = (await today()).sources[0].oauth
    const invoke = async (id: string, body: object) => {
      const response = await fetch(`${app.url}/api/integrations/tasks/actions/${id}?presentation=workbench-v1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    const start = await invoke(action, {
      confirmed: true,
      reviewedAction: { operation: 'connection.update', effect: 'local-write' },
      reviewedConnection: revision,
      input: { method: 'oauth', locale: 'en' },
    })
    expect(start).toMatchObject({ kind: 'connection', connection: { connected: false } })
    const state = new URL(start.connection.authorizationUrl).searchParams.get('state')
    const callback = await fetch(`${app.url}/api/integrations/tasks/callback?state=${state}&code=ok`)
    expect(callback.status).toBe(200)
    expect(callback.headers.get('cache-control')).toBe('no-store')
    expect(callback.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await callback.text()).not.toContain('private-state')
    expect(await invoke(status, {
      reviewedAction: { operation: 'connection.status', effect: 'remote-read' },
      input: { locale: 'en' },
    })).toMatchObject({ kind: 'connection', connection: { connected: true } })
    expect(await today()).toMatchObject({ sources: [{ state: 'loaded' }], total: 1 })
  }
  finally { await app.close() }
})

it('serves the same readonly projection over the public API and rejects invalid locales', async () => {
  const f = await fixture()
  const app = await startCraftHubServer({ port: 0, runtime: f.runtime })
  try {
    const response = await fetch(`${app.url}/api/workbench/today?locale=zh-CN`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ version: 1, assistantAvailable: f.runtime.workAssistant.status().available, items: [{ reasons: ['已标记重要'] }] })
    expect((await fetch(`${app.url}/api/workbench/today?locale=unsupported`)).status).toBe(400)
    expect((await fetch(`${app.url}/api/workbench/today?cache=invalid`)).status).toBe(400)
    const cachedOnly = await fetch(`${app.url}/api/workbench/today?locale=zh-CN&cache=only`)
    expect(cachedOnly.status).toBe(200)
    expect(await cachedOnly.json()).toMatchObject({ version: 1, total: 0, sources: [{ state: 'loaded', cached: true }] })
    expect(f.list).toHaveBeenCalledTimes(1)
    expect(f.write).not.toHaveBeenCalled()
  }
  finally { await app.close() }
})

it('notifies a host cache only for an authorized requested snapshot and isolates cache failures', async () => {
  const f = await fixture()
  const observed = vi.fn(async () => {
    throw new Error('Private export path failed')
  })
  const app = await startCraftHubServer({ port: 0, runtime: f.runtime, authorizeRequest: request => request.headers.authorization === 'Bearer fixture', onTodayFocusSnapshot: observed })
  try {
    expect((await fetch(`${app.url}/api/workbench/today`)).status).toBe(403)
    expect(observed).not.toHaveBeenCalled()
    const response = await fetch(`${app.url}/api/workbench/today`, { headers: { authorization: 'Bearer fixture' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ version: 1, total: 1 })
    expect(observed).toHaveBeenCalledTimes(1)
    expect(f.list).toHaveBeenCalledTimes(1)
    expect(f.write).not.toHaveBeenCalled()
  }
  finally { await app.close() }
})

it('invalidates observers after attempted writes, never discovery or denied confirmation, and releases listeners', async () => {
  const f = await fixture()
  const changed = vi.fn()
  const stop = f.runtime.onIntegrationsChanged(changed)
  await todayFocusSnapshot(f.runtime, 'en')
  const action = { integrationId: 'tasks', actionId: 'update', input: { itemId: 'urgent', statusCategory: 'done' } }
  await expect(f.runtime.invokeIntegrationAction(action)).rejects.toThrow(/confirmation/i)
  expect(changed).not.toHaveBeenCalled()
  const brokenObserver = f.runtime.onIntegrationsChanged(() => {
    throw new Error('Observer failed')
  })
  await f.runtime.invokeIntegrationAction({ ...action, confirmed: true })
  expect(changed).toHaveBeenCalledExactlyOnceWith('tasks')
  f.write.mockRejectedValueOnce(new Error('Provider failed'))
  await expect(f.runtime.invokeIntegrationAction({ ...action, confirmed: true })).rejects.toThrow('Provider failed')
  expect(changed).toHaveBeenCalledTimes(2)
  stop()
  brokenObserver()
  await f.runtime.invokeIntegrationAction({ ...action, confirmed: true })
  expect(changed).toHaveBeenCalledTimes(2)
})

it('deduplicates connection checks across multiple views of the same integration', async () => {
  const connectionStatus = vi.fn(async () => ({ connected: true }))
  const list = vi.fn(async () => ({ currentUser: { id: 'me' }, items: [], coverage: 'complete' as const }))
  const contribution: ResolvedIntegrationContribution = {
    id: 'multi-view',
    pluginId: 'fixture',
    source: 'host:fixture',
    provider: { id: 'tasks', requires: '^1.0.0' },
    providerVersion: '1.0.0',
    actions: [
      { id: 'status', title: 'Status', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
      { id: 'list-a', title: 'List A', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
      { id: 'list-b', title: 'List B', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
    ],
    views: [
      { id: 'view-a', title: 'Tasks', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global', blocks: [
        { id: 'status', type: 'connection-status', actionId: 'status' },
        { id: 'items-a', title: 'A', type: 'entity-list', actionId: 'list-a' },
      ] },
      { id: 'view-b', title: 'Tasks', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global', blocks: [
        { id: 'status', type: 'connection-status', actionId: 'status' },
        { id: 'items-b', title: 'B', type: 'entity-list', actionId: 'list-b' },
      ] },
    ],
  }
  const invoke = vi.fn(async (options: { actionId: string }) => {
    if (options.actionId === 'status')
      return connectionStatus()
    return list()
  })
  const snapshot = await todayFocusSnapshot(
    { integrationContributions: async () => ({ integrations: [contribution], diagnostics: [] }), invokeIntegrationAction: invoke },
    'en',
  )
  expect(snapshot.sources).toHaveLength(2)
  expect(connectionStatus).toHaveBeenCalledTimes(1)
  expect(list).toHaveBeenCalledTimes(2)
})
