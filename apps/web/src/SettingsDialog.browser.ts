/// <reference lib="dom" />

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import SettingsDialog from './SettingsDialog.vue'
import './desktop.css'
import './styles.css'

it.each(['light', 'dark'])('keeps full settings opaque over the %s macOS window material', async (theme) => {
  await page.viewport(1280, 820)
  const root = document.documentElement
  const background = theme === 'light' ? 'rgb(245, 245, 245)' : 'rgb(32, 32, 32)'
  root.dataset.nativeHost = 'macos'
  root.dataset.nativeWindowMaterial = 'sidebar'
  root.dataset.theme = theme
  root.style.setProperty('--native-window-background', background)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'unconfigured' })))
  const wrapper = mount(SettingsDialog, { props: { open: true }, attachTo: document.body, global: { plugins: [createPinia()] } })
  try {
    await flushPromises()
    expect(getComputedStyle(root).getPropertyValue('--workbench-canvas').trim()).toBe('transparent')
    for (const selector of ['.settings-dialog', '.settings-header', '.settings-tab-panels']) {
      expect(getComputedStyle(document.querySelector(selector)!).backgroundColor, selector).toBe(background)
    }
    const panels = document.querySelector('.settings-tab-panels')!
    expect(panels.scrollWidth).toBeLessThanOrEqual(panels.clientWidth)
  }
  finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
    delete root.dataset.nativeHost
    delete root.dataset.nativeWindowMaterial
    delete root.dataset.theme
    root.style.removeProperty('--native-window-background')
  }
})
