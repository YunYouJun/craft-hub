import { access, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { afterEach, expect, it, vi } from 'vitest'
import { chooseNativeMigration, prepareNativeMigrationHost } from '../src/native-migration-host.ts'

const native = vi.hoisted(() => ({ message: vi.fn(), setPath: vi.fn(), ready: vi.fn(), exit: vi.fn(), chooseData: vi.fn(), coordinateData: vi.fn(), confirmData: vi.fn(), dataResult: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => resolve('/fixture/app-data'), setPath: native.setPath, setName: vi.fn(), disableHardwareAcceleration: vi.fn(), isPackaged: true, whenReady: native.ready, focus: vi.fn(), on: vi.fn(), removeListener: vi.fn(), exit: native.exit },
  dialog: { showMessageBox: native.message },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
}))
vi.mock('../src/migration-source-context.ts', () => ({ migrationSourceContext: () => ({ name: 'Fixture', sourceData: resolve('/fixture/source-data'), sourceConfig: resolve('/fixture/source-config') }) }))
vi.mock('../src/data-migration.ts', () => ({ coordinateDataMigration: native.coordinateData }))
vi.mock('../src/data-migration-dialogs.ts', () => ({ chooseDataMigration: native.chooseData, confirmDataMigration: native.confirmData, showDataMigrationResult: native.dataResult }))
afterEach(() => vi.resetAllMocks())
const signal = (): AbortSignal => new AbortController().signal

it('does not select a destination when unavailable, guarded, or cancelled', async () => {
  expect(await chooseNativeMigration({ status: 'unavailable' }, signal())).toBeUndefined()
  expect(await chooseNativeMigration({ status: 'guarded', transaction: resolve('/fixture/transaction'), state: 'pending' }, signal())).toBeUndefined()
  native.chooseData.mockResolvedValue(undefined)
  expect(await chooseNativeMigration({ status: 'clear' }, signal())).toBeUndefined()
  expect(native.chooseData).toHaveBeenCalledOnce()
  expect(native.coordinateData).not.toHaveBeenCalled()
})

it.skipIf(process.platform !== 'darwin')('runs data-only maintenance with fixed source roots and no vault access', async () => {
  const command = { version: 1 as const, action: 'migrate-data' as const, targetProfile: resolve('/fixture/native') }
  native.chooseData.mockResolvedValue(command)
  native.coordinateData.mockResolvedValue({ status: 'cancelled' })
  await (await prepareNativeMigrationHost({ status: 'clear' }))()
  expect(native.coordinateData).toHaveBeenCalledWith(command, expect.objectContaining({ sourceData: resolve('/fixture/source-data'), sourceConfig: resolve('/fixture/source-config'), confirm: expect.any(Function) }))
  const options = native.coordinateData.mock.calls[0]![1]
  await options.confirm({ kind: 'fixture' })
  expect(native.confirmData).toHaveBeenCalledWith({ kind: 'fixture' }, options.signal)
  expect(native.dataResult).toHaveBeenCalledWith({ status: 'cancelled' }, options.signal)
  expect(native.exit).toHaveBeenCalledWith(0)
})

it.skipIf(process.platform !== 'darwin')('isolates Chromium before readiness and cleans cancelled maintenance', async () => {
  native.chooseData.mockResolvedValue(undefined)
  const run = await prepareNativeMigrationHost({ status: 'clear' })
  const temporary = native.setPath.mock.calls[0]![1] as string
  expect(native.setPath.mock.calls).toEqual([['userData', temporary], ['sessionData', temporary]])
  expect((await stat(temporary)).mode & 0o777).toBe(0o700)
  expect(native.ready).not.toHaveBeenCalled()
  await run()
  expect(native.exit).toHaveBeenCalledWith(0)
  expect(native.coordinateData).not.toHaveBeenCalled()
  await expect(access(temporary)).rejects.toThrow()
})

it.skipIf(process.platform !== 'darwin')('shows a bounded failure message without leaking internal errors', async () => {
  native.chooseData.mockResolvedValue({ version: 1, action: 'migrate-data', targetProfile: resolve('/fixture/native') })
  native.coordinateData.mockRejectedValue(new Error('private diagnostic must not reach UI'))
  await (await prepareNativeMigrationHost({ status: 'clear' }))()
  expect(native.exit).toHaveBeenCalledWith(1)
  expect(native.message.mock.calls[0]![0].message).toBe('无法开始或继续迁移')
  expect(JSON.stringify(native.message.mock.calls)).not.toContain('private diagnostic')
})
