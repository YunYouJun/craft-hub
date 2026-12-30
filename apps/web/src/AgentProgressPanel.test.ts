// @vitest-environment happy-dom
/// <reference lib="dom" />

import type { VueWrapper } from '@vue/test-utils'
import type { AgentProgressSnapshot } from 'craft-hub'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AgentProgressPanel from './AgentProgressPanel.vue'
import { api } from './api'
import { useI18n } from './i18n'

const fixture: AgentProgressSnapshot = {
  version: 1,
  checkedAt: '2026-12-21T04:00:00.000Z',
  installedExtraApps: ['cursor', 'vscode', 'ghostty', 'raycast'],
  harnesses: [
    { id: 'paseo', name: 'Paseo', state: 'available', installed: true, reachable: true, canLaunchApp: true, sessionCount: 1, runningCount: 1, waitingCount: 0 },
    { id: 'orca', name: 'Orca', state: 'offline', installed: true, reachable: false, canLaunchApp: true, sessionCount: 0, runningCount: 0, waitingCount: 0, reason: 'Orca is installed but not running.' },
    { id: 'codex', name: 'Codex', state: 'available', installed: true, reachable: true, canLaunchApp: true, sessionCount: 1, runningCount: 0, waitingCount: 0 },
    { id: 'antigravity', name: 'Antigravity', state: 'available', installed: true, reachable: true, canLaunchApp: true, sessionCount: 0, runningCount: 0, waitingCount: 0 },
  ],
  sessions: [
    {
      harness: 'paseo',
      id: 'paseo-1',
      title: 'Implement Kanban badges',
      state: 'running',
      provider: 'codex/gpt-6',
      projectId: 'proj-work',
      projectName: 'Work API',
      domain: 'work',
      updatedAt: '2026-12-21T03:58:00.000Z',
      canOpenSession: true,
      workItem: { title: 'Issue 99', integrationId: 'github-projects', viewId: 'board' },
    },
    {
      harness: 'codex',
      id: '123e4567-e89b-42d3-a456-426614174000',
      title: 'personal-app (main)',
      state: 'idle',
      projectId: 'proj-personal',
      projectName: 'Personal App',
      domain: 'personal',
      updatedAt: '2026-12-21T03:50:00.000Z',
      canOpenSession: true,
    },
  ],
  receipts: [],
}

describe('agent progress panel', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
    useI18n().setLocale('en')
    vi.spyOn(api, 'agentProgress').mockResolvedValue(fixture)
    vi.spyOn(api, 'openAgentTarget').mockResolvedValue({ ok: true, target: 'paseo', mode: 'session', sessionId: 'paseo-1' })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
  })

  it('hides missing desktop apps and empty launch groups while keeping session history', async () => {
    vi.mocked(api.agentProgress).mockResolvedValue({
      ...fixture,
      installedExtraApps: [],
      harnesses: fixture.harnesses.map(harness => ({ ...harness, canLaunchApp: false })),
      sessions: fixture.sessions.map(session => ({ ...session, canOpenSession: session.harness === 'paseo' })),
    })
    wrapper = mount(AgentProgressPanel)
    await flushPromises()

    expect(wrapper.find('.extra-launch-strip').exists()).toBe(false)
    expect(wrapper.find('.harness-strip').exists()).toBe(false)
    expect(wrapper.find('.harness-filter-tabs').exists()).toBe(false)
    expect(wrapper.text()).toContain('Implement Kanban badges')
    expect(wrapper.find('[data-testid="open-session-codex"]').exists()).toBe(false)
    await wrapper.get('[data-testid="open-session-paseo"]').trigger('click')
    expect(api.openAgentTarget).toHaveBeenCalledWith({ target: 'paseo', sessionId: 'paseo-1' })
  })

  it('keeps a selected filter on refresh until its app disappears and handles older snapshots', async () => {
    wrapper = mount(AgentProgressPanel)
    await flushPromises()
    const codexTab = wrapper.findAll('[role="tab"]').find(tab => tab.text() === 'Codex')!
    await codexTab.trigger('click')
    await wrapper.setProps({ refreshKey: 1 })
    await flushPromises()
    expect(codexTab.attributes('aria-selected')).toBe('true')
    expect(wrapper.findAll('[data-testid^="session-row-"]')).toHaveLength(1)
    vi.mocked(api.agentProgress).mockResolvedValue({
      ...fixture,
      installedExtraApps: undefined,
      harnesses: fixture.harnesses.filter(harness => harness.id !== 'codex'),
    })
    await wrapper.setProps({ refreshKey: 2 })
    await flushPromises()
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe('All')
    expect(wrapper.findAll('[data-testid^="session-row-"]')).toHaveLength(2)
    expect(wrapper.find('.extra-launch-strip').exists()).toBe(false)
  })

  it('sends the selected project only to supported editors and terminals', async () => {
    wrapper = mount(AgentProgressPanel, { props: { selectedProjectId: 'proj-work' } })
    await flushPromises()
    await wrapper.get('[data-testid="launch-app-ghostty"]').trigger('click')
    await flushPromises()
    expect(api.openAgentTarget).toHaveBeenLastCalledWith({ target: 'ghostty', projectId: 'proj-work' })
    await wrapper.get('[data-testid="launch-app-raycast"]').trigger('click')
    expect(api.openAgentTarget).toHaveBeenLastCalledWith({ target: 'raycast' })
  })

  it('renders harness pills, filters sessions by domain, and opens sessions or apps', async () => {
    wrapper = mount(AgentProgressPanel, { props: { domainView: 'work' } })
    await flushPromises()

    expect(wrapper.get('[data-testid="launch-harness-paseo"]').text()).toContain('1 running')
    expect(wrapper.get('[data-testid="launch-harness-orca"]').text()).toContain('Offline')
    expect(wrapper.findAll('.harness-filter-tabs .app-icon')).toHaveLength(fixture.harnesses.length)
    for (const id of ['cursor', 'vscode', 'ghostty', 'raycast']) {
      const button = wrapper.get(`[data-testid="launch-app-${id}"]`)
      expect(button.get('.app-icon').classes().join(' ')).toContain(id)
    }
    expect(wrapper.findAll('[data-testid^="session-row-"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('Implement Kanban badges')
    expect(wrapper.text()).not.toContain('personal-app (main)')

    await wrapper.get('[data-testid="open-session-paseo"]').trigger('click')
    await flushPromises()
    expect(api.openAgentTarget).toHaveBeenCalledWith({ target: 'paseo', sessionId: 'paseo-1' })

    await wrapper.get('.session-work-link').trigger('click')
    expect(wrapper.emitted('openIntegration')).toEqual([['github-projects', 'board']])

    await wrapper.get('[data-testid="launch-harness-orca"]').trigger('click')
    await flushPromises()
    expect(api.openAgentTarget).toHaveBeenCalledWith({ target: 'orca' })
  })
})
