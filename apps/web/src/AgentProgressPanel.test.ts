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

  it('renders harness pills, filters sessions by domain, and opens sessions or apps', async () => {
    wrapper = mount(AgentProgressPanel, { props: { domainView: 'work' } })
    await flushPromises()

    expect(wrapper.get('[data-testid="launch-harness-paseo"]').text()).toContain('1 running')
    expect(wrapper.get('[data-testid="launch-harness-orca"]').text()).toContain('Offline')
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
