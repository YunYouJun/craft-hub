/* eslint-disable perfectionist/sort-imports -- The bootstrap must evaluate before the runtime's dependencies. */
import type { ProfileLease } from 'craft-hub'
import './node-network-bootstrap.ts'
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { communityDistribution, HostExtensionManager, startCraftHubServer } from 'craft-hub'
import { openSystemTarget } from './adapters/open-targets.ts'
import { loadDesktopDistributionManifest } from './distribution.ts'
import { bundledHostExtensionControls, createBuiltinHostPlugins, createDesktopHostRuntime } from './host-runtime.ts'
import { NativeCloudService } from './native-cloud.ts'
import { NativeCodexActivity } from './native-codex-activity.ts'
import { createNativeExtensionHandler, NativeExtensionControls } from './native-extensions.ts'
import { NativeDeviceVault, NativeHostChannel } from './native-host-channel.ts'
import { NativeYunleAuthClient } from './native-yunle-auth.ts'
import { createNativeNavigationService } from './native-navigation.ts'
import { createProjectLaunchService } from './project-launch.ts'
import { createSessionGuard, createSidecarRequestHandler } from './sidecar-host.ts'
import { acquireSidecarProfileLease } from './sidecar-profile.ts'
import { installWorkstationLauncher, WorkstationProjects, workstationProjects } from './workstation-projects.ts'
import { takeConfigurationBackupKeys } from './workstation-runtime.ts'
/* eslint-enable perfectionist/sort-imports */

/**
 * Runtime sidecar for the native macOS host (ADR 0012). It composes the same runtime as the Electron host, serves it
 * on IPv4 loopback behind a one-use bootstrap, and exits when the native host closes its stdin pipe, including after
 * the host crashes or is force quit.
 */
async function main(): Promise<void> {
  const root = process.env.CRAFT_HUB_SIDECAR_DIR
  if (!root)
    throw new Error('The runtime sidecar requires CRAFT_HUB_SIDECAR_DIR')
  const lease = await acquireSidecarProfileLease(root)
  try {
    await startSidecar(root, lease)
  }
  catch (error) {
    lease.release()
    throw error
  }
}

