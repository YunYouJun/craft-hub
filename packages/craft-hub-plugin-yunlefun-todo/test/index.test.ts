import type { TodoMutation } from '../src/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CraftHubRuntime, startCraftHubServer } from 'craft-hub'
import { afterEach, expect, it, vi } from 'vitest'
import { createYunlefunTodoPlugin, YunleTodoHostAuthError } from '../src'

const listId = '025fbd90-89cb-4be0-a4df-608838680c0c'
const taskId = '00711f77-c47e-8a17-a421-1e1fe6a2d06f'
const captureId = '27d126d3-c608-466b-9d60-c205b38cabd1'
const updatedAt = '2026-11-30T00:00:00.123456+00:00'
const token = 'fixture-access-token'
const refreshToken = 'fixture-refresh-token'
const task = {
  id: taskId,
  kind: 'task',
  version: 1,
  updatedAt,
  deletedAt: null,
  value: {
    title: 'Review design',
    status: 'inProgress',
    listId,
    body: { content: '<b>Imported note</b>', contentType: 'html' },
    checklistItems: [{ title: 'Keep subtasks' }],
    importance: 'high',
    dueDateTime: { dateTime: '2026-12-01T00:00:00.0000000', timeZone: 'China Standard Time' },
    isReminderOn: false,
    reminderDateTime: { dateTime: '2026-12-01T09:00:00', timeZone: 'China Standard Time' },
  },
}

function fixture() {
  const remote = vi.fn<typeof fetch>(async () => Response.json({ lists: [] }))
  let stored: Parameters<NonNullable<Parameters<typeof createYunlefunTodoPlugin>[0]['vault']>['save']>[0] | undefined
  const vault = {
    load: vi.fn(async () => stored),
    save: vi.fn(async (value: NonNullable<typeof stored>) => { stored = value }),
    clear: vi.fn(async () => { stored = undefined }),
  }
  const plugin = () => createYunlefunTodoPlugin({ dataDir: '/unused', vault, fetch: remote })
  const serverPage = (cursor = '0', records: unknown[] = [], hasMore = false) => Response.json({ cursor, records, hasMore })
  const tokens = (uid: string, access = token) => Response.json({ sub: uid, access_token: access, refresh_token: refreshToken, expires_in: 3600 })
  const context = { hostEnvironment: 'local', locale: 'en', confirmed: true } as const
  const provider = plugin().integrationProviders![0]!
  const connect = (input: Record<string, unknown>) => provider.connection!.update(context, input)
  const status = () => provider.connectionStatus(context)

  async function login(uid = 'owner-1') {
    remote.mockResolvedValueOnce(Response.json({ verification_id: 'private-verification-id', is_user: true }))
    remote.mockResolvedValueOnce(Response.json({ verification_token: 'private-verification-token' }))
    remote.mockResolvedValueOnce(tokens(uid))
    remote.mockResolvedValueOnce(Response.json({ sub: uid, nickname: 'Owner' }))
    remote.mockResolvedValueOnce(serverPage())
    await connect({ method: 'send-code', address: 'owner@example.com' })
    return connect({ method: 'verify-code', code: '123456' })
  }
  return { remote, vault, plugin, provider, connect, status, login, context, serverPage, tokens }
}

