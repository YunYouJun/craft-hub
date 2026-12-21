import type { CraftHubPlugin, IntegrationConnectionStatus, IntegrationEntity, IntegrationEntityPage, IntegrationEntityQuery, IntegrationProviderContext } from 'craft-hub'
import type { ActiveTask, SharedSnapshot, TodoCredential, TodoMutation, TodoRecord } from './client'
import type { TodoCredentialVault } from './vault'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createTodoClient, dateTime, OFFICIAL_TODO_RESOURCE, recordId, statuses, TodoRequestError } from './client'
import { createTodoVault } from './vault'

export { OFFICIAL_TODO_RESOURCE }

const id = 'yunlefun-todo'
const inbox = 'inbox'
const copy = (context: IntegrationProviderContext, zh: string, en: string): string => context.locale === 'zh-CN' ? zh : en
const statusLabels = {
  notStarted: ['未开始', 'Not started'],
  inProgress: ['进行中', 'In progress'],
  waitingOnOthers: ['等待他人', 'Waiting on others'],
  deferred: ['暂缓', 'Deferred'],
  completed: ['已完成', 'Completed'],
} as const
const changed = 'This task changed in the cloud. Refresh and review it again.'
const signIn = 'Sign in to YunLeFun to sync your tasks.'
const captchaErrors = ['captcha_required', 'invalid_captcha', 'invalid_captcha_token', 'invalid_captcha_key']
const captureInput = z.object({
  requestId: recordId,
  accountId: z.string(),
  listId: z.union([recordId, z.literal(inbox)]),
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(10_000).default(''),
  important: z.boolean().default(false),
  dueDate: z.iso.date().optional(),
  reminderAt: z.iso.datetime().optional(),
})
const sourceRef = z.object({ providerId: z.literal(id), instanceId: z.string(), accountId: z.string(), containerId: z.string(), kind: z.literal('task'), itemId: recordId })

/** Auth status snapshot reported by the native host SDK (`YunleAuth`). */
export interface YunleTodoHostAuthStatus {
  signedIn: boolean
  reauthRequired: boolean
  uid?: string
  sessionId?: string
  displayName?: string
  issuer: string
  clientId: string
  resource: string
  accountLabel?: string
}

/** OAuth access token returned by the native host SDK (`YunleAuth`). */
export interface YunleTodoHostAuthToken {
  accessToken: string
  tokenType: string
  uid: string
  sessionId: string
  displayName?: string
  resource: string
}

export type YunleTodoHostAuthErrorCode = 'notAuthenticated' | 'reauthRequired' | 'accountChanged' | 'unavailable' | 'unconfigured'

/** Fixed-code error thrown when host-managed YunLeFun auth cannot supply a token. */
export class YunleTodoHostAuthError extends Error {
  readonly code: YunleTodoHostAuthErrorCode

  constructor(code: YunleTodoHostAuthErrorCode) {
    super(`YunLeFun host auth ${code}`)
    this.code = code
  }
}

/** Native host authentication contract replacing per-device OTP vaults inside desktop hosts. */
export interface YunleTodoHostAuth {
  getStatus: () => Promise<YunleTodoHostAuthStatus>
  getAccessToken: (options: { forceRefresh?: boolean, expectedUID: string, expectedSessionId: string }) => Promise<YunleTodoHostAuthToken>
  markReauthRequired?: (options: { expectedUID: string, expectedSessionId: string, message?: string }) => Promise<void>
  signOut: (options: { expectedUID: string, expectedSessionId: string }) => Promise<void>
}

interface HostAccount {
  uid: string
  sessionId: string
  label: string
}

