import { z } from 'zod'

const identityOrigin = 'https://yunlefun-8g7ybcxc7345c490.api.tcloudbasegateway.com'
export const OFFICIAL_TODO_RESOURCE = 'https://todo-api.yunle.fun'
const todoOrigin = OFFICIAL_TODO_RESOURCE
const token = z.string().regex(/^[\w.~+/-]{16,8192}={0,2}$/)
const uid = z.string().regex(/^[\w#@~=*(){}[\]:.,<>+-]{4,64}$/)
export const recordId = z.uuid()
export const dateTime = z.object({ dateTime: z.iso.datetime({ local: true, offset: true }).max(64), timeZone: z.string().min(1).max(128) })
export const statuses = z.enum(['notStarted', 'inProgress', 'waitingOnOthers', 'deferred', 'completed'])
const taskValue = z.looseObject({ title: z.string().min(1), status: statuses, listId: recordId.nullish() })
const listValue = z.looseObject({ title: z.string().min(1) })
const recordBase = { id: recordId, version: z.int().positive(), updatedAt: z.iso.datetime({ offset: true }) }
const record = z.union([
  z.object({ ...recordBase, kind: z.literal('list'), deletedAt: z.null(), value: listValue }),
  z.object({ ...recordBase, kind: z.literal('task'), deletedAt: z.null(), value: taskValue }),
  z.object({ ...recordBase, kind: z.enum(['list', 'task']), deletedAt: z.string(), value: z.null() }),
])
export type TodoRecord = z.infer<typeof record>
export type ActiveTask = Extract<TodoRecord, { kind: 'task' }>
const sharedList = z.object({ id: recordId, title: z.string().min(1), listRevision: z.string(), isAdmin: z.boolean().optional(), membershipInstanceId: z.string() })
const sharedTask = z.object({
  canDelete: z.boolean().optional(),
  ...recordBase,
  deletedAt: z.string().nullable(),
  value: taskValue.extend({ assigneeUid: z.string().nullish(), tags: z.array(z.string()).optional() }).nullable(),
})
const sharedSnapshot = z.object({
  list: sharedList,
  members: z.array(z.object({ uid: z.string(), displayName: z.string() })),
  tasks: z.array(sharedTask),
})
export type SharedSnapshot = z.infer<typeof sharedSnapshot>
const page = z.object({ records: z.array(record), cursor: z.string().regex(/^\d{1,19}$/), hasMore: z.boolean() })
const tokens = z.object({ sub: uid, access_token: token, refresh_token: token, expires_in: z.number().positive().max(86400 * 30) })
const profile = z.object({ sub: uid.optional(), uid: uid.optional(), id: uid.optional(), user_id: uid.optional(), nickname: z.string().nullish(), username: z.string().nullish(), email: z.string().nullish() })
export const captchaImage = /^data:image\/(?:gif|png|jpeg);base64,[\w+/]+={0,2}$/
const captchaResponse = z.object({ data: z.string().max(128_000).regex(captchaImage), token: z.string().min(1) })
const verification = z.object({ verification_id: z.string().min(1), is_user: z.boolean().optional(), expires_in: z.number().positive().optional() })

export class TodoRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super('Todo request failed')
  }
}

export interface TodoMutation {
  mutationId: string
  id: string
  kind: 'task'
  version: number
  value: ActiveTask['value'] | null
}

interface TodoClient {
  captcha: (deviceId: string) => Promise<z.infer<typeof captchaResponse>>
  solve: (deviceId: string, challenge: string, answer: string) => Promise<string>
  sendCode: (deviceId: string, address: { email: string } | { phone_number: string }, captcha?: string) => Promise<z.infer<typeof verification>>
  signIn: (deviceId: string, verificationId: string, code: string, captcha?: string) => Promise<z.infer<typeof tokens>>
  profile: (deviceId: string, access: string) => Promise<z.infer<typeof profile>>
  refresh: (deviceId: string, refresh: string) => Promise<z.infer<typeof tokens>>
  pull: (access: string, cursor: string) => Promise<z.infer<typeof page>>
  sharedLists: (access: string) => Promise<{ lists: SharedSnapshot['list'][] }>
  snapshot: (access: string, id: string) => Promise<SharedSnapshot>
  mutateShared: (access: string, listId: string, membershipInstanceId: string, mutation: TodoMutation) => Promise<z.infer<typeof sharedTask>>
  mutate: (access: string, mutation: TodoMutation) => Promise<TodoRecord>
}

