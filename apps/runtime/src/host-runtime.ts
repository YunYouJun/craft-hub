import type { YunleTodoHostAuth } from '@craft-hub/craft-hub-plugin-yunlefun-todo'
import type { CraftHubPlugin, DistributionConfig, HostExtensionManager, HostExtensionStatus, ProfileLease, WorkbenchCodexSetting } from 'craft-hub'
import { dirname, resolve } from 'node:path'
import codexConfigurationPlugin from '@craft-hub/craft-hub-plugin-codex'
import { createGitHubProjectsPlugin } from '@craft-hub/craft-hub-plugin-github-projects'
import { createYunlefunTodoPlugin } from '@craft-hub/craft-hub-plugin-yunlefun-todo'
import { acquireProfileLease, CraftHubRuntime, getCraftHubConfigDir, loadCraftHubPlugins } from 'craft-hub'
import xiaomiCloudManifest from '../../../packages/craft-hub-plugin-xiaomi-cloud/package.json' with { type: 'json' }
import { CodexAgentTaskProvider } from './codex-agent-task-provider.ts'
import { CodexWorkAssistant } from './codex-work-assistant.ts'
import { desktopWorkstation } from './workstation-runtime.ts'

/**
 * A plugin shipped with the application that loads only when the user enables it in plugin management. Without a
 * saved choice, `enabledByDefault` decides, so existing users keep what they already use.
 */
export type OptionalHostPlugin = {
  id: string
  name: string
  enabledByDefault: () => Promise<boolean>
} & ({ plugin: CraftHubPlugin, load?: never, version?: never } | { plugin?: never, load: () => Promise<CraftHubPlugin>, version: string })

/** Built-in host plugins every desktop host composes into its runtime, with the connections to close on shutdown. */
export interface BuiltinHostPlugins {
  plugins: CraftHubPlugin[]
  optionalPlugins: OptionalHostPlugin[]
  workstation: ReturnType<typeof desktopWorkstation>
  closeConnections: () => Promise<void>[]
}

/** Host plugins a distribution manifest declares, resolved from the manifest's directory. */
export interface DistributionHostPlugins {
  id: string
  name: string
  manifestPath: string
  modules: string[]
}

/** Inputs shared by the desktop runtime hosts and sidecar. */
export interface DesktopHostRuntimeOptions {
  dataDir: string
  /** Trusted host handoff when protection must begin before profile directory creation. */
  profileLease?: ProfileLease
  /** Portable user configuration; defaults to the runtime's own configuration directory. */
  configDir?: string
  distribution: DistributionConfig
  distributionPlugins?: DistributionHostPlugins
  builtinPlugins: CraftHubPlugin[]
  optionalPlugins?: OptionalHostPlugin[]
  hostExtensions: HostExtensionManager
  logError: (message: string) => void
}

export function createBuiltinHostPlugins(options: { workstationDirectory: string, workstationExecutable?: string, dataDir: string, configurationEnvironment?: NodeJS.ProcessEnv, yunleTodoHostAuth?: YunleTodoHostAuth }): BuiltinHostPlugins {
  const connections: Array<{ close: () => Promise<void> }> = []
  let xiaomiCloud: Promise<CraftHubPlugin> | undefined
  const workstation = desktopWorkstation({ directory: options.workstationDirectory, executable: options.workstationExecutable, configurationEnvironment: options.configurationEnvironment })
  const loadXiaomiCloud = (): Promise<CraftHubPlugin> => xiaomiCloud ??= (async () => {
    const { createXiaomiCloudPlugin } = await import('@craft-hub/craft-hub-plugin-xiaomi-cloud')
    const plugin = createXiaomiCloudPlugin({ dataDir: options.dataDir })
    connections.push(plugin)
    return plugin
  })()
  return {
    plugins: [codexConfigurationPlugin, workstation.plugin, createYunlefunTodoPlugin({ dataDir: options.dataDir, hostAuth: options.yunleTodoHostAuth }), createGitHubProjectsPlugin()],
    optionalPlugins: [
      { id: 'xiaomi-cloud', name: 'Xiaomi Cloud', version: xiaomiCloudManifest.version, load: loadXiaomiCloud, enabledByDefault: async () => false },
    ],
    workstation,
    closeConnections: () => connections.map(connection => connection.close()),
  }
}

