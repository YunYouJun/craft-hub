// @vitest-environment happy-dom
/// <reference lib="dom" />
import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { installNativeHost, isNativeHost, nativeCommandEvent, nativePrimaryPaths, nativeSelectionEvent, nativeWorkbenchReady, reportNativeDraftDirty, reportNativeRoute, requestNativePanel } from './native-host'
import { createWorkbenchRouter } from './router'

type TestWindow = Window & Record<string, unknown>

afterEach(() => {
  const host = window as unknown as TestWindow
  for (const key of ['__craftHubNativeHost', '__craftHubNativePrimaryPaths', '__craftHubNavigate', '__craftHubCommand', '__craftHubSelect', 'webkit'])
    delete host[key]
  delete document.documentElement.dataset.nativeHost
})

it('leaves an ordinary browser or Electron page untouched', () => {
  const router = createWorkbenchRouter(createMemoryHistory())
  expect(installNativeHost(router)).toBe(false)
  expect(document.documentElement.dataset.nativeHost).toBeUndefined()
  expect((window as unknown as TestWindow).__craftHubNavigate).toBeUndefined()
})

it('hides web chrome, follows native navigation and reports routes to the host', async () => {
  const postMessage = vi.fn()
  const host = window as unknown as TestWindow
  host.__craftHubNativeHost = 'macos'
  host.webkit = { messageHandlers: { craftHubNative: { postMessage } } }
  const router = createWorkbenchRouter(createMemoryHistory())
  expect(installNativeHost(router)).toBe(true)
  expect(document.documentElement.dataset.nativeHost).toBe('macos')

  await (host.__craftHubNavigate as (path: string) => Promise<void>)('/tools')
  expect(router.currentRoute.value.path).toBe('/tools')
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'route', path: '/tools' })

  // Protocol-relative and absolute targets would leave the workbench, so they are ignored.
  await (host.__craftHubNavigate as (path: string) => Promise<void>)('//example.com/tools')
  await (host.__craftHubNavigate as (path: string) => Promise<void>)('https://example.com')
  expect(router.currentRoute.value.path).toBe('/tools')

  const commands: unknown[] = []
  const record = (event: Event): void => {
    commands.push((event as CustomEvent).detail)
  }
  window.addEventListener(nativeCommandEvent, record)
  const command = host.__craftHubCommand as (name: string) => void
  command('palette')
  command('settings')
  command('configuration')
  // Unknown commands do not reach the workbench.
  command('run-project')
  window.removeEventListener(nativeCommandEvent, record)
  expect(commands).toEqual(['palette', 'settings', 'configuration'])
})

it('ignores a host marker that is not a plain identifier', () => {
  const host = window as unknown as TestWindow
  host.__craftHubNativeHost = 'macos"><script>'
  expect(installNativeHost(createWorkbenchRouter(createMemoryHistory()))).toBe(false)
  expect(document.documentElement.dataset.nativeHost).toBeUndefined()
})

it('reports the shared page section only to a macOS host', () => {
  const postMessage = vi.fn()
  const host = window as unknown as TestWindow
  host.webkit = { messageHandlers: { craftHubNative: { postMessage } } }
  reportNativeRoute('/integrations/fixture/configuration', 'environment')
  expect(postMessage).not.toHaveBeenCalled()
  host.__craftHubNativeHost = 'macos'
  reportNativeRoute('/integrations/fixture/configuration', 'environment')
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'route', path: '/integrations/fixture/configuration', section: 'environment' })
})

it('opens native panels only with a macOS bridge and reports application readiness', () => {
  expect(requestNativePanel('settings')).toBe(false)
  expect(requestNativePanel('capture')).toBe(false)
  const host = window as unknown as TestWindow
  host.__craftHubNativeHost = 'macos'
  expect(requestNativePanel('palette')).toBe(false)
  const postMessage = vi.fn()
  host.webkit = { messageHandlers: { craftHubNative: { postMessage } } }
  expect(requestNativePanel('palette', 'commands')).toBe(true)
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'palette', mode: 'commands' })
  expect(requestNativePanel('settings')).toBe(true)
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'settings' })
  expect(requestNativePanel('capture')).toBe(true)
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'capture' })
  expect(requestNativePanel('capture', undefined, { title: '  Follow up  ', notes: 'From document: Spec' })).toBe(true)
  expect(postMessage).toHaveBeenLastCalledWith({
    type: 'capture',
    seed: { title: 'Follow up', notes: 'From document: Spec' },
  })
  nativeWorkbenchReady()
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'ready' })
  reportNativeDraftDirty(true)
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'draft-dirty', dirty: true })
  reportNativeDraftDirty(false)
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'draft-dirty', dirty: false })
})

it('accepts project and capability selection but rejects execution and trust fields', () => {
  const host = window as unknown as TestWindow
  host.__craftHubNativeHost = 'macos'
  installNativeHost(createWorkbenchRouter(createMemoryHistory()))
  const events: unknown[] = []
  const listener = (event: Event): void => {
    events.push((event as CustomEvent).detail)
  }
  window.addEventListener(nativeSelectionEvent, listener)
  const select = host.__craftHubSelect as (input: unknown) => void
  select({ projectId: 'project', capabilityId: 'build' })
  select({ projectId: 'project', execute: true })
  select({ projectId: 'project', trust: 'trusted' })
  select({ projectId: 'project', capabilityId: 42 })
  select(null)
  select([])
  window.removeEventListener(nativeSelectionEvent, listener)
  expect(events).toEqual([{ projectId: 'project', capabilityId: 'build' }])
})

it('exposes native host detection and validated direct primary paths', () => {
  const host = window as unknown as TestWindow
  expect(isNativeHost()).toBe(false)
  expect(nativePrimaryPaths()).toEqual([])

  host.__craftHubNativeHost = 'macos'
  expect(isNativeHost()).toBe(true)
  expect(nativePrimaryPaths()).toEqual([])

  host.__craftHubNativePrimaryPaths = [
    '/integrations/example/board',
    '/activity',
    '//evil.example/path',
    'https://evil.example/path',
    42,
    'relative',
  ]
  expect(nativePrimaryPaths()).toEqual(['/integrations/example/board', '/activity'])

  host.__craftHubNativeHost = 'invalid-host!'
  expect(isNativeHost()).toBe(false)
  expect(nativePrimaryPaths()).toEqual([])
})
