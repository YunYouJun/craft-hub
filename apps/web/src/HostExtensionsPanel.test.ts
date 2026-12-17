// @vitest-environment happy-dom
/// <reference lib="dom" />

import type { HostExtensionStatus } from 'craft-hub'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import HostExtensionsPanel from './HostExtensionsPanel.vue'
import { useI18n } from './i18n'

afterEach(() => {
  delete window.craftHubDesktop
})

it('shows the prebuilt environment engine separately from removable extensions', async () => {
  useI18n().setLocale('zh-CN')
  window.craftHubDesktop = { hostExtensions: vi.fn(async () => ({ extensions: [], diagnostics: [], restartRequired: false, bundledExtensions: [{ id: 'workstation', name: 'Workstation', version: '0.1.0' }] })) }
  const wrapper = mount(HostExtensionsPanel, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  const bundled = wrapper.get('[data-testid="bundled-host-extensions"]')
  expect(bundled.text()).toContain('Workstation')
  expect(bundled.text()).toContain('随应用提供')
  expect(bundled.text()).toContain('打开环境恢复')
  expect(bundled.find('button').exists()).toBe(false)
  wrapper.unmount()
})

it('turns an optional bundled plugin on or off and asks for a restart', async () => {
  useI18n().setLocale('zh-CN')
  const optional = { id: 'xiaomi-cloud', name: 'Xiaomi Cloud', version: '0.1.0', optional: true, enabled: false }
  const setHostExtensionEnabled = vi.fn(async (_id: string, enabled: boolean) => ({ extensions: [], diagnostics: [], restartRequired: true, bundledExtensions: [{ ...optional, enabled }] }))
  window.craftHubDesktop = { hostExtensions: vi.fn(async () => ({ extensions: [], diagnostics: [], restartRequired: false, bundledExtensions: [optional] })), setHostExtensionEnabled }
  const wrapper = mount(HostExtensionsPanel, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })
  await flushPromises()
  const bundled = wrapper.get('[data-testid="bundled-host-extensions"]')
  expect(bundled.text()).toContain('已禁用')
  expect(bundled.text()).toContain('启用后才会加载')
  expect(bundled.text()).not.toContain('打开环境恢复')
  await bundled.get('button').trigger('click')
  await flushPromises()
  expect(setHostExtensionEnabled).toHaveBeenCalledWith('xiaomi-cloud', true)
  expect(wrapper.get('[data-testid="bundled-host-extensions"]').text()).toContain('启动时加载')
  expect(wrapper.text()).toContain('重启')
  wrapper.unmount()
})

it('installs, disables and removes extensions with a persistent restart prompt', async () => {
  useI18n().setLocale('zh-CN')
  const installed: HostExtensionStatus = { extensions: [{ id: 'acme', name: 'Acme', enabled: true, manifestPath: '/example/distribution.json', modules: ['/example/host.mjs'] }], diagnostics: [], restartRequired: true }
  const installHostExtension = vi.fn(async () => installed)
  const setHostExtensionEnabled = vi.fn(async () => ({ ...installed, extensions: installed.extensions.map(item => ({ ...item, enabled: false })) }))
  const removeHostExtension = vi.fn(async () => ({ ...installed, extensions: [] }))
  const restartForHostExtensions = vi.fn(async () => {})
  window.craftHubDesktop = {
    hostExtensions: vi.fn(async () => ({ extensions: [], diagnostics: [], restartRequired: false })),
    installHostExtension,
    setHostExtensionEnabled,
    removeHostExtension,
    restartForHostExtensions,
  }
  const wrapper = mount(HostExtensionsPanel)
  const click = async (label: string) => {
    await wrapper.findAll('button').find(button => button.text() === label)!.trigger('click')
    await flushPromises()
  }
  await flushPromises()
  await click('添加宿主扩展…')
  expect(wrapper.text()).toContain('Acme')
  expect(wrapper.text()).toContain('重启 Craft Hub 后生效')
  await click('停用')
  expect(setHostExtensionEnabled).toHaveBeenCalledWith('acme', false)
  expect(wrapper.text()).toContain('已禁用')
  await click('移除')
  expect(removeHostExtension).toHaveBeenCalledWith('acme')
  expect(wrapper.text()).toContain('重启 Craft Hub 后生效')
  await click('重启 Craft Hub')
  expect(restartForHostExtensions).toHaveBeenCalledOnce()
  wrapper.unmount()
})

it('does not offer external extension installation on a bundled-only host', async () => {
  useI18n().setLocale('zh-CN')
  window.craftHubDesktop = { hostExtensions: vi.fn(async () => ({ extensions: [], diagnostics: [], restartRequired: false })) }
  const wrapper = mount(HostExtensionsPanel)
  await flushPromises()
  expect(wrapper.findAll('button').some(button => button.text() === '添加宿主扩展…')).toBe(false)
  wrapper.unmount()
})
