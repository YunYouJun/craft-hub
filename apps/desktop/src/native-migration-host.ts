import type { DataMigrationCommand } from './data-migration.ts'
import type { NativeMigrationGate } from './native-migration-entry.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { canonicalProfilePath } from 'craft-hub'
import { app, dialog, Menu } from 'electron'
import { chooseDataMigration, confirmDataMigration, showDataMigrationResult } from './data-migration-dialogs.ts'
import { coordinateDataMigration } from './data-migration.ts'
import { migrationSourceContext } from './migration-source-context.ts'

/** Native selectors produce a declarative command, never an approval. A guarded startup pins its existing transaction. */
export async function chooseNativeMigration(gate: NativeMigrationGate, signal: AbortSignal): Promise<DataMigrationCommand | undefined> {
  if (signal.aborted)
    return undefined
  if (gate.status === 'unavailable') {
    await dialog.showMessageBox({ type: 'error', message: '无法读取资料迁移状态', detail: '为保留现有资料，工作台没有启动。请保留迁移事务和保护文件，检查本机目录权限后重试。', buttons: ['关闭'], signal })
    return undefined
  }
  if (gate.status === 'guarded') {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'Craft Hub · 原生版资料迁移',
      message: '此资料存在迁移保护',
      detail: `现有事务：\n${gate.transaction}\n\n${gate.state === 'source-retained' ? '资料已迁入原生版，源资料保留并停止写入。' : '迁移尚未完成，请使用离线 CLI 恢复已有事务。'}`,
      buttons: ['关闭'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    })
    return undefined
  }
  return chooseDataMigration(signal)
}

/** Prepare the dialog-only host before Electron readiness; no ordinary runtime, account or browser profile is opened. */
export async function prepareNativeMigrationHost(gate: NativeMigrationGate): Promise<() => Promise<void>> {
  if (process.platform !== 'darwin')
    throw new Error('Native migration requires macOS')
  const source = migrationSourceContext()
  app.setName(source.name)
  const temporary = await mkdtemp(join(await canonicalProfilePath(tmpdir()), 'craft-hub-migration-ui-'))
  try {
    app.setPath('userData', temporary)
    app.setPath('sessionData', temporary)
    app.disableHardwareAcceleration()
  }
  catch (error) {
    await rm(temporary, { recursive: true, force: true })
    throw error
  }
  return async () => {
    const cancellation = new AbortController()
    const cancel = (): void => cancellation.abort()
    const quit = (event: Electron.Event): void => {
      event.preventDefault()
      cancel()
    }
    process.once('SIGTERM', cancel)
    process.once('SIGINT', cancel)
    app.on('before-quit', quit)
    let exitCode = gate.status === 'unavailable' ? 1 : 0
    try {
      await app.whenReady()
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: source.name, submenu: [{ role: 'quit' }] }, { role: 'editMenu' }]))
      app.focus({ steal: true })
      const command = await chooseNativeMigration(gate, cancellation.signal)
      if (command && !cancellation.signal.aborted) {
        const result = await coordinateDataMigration(command, {
          sourceData: source.sourceData,
          sourceConfig: source.sourceConfig,
          signal: cancellation.signal,
          confirm: review => confirmDataMigration(review, cancellation.signal),
        })
        await showDataMigrationResult(result, cancellation.signal)
      }
    }
    catch {
      exitCode = 1
      if (!cancellation.signal.aborted) {
        await dialog.showMessageBox({
          type: 'error',
          message: '无法开始或继续迁移',
          detail: '请先退出两个日用宿主和旧命令行进程；资料、事务或归档变化后需重新审阅。请保留源资料及已有事务，再从源应用打开向导。',
          buttons: ['关闭'],
          signal: cancellation.signal,
        })
      }
    }
    finally {
      process.removeListener('SIGTERM', cancel)
      process.removeListener('SIGINT', cancel)
      app.removeListener('before-quit', quit)
      await rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
      app.exit(exitCode)
    }
  }
}