/** Whether an optional plugin loads: the user's saved choice, otherwise its default. */
export async function isOptionalHostPluginEnabled(hostExtensions: HostExtensionManager, optional: OptionalHostPlugin): Promise<boolean> {
  return await hostExtensions.bundledChoice(optional.id) ?? await optional.enabledByDefault()
}

/** Plugin management entries for optional plugins, reporting whether each loads on the next startup. */
export async function optionalHostPluginStatus(hostExtensions: HostExtensionManager, optionalPlugins: OptionalHostPlugin[]): Promise<NonNullable<HostExtensionStatus['bundledExtensions']>> {
  return Promise.all(optionalPlugins.map(async optional => ({
    id: optional.id,
    name: optional.name,
    version: optional.plugin?.version ?? optional.version ?? '',
    optional: true,
    enabled: await isOptionalHostPluginEnabled(hostExtensions, optional),
  })))
}

/**
 * Compose the runtime a desktop host serves: distribution host plugins first, then approved host extensions, then
 * the built-in plugins a distribution does not replace, including optional ones the user enabled, with Codex
 * providing agent tasks and the work assistant. Plugin load failures are reported as diagnostics instead of
 * stopping the host.
 */
export async function createDesktopHostRuntime(options: DesktopHostRuntimeOptions): Promise<CraftHubRuntime> {
  const lease = options.profileLease ?? await acquireProfileLease([resolve(options.dataDir), resolve(options.configDir ?? getCraftHubConfigDir())])
  try {
    let runtime!: CraftHubRuntime
    const codexSettings = async (): Promise<WorkbenchCodexSetting> => (await runtime.settings.get()).settings['workbench.codex']
    const distributionPlugins = options.distributionPlugins?.modules.length ? options.distributionPlugins : undefined
    const configuredPlugins = distributionPlugins
      ? await loadCraftHubPlugins(distributionPlugins.modules, { baseDir: dirname(distributionPlugins.manifestPath) })
      : { plugins: [], diagnostics: [] }
    const preloadedModules = distributionPlugins && !configuredPlugins.diagnostics.length
      ? options.hostExtensions.prepare(distributionPlugins).modules
      : []
    const enabledOptional: CraftHubPlugin[] = []
    for (const optional of options.optionalPlugins ?? []) {
      if (await isOptionalHostPluginEnabled(options.hostExtensions, optional))
        enabledOptional.push(optional.load ? await optional.load() : optional.plugin)
    }
    const hostPlugins = await options.hostExtensions.load([
      ...configuredPlugins.plugins,
      ...[...options.builtinPlugins, ...enabledOptional].filter(builtin => !configuredPlugins.plugins.some(plugin => plugin.id === builtin.id)),
    ], preloadedModules)
    hostPlugins.diagnostics.unshift(...configuredPlugins.diagnostics)
    for (const diagnostic of hostPlugins.diagnostics)
      options.logError(`Host Plugin ${diagnostic.pluginId} failed to load: ${diagnostic.message}`)
    runtime = new CraftHubRuntime({
      agentTaskProvider: new CodexAgentTaskProvider(codexSettings),
      workAssistantProvider: new CodexWorkAssistant(codexSettings),
      dataDir: options.dataDir,
      profileLease: lease,
      ...(options.configDir ? { configDir: options.configDir } : {}),
      distribution: options.distribution,
      pluginDiagnostics: hostPlugins.diagnostics,
      plugins: hostPlugins.plugins,
    })
    return runtime
  }
  catch (error) {
    lease.release()
    throw error
  }
}

/** Allow the native host to toggle only shipped optional plugins, never arbitrary executable modules. */
export function bundledHostExtensionControls(manager: HostExtensionManager, builtins: BuiltinHostPlugins): {
  status: () => Promise<HostExtensionStatus>
  setEnabled: (id: string, enabled: boolean) => Promise<HostExtensionStatus>
} {
  const status = async (): Promise<HostExtensionStatus> => ({
    ...await manager.status(),
    bundledExtensions: [
      ...(builtins.workstation.bundled ? [{ id: 'workstation', name: 'Workstation', version: builtins.workstation.bundled.version }] : []),
      ...await optionalHostPluginStatus(manager, builtins.optionalPlugins),
    ],
  })
  return {
    status,
    async setEnabled(id, enabled) {
      if (!builtins.optionalPlugins.some(plugin => plugin.id === id))
        throw new Error('Only optional plugins shipped with this app can be changed')
      await manager.setBundledEnabled(id, enabled)
      return status()
    },
  }
}
