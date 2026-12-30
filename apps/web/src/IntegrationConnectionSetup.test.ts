// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { useI18n } from './i18n'
import IntegrationConnectionSetup from './IntegrationConnectionSetup.vue'

const status = { connected: false, forms: [{ id: 'token', title: 'Personal token', submitLabel: 'Save and connect', fields: [{ id: 'token', label: 'Token', type: 'password' as const, required: true }] }] }
const props = { status, integrationId: 'example', actionId: 'connect', projectId: 'project-1', translate: (value: string) => value }
beforeEach(() => {
  vi.restoreAllMocks()
  useI18n().setLocale('en')
})

describe('connection setup forms', () => {
  it('offers native automatic sign-in without sending credentials through the web action API', async () => {
    const connectIntegrationBrowser = vi.fn().mockResolvedValue({ connected: true })
    window.craftHubDesktop = { connectIntegrationBrowser }
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { connected: false, forms: [{ ...status.forms[0]!, browserAuthorization: { title: 'Sign in and connect', url: 'https://cloud.example.com', allowedOrigins: ['https://cloud.example.com'], cookieOrigin: 'https://cloud.example.com', cookieNames: ['session'], requiredCookieGroups: [['session']], cookieField: 'token', originField: 'origin' } }] } } })
    try {
      expect(connectIntegrationBrowser).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('Advanced: manual connection')
      await wrapper.get('button').trigger('click')
      await flushPromises()
      expect(connectIntegrationBrowser).toHaveBeenCalledExactlyOnceWith({ integrationId: 'example', formId: 'token', projectId: 'project-1' })
      expect(invoke).not.toHaveBeenCalled()
      expect(wrapper.emitted('updated')).toHaveLength(1)
    }
    finally {
      wrapper.unmount()
      delete window.craftHubDesktop
    }
  })

  it('keeps cancelled or failed native sign-in retryable and hides host error details', async () => {
    const connectIntegrationBrowser = vi.fn().mockResolvedValueOnce({ connected: false }).mockRejectedValueOnce(new Error('must-not-show-session'))
    window.craftHubDesktop = { connectIntegrationBrowser }
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { connected: false, forms: [{ ...status.forms[0]!, browserAuthorization: { title: 'Sign in', url: 'https://cloud.example.com', allowedOrigins: ['https://cloud.example.com'], cookieOrigin: 'https://cloud.example.com', cookieNames: ['session'], requiredCookieGroups: [['session']], cookieField: 'token', originField: 'origin' } }] } } })
    try {
      await wrapper.get('button').trigger('click')
      await flushPromises()
      expect(wrapper.emitted('updated')).toBeUndefined()
      await wrapper.get('button').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Connection did not finish')
      expect(wrapper.text()).not.toContain('must-not-show-session')
      expect(wrapper.get('button').attributes('disabled')).toBeUndefined()
    }
    finally {
      wrapper.unmount()
      delete window.craftHubDesktop
    }
  })

  it('only submits on user action, confirms the selected method, clears secrets and refreshes', async () => {
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ connected: true })
    const wrapper = mount(IntegrationConnectionSetup, { props })
    expect(invoke).not.toHaveBeenCalled()
    await wrapper.get('input').setValue('secret')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('example', 'connect', { token: 'secret', method: 'token', locale: 'en' }, 'project-1', true)
    expect((wrapper.get('input').element as HTMLInputElement).value).toBe('')
    expect(wrapper.emitted('updated')).toHaveLength(1)
    wrapper.unmount()
  })

  it('opens desktop OAuth automatically and refreshes until connected', async () => {
    vi.useFakeTimers()
    const openExternalUrl = vi.fn().mockResolvedValue(undefined)
    window.craftHubDesktop = { openExternalUrl }
    vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ connected: false, authorizationUrl: 'https://example.com/oauth' })
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { connected: false, forms: [{ id: 'oauth', title: 'Connect', submitLabel: 'Connect', fields: [] }] } } })
    try {
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/oauth')
      await vi.advanceTimersByTimeAsync(2000)
      expect(wrapper.emitted('updated')).toHaveLength(1)
      await wrapper.setProps({ status: { connected: true, forms: [] } })
      await vi.advanceTimersByTimeAsync(4000)
      expect(wrapper.emitted('updated')).toHaveLength(1)
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
    }
    finally {
      wrapper.unmount()
      delete window.craftHubDesktop
      vi.useRealTimers()
    }
  })

  it('shows an explicit authorization link and does not navigate to unsafe URLs', async () => {
    vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ connected: false, authorizationUrl: 'https://example.com/oauth?state=abc' })
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { ...status, links: [{ title: 'Unsafe', url: 'javascript:alert(1)' }] } } })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('a').attributes('href')).toBe('https://example.com/oauth?state=abc')
    expect(wrapper.text()).toContain('The connection status updates automatically')
    expect(wrapper.text()).not.toContain('Unsafe')
    wrapper.unmount()
  })

  it('shares the scan control with Home, never starts it on mount and clears the image on stop or expiry', async () => {
    vi.useFakeTimers()
    const form = { id: 'qr-code', title: 'Scan', submitLabel: 'Scan', fields: [] }
    const challengeImage = 'data:image/png;base64,YWJj'
    const challengeExpiresAt = new Date(Date.now() + 6000).toISOString()
    const status = { connected: false, reviewRevision: 'review', forms: [form] }
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ connected: false, forms: [{ ...form, challengeImage, challengeExpiresAt }] })
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status } })
    try {
      expect(invoke).not.toHaveBeenCalled()
      expect(wrapper.find('form').exists()).toBe(false)
      await wrapper.get('button').trigger('click')
      await flushPromises()
      expect(wrapper.get('img').attributes('src')).toBe(challengeImage)
      await wrapper.get('button').trigger('click')
      expect(wrapper.find('img').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(3000)
      expect(wrapper.emitted('updated')).toBeUndefined()
      await wrapper.get('button').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(3000)
      expect(wrapper.find('img').exists()).toBe(false)
      expect(wrapper.get('button').text()).toBe('Reauthorize')
      const count = wrapper.emitted('updated')!.length
      await vi.advanceTimersByTimeAsync(5000)
      expect(wrapper.emitted('updated')).toHaveLength(count)
    }
    finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('shows a device code, opens its URL and stops refreshing at expiry', async () => {
    vi.useFakeTimers()
    const openExternalUrl = vi.fn().mockResolvedValue(undefined)
    window.craftHubDesktop = { openExternalUrl }
    const deviceAuthorization = { verificationUrl: 'https://example.com/device', userCode: 'ABCD1234', expiresAt: new Date(Date.now() + 6000).toISOString() }
    vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ connected: false, deviceAuthorization })
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { connected: false, forms: [{ id: 'device-code', title: 'Connect', submitLabel: 'Connect', fields: [] }] } } })
    try {
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(deviceAuthorization.verificationUrl)
      expect(wrapper.get('code').text()).toBe('ABCD1234')
      expect(wrapper.emitted('updated')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(2000)
      expect(wrapper.emitted('updated')).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(4000)
      expect(wrapper.find('code').exists()).toBe(false)
      const updates = wrapper.emitted('updated')!.length
      await vi.advanceTimersByTimeAsync(4000)
      expect(wrapper.emitted('updated')).toHaveLength(updates)
    }
    finally {
      wrapper.unmount()
      delete window.craftHubDesktop
      vi.useRealTimers()
    }
  })

  it('restores a pending device flow and removes its code after connection', async () => {
    vi.useFakeTimers()
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: { ...status, deviceAuthorization: { verificationUrl: 'https://example.com/device', userCode: 'ABCD1234', expiresAt: new Date(Date.now() + 60000).toISOString() } } } })
    try {
      expect(wrapper.get('code').text()).toBe('ABCD1234')
      await vi.advanceTimersByTimeAsync(2000)
      expect(wrapper.emitted('updated')).toHaveLength(1)
      await wrapper.setProps({ status: { connected: true } })
      expect(wrapper.find('code').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(4000)
      expect(wrapper.emitted('updated')).toHaveLength(1)
    }
    finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it.each([true, false])('stops a write-permission device flow after authorization (pending status observed: %s)', async (pendingStatusObserved) => {
    vi.useFakeTimers()
    window.craftHubDesktop = { openExternalUrl: vi.fn().mockResolvedValue(undefined) }
    const deviceAuthorization = { verificationUrl: 'https://example.com/device', userCode: 'WRITE1234', expiresAt: new Date(Date.now() + 60000).toISOString() }
    const readOnly = { connected: true, capabilities: { create: false }, forms: [{ id: 'enable-write', title: 'Enable capture', submitLabel: 'Authorize', fields: [] }] }
    vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ ...readOnly, deviceAuthorization })
    const wrapper = mount(IntegrationConnectionSetup, { props: { ...props, status: readOnly } })
    try {
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(wrapper.get('code').text()).toBe('WRITE1234')
      // A refresh already in flight can still return the status from before submission.
      await wrapper.setProps({ status: { ...readOnly } })
      expect(wrapper.get('code').text()).toBe('WRITE1234')
      if (pendingStatusObserved)
        await wrapper.setProps({ status: { ...readOnly, deviceAuthorization } })
      await vi.advanceTimersByTimeAsync(2000)
      const updates = wrapper.emitted('updated')!.length
      await wrapper.setProps({ status: { connected: true, capabilities: { create: true }, forms: [] } })
      expect(wrapper.find('code').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(4000)
      expect(wrapper.emitted('updated')).toHaveLength(updates)
    }
    finally {
      wrapper.unmount()
      delete window.craftHubDesktop
      vi.useRealTimers()
    }
  })
})