/** Build the desktop To-Do provider. Every credential and snapshot belongs to the current runtime profile. */
export function createYunlefunTodoPlugin(options: { dataDir: string, vault?: TodoCredentialVault, hostAuth?: YunleTodoHostAuth, fetch?: typeof fetch }): CraftHubPlugin {
  const hostAuth = options.hostAuth
  const vault = options.vault ?? createTodoVault(options.dataDir)
  const client = createTodoClient(options.fetch ?? fetch)
  const deviceId = randomUUID()
  let credential: TodoCredential | undefined
  let credentialSessionId: string | undefined
  let hostAccount: HostAccount | undefined
  let hostReauthRequired = false
  let rejectedSession: { uid: string, sessionId: string } | undefined
  let loaded = false
  let access: { token: string, expiresAt: number } | undefined
  let verification: { id: string, expiresAt: number } | undefined
  let captcha: { data: string, token: string } | undefined
  let notice: 'captcha' | 'code' | 'expired' | undefined
  let cursor = '0'
  let snapshots = new Map<string, SharedSnapshot>()
  let records = new Map<string, TodoRecord>()
  let queue = Promise.resolve()
  const disconnectNonce = randomBytes(16).toString('hex')
  const disconnectTargets = new Map<string, { uid: string, sessionId: string }>()

  // Rotation, synchronization and writes share the same account lifecycle. A disconnect drains prior operations.
  function currentAccount(): { uid: string, sessionId?: string, label: string } | undefined {
    if (hostAuth)
      return hostAccount
    return credential ? { uid: credential.uid, sessionId: credentialSessionId, label: credential.label } : undefined
  }

  function resetSyncState(): void {
    cursor = '0'
    records.clear()
    snapshots.clear()
  }

  async function syncHostAccount(): Promise<void> {
    if (!hostAuth)
      return
    const status = await hostAuth.getStatus()
    if (status.resource.replace(/\/+$/, '') !== OFFICIAL_TODO_RESOURCE) {
      if (hostAccount)
        resetSyncState()
      hostAccount = undefined
      hostReauthRequired = false
      rejectedSession = undefined
      throw new Error('YunLeFun To-Do resource configuration mismatch.')
    }
    if (!status.signedIn) {
      rejectedSession = undefined
      hostReauthRequired = status.reauthRequired
      if (hostAccount)
        resetSyncState()
      hostAccount = undefined
      return
    }
    if (!status.uid || !status.sessionId) {
      if (hostAccount)
        resetSyncState()
      hostAccount = undefined
      hostReauthRequired = false
      throw new YunleTodoHostAuthError('unavailable')
    }
    if (rejectedSession && rejectedSession.uid === status.uid && rejectedSession.sessionId === status.sessionId) {
      if (hostAccount)
        resetSyncState()
      hostAccount = undefined
      hostReauthRequired = true
      return
    }
    rejectedSession = undefined
    hostReauthRequired = status.reauthRequired
    if (hostAccount?.uid !== status.uid || hostAccount?.sessionId !== status.sessionId)
      resetSyncState()
    hostAccount = {
      uid: status.uid,
      sessionId: status.sessionId,
      label: status.accountLabel ?? status.displayName ?? status.uid,
    }
  }

  function run<T>(context: IntegrationProviderContext, operation: () => Promise<T>): Promise<T> {
    if (context.hostEnvironment === 'hosted')
      return Promise.reject(new Error('YunLeFun To-Do is available on the local desktop.'))
    const next = queue.then(async () => {
      if (hostAuth) {
        await syncHostAccount()
      }
      else if (!loaded) {
        credential = await vault.load()
        credentialSessionId = credential ? randomUUID() : undefined
        loaded = true
      }
      return operation()
    }).catch((error: unknown) => {
      if (!(error instanceof TodoRequestError))
        throw error
      if (error.status === 401)
        throw new Error(signIn)
      if (error.status === 403)
        throw new Error('To-Do sync is unavailable for this YunLeFun account.')
      if (error.status === 409)
        throw new Error(error.code === 'list_not_found' ? 'The selected list is unavailable. Refresh and choose a list.' : changed)
      if (error.status === 429)
        throw new Error('Too many requests. Wait before trying again.')
      throw new Error('YunLeFun To-Do is temporarily unavailable. Try again.')
    })
    queue = next.then(() => {}, () => {})
    return next
  }

  function accountKey(uid: string): string {
    return createHash('sha256').update(uid).digest('hex')
  }

  function disconnectMethodFor(account: { uid: string, sessionId?: string }): string {
    if (!account.sessionId)
      return 'disconnect'
    const token = createHash('sha256')
      .update(`${disconnectNonce}:${account.uid}:${account.sessionId}`)
      .digest('hex')
      .slice(0, 24)
    if (!disconnectTargets.has(token) && disconnectTargets.size >= 32) {
      const oldest = disconnectTargets.keys().next().value
      if (oldest !== undefined)
        disconnectTargets.delete(oldest)
    }
    disconnectTargets.set(token, { uid: account.uid, sessionId: account.sessionId })
    return `disconnect:${token}`
  }

  async function clearAccount(expectedTarget?: { uid: string, sessionId: string }): Promise<void> {
    if (hostAuth) {
      const target = expectedTarget ?? hostAccount ?? rejectedSession
      if (!target) {
        hostReauthRequired = false
        resetSyncState()
        return
      }
      try {
        await hostAuth.signOut({ expectedUID: target.uid, expectedSessionId: target.sessionId })
      }
      catch (error) {
        if (error instanceof YunleTodoHostAuthError && error.code === 'accountChanged') {
          await syncHostAccount().catch(() => {})
          throw new Error('The source account changed. Refresh before continuing.')
        }
        throw error
      }
      rejectedSession = undefined
      hostAccount = undefined
      hostReauthRequired = false
      resetSyncState()
      return
    }
    await vault.clear()
    credential = undefined
    credentialSessionId = undefined
    access = undefined
    resetSyncState()
  }

  async function remember(session: TodoCredential, token: string, expiresIn: number): Promise<string> {
    await vault.save(session)
    if (!credential || credential.uid !== session.uid || !credentialSessionId)
      credentialSessionId = randomUUID()
    credential = session
    access = { token, expiresAt: Date.now() + expiresIn * 1000 }
    return token
  }

  async function accessToken(force = false): Promise<string> {
    if (hostAuth) {
      if (!hostAccount)
        throw new TodoRequestError(401)
      const expectedUID = hostAccount.uid
      const expectedSessionId = hostAccount.sessionId
      try {
        const result = await hostAuth.getAccessToken({
          forceRefresh: force,
          expectedUID,
          expectedSessionId,
        })
        if (!result.accessToken || !result.uid || !result.sessionId || result.tokenType !== 'Bearer' || result.resource.replace(/\/+$/, '') !== OFFICIAL_TODO_RESOURCE)
          throw new Error('YunLeFun To-Do token configuration mismatch.')
        if (result.uid !== expectedUID || result.sessionId !== expectedSessionId) {
          hostAccount = undefined
          resetSyncState()
          throw new Error('The source account changed. Refresh before continuing.')
        }
        rejectedSession = undefined
        hostReauthRequired = false
        if (result.displayName)
          hostAccount = { ...hostAccount, label: result.displayName }
        return result.accessToken
      }
      catch (error) {
        if (error instanceof YunleTodoHostAuthError) {
          if (error.code === 'accountChanged') {
            hostAccount = undefined
            resetSyncState()
            throw new Error('The source account changed. Refresh before continuing.')
          }
          if (error.code === 'reauthRequired' || error.code === 'notAuthenticated') {
            hostReauthRequired = error.code === 'reauthRequired'
            hostAccount = undefined
            resetSyncState()
            throw new TodoRequestError(401)
          }
          throw new TodoRequestError(503)
        }
        throw error
      }
    }
    if (!credential)
      throw new TodoRequestError(401)
    if (!force && access && access.expiresAt > Date.now() + 60_000)
      return access.token
    try {
      const tokens = await client.refresh(credential.deviceId, credential.refresh)
      if (tokens.sub !== credential.uid)
        throw new TodoRequestError(401)
      return await remember({ ...credential, refresh: tokens.refresh_token }, tokens.access_token, tokens.expires_in)
    }
    catch (error) {
      if (error instanceof TodoRequestError && ([401, 403].includes(error.status) || ['invalid_grant', 'invalid_refresh_token', 'refresh_token_expired'].includes(error.code ?? '')))
        await clearAccount()
      throw error
    }
  }

  async function authorized<T>(request: (token: string) => Promise<T>): Promise<T> {
    const active = hostAccount
    const token = await accessToken()
    try {
      return await request(token)
    }
    catch (error) {
      if (!(error instanceof TodoRequestError) || error.status !== 401)
        throw error
    }
    const renewed = await accessToken(true)
    try {
      return await request(renewed)
    }
    catch (error) {
      if (error instanceof TodoRequestError && error.status === 401) {
        if (hostAuth) {
          hostReauthRequired = true
          if (active) {
            rejectedSession = { uid: active.uid, sessionId: active.sessionId }
            await hostAuth.markReauthRequired?.({
              expectedUID: active.uid,
              expectedSessionId: active.sessionId,
              message: 'YunLeFun session expired. Please sign in again.',
            }).catch(() => {})
          }
          hostAccount = undefined
          resetSyncState()
        }
        else {
          await clearAccount()
        }
      }
      throw error
    }
  }

  function connection(context: IntegrationProviderContext): IntegrationConnectionStatus {
    const account = currentAccount()
    if (account) {
      return {
        connected: true,
        accountLabel: account.label,
        session: { cacheKey: accountKey(account.uid), renewal: 'automatic', cacheReads: false },
        capabilities: { create: true },
        message: copy(context, '已连接 · 可同步、新增和完成待办。', 'Connected · Sync, create and complete tasks.'),
        forms: [{ id: disconnectMethodFor(account), title: copy(context, '断开连接', 'Disconnect'), submitLabel: copy(context, '断开连接', 'Disconnect'), fields: [] }],
      }
    }
    if (hostAuth) {
      return {
        connected: false,
        message: hostReauthRequired
          ? copy(context, '云乐坊账号授权已过期，请在「设置 → 云乐坊账号」或快速记录中重新登录。', 'YunLeFun authorization expired. Sign in again in Settings → YunLeFun Account.')
          : copy(context, '请在「设置 → 云乐坊账号」或快速记录中登录云乐坊账号，以同步清单和待办。', 'Sign in with YunLeFun in Settings → YunLeFun Account to sync lists and tasks.'),
        forms: [],
      }
    }
    if (verification && verification.expiresAt <= Date.now()) {
      verification = undefined
      captcha = undefined
      notice = 'expired'
    }
    const messages = {
      captcha: copy(context, '请输入图形验证码。', 'Enter the image verification code.'),
      code: copy(context, '验证码无效或已过期，请重试。', 'The code is invalid or expired. Try again.'),
      expired: copy(context, '验证码已过期，请重新发送。', 'The code expired. Request another one.'),
    }
    const field = verification
      ? { id: 'code', label: copy(context, '六位验证码', 'Six-digit code'), type: 'password' as const, required: true }
      : { id: 'address', label: copy(context, '账号绑定的邮箱或中国大陆手机号', 'Account email or mainland China mobile number'), type: 'text' as const, required: true }
    const fields = captcha ? [field, { id: 'captcha', label: copy(context, '图形验证码', 'Image verification code'), type: 'password' as const, required: true }] : [field]
    return {
      connected: false,
      message: notice ? messages[notice] : copy(context, '使用云乐坊账号登录，同步清单和待办。', 'Sign in with YunLeFun to sync lists and tasks.'),
      forms: [
        {
          id: verification ? 'verify-code' : 'send-code',
          title: copy(context, '登录云乐坊', 'Sign in to YunLeFun'),
          description: verification ? copy(context, '输入刚收到的验证码。', 'Enter the verification code you received.') : undefined,
          submitLabel: verification ? copy(context, '登录', 'Sign in') : copy(context, '发送验证码', 'Send code'),
          fields,
          openByDefault: true,
          ...(captcha && { challengeImage: captcha.data }),
        },
        ...(verification ? [{ id: 'reset', title: copy(context, '重新发送或更换账号', 'Resend or change account'), submitLabel: copy(context, '重新开始', 'Start again'), fields: [] }] : []),
      ],
    }
  }

  async function connect(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationConnectionStatus> {
    if (!context.confirmed)
      throw new Error('Confirm the connection action on the local host.')
    const method = typeof input.method === 'string' ? input.method : ''
    if (method === 'disconnect' || method.startsWith('disconnect:')) {
      const token = method.startsWith('disconnect:') ? method.slice('disconnect:'.length) : ''
      const reviewedTarget = token ? disconnectTargets.get(token) : undefined
      if (!reviewedTarget)
        throw new Error('The source account changed. Refresh before continuing.')
      const currentTarget = hostAuth
        ? (hostAccount ?? rejectedSession)
        : (credential && credentialSessionId ? { uid: credential.uid, sessionId: credentialSessionId } : undefined)
      if (!currentTarget || currentTarget.uid !== reviewedTarget.uid || currentTarget.sessionId !== reviewedTarget.sessionId) {
        disconnectTargets.delete(token)
        throw new Error('The source account changed. Refresh before continuing.')
      }
      try {
        await clearAccount(reviewedTarget)
      }
      catch (error) {
        if (error instanceof Error && error.message === 'The source account changed. Refresh before continuing.')
          disconnectTargets.delete(token)
        throw error
      }
      disconnectTargets.delete(token)
      return connection(context)
    }
    if (hostAuth)
      throw new Error('Sign in with YunLeFun in Settings → YunLeFun Account or Quick Capture.')
    if (credential)
      throw new Error('Disconnect the current account before signing in again.')
    if (input.method === 'reset') {
      verification = captcha = notice = undefined
      return connection(context)
    }
    const sending = input.method === 'send-code' && !verification
    const verifying = input.method === 'verify-code' && verification && verification.expiresAt > Date.now()
    if (!sending && !verifying)
      throw new Error('Refresh the connection form and try again.')
    notice = undefined
    try {
      let proof: string | undefined
      if (captcha) {
        if (typeof input.captcha !== 'string' || !/^[\w-]{1,32}$/.test(input.captcha.trim())) {
          notice = 'captcha'
          return connection(context)
        }
        proof = await client.solve(deviceId, captcha.token, input.captcha.trim())
        captcha = undefined
      }
      if (sending) {
        const address = typeof input.address === 'string' ? input.address.trim() : ''
        const phone = address.replace(/[ ()-]/g, '').replace(/^(?:\+86|0086|86)(?=1\d{10}$)/, '')
        const target = /^1\d{10}$/.test(phone)
          ? { phone_number: `+86 ${phone}` }
          : z.email().max(254).safeParse(address).success ? { email: address } : undefined
        if (!target)
          throw new Error('Enter the email or mainland China mobile number linked to your YunLeFun account.')
        const result = await client.sendCode(deviceId, target, proof)
        if (result.is_user === false)
          throw new Error('Use an existing YunLeFun account.')
        verification = { id: result.verification_id, expiresAt: Date.now() + Math.min(result.expires_in ?? 600, 600) * 1000 }
      }
      else {
        const code = typeof input.code === 'string' ? input.code.trim() : ''
        if (!/^\d{6}$/.test(code)) {
          notice = 'code'
          return connection(context)
        }
        const tokens = await client.signIn(deviceId, verification!.id, code, proof)
        const profile = await client.profile(deviceId, tokens.access_token)
        const uid = profile.sub ?? profile.uid ?? profile.id ?? profile.user_id
        if (uid !== tokens.sub)
          throw new TodoRequestError(401)
        await client.pull(tokens.access_token, '0')
        const label = [profile.nickname, profile.username, profile.email].find(value => value?.trim())?.slice(0, 512) ?? uid
        await remember({ uid, label, deviceId, refresh: tokens.refresh_token }, tokens.access_token, tokens.expires_in)
        verification = undefined
      }
    }
    catch (error) {
      if (!(error instanceof TodoRequestError))
        throw error
      if (captchaErrors.includes(error.code ?? '')) {
        captcha = await client.captcha(deviceId)
        notice = 'captcha'
      }
      else if (['invalid_verification_code', 'invalid_verification_token', 'verification_expired'].includes(error.code ?? '')) {
        notice = 'code'
      }
      else { throw error }
    }
    return connection(context)
  }

  function merge(target: Map<string, TodoRecord>, record: TodoRecord): void {
    if ((target.get(record.id)?.version ?? 0) < record.version)
      target.set(record.id, record)
  }

  async function pull(): Promise<void> {
    await authorized(async (token) => {
      const next = new Map(records)
      let position = cursor
      for (let page = 0; page < 1000; page++) {
        const result = await client.pull(token, position)
        if (BigInt(result.cursor) < BigInt(position) || (result.hasMore && BigInt(result.cursor) === BigInt(position)))
          throw new TodoRequestError(502)
        for (const record of result.records)
          merge(next, record)
        position = result.cursor
        if (!result.hasMore) {
          records = next
          cursor = position
          return
        }
      }
      throw new TodoRequestError(502)
    })
  }

  function inboxTitle(context: IntegrationProviderContext): string {
    return copy(context, '收件箱', 'Inbox')
  }

  function entity(context: IntegrationProviderContext, record: ActiveTask & { canDelete?: boolean }, shared?: SharedSnapshot): IntegrationEntity {
    const { value } = record
    const accountId = currentAccount()!.uid
    const containerId = shared ? `shared:${shared.list.id}` : value.listId ?? inbox
    const tags = z.array(z.string()).safeParse(value.tags).data ?? []
    const owner = shared && typeof value.assigneeUid === 'string' ? value.assigneeUid : undefined
    const label = owner ? shared?.members.find(member => member.uid === owner)?.displayName || owner : copy(context, '未指派', 'Unassigned')
    const list = records.get(containerId)
    const listTitle = shared?.list.title ?? list?.value?.title ?? (containerId === inbox ? inboxTitle(context) : copy(context, '清单', 'List'))
    const due = dateTime.safeParse(value.dueDateTime).data
    const reminder = value.isReminderOn === true ? dateTime.safeParse(value.reminderDateTime).data : undefined
    const body = z.object({ contentType: z.string(), content: z.string() }).safeParse(value.body).data
    const important = value.importance === 'high'
    const [zhStatus, enStatus] = statusLabels[value.status]
    return {
      id: record.id,
      title: value.title,
      sourceRef: { providerId: id, instanceId: context.integrationId ?? id, accountId, containerId, kind: 'task', itemId: record.id },
      personalMembership: { accountId, relation: !shared ? 'owned' : owner === accountId ? 'assigned' : 'unknown' },
      ...(shared && { assignees: owner ? [{ id: owner, label }] : [] }),
      ...(tags.length && { tags }),
      details: [
        { label: copy(context, '清单', 'List'), value: listTitle },
        ...(shared ? [{ label: copy(context, '负责人', 'Assignee'), value: label }] : []),
        ...(tags.length ? [{ label: copy(context, '标签', 'Tags'), value: tags.map(tag => `#${tag}`).join(' ') }] : []),
      ],
      status: value.status,
      statusCategory: value.status === 'completed' ? 'done' : value.status === 'inProgress' ? 'active' : 'open',
      statusLabel: copy(context, zhStatus, enStatus),
      statusUpdateAvailable: true,
      updatedAt: record.updatedAt,
      important,
      metadata: {
        listTitle,
        todoVersion: record.version,
        updatedAt: record.updatedAt,
        ...(shared && { membershipInstanceId: shared.list.membershipInstanceId, canDelete: record.canDelete === true }),
      },
      ...(important && { priority: { label: copy(context, '重要', 'Important'), tone: 'warning' } }),
      description: body?.contentType.toLowerCase() === 'text' ? body.content : listTitle,
      ...(due && { dueDate: { ...due, precision: 'date' } }),
      ...(reminder && { reminderDate: { ...reminder, precision: 'datetime' } }),
    }
  }

  function sharedItems(context: IntegrationProviderContext, snapshot: SharedSnapshot): IntegrationEntity[] {
    return snapshot.tasks.flatMap(({ value, deletedAt, ...record }) =>
      value && !deletedAt ? [entity(context, { ...record, kind: 'task', deletedAt: null, value }, snapshot)] : [])
  }

  async function readShared(token: string): Promise<{ partial: boolean, results: SharedSnapshot[] }> {
    const previous = snapshots
    snapshots = new Map()
    let partial = false
    const { lists } = await client.sharedLists(token)
    const next = new Map<string, SharedSnapshot>()
    let index = 0
    async function worker(): Promise<void> {
      while (index < lists.length) {
        const header = lists[index++]!
        const cached = previous.get(header.id)
        try {
          const snapshot = cached?.list.listRevision === header.listRevision
            && cached.list.membershipInstanceId === header.membershipInstanceId
            && cached.list.isAdmin === header.isAdmin
            ? cached
            : await client.snapshot(token, header.id)
          if (snapshot.list.membershipInstanceId !== header.membershipInstanceId)
            throw new TodoRequestError(403)
          next.set(header.id, snapshot)
        }
        catch (error) {
          if (!(error instanceof TodoRequestError))
            throw error
          partial = true
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, lists.length) }, worker))
    snapshots = next
    return { partial, results: lists.flatMap(list => next.get(list.id) ?? []) }
  }

  async function list(context: IntegrationProviderContext, query: IntegrationEntityQuery): Promise<IntegrationEntityPage> {
    const account = currentAccount()
    if (query.captureAccountKey !== undefined && (!account || query.captureAccountKey !== accountKey(account.uid)))
      throw new Error('The source account changed. Refresh before continuing.')
    await pull()
    const collections: NonNullable<IntegrationEntityPage['collections']> = [{ id: inbox, title: inboxTitle(context) }]
    const items: IntegrationEntity[] = []
    for (const record of records.values()) {
      if (record.kind === 'list' && record.value)
        collections.push({ id: record.id, title: record.value.title })
      if (record.kind === 'task' && record.value)
        items.push(entity(context, record))
    }
    let partial = false
    if (query.captureAccountKey === undefined) {
      try {
        const shared = await authorized(readShared)
        partial = shared.partial
        for (const snapshot of shared.results) {
          collections.push({ id: `shared:${snapshot.list.id}`, title: copy(context, '共享 · ', 'Shared · ') + snapshot.list.title, shared: true })
          items.push(...sharedItems(context, snapshot))
        }
      }
      catch (error) {
        if (!(error instanceof TodoRequestError) || error.status === 401)
          throw error
        partial = true
      }
    }
    const active = currentAccount()!
    return { collections, items, currentUser: { id: active.uid, label: active.label }, coverage: partial ? 'partial' : 'complete', fetchedAt: new Date().toISOString() }
  }

  async function detail(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    const ref = sourceRef.safeParse(input.sourceRef).data
    if (!ref?.containerId.startsWith('shared:'))
      return entity(context, await getTask(context, input))
    const listId = recordId.safeParse(ref.containerId.slice(7)).data
    if (!listId || ref.accountId !== currentAccount()?.uid || ref.instanceId !== (context.integrationId ?? id))
      throw new Error(changed)
    const snapshot = await authorized(token => client.snapshot(token, listId))
    const item = sharedItems(context, snapshot).find(item => item.id === ref.itemId)
    if (!item)
      throw new Error(changed)
    return item
  }

  async function getTask(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<ActiveTask> {
    const ref = sourceRef.safeParse(input.sourceRef).data
    const account = currentAccount()
    if (!ref || ref.containerId.startsWith('shared:') || !account || ref.accountId !== account.uid || ref.instanceId !== (context.integrationId ?? id))
      throw new Error('The source account changed. Refresh before continuing.')
    await pull()
    const task = records.get(ref.itemId)
    if (task?.kind !== 'task' || !task.value || (task.value.listId ?? inbox) !== ref.containerId)
      throw new Error(changed)
    return task
  }

  async function mutate(context: IntegrationProviderContext, mutation: TodoMutation & { value: ActiveTask['value'] }): Promise<IntegrationEntity> {
    const result = await authorized(token => client.mutate(token, mutation))
    if (result.kind !== 'task' || result.id !== mutation.id || !result.value || result.value.status !== mutation.value.status)
      throw new TodoRequestError(502)
    merge(records, result)
    return entity(context, result)
  }

  async function create(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    const draft = captureInput.safeParse(input).data
    if (!context.confirmed || !draft || (draft.reminderAt && !draft.dueDate))
      throw new Error('Review the task title, list and date before saving.')
    const account = currentAccount()
    if (!account || draft.accountId !== accountKey(account.uid))
      throw new Error('The source account changed. Refresh before continuing.')
    // The durable capture request ID is both the task ID and the cloud idempotency key.
    return mutate(context, { id: draft.requestId, mutationId: draft.requestId, version: 0, kind: 'task', value: {
      title: draft.title,
      status: 'notStarted',
      ...(draft.listId !== inbox && { listId: draft.listId }),
      ...(draft.notes.trim() && { body: { contentType: 'text', content: draft.notes.trim() } }),
      importance: draft.important ? 'high' : 'normal',
      ...(draft.dueDate && { dueDateTime: { dateTime: `${draft.dueDate}T00:00:00`, timeZone: 'UTC' } }),
      ...(draft.reminderAt && { isReminderOn: true, reminderDateTime: { dateTime: draft.reminderAt.replace(/Z$/, ''), timeZone: 'UTC' } }),
    } })
  }

  async function changeShared(
    context: IntegrationProviderContext,
    input: Record<string, unknown>,
    operation: 'rename' | 'delete' | 'status',
    status?: ActiveTask['value']['status'],
  ): Promise<IntegrationEntity> {
    const ref = sourceRef.parse(input.sourceRef)
    const listId = recordId.safeParse(ref.containerId.slice(7)).data
    if (!context.confirmed || !ref.containerId.startsWith('shared:') || !listId || ref.accountId !== currentAccount()?.uid
      || ref.instanceId !== (context.integrationId ?? id) || !input.membershipInstanceId) {
      throw new Error(changed)
    }
    const snapshot = await authorized(token => client.snapshot(token, listId))
    const task = snapshot.tasks.find(row => row.id === ref.itemId)
    const undo = operation === 'status' && status !== 'completed' && input.currentStatus === undefined
    const expected = undo && typeof input.todoVersion === 'number' ? input.todoVersion + 1 : input.todoVersion
    if (!task?.value || task.deletedAt || task.version !== expected || snapshot.list.membershipInstanceId !== input.membershipInstanceId
      || (operation !== 'status' && input.title !== task.value.title)
      || (operation === 'delete' && task.canDelete !== true)
      || (operation === 'status' && (!status || (task.value.status === 'completed') === (status === 'completed')
        || (input.currentStatus !== undefined && input.currentStatus !== task.value.status)))) {
      throw new Error(changed)
    }

    const title = operation === 'rename' ? captureInput.shape.title.parse(input.newTitle) : task.value.title
    const value = operation === 'delete' ? null : { ...task.value, title, status: status ?? task.value.status }
    const result = await authorized(token => client.mutateShared(token, listId, snapshot.list.membershipInstanceId, {
      id: task.id,
      version: task.version,
      mutationId: randomUUID(),
      kind: 'task',
      value,
    }))
    snapshots.delete(listId)
    if (result.id !== task.id || result.version <= task.version)
      throw new TodoRequestError(502)
    if (!value) {
      if (!result.deletedAt || result.value !== null)
        throw new TodoRequestError(502)
      const before = entity(context, { ...task, kind: 'task', value: task.value, deletedAt: null }, snapshot)
      return { ...before, archived: true, status: 'deleted', statusUpdateAvailable: false, metadata: { todoVersion: result.version } }
    }
    if (result.deletedAt || result.value?.title !== title || result.value.status !== value.status)
      throw new TodoRequestError(502)
    return entity(context, { ...result, kind: 'task', value: result.value, deletedAt: null, canDelete: task.canDelete }, snapshot)
  }

  async function deleteTask(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    if (!context.confirmed)
      throw new Error('Confirm task deletion on the local host.')
    if (sourceRef.safeParse(input.sourceRef).data?.containerId.startsWith('shared:'))
      return changeShared(context, input, 'delete')
    const task = await getTask(context, input)
    if (task.version !== input.todoVersion || task.value.title !== input.title)
      throw new Error(changed)
    const mutation: TodoMutation = { id: task.id, mutationId: randomUUID(), kind: 'task', version: task.version, value: null }
    const result = await authorized(token => client.mutate(token, mutation))
    if (result.kind !== 'task' || result.id !== task.id || result.version <= task.version || !result.deletedAt || result.value !== null)
      throw new TodoRequestError(502)
    merge(records, result)
    return { ...entity(context, task), archived: true, status: 'deleted', statusUpdateAvailable: false, metadata: { todoVersion: result.version } }
  }

  async function updateStatus(context: IntegrationProviderContext, input: Record<string, unknown>): Promise<IntegrationEntity> {
    const done = input.statusCategory === 'done'
    const status = done ? 'completed' : statuses.safeParse(input.status ?? 'notStarted').data
    if (!context.confirmed || !status || (!done && (input.statusCategory !== 'open' || status === 'completed')))
      throw new Error('Confirm the task status change on the local host.')
    if (sourceRef.safeParse(input.sourceRef).data?.containerId.startsWith('shared:'))
      return changeShared(context, input, 'status', status)
    const task = await getTask(context, input)
    const reviewedVersion = input.todoVersion
    // Web undo sends the original row, while the native client sends the completion receipt.
    const expected = !done && input.currentStatus === undefined && typeof reviewedVersion === 'number' ? reviewedVersion + 1 : reviewedVersion
    if (task.version !== expected || (task.value.status === 'completed') === done
      || (typeof input.currentStatus === 'string' && task.value.status !== input.currentStatus)) {
      throw new Error(changed)
    }
    const value: ActiveTask['value'] = { ...task.value, status }
    if (done) {
      value.completedDateTime = { dateTime: new Date().toISOString(), timeZone: 'UTC' }
    }
    else {
      delete value.completedDateTime
    }
    return mutate(context, { id: task.id, mutationId: randomUUID(), kind: 'task', version: task.version, value })
  }

  return {
    id: '@craft-hub/craft-hub-plugin-yunlefun-todo',
    name: 'YunLeFun To-Do',
    version: '0.1.0',
    integrationProviders: [{
      id,
      apiVersion: '1.0.0',
      connectionStatus: context => run(context, async () => {
        if (currentAccount()) {
          try {
            await accessToken()
          }
          catch (error) {
            if (currentAccount())
              throw error
          }
        }
        return connection(context)
      }),
      connection: { update: (context, input) => run(context, () => connect(context, input)) },
      workItems: {
        list: (context, query) => run(context, () => list(context, query)),
        search: (context, query) => run(context, () => list(context, query)),
        get: (context, input) => run(context, () => detail(context, input)),
        create: (context, input) => run(context, () => create(context, input)),
        rename: (context, input) => run(context, () => changeShared(context, input, 'rename')),
        delete: (context, input) => run(context, () => deleteTask(context, input)),
        updateStatus: (context, input) => run(context, () => updateStatus(context, input)),
      },
    }],
    integrations: [{
      id,
      provider: { id, requires: '^1.0.0' },
      actions: [
        { id: 'connection', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never' },
        { id: 'connect', title: 'Connect account', operation: 'connection.update', effect: 'local-write', confirmation: 'always' },
        { id: 'tasks', title: 'Tasks', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never' },
        { id: 'task', title: 'Task details', operation: 'work-items.get', effect: 'remote-read', confirmation: 'never' },
        { id: 'create', title: 'Create task', operation: 'work-items.create', effect: 'remote-write', confirmation: 'always' },
        { id: 'rename', title: 'Rename shared task', operation: 'work-items.rename', effect: 'remote-write', confirmation: 'always' },
        { id: 'delete', title: 'Delete task', operation: 'work-items.delete', effect: 'remote-write', confirmation: 'always' },
        { id: 'status', title: 'Complete or reopen task', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always' },
      ],
      views: [{ id: 'tasks', title: 'YunLeFun To-Do', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global', blocks: [{ id: 'connection', type: 'connection-status', actionId: 'connection' }, { id: 'tasks', title: 'Tasks', type: 'entity-list', actionId: 'tasks', statusFilter: 'active', assigneeFilter: 'all' }] }],
      translations: { 'zh-CN': {
        'YunLeFun To-Do': '云乐坊待办',
        'Connection': '账号连接',
        'Connect account': '连接账号',
        'Tasks': '待办',
        'Delete task': '删除待办',
        [changed]: '此待办已在云端变更，请刷新并核对后重试。',
        [signIn]: '请先登录云乐坊以同步待办。',
        'The selected list is unavailable. Refresh and choose a list.': '此清单已不可用，请刷新并重新选择。',
        'To-Do sync is unavailable for this YunLeFun account.': '此云乐坊账号尚未开通待办同步。',
        'YunLeFun To-Do is temporarily unavailable. Try again.': '云乐坊待办暂时不可用，请重试。',
        'Cloud To-Do secure storage is unavailable.': '待办登录的系统安全存储不可用。',
        'Too many requests. Wait before trying again.': '请求过于频繁，请稍后再试。',
        'Refresh the connection form and try again.': '请刷新登录表单后重试。',
        'Enter the email or mainland China mobile number linked to your YunLeFun account.': '请输入云乐坊账号绑定的邮箱或中国大陆手机号。',
        'Use an existing YunLeFun account.': '请使用已注册的云乐坊账号。',
      } },
    }],
  }
}