const temporary: string[] = []
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('exposes a desktop login through the runtime route and rejects unconfirmed and cross-site writes', async () => {
  const { plugin, remote, vault } = fixture()
  const root = await mkdtemp(join(tmpdir(), 'craft-hub-todo-'))
  temporary.push(root)
  const runtime = new CraftHubRuntime({ dataDir: join(root, 'data'), configDir: join(root, 'config'), plugins: [plugin()] })
  const server = await startCraftHubServer({ runtime, port: 0 })
  try {
    const action = (id: string, input: object, confirmed = false, crossSite = false) => fetch(`${server.url}/api/integrations/yunlefun-todo/actions/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(crossSite && { 'sec-fetch-site': 'cross-site' }) },
      body: JSON.stringify({ input, confirmed }),
    })
    const response = await action('connection', { locale: 'zh-CN' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ connected: false, forms: [{ id: 'send-code', openByDefault: true }] })
    expect((await action('connect', { method: 'send-code', address: 'owner@example.com' })).ok).toBe(false)
    expect((await action('connect', { method: 'send-code', address: 'owner@example.com' }, true, true)).status).toBe(403)
    expect((await action('create', { title: 'Do not create' })).ok).toBe(false)
    expect(remote).not.toHaveBeenCalled()
    expect(vault.save).not.toHaveBeenCalled()
    expect((await runtime.projects.add(root)).trust).toBe('untrusted')
    expect(await runtime.store.listRuns()).toEqual([])
  }
  finally {
    await server.close()
    await runtime.close()
  }
})

it('handles an image challenge and verifies account access before storing only the renewable grant', async () => {
  const { remote, vault, connect, serverPage, tokens } = fixture()
  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA=='
  remote.mockResolvedValueOnce(Response.json({ error: 'captcha_required' }, { status: 400 }))
  remote.mockResolvedValueOnce(Response.json({ token: 'private-captcha-token', data: image }))
  const challenge = await connect({ method: 'send-code', address: '13800000000' })
  expect(challenge.forms?.[0]).toMatchObject({ id: 'send-code', challengeImage: image })
  expect(JSON.stringify(challenge)).not.toContain('private-captcha-token')
  remote.mockResolvedValueOnce(Response.json({ captcha_token: 'private-captcha-proof' }))
  remote.mockResolvedValueOnce(Response.json({ verification_id: 'private-verification-id', is_user: true }))
  const pending = await connect({ method: 'send-code', address: '13800000000', captcha: '7XFN' })
  expect(pending.forms?.[0]).toMatchObject({ id: 'verify-code' })
  expect(JSON.stringify(pending)).not.toContain('private-verification-id')
  expect(JSON.parse(String(remote.mock.calls[3]?.[1]?.body))).toEqual({ phone_number: '+86 13800000000', target: 'ANY' })
  expect(remote.mock.calls[3]?.[1]?.headers).toMatchObject({ 'x-captcha-token': 'private-captcha-proof' })
  remote.mockResolvedValueOnce(Response.json({ verification_token: 'private-verification-token' }))
  remote.mockResolvedValueOnce(tokens('owner-1'))
  remote.mockResolvedValueOnce(Response.json({ sub: 'owner-1', nickname: 'Owner' }))
  remote.mockResolvedValueOnce(serverPage())
  const connected = await connect({ method: 'verify-code', code: '123456' })
  expect(connected).toMatchObject({ connected: true, accountLabel: 'Owner', capabilities: { create: true } })
  expect(JSON.stringify(connected)).not.toContain(token)
  expect(vault.save).toHaveBeenCalledExactlyOnceWith({ uid: 'owner-1', label: 'Owner', deviceId: expect.any(String), refresh: refreshToken })
  expect(remote.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
  for (const [url, init] of remote.mock.calls) {
    if (String(url).startsWith('https://todo-api.yunle.fun/'))
      expect(init?.headers).toEqual({ accept: 'application/json', Authorization: `Bearer ${token}` })
  }
})

it('paginates without narrowing cursors, applies tombstones and discards the old account snapshot on disconnect', async () => {
  const { provider, context, remote, login, connect, vault, serverPage } = fixture()
  const account = await login()
  const position = '9007199254740993'
  remote.mockResolvedValueOnce(serverPage(position, [{ id: listId, kind: 'list', version: 1, updatedAt, deletedAt: null, value: { title: 'Design' } }], true))
  remote.mockResolvedValueOnce(serverPage('9007199254740994', [task]))
  const full = await provider.workItems!.list(context, {})
  expect(full.items[0]).toMatchObject({ id: taskId, important: true, dueDate: { timeZone: 'China Standard Time' }, statusCategory: 'active', description: 'Design' })
  expect(full.items[0]?.reminderDate).toBeUndefined()
  expect(full.collections).toEqual([{ id: 'inbox', title: 'Inbox' }, { id: listId, title: 'Design' }])
  expect(String(remote.mock.calls[6]?.[0])).toContain(`cursor=${position}`)
  remote.mockResolvedValueOnce(serverPage('9007199254740995', [{ ...task, version: 2, deletedAt: updatedAt, value: null }]))
  expect((await provider.workItems!.list(context, {})).items).toEqual([])
  const disconnectMethod = account.forms?.[0]?.id ?? ''
  expect(disconnectMethod.startsWith('disconnect:')).toBe(true)
  await expect(connect({ method: 'disconnect' })).rejects.toThrow(/source account changed/)
  expect(vault.clear).not.toHaveBeenCalled()
  await connect({ method: disconnectMethod })
  expect(vault.clear).toHaveBeenCalledOnce()
  await login('owner-2')
  await expect(provider.workItems!.list(context, { captureAccountKey: account.session!.cacheKey })).rejects.toThrow('account changed')
  remote.mockResolvedValueOnce(serverPage())
  expect(await provider.workItems!.list(context, {})).toMatchObject({ currentUser: { id: 'owner-2' }, collections: [{ id: 'inbox' }], items: [] })
  expect(String(remote.mock.calls.findLast(([url]) => String(url).includes('/todos/sync'))?.[0])).toContain('cursor=0')
})

it('retries a 401 with a refreshed credential and retries the same capture across a host restart', async () => {
  const { plugin, provider, context, remote, login, tokens } = fixture()
  const status = await login()
  const capture = { requestId: captureId, accountId: status.session!.cacheKey, listId: 'inbox', title: 'A note', notes: 'plain text', dueDate: '2026-12-01', important: true }
  const received: TodoMutation[] = []
  function receive(init?: RequestInit) {
    const mutation: TodoMutation = JSON.parse(String(init?.body))
    received.push(mutation)
    return mutation
  }
  remote.mockResolvedValueOnce(Response.json({}, { status: 401 }))
  remote.mockResolvedValueOnce(tokens('owner-1', 'fixture-refreshed-token'))
  remote.mockImplementationOnce(async (_url, init) => {
    receive(init)
    throw new Error('Connection dropped after the write')
  })
  await expect(provider.workItems!.create!(context, capture)).rejects.toThrow('temporarily unavailable')
  remote.mockResolvedValueOnce(tokens('owner-1', 'fixture-restored-token'))
  remote.mockImplementationOnce(async (_url, init) => {
    const mutation = receive(init)
    return Response.json({ record: { id: mutation.id, kind: 'task', version: 1, updatedAt, deletedAt: null, value: mutation.value } })
  })
  const restored = plugin().integrationProviders![0]!
  const result = await restored.workItems!.create!(context, capture)
  expect(received[1]).toEqual(received[0])
  expect(received[0]).toMatchObject({ id: captureId, mutationId: captureId, version: 0, value: { importance: 'high', body: { content: 'plain text' } } })
  expect(received[0]?.value).not.toHaveProperty('listId')
  expect(result.sourceRef).toMatchObject({ containerId: 'inbox' })
})

it('requires confirmation and a current personal task before accepting a delete receipt', async () => {
  const { provider, context, remote, login, serverPage } = fixture()
  await login()
  const work = provider.workItems!
  remote.mockResolvedValueOnce(serverPage('1', [task]))
  const item = (await work.list(context, {})).items[0]!
  const input = { sourceRef: item.sourceRef, title: item.title, todoVersion: item.metadata?.todoVersion }
  await expect(work.delete!({ ...context, confirmed: false }, input)).rejects.toThrow()
  await expect(work.delete!(context, { ...input, sourceRef: { ...item.sourceRef, containerId: 'shared:test' } })).rejects.toThrow()
  remote.mockResolvedValueOnce(serverPage('1'))
  await expect(work.delete!(context, { ...input, todoVersion: 0 })).rejects.toThrow('changed in the cloud')
  remote.mockResolvedValueOnce(serverPage('1'))
  remote.mockImplementationOnce(async (_url, init) => {
    expect(JSON.parse(String(init?.body))).toMatchObject({ id: task.id, version: task.version, kind: 'task', value: null })
    return Response.json({ record: { ...task, version: 2, deletedAt: updatedAt, value: null } })
  })
  expect(await work.delete!(context, input)).toMatchObject({ archived: true, status: 'deleted', sourceRef: item.sourceRef })
  remote.mockResolvedValueOnce(serverPage('2'))
  expect((await work.list(context, {})).items).toEqual([])
  expect(remote.mock.calls.filter(([url]) => String(url).endsWith('/mutations'))).toHaveLength(1)
})

it('preserves imported task fields when completing and undoing, and refuses a stale row', async () => {
  const { provider, context, remote, login, serverPage } = fixture()
  await login()
  const work = provider.workItems!
  remote.mockResolvedValueOnce(serverPage('1', [task]))
  const item = (await work.list(context, {})).items[0]!
  const input = { sourceRef: item.sourceRef, todoVersion: item.metadata?.todoVersion }
  const update = (version: number, status: string) => async (_url: URL | RequestInfo, init?: RequestInit) => {
    const mutation: TodoMutation = JSON.parse(String(init?.body))
    expect(mutation.version).toBe(version)
    expect(mutation.value).toMatchObject({ ...task.value, status })
    if (status !== 'completed')
      expect(mutation.value).not.toHaveProperty('completedDateTime')
    return Response.json({ record: { ...task, version: version + 1, value: mutation.value } })
  }
  remote.mockResolvedValueOnce(serverPage('1'))
  remote.mockImplementationOnce(update(1, 'completed'))
  expect(await work.updateStatus!(context, { ...input, statusCategory: 'done' })).toMatchObject({ statusCategory: 'done' })
  remote.mockResolvedValueOnce(serverPage('1'))
  remote.mockImplementationOnce(update(2, 'inProgress'))
  expect(await work.updateStatus!(context, { ...input, statusCategory: 'open', status: 'inProgress' })).toMatchObject({ status: 'inProgress' })
  remote.mockResolvedValueOnce(serverPage('1'))
  await expect(work.updateStatus!(context, { ...input, statusCategory: 'done' })).rejects.toThrow('changed in the cloud')
  expect(remote.mock.calls.filter(([url]) => String(url).endsWith('/mutations'))).toHaveLength(2)
})

it('does not try to open the vault or send requests on a hosted runtime', async () => {
  const { provider, remote, vault } = fixture()
  await expect(provider.connectionStatus({ hostEnvironment: 'hosted' })).rejects.toThrow('local desktop')
  expect(vault.load).not.toHaveBeenCalled()
  expect(remote).not.toHaveBeenCalled()
})

it('uses native hostAuth when supplied, retries 401 once via forceRefresh, isolates account cache, and avoids local OTP vault', async () => {
  const remote = vi.fn<typeof fetch>(async () => Response.json({ lists: [] }))
  const vault = {
    load: vi.fn(),
    save: vi.fn(),
    clear: vi.fn(),
  }
  let signedIn = false
  let reauthRequired = false
  let uid = 'uid-owner-1'
  let sessionId = 'sid-owner-1'
  let displayName = 'Owner One'
  let currentToken = 'initial-access-token'
  let failNextSignOut = false
  let switchOnNextToken: { uid: string, sessionId: string } | undefined

  const hostAuth = {
    getStatus: vi.fn(async () => ({
      signedIn,
      reauthRequired,
      uid: signedIn ? uid : undefined,
      sessionId: signedIn ? sessionId : undefined,
      displayName: signedIn ? displayName : undefined,
      issuer: 'https://auth.yunle.fun/api/auth',
      clientId: 'craft-hub-macos',
      resource: 'https://todo-api.yunle.fun',
      accountLabel: signedIn ? displayName : undefined,
    })),
    getAccessToken: vi.fn(async (options?: { forceRefresh?: boolean, expectedUID?: string, expectedSessionId?: string }) => {
      if (switchOnNextToken) {
        uid = switchOnNextToken.uid
        sessionId = switchOnNextToken.sessionId
        switchOnNextToken = undefined
        throw new YunleTodoHostAuthError('accountChanged')
      }
      if (reauthRequired)
        throw new YunleTodoHostAuthError('reauthRequired')
      if (!signedIn)
        throw new YunleTodoHostAuthError('notAuthenticated')
      if (options?.expectedUID && options.expectedUID !== uid)
        throw new YunleTodoHostAuthError('accountChanged')
      if (options?.expectedSessionId && options.expectedSessionId !== sessionId)
        throw new YunleTodoHostAuthError('accountChanged')
      if (options?.forceRefresh)
        currentToken = 'refreshed-access-token'
      return {
        accessToken: currentToken,
        tokenType: 'Bearer',
        uid,
        sessionId,
        displayName,
        resource: 'https://todo-api.yunle.fun',
      }
    }),
    markReauthRequired: vi.fn(async (options?: { expectedUID?: string, expectedSessionId?: string }) => {
      if ((!options?.expectedUID || options.expectedUID === uid)
        && (!options?.expectedSessionId || options.expectedSessionId === sessionId)) {
        reauthRequired = true
      }
    }),
    signOut: vi.fn(async (options: { expectedUID: string, expectedSessionId: string }) => {
      if (options.expectedUID !== uid || options.expectedSessionId !== sessionId)
        throw new YunleTodoHostAuthError('accountChanged')
      if (failNextSignOut) {
        failNextSignOut = false
        throw new YunleTodoHostAuthError('unavailable')
      }
      signedIn = false
      reauthRequired = false
    }),
  }

  const plugin = createYunlefunTodoPlugin({ dataDir: '/unused', vault, hostAuth, fetch: remote })
  const provider = plugin.integrationProviders![0]!
  const context = { hostEnvironment: 'local', locale: 'en', confirmed: true } as const
  const serverPage = (cursor = '0', records: unknown[] = [], hasMore = false) => Response.json({ cursor, records, hasMore })

  // Signed-out status shows native sign-in guidance with no manual OTP forms and never touches vault.
  const guestStatus = await provider.connectionStatus(context)
  expect(guestStatus).toMatchObject({ connected: false, forms: [] })
  expect(vault.load).not.toHaveBeenCalled()

  // Signed-in status and 401 -> forceRefresh retry works cleanly.
  signedIn = true
  remote.mockResolvedValueOnce(Response.json({ message: 'expired' }, { status: 401 }))
  remote.mockResolvedValueOnce(serverPage('1', [task]))
  const page = await provider.workItems!.list(context, {})
  expect(hostAuth.getAccessToken).toHaveBeenNthCalledWith(1, { forceRefresh: false, expectedUID: 'uid-owner-1', expectedSessionId: 'sid-owner-1' })
  expect(hostAuth.getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true, expectedUID: 'uid-owner-1', expectedSessionId: 'sid-owner-1' })
  expect(page.items).toHaveLength(1)
  expect(hostAuth.signOut).not.toHaveBeenCalled()

  // Switching account during create between status validation and token acquisition must block HTTP mutation!
  const ownerOneAccountHash = (await provider.connectionStatus(context)).session!.cacheKey!
  const callsBeforeSwitch = remote.mock.calls.length
  switchOnNextToken = { uid: 'uid-owner-2', sessionId: 'sid-owner-2' }
  await expect(provider.workItems!.create!(context, {
    requestId: '550e8400-e29b-41d4-a716-446655440001',
    accountId: ownerOneAccountHash,
    listId: 'inbox',
    title: 'Should stay in A',
  })).rejects.toThrow(/source account changed/)
  expect(remote.mock.calls.length).toBe(callsBeforeSwitch)

  // Switching account during 401 retry must also abort with zero second HTTP mutation!
  uid = 'uid-owner-1'
  sessionId = 'sid-owner-1'
  await provider.connectionStatus(context)
  remote.mockResolvedValueOnce(Response.json({ message: 'expired' }, { status: 401 }))
  const callsBeforeRetrySwitch = remote.mock.calls.length
  const baseGetAccessToken = hostAuth.getAccessToken.getMockImplementation()!
  hostAuth.getAccessToken.mockImplementationOnce(baseGetAccessToken).mockImplementationOnce(async () => {
    uid = 'uid-owner-2'
    sessionId = 'sid-owner-2'
    throw new YunleTodoHostAuthError('accountChanged')
  })
  await expect(provider.workItems!.create!(context, {
    requestId: '550e8400-e29b-41d4-a716-446655440002',
    accountId: ownerOneAccountHash,
    listId: 'inbox',
    title: 'Retry must not hit B',
  })).rejects.toThrow(/source account changed/)
  expect(remote.mock.calls.length).toBe(callsBeforeRetrySwitch + 1)

  // Resource mismatch rejects with zero outbound HTTP calls.
  hostAuth.getStatus.mockResolvedValueOnce({
    signedIn: true,
    reauthRequired: false,
    uid: 'uid-owner-2',
    sessionId: 'sid-owner-2',
    displayName: 'Owner Two',
    issuer: 'https://auth.yunle.fun/api/auth',
    clientId: 'craft-hub-macos',
    resource: 'https://other-api.example',
    accountLabel: 'Owner Two',
  })
  const callsBeforeMismatch = remote.mock.calls.length
  await expect(provider.connectionStatus(context)).rejects.toThrow(/resource/i)
  expect(remote.mock.calls.length).toBe(callsBeforeMismatch)

  // Switching to another UID resets cached records cleanly.
  uid = 'uid-owner-2'
  sessionId = 'sid-owner-2'
  displayName = 'Owner Two'
  remote.mockResolvedValueOnce(serverPage('2', []))
  const secondPage = await provider.workItems!.list(context, {})
  expect(secondPage.items).toHaveLength(0)

  // Persistent double-401 keeps connectionStatus disconnected even if markReauthRequired fails, until session changes!
  hostAuth.markReauthRequired.mockRejectedValueOnce(new Error('ipc timeout'))
  remote.mockResolvedValueOnce(Response.json({ message: 'expired' }, { status: 401 }))
  remote.mockResolvedValueOnce(Response.json({ message: 'still expired' }, { status: 401 }))
  await expect(provider.workItems!.list(context, {})).rejects.toThrow(/Sign in/)
  expect(hostAuth.markReauthRequired).toHaveBeenCalledWith(expect.objectContaining({
    expectedUID: 'uid-owner-2',
    expectedSessionId: 'sid-owner-2',
  }))
  const expiredDespiteMarkFailure = await provider.connectionStatus(context)
  expect(expiredDespiteMarkFailure).toMatchObject({ connected: false, forms: [] })

  // A new native session (uid/sessionId changed) clears the sticky local rejection marker.
  sessionId = 'sid-owner-2-reauth'
  const reauthedStatus = await provider.connectionStatus(context)
  expect(reauthedStatus.connected).toBe(true)
  const disconnectMethodTwo = reauthedStatus.forms?.[0]?.id ?? ''
  expect(disconnectMethodTwo.startsWith('disconnect:')).toBe(true)

  // Live-token mismatch: switching UID before submission rejects without calling signOut.
  uid = 'uid-owner-3'
  sessionId = 'sid-owner-3'
  const callsBeforeLiveUidSwitch = hostAuth.signOut.mock.calls.length
  await expect(provider.connection!.update(context, { method: disconnectMethodTwo })).rejects.toThrow(/source account changed/)
  expect(hostAuth.signOut.mock.calls.length).toBe(callsBeforeLiveUidSwitch)

  // Live-token mismatch on same UID with rotated sessionId also rejects without calling signOut.
  const statusThreeInitial = await provider.connectionStatus(context)
  const disconnectMethodThreeInitial = statusThreeInitial.forms?.[0]?.id ?? ''
  expect(disconnectMethodThreeInitial.startsWith('disconnect:')).toBe(true)
  sessionId = 'sid-owner-3-rotated'
  await expect(provider.connection!.update(context, { method: disconnectMethodThreeInitial })).rejects.toThrow(/source account changed/)
  await expect(provider.connection!.update(context, { method: 'disconnect' })).rejects.toThrow(/source account changed/)
  expect(hostAuth.signOut.mock.calls.length).toBe(callsBeforeLiveUidSwitch)

  // Bound disconnect also rejects if native account switches mid-disconnect inside signOut without clearing the new account.
  const statusThreeRotated = await provider.connectionStatus(context)
  const disconnectMethodThreeRotated = statusThreeRotated.forms?.[0]?.id ?? ''
  hostAuth.signOut.mockImplementationOnce(async () => {
    sessionId = 'sid-owner-3-final'
    throw new YunleTodoHostAuthError('accountChanged')
  })
  await expect(provider.connection!.update(context, { method: disconnectMethodThreeRotated })).rejects.toThrow(/source account changed/)
  const statusThreeFinal = await provider.connectionStatus(context)
  expect(statusThreeFinal.connected).toBe(true)

  // Failed sign-out propagates error and retains signed-in state; succeeding sign-out passes expected identity and clears cleanly.
  const disconnectMethodThreeFinal = statusThreeFinal.forms?.[0]?.id ?? ''
  expect(disconnectMethodThreeFinal.startsWith('disconnect:')).toBe(true)
  expect(disconnectMethodThreeFinal).not.toBe(disconnectMethodTwo)
  failNextSignOut = true
  await expect(provider.connection!.update(context, { method: disconnectMethodThreeFinal })).rejects.toThrow()
  const stillConnected = await provider.connectionStatus(context)
  expect(stillConnected.connected).toBe(true)

  const afterDisconnect = await provider.connection!.update(context, { method: disconnectMethodThreeFinal })
  expect(hostAuth.signOut).toHaveBeenLastCalledWith({ expectedUID: 'uid-owner-3', expectedSessionId: 'sid-owner-3-final' })
  expect(afterDisconnect).toMatchObject({ connected: false, forms: [] })
  expect(vault.load).not.toHaveBeenCalled()
  expect(vault.save).not.toHaveBeenCalled()
})

it('checks shared membership before writes, scopes identities, refreshes membership and isolates capture', async () => {
  const { login, provider, remote, serverPage, context } = fixture()
  const account = await login()
  const work = provider.workItems!
  const list = { id: listId, title: 'Team', membershipInstanceId: 'membership', listRevision: '1' }
  const snapshot = {
    list,
    members: [{ uid: 'owner-1', displayName: 'Alice' }, { uid: 'bob', displayName: 'Bob' }],
    tasks: [
      { ...task, value: { ...task.value, tags: ['AI', 'Mac'], assigneeUid: 'bob' } },
      { ...task, id: captureId, value: { ...task.value, assigneeUid: 'owner-1' } },
      { ...task, id: listId, value: null, deletedAt: updatedAt },
    ],
  }
  remote.mockResolvedValueOnce(serverPage('1', [task])).mockResolvedValueOnce(Response.json({ lists: [list] })).mockResolvedValueOnce(Response.json(snapshot))
  const page = await work.list(context, {})
  expect(page.coverage).toBe('complete')
  expect(page.items).toHaveLength(3)
  expect(page.items[1]).toMatchObject({
    tags: ['AI', 'Mac'],
    assignees: [{ id: 'bob', label: 'Bob' }],
    statusUpdateAvailable: true,
    sourceRef: { containerId: `shared:${listId}`, itemId: taskId },
    personalMembership: { relation: 'unknown' },
  })
  expect(page.items[2]?.personalMembership?.relation).toBe('assigned')
  const sourceRef = page.items[1]!.sourceRef!
  const count = remote.mock.calls.length
  await expect(work.updateStatus!(context, { sourceRef, statusCategory: 'done', todoVersion: 1 })).rejects.toThrow()
  await expect(work.get!(context, { sourceRef: { ...sourceRef, accountId: 'bob' } })).rejects.toThrow()
  expect(remote.mock.calls).toHaveLength(count)
  remote.mockResolvedValueOnce(Response.json(snapshot))
  expect(await work.get!(context, { sourceRef })).toEqual(page.items[1])
  remote.mockResolvedValueOnce(serverPage('1')).mockResolvedValueOnce(Response.json({ lists: [list] }))
  expect((await work.list(context, {})).items).toHaveLength(3)
  expect(remote.mock.calls.filter(([url]) => String(url).endsWith('/snapshot'))).toHaveLength(2)
  remote.mockResolvedValueOnce(serverPage('1'))
  expect((await work.list(context, { captureAccountKey: account.session!.cacheKey })).collections).toHaveLength(1)
  remote.mockResolvedValueOnce(serverPage('1')).mockResolvedValueOnce(Response.json({ lists: [{ ...list, membershipInstanceId: 'new' }] })).mockResolvedValueOnce(Response.json({}, { status: 403 }))
  expect(await work.list(context, {})).toMatchObject({ coverage: 'partial', items: [page.items[0]] })
  remote.mockResolvedValueOnce(serverPage('1')).mockResolvedValueOnce(Response.json({ lists: [] }))
  expect(await work.list(context, {})).toMatchObject({ coverage: 'complete', items: [page.items[0]] })
})

it('refreshes shared permissions when an upgrade adds isAdmin without changing list revisions', async () => {
  const { login, provider, remote, serverPage, context } = fixture()
  await login()
  const work = provider.workItems!
  const list = { id: listId, title: 'Team', membershipInstanceId: 'member', listRevision: '1' }
  for (const [isAdmin, canDelete] of [[undefined, undefined], [false, true], [true, true]] as const) {
    const header = { ...list, isAdmin }
    remote.mockResolvedValueOnce(serverPage('1')).mockResolvedValueOnce(Response.json({ lists: [header] })).mockResolvedValueOnce(Response.json({ list: header, members: [], tasks: [{ ...task, canDelete }] }))
    expect((await work.list(context, {})).items[0]?.metadata?.canDelete).toBe(canDelete ?? false)
  }
  expect(remote.mock.calls.filter(([url]) => String(url).endsWith('/snapshot'))).toHaveLength(3)
})

it('checks fresh permissions, membership and versions when writing a shared task', async () => {
  const { login, provider, remote, context } = fixture()
  await login()
  const work = provider.workItems!
  const list = { id: listId, title: 'Team', membershipInstanceId: 'member', listRevision: '5' }
  const value = { title: 'Review', status: 'notStarted', tags: ['bug'], assigneeUid: 'bob', body: { content: 'details' } }
  const row = { ...task, value, canDelete: false }
  const snapshot = () => Response.json({ list, members: [], tasks: [row] })
  const sourceRef = { accountId: 'owner-1', containerId: `shared:${listId}`, itemId: taskId, kind: 'task', instanceId: 'yunlefun-todo', providerId: 'yunlefun-todo' }
  const input = { sourceRef, membershipInstanceId: 'member', title: 'Review', todoVersion: 1, canDelete: true }
  remote.mockResolvedValueOnce(snapshot())
  await expect(work.delete!(context, input)).rejects.toThrow()
  remote.mockResolvedValueOnce(snapshot())
  await expect(work.rename!(context, { ...input, membershipInstanceId: 'old', newTitle: 'Edited' })).rejects.toThrow()
  remote.mockResolvedValueOnce(snapshot()).mockImplementationOnce(async (url, init) => {
    expect(String(url)).toContain(`/shared-lists/${listId}/mutations`)
    const edited = { ...value, title: 'Edited' }
    expect(JSON.parse(String(init?.body))).toMatchObject({ membershipInstanceId: 'member', taskId, expectedVersion: 1, value: edited })
    return Response.json({ task: { ...row, version: 2, value: edited } })
  })
  expect(await work.rename!(context, { ...input, newTitle: 'Edited' })).toMatchObject({ title: 'Edited', sourceRef })
  row.canDelete = true
  remote.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(Response.json({ task: { ...row, version: 2, value: null, deletedAt: updatedAt } }))
  expect(await work.delete!(context, input)).toMatchObject({ archived: true, status: 'deleted', sourceRef })
})