async function startSidecar(root: string, profileLease: ProfileLease): Promise<void> {
  const configurationEnvironment = takeConfigurationBackupKeys(process.env)
  // A sidecar must not attach to a delivery broker configured for another host.
  delete process.env.CRAFT_HUB_DEVICE_CONFIG
  const dataDir = resolve(root, 'runtime')
  const configDir = resolve(root, 'config')
  await Promise.all([mkdir(dataDir, { recursive: true, mode: 0o700 }), mkdir(configDir, { recursive: true, mode: 0o700 })])

  const manifestPath = fileURLToPath(new URL('../distribution.json', import.meta.url))
  const distribution = loadDesktopDistributionManifest(manifestPath)
  // The private channel is negotiated by the owning native app. Legacy/preflight sidecars keep host auth/cloud disabled.
  const nativeChannel = process.env.CRAFT_HUB_NATIVE_HOST_CHANNEL === '1'
    ? new NativeHostChannel(process.stdin, process.stdout)
    : undefined
  const workstationDirectory = fileURLToPath(new URL('../workstation-runtime', import.meta.url))
  const builtinPlugins = createBuiltinHostPlugins({
    workstationDirectory,
    dataDir,
    configurationEnvironment,
    yunleTodoHostAuth: nativeChannel ? new NativeYunleAuthClient(nativeChannel) : undefined,
  })
  const hostExtensions = new HostExtensionManager(dataDir)
  const activity = new NativeCodexActivity({ dataDir })
  const [runtimeResult, activityResult] = await Promise.allSettled([
    createDesktopHostRuntime({
      builtinPlugins: builtinPlugins.plugins,
      optionalPlugins: builtinPlugins.optionalPlugins,
      configDir,
      dataDir,
      profileLease,
      distribution: distribution?.distribution ?? communityDistribution,
      distributionPlugins: distribution?.hostPlugins?.length
        ? { id: distribution.distribution.id, name: distribution.distribution.name, manifestPath, modules: distribution.hostPlugins }
        : undefined,
      hostExtensions,
      logError: message => process.stderr.write(`${message}\n`),
    }),
    activity.start(),
  ])
  if (runtimeResult.status === 'rejected') {
    await activity.close().catch(() => {})
    throw runtimeResult.reason
  }
  if (activityResult.status === 'rejected') {
    await Promise.allSettled([runtimeResult.value.close(), activity.close()])
    throw activityResult.reason
  }
  const runtime = runtimeResult.value
  const secret = randomBytes(32).toString('hex')
  const nativeApiToken = randomBytes(32).toString('hex')
  const guard = createSessionGuard(secret, nativeApiToken)
  const cloud = nativeChannel
    ? new NativeCloudService({
        endpoint: process.env.CRAFT_HUB_CLOUD_ENDPOINT,
        webOrigin: process.env.CRAFT_HUB_CLOUD_ORIGIN,
        callbackScheme: 'craft-hub',
        dataDir,
        platform: process.platform,
        runtime,
        vault: new NativeDeviceVault(nativeChannel),
        openExternal: openSystemTarget,
      }, process.env.CRAFT_HUB_CLOUD_CONFIGURATION_INVALID === '1')
    : undefined
  const bundledControls = bundledHostExtensionControls(hostExtensions, builtinPlugins)
  const extensionHandler = createNativeExtensionHandler(guard, new NativeExtensionControls(
    hostExtensions,
    bundledControls.status,
    new Set(['workstation', ...builtinPlugins.plugins.map(plugin => plugin.id), ...builtinPlugins.optionalPlugins.map(plugin => plugin.id), runtime.distribution.id]),
  ))
  const repositories = new WorkstationProjects(
    id => runtime.projects.get(id),
    workstationProjects(workstationDirectory),
    () => installWorkstationLauncher(workstationDirectory),
    () => runtime.projects.list(),
  )
  const inspectActivity = async (): Promise<{ idle: boolean, reasons: string[] }> => {
    const reasons: string[] = []
    if (repositories.busy)
      reasons.push('workstation-projects')
    if (runtime.projectRunSummaries().some(summary => summary.running > 0))
      reasons.push('runs')
    if ((await runtime.agentTasks.list()).some(task => task.status === 'running'))
      reasons.push('agent-tasks')
    if (runtime.environmentSources.snapshot().connections.some(job => job.state === 'connecting' || job.state === 'authentication-required'))
      reasons.push('environment-sources')
    try {
      const catalog = await runtime.softwareCatalogSnapshot({ localDiscovery: false })
      for (const source of catalog.sources) {
        if (source.canManage !== true)
          continue
        const supportsRuns = !source.error && (source.operationSupport === undefined || (source.operationSupport.state === 'available' && source.operationSupport.operations.runs?.supported === true))
        if (!supportsRuns) {
          reasons.push('software-state-unavailable')
          break
        }
        const runs = await runtime.softwareInstallationRuns(source.id)
        if (runs.runs.some(run => ['queued', 'running', 'cancelling'].includes(run.state))) {
          reasons.push('software-installations')
          break
        }
      }
    }
    catch {
      reasons.push('software-state-unavailable')
    }
    if (cloud) {
      const snapshot = cloud.snapshot()
      if (snapshot.status.state === 'connecting' || snapshot.status.busy === true || snapshot.approvals.length > 0)
        reasons.push('personal-cloud')
    }
    return { idle: reasons.length === 0, reasons }
  }
  const hostHandler = createSidecarRequestHandler(
    guard,
    () => runtime,
    undefined,
    undefined,
    bundledControls,
    createProjectLaunchService(() => runtime, {
      openURL: openSystemTarget,
      openPath: openSystemTarget,
      reportError: message => process.stderr.write(`${message}\n`),
    }),
    createNativeNavigationService(() => runtime),
    inspectActivity,
  )
  const server = await startCraftHubServer({
    host: '127.0.0.1',
    port: 0,
    runtime,
    staticDir: fileURLToPath(new URL('../../web/dist', import.meta.url)),
    authorizeRequest: request => guard.authorize(request),
    handleHostRequest: async (request, response) => await activity.handle(request, response, guard) || await cloud?.handle(request, response, guard)
      || await repositories.handle(request, response, guard) || await extensionHandler(request, response) || hostHandler(request, response),
  })
  guard.setOrigin(server.url)

  let closing = false
  async function shutdown(): Promise<void> {
    if (closing)
      return
    closing = true
    const deadline = setTimeout(() => process.exit(1), 5000)
    deadline.unref()
    const cloudCleanup = cloud?.close()
    nativeChannel?.close()
    await Promise.allSettled([...builtinPlugins.closeConnections(), cloudCleanup, activity.close()])
    await server.close({ processExiting: true })
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
  process.stdin.resume()
  process.stdin.once('end', () => void shutdown())
  process.stdout.write(`${JSON.stringify({ version: 1, url: `${server.url}/__craft_hub_host/bootstrap?token=${secret}`, nativeApiToken, pid: process.pid })}\n`)
  await cloud?.controller.start()
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Runtime sidecar failed to start'}\n`)
  process.exit(1)
})
