import type { Router } from 'vue-router'
import type { WorkbenchSection } from './workbench-navigation'

/** Window event carrying a command from a native host's toolbar or menu to the workbench. */
export const nativeCommandEvent = 'craft-hub:native-command'
export const nativeSelectionEvent = 'craft-hub:native-selection'

/** Selection only: the existing workbench still owns trust, review and execution. */
export interface NativeSelection { projectId: string, capabilityId?: string }

/** Prefill payload for opening Quick Capture from a document checklist or selection. */
export interface CaptureSeed {
  title: string
  notes?: string
}

/** Let native chrome follow the shared page classification after integration declarations finish loading. */
export function reportNativeRoute(path: string, section?: WorkbenchSection, target: Window = window): void {
  const host = target as NativeHostWindow
  if (host.__craftHubNativeHost === 'macos')
    host.webkit?.messageHandlers?.craftHubNative?.postMessage({ type: 'route', path, ...(section ? { section } : {}) })
}

/** Ask the macOS host for an independent panel; ordinary browsers keep their web dialogs. */
export function requestNativePanel(type: 'palette' | 'capture' | 'settings', mode?: string, seed?: CaptureSeed, target: Window = window): boolean {
  const host = target as NativeHostWindow
  const handler = host.webkit?.messageHandlers?.craftHubNative
  if (host.__craftHubNativeHost !== 'macos' || !handler)
    return false
  const title = seed?.title.trim().slice(0, 500)
  const notes = seed?.notes?.trim().slice(0, 2000)
  const normalizedSeed = type === 'capture' && title
    ? { title, ...(notes ? { notes } : {}) }
    : undefined
  handler.postMessage({
    type,
    ...(mode ? { mode } : {}),
    ...(normalizedSeed ? { seed: normalizedSeed } : {}),
  })
  return true
}

/** Report readiness only after the initial project catalog and application listeners are installed. */
export function nativeWorkbenchReady(target: Window = window): void {
  target.performance?.mark?.('craft-hub:workbench-ready')
  const host = target as NativeHostWindow
  if (host.__craftHubNativeHost === 'macos')
    host.webkit?.messageHandlers?.craftHubNative?.postMessage({ type: 'ready' })
}

/** Notify the macOS host when an embedded editor has unsaved drafts or unresolved conflicts. */
export function reportNativeDraftDirty(dirty: boolean, target: Window = window): void {
  const host = target as NativeHostWindow
  if (host.__craftHubNativeHost === 'macos')
    host.webkit?.messageHandlers?.craftHubNative?.postMessage({ type: 'draft-dirty', dirty: Boolean(dirty) })
}

/** Commands a native host may send; each maps to an action the web UI already offers through its own chrome. */
const commands = ['palette', 'settings', 'configuration', 'history', 'transfer', 'help'] as const
export type NativeCommand = typeof commands[number]

const nativeCommands = new Set<string>(commands)

interface NativeHostWindow extends Window {
  __craftHubNativeHost?: unknown
  __craftHubNativePrimaryPaths?: unknown
  __craftHubNavigate?: (path: string) => Promise<void>
  __craftHubCommand?: (command: string) => void
  __craftHubSelect?: (selection: unknown) => void
  webkit?: { messageHandlers?: { craftHubNative?: { postMessage: (message: unknown) => void } } }
}

/** Return whether this document is hosted inside a native shell that provides primary chrome. */
export function isNativeHost(target: Window = window): boolean {
  const kind = (target as NativeHostWindow).__craftHubNativeHost
  return typeof kind === 'string' && /^[a-z]+$/.test(kind)
}

/** Return same-app web routes promoted directly into the native shell's primary sidebar. */
export function nativePrimaryPaths(target: Window = window): string[] {
  if (!isNativeHost(target))
    return []
  const paths = (target as NativeHostWindow).__craftHubNativePrimaryPaths
  if (!Array.isArray(paths))
    return []
  return paths.filter((item): item is string => typeof item === 'string' && item.startsWith('/') && !item.startsWith('//'))
}

/**
 * Connect the web UI to a native host that draws its own sidebar and toolbar around it. The host defines
 * `__craftHubNativeHost` before the page loads; the web UI then hides its own window chrome, accepts in-app
 * navigation and command requests, and reports each route back so the native sidebar can follow.
 */
export function installNativeHost(router: Router, target: Window = window): boolean {
  const host = target as NativeHostWindow
  if (!isNativeHost(target))
    return false
  const kind = host.__craftHubNativeHost as string
  host.document.documentElement.dataset.nativeHost = kind
  host.__craftHubNavigate = async (path) => {
    // Only same-app paths; a protocol-relative or absolute URL would leave the workbench.
    if (path.startsWith('/') && !path.startsWith('//'))
      await router.push(path)
  }
  host.__craftHubCommand = (command) => {
    if (nativeCommands.has(command))
      host.dispatchEvent(new CustomEvent<NativeCommand>(nativeCommandEvent, { detail: command as NativeCommand }))
  }
  host.__craftHubSelect = (selection) => {
    if (!selection || typeof selection !== 'object' || Array.isArray(selection))
      return
    const input = selection as Record<string, unknown>
    if (Object.keys(input).some(key => !['projectId', 'capabilityId'].includes(key))
      || typeof input.projectId !== 'string' || !input.projectId || input.projectId.length > 1024
      || (input.capabilityId !== undefined && (typeof input.capabilityId !== 'string' || input.capabilityId.length > 4096))) {
      return
    }
    host.dispatchEvent(new CustomEvent<NativeSelection>(nativeSelectionEvent, { detail: {
      projectId: input.projectId,
      ...(typeof input.capabilityId === 'string' ? { capabilityId: input.capabilityId } : {}),
    } }))
  }
  router.afterEach((to) => {
    host.webkit?.messageHandlers?.craftHubNative?.postMessage({ type: 'route', path: to.path })
  })
  return true
}
