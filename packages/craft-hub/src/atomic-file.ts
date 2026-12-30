import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Replace one UTF-8 document atomically, tolerating brief file locks and cleaning up failed writes. */
export async function writeFileAtomic(path: string, content: string, options: { mode?: number, flush?: boolean } = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  const file = await open(temporaryPath, 'wx', options.mode)
  try {
    try {
      await file.writeFile(content, 'utf8')
      if (options.flush)
        await file.sync()
    }
    finally { await file.close() }
    // Only retry the local rename, never the operation producing the document.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporaryPath, path)
        return
      }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        const transientLock = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
        if (!transientLock || attempt >= 5)
          throw error
        await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt))
      }
    }
  }
  finally {
    await rm(temporaryPath, { force: true })
  }
}

/** Store an indented JSON document with the same atomic replacement policy as JSONC. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}
