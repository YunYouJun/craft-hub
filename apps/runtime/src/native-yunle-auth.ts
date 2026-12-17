import type { YunleTodoHostAuth, YunleTodoHostAuthStatus, YunleTodoHostAuthToken } from '@craft-hub/craft-hub-plugin-yunlefun-todo'
import type { NativeHostChannel } from './native-host-channel.ts'
import { OFFICIAL_TODO_RESOURCE, YunleTodoHostAuthError } from '@craft-hub/craft-hub-plugin-yunlefun-todo'
import { NativeHostChannelError } from './native-host-channel.ts'

const authRequestTimeoutMs = 35_000
const statusKeys = new Set(['signedIn', 'reauthRequired', 'uid', 'sessionId', 'displayName', 'issuer', 'clientId', 'resource', 'accountLabel'])
const tokenKeys = new Set(['accessToken', 'tokenType', 'uid', 'sessionId', 'displayName', 'resource'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value: unknown): { ok: true, value: string | undefined } | { ok: false } {
  if (value === undefined || value === null)
    return { ok: true, value: undefined }
  if (typeof value === 'string')
    return { ok: true, value }
  return { ok: false }
}

function decodeAuthStatus(value: unknown): YunleTodoHostAuthStatus {
  if (!isRecord(value) || Object.keys(value).some(key => !statusKeys.has(key))
    || typeof value.signedIn !== 'boolean' || typeof value.reauthRequired !== 'boolean'
    || typeof value.issuer !== 'string' || !value.issuer || value.issuer.length > 512
    || typeof value.clientId !== 'string' || !value.clientId || value.clientId.length > 128
    || typeof value.resource !== 'string' || value.resource.replace(/\/+$/, '') !== OFFICIAL_TODO_RESOURCE) {
    throw new YunleTodoHostAuthError('unavailable')
  }
  const uid = optionalString(value.uid)
  const sessionId = optionalString(value.sessionId)
  const displayName = optionalString(value.displayName)
  const accountLabel = optionalString(value.accountLabel)
  if (!uid.ok || !sessionId.ok || !displayName.ok || !accountLabel.ok)
    throw new YunleTodoHostAuthError('unavailable')
  if ((uid.value && uid.value.length > 128)
    || (sessionId.value && sessionId.value.length > 128)
    || (displayName.value && displayName.value.length > 256)
    || (accountLabel.value && accountLabel.value.length > 256)) {
    throw new YunleTodoHostAuthError('unavailable')
  }
  if (value.signedIn && (!uid.value || !sessionId.value))
    throw new YunleTodoHostAuthError('unavailable')
  return {
    signedIn: value.signedIn,
    reauthRequired: value.reauthRequired,
    ...(uid.value ? { uid: uid.value } : {}),
    ...(sessionId.value ? { sessionId: sessionId.value } : {}),
    ...(displayName.value ? { displayName: displayName.value } : {}),
    issuer: value.issuer,
    clientId: value.clientId,
    resource: OFFICIAL_TODO_RESOURCE,
    ...(accountLabel.value ? { accountLabel: accountLabel.value } : {}),
  }
}

function decodeAuthToken(value: unknown): YunleTodoHostAuthToken {
  if (!isRecord(value) || Object.keys(value).some(key => !tokenKeys.has(key))
    || typeof value.accessToken !== 'string' || !value.accessToken || value.accessToken.length > 8192
    || value.tokenType !== 'Bearer'
    || typeof value.uid !== 'string' || !value.uid || value.uid.length > 128
    || typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 128
    || typeof value.resource !== 'string' || value.resource.replace(/\/+$/, '') !== OFFICIAL_TODO_RESOURCE) {
    throw new YunleTodoHostAuthError('unavailable')
  }
  const displayName = optionalString(value.displayName)
  if (!displayName.ok || (displayName.value && displayName.value.length > 256))
    throw new YunleTodoHostAuthError('unavailable')
  return {
    accessToken: value.accessToken,
    tokenType: 'Bearer',
    uid: value.uid,
    sessionId: value.sessionId,
    ...(displayName.value ? { displayName: displayName.value } : {}),
    resource: OFFICIAL_TODO_RESOURCE,
  }
}

function mapAuthError(error: unknown): YunleTodoHostAuthError {
  if (error instanceof YunleTodoHostAuthError)
    return error
  if (error instanceof NativeHostChannelError) {
    if (error.providerError === 'notAuthenticated'
      || error.providerError === 'reauthRequired'
      || error.providerError === 'accountChanged'
      || error.providerError === 'unconfigured') {
      return new YunleTodoHostAuthError(error.providerError)
    }
  }
  return new YunleTodoHostAuthError('unavailable')
}

function requireExpectedIdentity(options?: { expectedUID?: string, expectedSessionId?: string }): {
  expectedUID: string
  expectedSessionId: string
} {
  const expectedUID = typeof options?.expectedUID === 'string' ? options.expectedUID : ''
  const expectedSessionId = typeof options?.expectedSessionId === 'string' ? options.expectedSessionId : ''
  if (!expectedUID || !expectedSessionId || expectedUID.length > 128 || expectedSessionId.length > 128)
    throw new YunleTodoHostAuthError('accountChanged')
  return { expectedUID, expectedSessionId }
}

/** Provider-specific YunLeFun OAuth adapter layered cleanly above the generic `NativeHostChannel` transport. */
export class NativeYunleAuthClient implements YunleTodoHostAuth {
  private readonly channel: NativeHostChannel

  constructor(channel: NativeHostChannel) {
    this.channel = channel
  }

  async getStatus(): Promise<YunleTodoHostAuthStatus> {
    try {
      const value = await this.channel.request('yunleAuth.status', {}, {
        timeoutMs: authRequestTimeoutMs,
        retireOnTimeout: false,
      })
      return decodeAuthStatus(value)
    }
    catch (error) {
      throw mapAuthError(error)
    }
  }

  async getAccessToken(options: { forceRefresh?: boolean, expectedUID: string, expectedSessionId: string }): Promise<YunleTodoHostAuthToken> {
    try {
      const { expectedUID, expectedSessionId } = requireExpectedIdentity(options)
      const payload: Record<string, unknown> = {
        expectedUID,
        expectedSessionId,
      }
      if (options.forceRefresh)
        payload.forceRefresh = true
      const value = await this.channel.request('yunleAuth.token', payload, {
        timeoutMs: authRequestTimeoutMs,
        retireOnTimeout: false,
      })
      return decodeAuthToken(value)
    }
    catch (error) {
      throw mapAuthError(error)
    }
  }

  async markReauthRequired(options: { expectedUID: string, expectedSessionId: string, message?: string }): Promise<void> {
    try {
      const { expectedUID, expectedSessionId } = requireExpectedIdentity(options)
      const payload: Record<string, unknown> = {
        expectedUID,
        expectedSessionId,
      }
      if (options.message)
        payload.message = options.message
      const value = await this.channel.request('yunleAuth.markReauthRequired', payload, {
        timeoutMs: authRequestTimeoutMs,
        retireOnTimeout: false,
      })
      if (value !== null)
        throw new YunleTodoHostAuthError('unavailable')
    }
    catch (error) {
      throw mapAuthError(error)
    }
  }

  async signOut(options: { expectedUID: string, expectedSessionId: string }): Promise<void> {
    try {
      const { expectedUID, expectedSessionId } = requireExpectedIdentity(options)
      const value = await this.channel.request('yunleAuth.signOut', { expectedUID, expectedSessionId })
      if (value !== null)
        throw new YunleTodoHostAuthError('unavailable')
    }
    catch (error) {
      throw mapAuthError(error)
    }
  }
}
