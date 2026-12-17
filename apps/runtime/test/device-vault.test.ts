import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { link, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { DeviceVault } from '../src/device-vault.ts'

const invalidDeviceIdentityMessage = 'Stored personal-cloud device identity is invalid or unavailable'

function secureStorage(backend = 'keychain') {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8').slice('encrypted:'.length),
  }
}

const roots: string[] = []
async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'craft-hub-device-vault-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('personal cloud device vault', () => {
  it.skipIf(process.platform === 'win32')('refuses a named-pipe source without waiting for a writer', async () => {
    const root = await temporary()
    const vault = new DeviceVault(root, secureStorage(), 'darwin')
    execFileSync('mkfifo', [vault.path])
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
  })

  it('persists only an encrypted private key and registered device id', async () => {
    const dataDir = await temporary()
    const vault = new DeviceVault(dataDir, secureStorage(), 'darwin')
    const identity = await vault.loadOrCreate()
    const registered = await vault.register(identity, 'device-1')
    const raw = await readFile(vault.path, 'utf8')

    expect(raw.includes(identity.privateKey)).toBe(false)
    expect(raw).toContain('encryptedPrivateKey')
    if (process.platform !== 'win32')
      expect((await stat(vault.path)).mode & 0o777).toBe(0o600)
    await expect(vault.load()).resolves.toEqual(registered)
  })

  it('rejects Linux basic_text storage instead of writing plaintext', async () => {
    const dataDir = await temporary()
    const vault = new DeviceVault(dataDir, secureStorage('basic_text'), 'linux')
    await expect(vault.loadOrCreate()).rejects.toThrow('basic_text')
  })

  it('rejects malformed, linked, oversized and mismatched source data without returning provider details', async () => {
    const root = await temporary()
    const storage = secureStorage()
    const vault = new DeviceVault(root, storage, 'darwin')
    const original = await vault.loadOrCreate()
    const saved = await readFile(vault.path)
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' })
    const parsed = JSON.parse(saved.toString('utf8'))
    await writeFile(vault.path, JSON.stringify({ ...parsed, publicKey: other }))
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
    await writeFile(vault.path, 'sensitive-invalid-fixture')
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
    await writeFile(vault.path, Buffer.alloc(16 * 1024 + 1))
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
    await writeFile(vault.path, saved)
    await link(vault.path, join(root, 'linked'))
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
    await rm(vault.path)
    await symlink(join(root, 'linked'), vault.path)
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
    await rm(vault.path)
    await writeFile(vault.path, saved)
    storage.decryptString = () => {
      throw new Error(original.privateKey)
    }
    await expect(vault.load()).rejects.toThrow(invalidDeviceIdentityMessage)
  })
})
