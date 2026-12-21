// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import RepositoryHostIcon from './RepositoryHostIcon.vue'

describe('repository host icon', () => {
  it('renders a badge fallback before the favicon loads and hides it once loaded', async () => {
    const wrapper = mount(RepositoryHostIcon, { props: { domain: 'git.example.com' } })
    expect(wrapper.find('.repository-host-badge').text()).toBe('EXAMPLE')
    const img = wrapper.get('img')
    expect(img.attributes('src')).toBe('https://git.example.com/favicon.ico')
    expect(img.attributes('referrerpolicy')).toBe('no-referrer')

    await img.trigger('load')
    expect(wrapper.classes()).toContain('repository-host-icon-loaded')
    expect(wrapper.find('.repository-host-badge').exists()).toBe(false)
  })

  it('keeps the fallback visible when loading fails and resets when the domain changes', async () => {
    const wrapper = mount(RepositoryHostIcon, { props: { domain: 'gitlab.com' } })
    expect(wrapper.find('.repository-host-badge').attributes('data-tone')).toBe('gitlab')
    await wrapper.get('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('.repository-host-badge').text()).toBe('GitLab')

    await wrapper.setProps({ domain: 'code.example.org' })
    expect(wrapper.get('img').attributes('src')).toBe('https://code.example.org/favicon.ico')
    expect(wrapper.find('.repository-host-badge').text()).toBe('code.example.org')
  })

  it('supports an icon fallback for compact project rows', () => {
    const wrapper = mount(RepositoryHostIcon, { props: { domain: 'git.example.com', fallback: 'icon', fallbackIcon: 'folder' } })
    expect(wrapper.find('.repository-host-badge').exists()).toBe(false)
    expect(wrapper.find('.app-icon').exists()).toBe(true)
    expect(wrapper.get('img').attributes('src')).toBe('https://git.example.com/favicon.ico')
  })

  it('skips rendering an img for invalid domains', () => {
    const wrapper = mount(RepositoryHostIcon, { props: { domain: '127.0.0.1', label: 'LOCAL' } })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('.repository-host-badge').text()).toBe('LOCAL')
  })
})