export function createTodoClient(fetcher: typeof fetch): TodoClient {
  async function request<T>(url: URL, schema: z.ZodType<T>, headers: Record<string, string>, body?: Record<string, unknown>): Promise<T> {
    let response: Response
    try {
      response = await fetcher(url, {
        headers: { accept: 'application/json', ...headers, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
    }
    catch { throw new TodoRequestError(503) }
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = z.object({ error: z.string() }).safeParse(payload)
      throw new TodoRequestError(response.status, error.data?.error)
    }
    const result = schema.safeParse(payload)
    if (!result.success)
      throw new TodoRequestError(502)
    return result.data
  }

  function identity<T>(path: string, schema: z.ZodType<T>, deviceId: string, body?: Record<string, unknown>, captcha?: string, access?: string): Promise<T> {
    return request(new URL(`/auth/v1/${path}`, identityOrigin), schema, {
      'x-device-id': deviceId,
      ...(captcha && { 'x-captcha-token': captcha }),
      ...(access && { Authorization: `Bearer ${access}` }),
    }, body)
  }

  return {
    captcha: (deviceId: string) => identity('captcha/data', captchaResponse, deviceId, {}),
    async solve(deviceId: string, challenge: string, answer: string) {
      return (await identity('captcha/data/verify', z.object({ captcha_token: z.string().min(1) }), deviceId, { token: challenge, key: answer })).captcha_token
    },
    sendCode: (deviceId: string, address: { email: string } | { phone_number: string }, captcha?: string) =>
      identity('verification', verification, deviceId, { ...address, target: 'ANY' }, captcha),
    async signIn(deviceId: string, verificationId: string, code: string, captcha?: string) {
      const proof = await identity('verification/verify', z.object({ verification_token: z.string().min(1) }), deviceId, { verification_id: verificationId, verification_code: code }, captcha)
      return identity('signin', tokens, deviceId, { verification_token: proof.verification_token }, captcha)
    },
    profile: (deviceId: string, access: string) => identity('user/me', profile, deviceId, undefined, undefined, access),
    refresh: (deviceId: string, refresh: string) => identity('token', tokens, deviceId, { grant_type: 'refresh_token', refresh_token: refresh }),
    pull(access: string, cursor: string) {
      const url = new URL('/v1/todos/sync', todoOrigin)
      url.search = new URLSearchParams({ cursor, limit: '100' }).toString()
      return request(url, page, { Authorization: `Bearer ${access}` })
    },
    sharedLists: access => request(new URL('/v1/shared-lists', todoOrigin), z.object({ lists: z.array(sharedList) }), { Authorization: `Bearer ${access}` }),
    async snapshot(access, id) {
      const result = await request(new URL(`/v1/shared-lists/${recordId.parse(id)}/snapshot`, todoOrigin), sharedSnapshot, { Authorization: `Bearer ${access}` })
      if (result.list.id !== id)
        throw new TodoRequestError(502)
      return result
    },
    async mutateShared(access, listId, membershipInstanceId, mutation) {
      const url = new URL(`/v1/shared-lists/${recordId.parse(listId)}/mutations`, todoOrigin)
      const result = await request(url, z.object({ task: sharedTask }), { Authorization: `Bearer ${access}` }, {
        membershipInstanceId,
        mutationId: mutation.mutationId,
        taskId: mutation.id,
        expectedVersion: mutation.version,
        value: mutation.value,
      })
      return result.task
    },
    async mutate(access: string, mutation: TodoMutation) {
      return (await request(new URL('/v1/todos/mutations', todoOrigin), z.object({ record }), { Authorization: `Bearer ${access}` }, { ...mutation })).record
    },
  }
}

export const storedCredential = z.object({ uid, label: z.string().min(1).max(512), deviceId: z.uuid(), refresh: token })
export type TodoCredential = z.infer<typeof storedCredential>
