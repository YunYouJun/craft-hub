import type { TodoCredential } from './client'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { storedCredential } from './client'

/** Keep only the renewable grant in the system vault, scoped to this runtime profile. */
export interface TodoCredentialVault {
  load: () => Promise<TodoCredential | undefined>
  save: (credential: TodoCredential) => Promise<void>
  clear: () => Promise<void>
}

export function createTodoVault(dataDir: string): TodoCredentialVault {
  const service = `dev.craft-hub.yunlefun-todo.${createHash('sha256').update(resolve(dataDir)).digest('hex')}`
  async function use<T>(operation: (vault: typeof import('keytar')) => Promise<T>): Promise<T> {
    try {
      return await operation((await import('keytar')).default)
    }
    catch { throw new Error('Cloud To-Do secure storage is unavailable.') }
  }
  return {
    load: () => use(async (vault) => {
      const value = await vault.getPassword(service, 'connection')
      return value ? storedCredential.parse(JSON.parse(value)) : undefined
    }),
    save: credential => use(vault => vault.setPassword(service, 'connection', JSON.stringify(credential))),
    clear: () => use(async (vault) => { await vault.deletePassword(service, 'connection') }),
  }
}
