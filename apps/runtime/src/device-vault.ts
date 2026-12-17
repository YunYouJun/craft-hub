import type { DeviceIdentity } from '@craft-hub/personal-cloud'
import { Buffer } from 'node:buffer'
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'

const invalidDeviceIdentityMessage = 'Stored personal-cloud device identity is invalid or unavailable'

function validateDeviceIdentity(value: unknown): DeviceIdentity {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(invalidDeviceIdentityMessage)
    const identity = value as DeviceIdentity
    if (Object.keys(value).some(key => !['deviceId', 'privateKey', 'publicKey'].includes(key))
      || typeof identity.privateKey !== 'string' || identity.privateKey.length > 1024
      || typeof identity.publicKey !== 'string' || identity.publicKey.length > 1024
      || (identity.deviceId !== undefined && (typeof identity.deviceId !== 'string' || !/^[\w.-]{1,128}$/.test(identity.deviceId)))) {
      throw new Error(invalidDeviceIdentityMessage)
    }
    const secret = createPrivateKey(identity.privateKey)
    const publicKey = createPublicKey(identity.publicKey)
    if (secret.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519'
      || !createPublicKey(secret).equals(publicKey)
      || secret.export({ format: 'pem', type: 'pkcs8' }) !== identity.privateKey
      || publicKey.export({ format: 'pem', type: 'spki' }) !== identity.publicKey) {
      throw new Error(invalidDeviceIdentityMessage)
    }
    return { ...(identity.deviceId === undefined ? {} : { deviceId: identity.deviceId }), privateKey: identity.privateKey, publicKey: identity.publicKey }
  }
  catch { throw new Error(invalidDeviceIdentityMessage) }
}

export interface SecureStorage {
  decryptString: (encrypted: Buffer) => string
  encryptString: (plainText: string) => Buffer
  getSelectedStorageBackend: () => string
  isEncryptionAvailable: () => boolean
}

interface StoredDeviceIdentity {
  schemaVersion: 1
  deviceId?: string
  publicKey: string
  encryptedPrivateKey: string
}

/** Persist a device private key only through Electron safeStorage. */
export class DeviceVault {
  readonly path: string
  private readonly storage: SecureStorage
  private readonly platform: NodeJS.Platform

  constructor(dataDir: string, storage: SecureStorage, platform: NodeJS.Platform) {
    this.path = join(dataDir, 'personal-cloud-device.json')
    this.storage = storage
    this.platform = platform
  }

  async load(): Promise<DeviceIdentity | undefined> {
    this.assertSecureStorage()
    try {
      const stored = await this.readSnapshot()
      if (!stored)
        return undefined
      return this.decrypt(stored)
    }
    catch { throw new Error(invalidDeviceIdentityMessage) }
  }

  private decrypt(stored: StoredDeviceIdentity): DeviceIdentity {
    return validateDeviceIdentity({
      ...(stored.deviceId === undefined ? {} : { deviceId: stored.deviceId }),
      publicKey: stored.publicKey,
      privateKey: this.storage.decryptString(Buffer.from(stored.encryptedPrivateKey, 'base64')),
    })
  }

  private async readSnapshot(): Promise<StoredDeviceIdentity | undefined> {
    // O_NOFOLLOW is unavailable on Windows. Verify the pathname and opened identity on every host.
    const entry = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT')
        throw error
    })
    if (!entry)
      return undefined
    if (!entry.isFile() || entry.isSymbolicLink())
      throw new Error(invalidDeviceIdentityMessage)
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT')
        throw error
    })
    if (!file)
      return undefined
    try {
      const info = await file.stat()
      if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino || info.nlink !== 1 || info.size > 16 * 1024 || (process.getuid && info.uid !== process.getuid()))
        throw new Error(invalidDeviceIdentityMessage)
      // Bound the read even if a non-cooperating writer grows the file after stat.
      const buffer = Buffer.alloc(16 * 1024 + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const current = await lstat(this.path)
      if (bytesRead > 16 * 1024 || !current.isFile() || current.isSymbolicLink() || current.dev !== info.dev || current.ino !== info.ino || current.ctimeMs !== info.ctimeMs)
        throw new Error(invalidDeviceIdentityMessage)
      const bytes = buffer.subarray(0, bytesRead)
      const stored = JSON.parse(bytes.toString('utf8')) as StoredDeviceIdentity
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)
        || Object.keys(stored).some(key => !['schemaVersion', 'deviceId', 'publicKey', 'encryptedPrivateKey'].includes(key))
        || stored.schemaVersion !== 1 || typeof stored.publicKey !== 'string' || stored.publicKey.length > 1024
        || createPublicKey(stored.publicKey).asymmetricKeyType !== 'ed25519'
        || (stored.deviceId !== undefined && (typeof stored.deviceId !== 'string' || !/^[\w.-]{1,128}$/.test(stored.deviceId)))
        || typeof stored.encryptedPrivateKey !== 'string' || !stored.encryptedPrivateKey
        || Buffer.from(stored.encryptedPrivateKey, 'base64').toString('base64') !== stored.encryptedPrivateKey) {
        throw new Error(invalidDeviceIdentityMessage)
      }
      return stored
    }
    finally { await file.close() }
  }

  async loadOrCreate(): Promise<DeviceIdentity> {
    const existing = await this.load()
    if (existing)
      return existing
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
      privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
      publicKeyEncoding: { format: 'pem', type: 'spki' },
    })
    const identity = { privateKey, publicKey }
    await this.save(identity)
    return identity
  }

  async register(identity: DeviceIdentity, deviceId: string): Promise<DeviceIdentity> {
    if (!deviceId)
      throw new Error('Device id is required')
    const registered = { ...identity, deviceId }
    await this.save(registered)
    return registered
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true })
  }

  private assertSecureStorage(): void {
    if (!this.storage.isEncryptionAvailable())
      throw new Error('Operating-system secure storage is unavailable')
    if (this.platform === 'linux' && this.storage.getSelectedStorageBackend() === 'basic_text')
      throw new Error('Electron safeStorage is using the insecure basic_text backend')
  }

  private async save(identity: DeviceIdentity): Promise<void> {
    this.assertSecureStorage()
    validateDeviceIdentity(identity)
    const stored: StoredDeviceIdentity = {
      schemaVersion: 1,
      deviceId: identity.deviceId,
      publicKey: identity.publicKey,
      encryptedPrivateKey: this.storage.encryptString(identity.privateKey).toString('base64'),
    }
    await mkdir(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(temporary, this.path)
  }
}
