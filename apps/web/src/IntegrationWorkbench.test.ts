// @vitest-environment happy-dom
/// <reference lib="dom" />

import type { IntegrationContribution, IntegrationEntity, IntegrationEntityPage, ResourcePage } from 'craft-hub'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { FormSelect } from './components/ui/select'
import { useI18n } from './i18n'
import { withIntegrationMutation } from './integration-mutations'
import IntegrationActionForm from './IntegrationActionForm.vue'
import IntegrationEntityList from './IntegrationEntityList.vue'
import IntegrationStatusTransitionControl from './IntegrationStatusTransitionControl.vue'
import IntegrationWorkbench from './IntegrationWorkbench.vue'
import { loadLazyComponents } from './lazy-components'
import { useWorkbenchStore } from './store'

describe('integration workbench', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeAll(loadLazyComponents)

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    useI18n().setLocale('en')
  })

  afterEach(() => vi.restoreAllMocks())

  function workSource(type: 'entity-list' | 'entity-search' = 'entity-list') {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'tasks',
      pluginId: 'tasks',
      source: 'host:tasks',
      provider: { id: 'tasks', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [{ id: 'list', title: 'List tasks', operation: type === 'entity-list' ? 'work-items.list' : 'work-items.search', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' }],
      views: [{ id: 'work', title: 'Work', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global-and-project', blocks: [{ id: 'tasks', type, actionId: 'list', input: { limit: 20, mode: 'personal' } }] }],
    }]
    return store
  }

  function task(containerId: string, title: string, accountId = 'me'): IntegrationEntity {
    return { id: '1', title, sourceRef: { providerId: 'tasks', instanceId: 'tasks', accountId, containerId, kind: 'task', itemId: '1' }, personalMembership: { accountId, relation: 'owned' } }
  }

  it('reloads resource pages when connection identity changes and removes the previous account documents', async () => {
    const store = workSource()
    const source = store.integrationContributions[0]!
    source.actions = [
      { id: 'status', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
      { id: 'read', title: 'Notes', operation: 'resources.read', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
    ]
    source.views[0]!.blocks = [{ id: 'connection', type: 'connection-status', actionId: 'status' }, { id: 'notes', type: 'resource-browser', actionId: 'read' }]
    let account: string | undefined
    vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
      if (action === 'status')
        return { connected: Boolean(account), ...(account ? { session: { cacheKey: account } } : {}) }
      const page: ResourcePage = { kind: 'resource-page', title: 'Notes', input: {}, documents: account ? [{ id: 'note', title: `${account} note`, content: `${account} private text` }] : [] }
      return page
    })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    try {
      await flushPromises()
      account = 'First'
      await wrapper.get('[data-testid="integration-block-connection"] button').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('First private text')
      account = 'Second'
      await wrapper.get('[data-testid="integration-block-connection"] button').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Second private text')
      expect(wrapper.text()).not.toContain('First private text')
      account = undefined
      await wrapper.get('[data-testid="integration-block-connection"] button').trigger('click')
      await flushPromises()
      expect(wrapper.text()).not.toContain('Second private text')
    }
    finally { wrapper.unmount() }
  })

  it('keeps the reviewed project scope fixed while a confirmed operation is pending', async () => {
    const store = workSource()
    store.projects = [{ id: 'project', name: 'Project', path: '/fixture/project', trust: 'untrusted', addedAt: '2026-01-01T00:00:00.000Z' }]
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ items: [] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work', initialScope: 'global' }, global: { plugins: [pinia] } })
    await flushPromises()
    let release!: () => void
    const pending = withIntegrationMutation(() => new Promise<void>((resolve) => {
      release = resolve
    }))
    try {
      await flushPromises()
      const scope = wrapper.findComponent(FormSelect)
      expect(scope.props('disabled')).toBe(true)
      scope.vm.$emit('update:modelValue', 'project')
      await flushPromises()
      expect(scope.props('modelValue')).toBe('global')
      expect(invoke).toHaveBeenCalledTimes(1)
    }
    finally {
      release()
      await pending
      await flushPromises()
    }
    expect(wrapper.findComponent(FormSelect).props('disabled')).toBe(false)
    wrapper.unmount()
  })

  it('preserves an explicit native fallback scope without silently borrowing the selected project', async () => {
    const store = workSource()
    store.projects = [{ id: 'reviewed', name: 'Reviewed', path: '/fixture/reviewed', trust: 'untrusted', addedAt: '2026-10-23T00:00:00Z' }, { id: 'other', name: 'Other', path: '/fixture/other', trust: 'trusted', addedAt: '2026-10-23T00:00:00Z' }]
    store.selectedProjectId = 'other'
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ items: [] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work', initialProjectId: 'reviewed' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', expect.any(Object), 'reviewed')
    expect(store.selectedProjectId).toBe('other')
    await wrapper.setProps({ initialScope: 'global' })
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', expect.any(Object), undefined)
    invoke.mockClear()
    await wrapper.setProps({ initialScope: undefined, initialProjectId: 'removed' })
    await flushPromises()
    expect(invoke).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('waits for account connection before loading work, then clears work on disconnect', async () => {
    const store = workSource()
    const source = store.integrationContributions[0]!
    source.actions.push({ id: 'status', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' })
    source.views[0]!.blocks.unshift({ id: 'connection', type: 'connection-status', actionId: 'status' })
    let connected = false
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => action === 'status' ? { connected } : { currentUser: { id: 'me' }, items: [task('one', 'Private task')] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(invoke).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('Connect your account first')
    connected = true
    await wrapper.get('[data-testid="integration-block-connection"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Private task')
    connected = false
    invoke.mockClear()
    await wrapper.get('[data-testid="integration-block-connection"] button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledOnce()
    expect(wrapper.text()).not.toContain('Private task')
    wrapper.unmount()
  })

  it('keeps a standalone title outside the scrollable content and omits it when embedded', async () => {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'tools',
      pluginId: 'tools',
      source: 'host:tools',
      provider: { id: 'tools', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [],
      views: [{ id: 'overview', title: 'Tools', icon: 'builtin:terminal', placement: 'primary-sidebar', scope: 'global', blocks: [] }],
    }]
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tools', viewId: 'overview' }, global: { plugins: [pinia] } })
    expect(wrapper.get('.workbench-frame-header h1').text()).toBe('Tools')
    expect(wrapper.get('.workbench-frame-scroll').find('h1').exists()).toBe(false)
    expect(wrapper.find('.workbench-frame-scroll .integration-content').exists()).toBe(true)

    await wrapper.setProps({ embedded: true })
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.find('main').exists()).toBe(false)
    expect(wrapper.find('.integration-content').exists()).toBe(true)
    wrapper.unmount()
  })

  it('translates Workstation connection errors and preserves unknown diagnostics', async () => {
    const message = 'Workstation is unavailable. Configure the versioned local CLI on this host.'
    const integration = {
      id: 'workstation',
      provider: { id: 'workstation', requires: '^1.0.0' },
      translations: {
        'zh-CN': { [message]: '无法连接 Workstation。请在本机配置支持当前版本接口的本地 CLI。' },
      },
      actions: [{ id: 'inspect', title: 'Inspect configuration', operation: 'configuration.read', effect: 'local-read', confirmation: 'never' }],
      views: [{ id: 'environment', title: 'Environment configuration', icon: 'builtin:terminal', placement: 'primary-sidebar', scope: 'global-and-project', blocks: [{ id: 'configuration', type: 'configuration-manager', actionId: 'inspect' }] }],
    } satisfies IntegrationContribution
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      ...integration,
      pluginId: 'workstation',
      source: 'host:workstation',
      providerVersion: '1.0.0',
      actions: integration.actions.map(action => ({ ...action, effectiveConfirmation: action.confirmation })),
    }]
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockRejectedValue(new Error(message))
    useI18n().setLocale('zh-CN')
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'workstation', viewId: 'environment' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('无法连接 Workstation。请在本机配置支持当前版本接口的本地 CLI。')

    useI18n().setLocale('en')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe(message)

    invoke.mockRejectedValue(new Error('Unknown backend diagnostic'))
    useI18n().setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Unknown backend diagnostic')
    wrapper.unmount()
    invoke.mockRestore()
  })

  it('keeps folded project actions read-only until a project is selected and a write is confirmed', async () => {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'reviews',
      pluginId: 'reviews',
      source: 'host:reviews',
      provider: { id: 'reviews', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [{ id: 'create', title: 'Create review', operation: 'merge-requests.create', effect: 'remote-write', confirmation: 'always', effectiveConfirmation: 'always' }],
      views: [{ id: 'overview', title: 'Reviews', icon: 'builtin:code', placement: 'primary-sidebar', scope: 'global-and-project', blocks: [{
        id: 'create',
        type: 'action-form',
        actionId: 'create',
        collapsible: true,
        requiresProject: true,
        fields: [{ id: 'title', label: 'Title', type: 'text', required: true }],
      }] }],
    }]
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ id: '1', title: 'Created' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'reviews', viewId: 'overview' }, global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.get('details').attributes('open')).toBeUndefined()
    await wrapper.get('summary').trigger('click')
    expect(wrapper.findComponent(IntegrationActionForm).exists()).toBe(false)
    expect(wrapper.text()).toContain(useI18n().t('integrationProjectRequired'))
    expect(invoke).not.toHaveBeenCalled()

    store.selectedProjectId = 'project-1'
    await flushPromises()
    expect(wrapper.getComponent(IntegrationActionForm).props('projectId')).toBe('project-1')
    await wrapper.get('input').setValue('Review this change')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Review this change')
    expect(invoke).not.toHaveBeenCalled()

    // Clearing the scope tears down the pending form instead of retaining a write for the previous project.
    store.selectedProjectId = ''
    await flushPromises()
    expect(wrapper.findComponent(IntegrationActionForm).exists()).toBe(false)
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
    wrapper.unmount()
    invoke.mockRestore()
  })

  it('shows a read-only preview while installation metadata is pending', async () => {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'config',
      pluginId: 'config',
      source: 'host:config',
      provider: { id: 'config', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [{ id: 'read', title: 'Read', operation: 'configuration.list', effect: 'local-read', confirmation: 'never', effectiveConfirmation: 'never' }],
      views: [{ id: 'config', title: 'Config', icon: 'builtin:terminal', placement: 'primary-sidebar', scope: 'global', blocks: [{ id: 'config', type: 'entity-list', actionId: 'read', previewInput: { preview: true } }] }],
    }]
    let finish!: (value: { items: Array<{ id: string, title: string }> }) => void
    const complete = new Promise<{ items: Array<{ id: string, title: string }> }>((resolve) => {
      finish = resolve
    })
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, _action, input) => input?.preview ? { items: [{ id: 'plugin', title: 'Checking installation' }] } : complete)
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'config', viewId: 'config' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Checking installation')
    expect(wrapper.get('.integration-block header button').attributes('disabled')).toBeDefined()
    finish({ items: [{ id: 'plugin', title: 'Installed plugin' }] })
    await flushPromises()
    expect(wrapper.text()).toContain('Installed plugin')
    expect(wrapper.text()).not.toContain('Checking installation')
    expect(invoke).toHaveBeenCalledTimes(2)
    // A catalog refresh must not tear down stateful connection forms in the same view.
    store.integrationContributions = store.integrationContributions.map(contribution => ({ ...contribution }))
    await flushPromises()
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Installed plugin')
    wrapper.unmount()
    invoke.mockRestore()
  })

  it('opens an explicit global source without rebinding it to the selected project and reacts to scope navigation', async () => {
    const store = useWorkbenchStore()
    store.selectedProjectId = 'project-1'
    store.integrationContributions = [{
      id: 'issues',
      pluginId: 'issues',
      source: 'host:issues',
      provider: { id: 'issues', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [{ id: 'list', title: 'List work', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' }],
      views: [{ id: 'work', title: 'Work', icon: 'builtin:list', placement: 'primary-sidebar', scope: 'global-and-project', blocks: [{ id: 'items', type: 'entity-list', actionId: 'list' }] }],
    }]
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, _action, _input, projectId) => ({ items: [{ id: 'item', title: projectId ? 'Project work' : 'Global work' }] }))
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'issues', viewId: 'work', initialScope: 'global' }, global: { plugins: [pinia] } })
    await flushPromises()

    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke).toHaveBeenLastCalledWith('issues', 'list', {}, undefined)
    expect(wrapper.text()).toContain('Global work')
    expect(store.selectedProjectId).toBe('project-1')

    await wrapper.setProps({ initialScope: undefined })
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('issues', 'list', {}, 'project-1')
    expect(wrapper.text()).toContain('Project work')

    await wrapper.setProps({ initialScope: 'global' })
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('issues', 'list', {}, undefined)
    expect(wrapper.text()).toContain('Global work')
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(store.selectedProjectId).toBe('project-1')
    wrapper.unmount()
    invoke.mockRestore()
  })

  it('renders host-neutral blocks and forwards their declarative input', async () => {
    const store = useWorkbenchStore()
    store.selectedProjectId = 'project-1'
    store.integrationContributions = [{
      id: 'acme-issues',
      pluginId: '@acme/craft-hub-plugin-issues',
      source: 'plugin:@acme/craft-hub-plugin-issues@1.0.0',
      provider: { id: 'acme', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [
        { id: 'status', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
        { id: 'list', title: 'Assigned to me', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
        { id: 'transitions', title: 'List transitions', operation: 'work-items.transitions', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
        { id: 'update-status', title: 'Update status', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always', effectiveConfirmation: 'always' },
      ],
      views: [{
        id: 'overview',
        title: 'Acme Issues',
        icon: 'builtin:chart',
        placement: 'primary-sidebar',
        scope: 'global-and-project',
        blocks: [
          { id: 'connection', type: 'connection-status', actionId: 'status' },
          { id: 'assigned', type: 'entity-list', actionId: 'list', input: { mode: 'assigned', limit: 60 } },
        ],
      }],
    }]
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integrationId, actionId) => actionId === 'status'
      ? { connected: true, accountLabel: 'developer@example.com' }
      : { items: [{ id: 'issue-1', title: 'Review proposal', status: 'Open', url: 'https://example.com/issues/1' }] })

    const wrapper = mount(IntegrationWorkbench, {
      props: { integrationId: 'acme-issues', viewId: 'overview' },
      global: { plugins: [pinia] },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Acme Issues')
    expect(invoke).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(wrapper.text()).toContain('Connected'))
    expect(wrapper.text()).toContain('Review proposal')
    expect(wrapper.get('.integration-status-trigger').text()).toBe('Open')
    expect(invoke).toHaveBeenCalledWith('acme-issues', 'list', { mode: 'assigned', limit: 60 }, 'project-1')

    wrapper.getComponent(IntegrationStatusTransitionControl).vm.$emit('updated', {
      id: 'issue-1',
      title: 'Review proposal',
      status: 'Done',
      url: 'https://example.com/issues/1',
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[role="listitem"]').text()).toContain('Done')

    wrapper.findComponent({ name: 'FormSelect' }).vm.$emit('update:modelValue', 'global')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('acme-issues', 'list', { mode: 'assigned', limit: 60 }, undefined)

    store.integrationContributions[0]!.views[0]!.scope = 'global'
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('acme-issues', 'list', { mode: 'assigned', limit: 60 }, undefined)
    expect(wrapper.getComponent(IntegrationStatusTransitionControl).props('projectId')).toBeUndefined()
    wrapper.unmount()
  })

  it('changes a global item from its status badge only after selecting a native transition and confirming', async () => {
    const store = workSource()
    const source = store.integrationContributions[0]!
    source.views[0]!.scope = 'global'
    source.actions.push(
      { id: 'transitions', title: 'Transitions', operation: 'work-items.transitions', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
      { id: 'update', title: 'Update', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always', effectiveConfirmation: 'always' },
    )
    const item = { ...task('one', 'Review proposal'), status: 'developing', statusLabel: 'Developing', statusCategory: 'active' as const, statusUpdateAvailable: true }
    const other = { ...task('two', 'Other workspace'), status: 'developing', statusLabel: 'Developing', statusCategory: 'active' as const, statusUpdateAvailable: true }
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
      if (action === 'transitions') {
        return { currentStatus: 'developing', transitions: [
          { id: 'develop-review', title: 'Review', fromStatus: 'developing', toStatus: 'review', requiredFields: [] },
          { id: 'develop-test', title: 'Testing and experience', fromStatus: 'developing', toStatus: 'custom_testing', requiredFields: ['owner'] },
        ] }
      }
      if (action === 'update')
        return { id: item.id, title: item.title, status: 'custom_testing', statusLabel: 'Testing and experience', statusCategory: 'testing' }
      return { items: [item, other] }
    })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()
    const trigger = () => wrapper.get('.integration-status-badge-trigger')
    expect(trigger().text()).toBe('Developing')
    expect(trigger().attributes('aria-haspopup')).toBe('dialog')
    await trigger().trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'transitions', expect.objectContaining({ itemId: '1', currentStatus: 'developing', sourceRef: item.sourceRef }), undefined)
    const cancel = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(button => button.textContent === 'Cancel')!
    cancel.click()
    await flushPromises()
    expect(invoke.mock.calls.some(call => call[1] === 'update')).toBe(false)

    await trigger().trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[data-transition-id="develop-test"]')!.click()
    await flushPromises()
    const confirm = document.body.querySelector<HTMLButtonElement>('[data-testid="confirm-status-transition"]')!
    expect(document.body.querySelector('.integration-status-preview')!.textContent).toContain('Developing')
    expect(document.body.querySelector('.integration-status-preview')!.textContent).toContain('Testing and experience')
    expect(confirm.disabled).toBe(true)
    const owner = document.body.querySelector<HTMLInputElement>('input[name="owner"]')!
    owner.value = 'alice'
    owner.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(confirm.disabled).toBe(false)
    confirm.click()
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'update', expect.objectContaining({ currentStatus: 'developing', transitionId: 'develop-test', status: 'custom_testing', fields: { owner: 'alice' }, sourceRef: item.sourceRef }), undefined, true)
    expect(wrapper.findAll('.integration-status-badge-trigger').map(button => button.text())).toEqual(['Testing and experience', 'Developing'])
    expect(wrapper.get('.entity-status.testing').text()).toBe('Testing and experience')
    wrapper.unmount()
  })

  describe('one-click completion', () => {
    function completionSource() {
      const store = workSource()
      const source = store.integrationContributions[0]!
      source.views[0]!.scope = 'global'
      source.views[0]!.blocks[0]!.statusFilter = 'active'
      source.actions.push({ id: 'status', title: 'Complete or reopen task', operation: 'work-items.update-status', effect: 'remote-write', confirmation: 'always', effectiveConfirmation: 'always' })
      return store
    }
    const todo = (title: string, extra: Partial<IntegrationEntity> = {}): IntegrationEntity => ({ ...task(title, title), sourceRef: { providerId: 'tasks', instanceId: 'tasks', accountId: 'me', containerId: 'list-1', kind: 'task', itemId: title }, id: title, status: 'inProgress', statusLabel: 'In progress', statusCategory: 'active', statusUpdateAvailable: true, ...extra })
    const titles = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('[role="listitem"] strong').map(row => row.text())

    it('hides personal completion on a source-only item and keeps the reason visible', async () => {
      completionSource()
      const item = todo('Review', { metadata: { personalCompletion: true }, statusUpdateAvailable: false, statusLabel: 'Complete in the source app' })
      const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ currentUser: { id: 'me' }, items: [item] })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      expect(wrapper.find('[role="checkbox"]').exists()).toBe(false)
      expect(wrapper.text()).toContain(item.statusLabel)
      expect(invoke.mock.calls.every(call => !call[4])).toBe(true)
      wrapper.unmount()
    })

    it('sends personal completion with its current status and hides unsupported undo', async () => {
      completionSource()
      const item = todo('Review', { metadata: { personalCompletion: true }, status: 'proceed' })
      const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) =>
        action === 'list' ? { currentUser: { id: 'me' }, items: [item] } : { ...item, status: 'finished', statusCategory: 'done' })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      const button = wrapper.get('[role="checkbox"]')
      expect(button.attributes()).toMatchObject({ 'aria-label': 'Complete my part of Review', 'title': 'Complete my part only' })
      await button.trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('tasks', 'status', expect.objectContaining({ currentStatus: 'proceed', statusCategory: 'done' }), undefined, true, { broadcast: false, reviewedAction: { operation: 'work-items.update-status', effect: 'remote-write' } })
      expect(wrapper.get('.integration-completion').text()).toContain('Completed my part of “Review”')
      expect(wrapper.get('.integration-completion').text()).not.toContain('Undo')
      wrapper.unmount()
    })

    it('completes a task in place without reloading, leaves the active filter and undoes with its native status', async () => {
      completionSource()
      let settle!: () => void
      const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action, input = {}) => {
        if (action === 'list')
          return { currentUser: { id: 'me' }, items: [todo('Take medicine'), todo('Dentist', { statusUpdateAvailable: false })] }
        await new Promise<void>((resolve) => {
          settle = resolve
        })
        return input.statusCategory === 'done' ? { ...todo('Take medicine'), status: 'completed', statusLabel: 'Completed', statusCategory: 'done' } : todo('Take medicine')
      })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      expect(titles(wrapper)).toEqual(['Take medicine', 'Dentist'])
      expect(wrapper.findAll('[role="checkbox"]')).toHaveLength(1)
      expect(wrapper.findComponent(IntegrationStatusTransitionControl).exists()).toBe(false)
      invoke.mockClear()

      await wrapper.get('[role="checkbox"][aria-label="Complete Take medicine"]').trigger('click')
      expect(wrapper.get('[role="checkbox"]').attributes()).toMatchObject({ 'aria-checked': 'true', 'disabled': '' })
      settle()
      await flushPromises()
      expect(invoke).toHaveBeenCalledExactlyOnceWith('tasks', 'status', expect.objectContaining({ itemId: 'Take medicine', sourceRef: expect.objectContaining({ itemId: 'Take medicine' }), statusCategory: 'done' }), undefined, true, { broadcast: false, reviewedAction: { operation: 'work-items.update-status', effect: 'remote-write' } })
      expect(titles(wrapper)).toEqual(['Dentist'])
      expect(wrapper.get('.integration-completion').text()).toContain('Completed “Take medicine”')

      invoke.mockClear()
      await wrapper.get('.integration-completion button').trigger('click')
      expect(wrapper.get('.integration-completion button').text()).toBe('Undoing…')
      settle()
      await flushPromises()
      expect(invoke).toHaveBeenCalledExactlyOnceWith('tasks', 'status', expect.objectContaining({ statusCategory: 'open', status: 'inProgress' }), undefined, true, { broadcast: false, reviewedAction: { operation: 'work-items.update-status', effect: 'remote-write' } })
      expect(titles(wrapper)).toEqual(['Take medicine', 'Dentist'])
      expect(wrapper.find('.integration-completion').exists()).toBe(false)
      wrapper.unmount()
    })

    it('keeps a completion when a list read that started before the write resolves with the old status', async () => {
      completionSource()
      let lists = 0
      let settleList!: () => void
      vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
        if (action !== 'list')
          return { ...todo('Take medicine'), status: 'completed', statusLabel: 'Completed', statusCategory: 'done' }
        if (lists++) {
          await new Promise<void>((resolve) => {
            settleList = resolve
          })
        }
        return { currentUser: { id: 'me' }, items: [todo('Take medicine'), todo('Dentist')] }
      })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      const reload = wrapper.get('[data-testid="integration-block-tasks"] .integration-block-heading button')
      await reload.trigger('click')
      expect(reload.attributes('disabled')).toBeDefined()

      await wrapper.get('[role="checkbox"][aria-label="Complete Take medicine"]').trigger('click')
      await flushPromises()
      expect(titles(wrapper)).toEqual(['Dentist'])
      settleList()
      await flushPromises()
      expect(titles(wrapper)).toEqual(['Dentist'])
      expect(reload.attributes('disabled')).toBeUndefined()

      // Once a read has settled, a later read is authoritative again.
      await reload.trigger('click')
      settleList()
      await flushPromises()
      expect(titles(wrapper)).toEqual(['Take medicine', 'Dentist'])
      wrapper.unmount()
    })

    it.each(['before', 'after'] as const)('discards old-account completion and undo when the write settles %s an account-changing refresh', async (order) => {
      completionSource()
      const previous = todo('shared-id', { title: 'Old account task', sourceRef: undefined, personalMembership: undefined })
      const next = { ...previous, title: 'New account task' }
      let reads = 0
      let finishRead!: (page: IntegrationEntityPage) => void
      let finishWrite!: () => void
      vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
        if (action !== 'list') {
          if (order === 'after')
            await new Promise<void>((resolve) => { finishWrite = resolve })
          return { ...previous, status: 'completed', statusCategory: 'done' }
        }
        if (reads++)
          return new Promise<IntegrationEntityPage>((resolve) => { finishRead = resolve })
        return { currentUser: { id: 'old-account' }, items: [previous] }
      })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      try {
        await flushPromises()
        await wrapper.get('[data-testid="integration-block-tasks"] .integration-block-heading button').trigger('click')
        await wrapper.get('[role="checkbox"]').trigger('click')
        await flushPromises()
        if (order === 'before')
          expect(wrapper.find('.integration-completion').exists()).toBe(true)
        finishRead({ currentUser: { id: 'new-account' }, items: [next] })
        await flushPromises()
        if (order === 'after') {
          finishWrite()
          await flushPromises()
        }
        expect(titles(wrapper)).toEqual(['New account task'])
        expect(wrapper.find('.integration-completion').exists()).toBe(false)
      }
      finally { wrapper.unmount() }
    })

    it('keeps the task and explains a failed write', async () => {
      completionSource()
      vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
        if (action === 'list')
          return { currentUser: { id: 'me' }, items: [todo('Take medicine')] }
        throw new Error('Task authorization is required.')
      })
      const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      await wrapper.get('[role="checkbox"]').trigger('click')
      await flushPromises()
      expect(titles(wrapper)).toEqual(['Take medicine'])
      expect(wrapper.get('[role="alert"]').text()).toBe('Could not update “Take medicine”: Task authorization is required.')
      expect(wrapper.get('[role="checkbox"]').attributes('aria-checked')).toBe('false')
      expect(wrapper.find('.integration-completion').exists()).toBe(false)
      wrapper.unmount()
    })

    it('offers no circle for workflow providers or cached read-only snapshots', async () => {
      const store = completionSource()
      store.integrationContributions[0]!.actions.push({ id: 'transitions', title: 'Transitions', operation: 'work-items.transitions', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' })
      vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ currentUser: { id: 'me' }, items: [todo('Review proposal')] })
      const workflow = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      expect(workflow.find('[role="checkbox"]').exists()).toBe(false)
      expect(workflow.findComponent(IntegrationStatusTransitionControl).exists()).toBe(true)
      workflow.unmount()

      completionSource()
      vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({ items: [todo('Cached task')], cache: { reason: 'offline' as const, readOnly: true as const } })
      const cached = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
      await flushPromises()
      expect(cached.text()).toContain('Cached task')
      expect(cached.find('[role="checkbox"]').exists()).toBe(false)
      cached.unmount()
    })
  })

  it('appends two pages without losing declarative filters or conflating equal IDs in different containers', async () => {
    const store = workSource()
    store.selectedProjectId = 'untrusted-project'
    const execute = vi.spyOn(api, 'run')
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ currentUser: { id: 'me' }, items: [task('one', 'First task')], nextCursor: 'next', coverage: 'partial', fetchedAt: '2026-10-12T01:00:00Z' })
      .mockResolvedValueOnce({ currentUser: { id: 'me' }, items: [task('one', 'Updated task'), task('two', 'Second task')], coverage: 'complete', fetchedAt: '2026-10-12T01:01:00Z' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.get('[data-testid="integration-pagination-tasks"]').text()).toContain('Partially loaded')
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', { limit: 20, mode: 'personal', cursor: 'next' }, 'untrusted-project')
    expect(wrapper.findAll('[role="listitem"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('Updated task')
    expect(wrapper.text()).not.toContain('First task')
    expect(wrapper.get('[data-testid="integration-pagination-tasks"]').text()).toContain('Fully loaded')
    expect(wrapper.get('time').attributes('datetime')).toBe('2026-10-12T01:01:00Z')
    expect(execute).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps a successful snapshot visible when pagination fails and retries the same cursor', async () => {
    workSource()
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ items: [task('one', 'First task')], nextCursor: 'next', coverage: 'partial', fetchedAt: '2026-10-12T01:00:00Z' })
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce({ items: [task('two', 'Second task')], coverage: 'complete' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('First task')
    expect(wrapper.get('[role="alert"]').text()).toBe('Network unavailable')
    expect(wrapper.get('[data-testid="integration-pagination-tasks"]').text()).toContain('Content is stale')
    expect(wrapper.get('time').attributes('datetime')).toBe('2026-10-12T01:00:00Z')
    expect(wrapper.get('[data-testid="integration-pagination-tasks"] button').text()).toBe('Retry')
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', { limit: 20, mode: 'personal', cursor: 'next' }, undefined)
    expect(wrapper.findAll('[role="listitem"]')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('Content is stale')
    wrapper.unmount()
  })

  it('preserves the latest snapshot on refresh failure and clears it when declarative filters change', async () => {
    const store = workSource()
    let finish!: (page: IntegrationEntityPage) => void
    vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ items: [task('one', 'First task')], coverage: 'complete' })
      .mockRejectedValueOnce(new Error('Refresh failed'))
      .mockImplementationOnce(() => new Promise(resolve => finish = resolve))
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    await wrapper.get('.integration-block-heading button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('First task')
    expect(wrapper.text()).toContain('Content is stale')
    store.integrationContributions[0]!.views[0]!.blocks[0]!.input = { mode: 'all' }
    await flushPromises()
    expect(wrapper.text()).not.toContain('First task')
    expect(wrapper.text()).not.toContain('Refresh failed')
    finish({ items: [task('two', 'New filter task')] })
    await flushPromises()
    expect(wrapper.text()).toContain('New filter task')
    wrapper.unmount()
  })

  it('continues empty pages and stops a repeated cursor without implying complete coverage', async () => {
    workSource()
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ items: [], nextCursor: 'one' })
      .mockResolvedValueOnce({ items: [], nextCursor: 'two' })
      .mockResolvedValueOnce({ items: [task('one', 'Visible task')], nextCursor: 'one' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain('Visible task')
    expect(wrapper.get('[role="alert"]').text()).toContain('repeated a pagination cursor')
    expect(wrapper.get('[data-testid="integration-pagination-tasks"]').text()).toContain('Partially loaded')
    expect(wrapper.get('[data-testid="integration-pagination-tasks"] button').text()).toBe('Retry')
    wrapper.unmount()
  })

  it('replaces the page when the provider changes accounts between pages', async () => {
    workSource()
    vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ currentUser: { id: 'me' }, items: [task('one', 'Previous account task')], nextCursor: 'next' })
      .mockResolvedValueOnce({ currentUser: { id: 'other' }, items: [task('one', 'New account task', 'other')], coverage: 'complete' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Previous account task')
    expect(wrapper.text()).toContain('New account task')
    expect(wrapper.getComponent(IntegrationEntityList).props('currentUser')).toEqual({ id: 'other' })
    wrapper.unmount()
  })

  it('ignores a late response from the previous project scope', async () => {
    const store = workSource()
    let finish!: (page: IntegrationEntityPage) => void
    vi.spyOn(api, 'invokeIntegrationAction')
      .mockImplementationOnce(() => new Promise(resolve => finish = resolve))
      .mockResolvedValueOnce({ items: [task('two', 'Project task')] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    store.selectedProjectId = 'project-1'
    await flushPromises()
    expect(wrapper.text()).toContain('Project task')
    finish({ items: [task('one', 'Late global task')] })
    await flushPromises()
    expect(wrapper.text()).not.toContain('Late global task')
    expect(wrapper.text()).toContain('Project task')
    wrapper.unmount()
  })

  it('forwards the submitted search and preserves it when loading another page', async () => {
    workSource('entity-search')
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
      .mockResolvedValueOnce({ items: [task('one', 'Matching task')], nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [task('two', 'Another matching task')] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    expect(invoke).not.toHaveBeenCalled()
    await wrapper.get('.integration-search input').setValue('  match  ')
    await wrapper.get('.integration-search').trigger('submit')
    await flushPromises()
    await wrapper.get('[data-testid="integration-pagination-tasks"] button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', { limit: 20, mode: 'personal', keyword: 'match', cursor: 'next' }, undefined)
    expect(wrapper.findAll('[role="listitem"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('ignores a late response when a new search replaces the current query', async () => {
    workSource('entity-search')
    let finish!: (page: IntegrationEntityPage) => void
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
      .mockImplementationOnce(() => new Promise(resolve => finish = resolve))
      .mockResolvedValueOnce({ items: [task('two', 'New query task')] })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await wrapper.get('.integration-search input').setValue('old')
    await wrapper.get('.integration-search').trigger('submit')
    await flushPromises()
    await wrapper.get('.integration-search input').setValue('new')
    await wrapper.get('.integration-search').trigger('submit')
    await flushPromises()
    expect(invoke).toHaveBeenLastCalledWith('tasks', 'list', { limit: 20, mode: 'personal', keyword: 'new' }, undefined)
    finish({ items: [task('one', 'Old query task')], nextCursor: 'old-next' })
    await flushPromises()
    expect(wrapper.text()).toContain('New query task')
    expect(wrapper.text()).not.toContain('Old query task')
    expect(wrapper.find('[data-testid="integration-pagination-tasks"] button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses explicit personal ownership without inventing assignees and respects the exact current account', async () => {
    const store = workSource()
    store.integrationContributions[0]!.views[0]!.blocks[0]!.assigneeFilter = 'current-user'
    vi.spyOn(api, 'invokeIntegrationAction').mockResolvedValue({
      currentUser: { id: 'me' },
      items: [task('one', 'My personal task'), task('two', 'Other account task', 'other'), { ...task('three', 'Unknown relation task'), personalMembership: { accountId: 'me', relation: 'unknown' } }],
    })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.findAll('[role="listitem"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('My personal task')
    expect(wrapper.text()).not.toContain('Other account task')
    expect(wrapper.getComponent(IntegrationEntityList).props('items').every((item: IntegrationEntity) => item.assignees === undefined)).toBe(true)
    wrapper.unmount()
  })

  it('does not auto-invoke writes declared as list blocks', async () => {
    const store = workSource()
    store.integrationContributions[0]!.actions[0]!.effect = 'remote-write'
    store.integrationContributions[0]!.actions[0]!.effectiveConfirmation = 'always'
    const invoke = vi.spyOn(api, 'invokeIntegrationAction')
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(invoke).not.toHaveBeenCalled()
    await wrapper.get('.integration-block-heading button').trigger('click')
    expect(invoke).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('shows a read-only preview with grant expiry, restores filters and retains them when fresh items arrive', async () => {
    vi.useFakeTimers()
    const store = workSource()
    const source = store.integrationContributions[0]!
    source.actions.push({ id: 'status', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' })
    source.views[0]!.blocks.unshift({ id: 'connection', type: 'connection-status', actionId: 'status' })
    source.views[0]!.blocks[1]!.statusFilter = 'all'
    const filters = { query: 'Private', status: 'all', assignee: 'all' }
    const preferences = vi.spyOn(api, 'integrationViewFilters').mockResolvedValue({ filters })
    let finish!: (page: IntegrationEntityPage) => void
    const page: IntegrationEntityPage = { items: [task('one', 'Private task')], fetchedAt: '2026-10-21T01:00:00Z' }
    vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action, input) => {
      if (action === 'status')
        return { connected: true, session: { cacheKey: 'account', cacheReads: true, expiresAt: '2099-01-01T00:00:00Z', renewal: 'automatic' as const } }
      if (input?.cacheOnly)
        return { ...page, cache: { readOnly: true as const, reason: 'preview' as const } }
      return new Promise(resolve => finish = resolve)
    })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('Automatic renewal enabled')
      expect(wrapper.text()).toContain('Access expires')
      expect(wrapper.text()).toContain('Local cache · updating')
      const list = wrapper.getComponent(IntegrationEntityList)
      expect(list.props('readOnly')).toBe(true)
      expect(list.props('filterState')).toEqual(filters)
      finish(page)
      await flushPromises()
      expect(list.props('readOnly')).toBe(false)
      expect(list.props('filterState')).toEqual(filters)
      list.vm.$emit('filtersChanged', { ...filters, query: 'Edited' })
      await vi.advanceTimersByTimeAsync(300)
      expect(preferences).toHaveBeenLastCalledWith('tasks', expect.objectContaining({ accountKey: 'account', filters: { ...filters, query: 'Edited' } }))
    }
    finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('retains authorized-account cached todos when authorization expires, with write controls removed', async () => {
    const store = workSource()
    const source = store.integrationContributions[0]!
    source.actions.push({ id: 'status', title: 'Connection', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' })
    source.views[0]!.blocks.unshift({ id: 'connection', type: 'connection-status', actionId: 'status' })
    vi.spyOn(api, 'integrationViewFilters').mockResolvedValue({ filters: null })
    vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => action === 'status'
      ? { connected: false, session: { cacheKey: 'expired-account', cacheReads: true, expiresAt: '2020-01-01T00:00:00Z', renewal: 'unavailable' as const } }
      : { items: [task('one', 'Cached task')], cache: { reason: 'authorization' as const, readOnly: true as const }, fetchedAt: '2026-10-21T01:00:00Z' })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'tasks', viewId: 'work' }, global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Cached task')
    expect(wrapper.text()).toContain('Authorization expired · reconnect')
    expect(wrapper.text()).toContain('Local cache · authorization expired · read-only')
    expect(wrapper.getComponent(IntegrationEntityList).props('readOnly')).toBe(true)
    expect(wrapper.findComponent(IntegrationStatusTransitionControl).exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders an embedded DocumentSpacesWorkbench for document-space blocks without invoking actions', async () => {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'studio-docs',
      pluginId: 'studio-docs',
      source: 'host:studio-docs',
      provider: { id: 'docs', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [],
      views: [{
        id: 'spaces',
        title: 'Embedded Docs',
        icon: 'builtin:docs',
        placement: 'primary-sidebar',
        scope: 'global',
        blocks: [{ id: 'docs-block', type: 'document-space', spaceId: 'notes-1234', title: 'Space Drafts' }],
      }],
    }]
    const invokeSpy = vi.spyOn(api, 'invokeIntegrationAction')
    const spacesSpy = vi.spyOn(api, 'documentSpaces').mockResolvedValue([])

    const wrapper = mount(IntegrationWorkbench, {
      props: { integrationId: 'studio-docs', viewId: 'spaces' },
      global: { plugins: [pinia] },
    })
    await flushPromises()

    await vi.waitFor(() => expect(wrapper.find('[data-testid="document-spaces-workbench"]').exists()).toBe(true))
    expect(wrapper.get('[data-testid="integration-block-docs-block"] h2').text()).toBe('Space Drafts')
    expect(spacesSpy).toHaveBeenCalledOnce()
    expect(invokeSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('renders a compact status bar for a healthy connected source and falls back to the full card otherwise', async () => {
    const store = useWorkbenchStore()
    store.integrationContributions = [{
      id: 'board',
      pluginId: 'board',
      source: 'host:board',
      provider: { id: 'board', requires: '^1.0.0' },
      providerVersion: '1.0.0',
      actions: [
        { id: 'status', title: 'Connection status', operation: 'connection.status', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
        { id: 'list', title: 'Items', operation: 'work-items.list', effect: 'remote-read', confirmation: 'never', effectiveConfirmation: 'never' },
      ],
      views: [{
        id: 'overview',
        title: 'Board',
        icon: 'builtin:hub',
        placement: 'primary-sidebar',
        scope: 'global',
        blocks: [
          { id: 'connection', type: 'connection-status', actionId: 'status' },
          { id: 'items', type: 'entity-list', actionId: 'list' },
        ],
      }],
    }]
    let statusResponse: Record<string, unknown> = {
      connected: true,
      accountLabel: 'Alice (@alice)',
      links: [
        { title: 'Open Board', url: 'https://example.com/board' },
        { title: 'Unsafe', url: 'javascript:alert(1)' },
      ],
    }
    let resolveItems!: (value: IntegrationEntityPage) => void
    const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_id, action) => {
      if (action === 'status')
        return statusResponse as any
      return new Promise<IntegrationEntityPage>((resolve) => {
        resolveItems = resolve
      })
    })
    const wrapper = mount(IntegrationWorkbench, { props: { integrationId: 'board', viewId: 'overview' }, global: { plugins: [pinia] } })
    try {
      await flushPromises()
      const connection = wrapper.get('[data-testid="integration-block-connection"]')
      expect(connection.classes()).toContain('integration-block-compact')
      expect(connection.get('.integration-connection-bar').text()).toContain('Alice (@alice)')
      expect(connection.find('.integration-block-heading').exists()).toBe(false)
      expect(connection.findAll('.integration-connection-bar-link').map(link => link.attributes('href'))).toEqual(['https://example.com/board'])

      const loading = wrapper.get('[data-testid="integration-block-items"] [data-slot="loading-state"]')
      expect(loading.classes()).toContain('ui-loading-state--section')
      expect(loading.attributes('aria-busy')).toBe('true')

      resolveItems({ items: [] })
      await flushPromises()

      statusResponse = { connected: false, message: 'Sign in required' }
      await connection.get('button').trigger('click')
      await flushPromises()
      expect(connection.classes()).not.toContain('integration-block-compact')
      expect(connection.find('.integration-block-heading').exists()).toBe(true)
      expect(connection.text()).toContain('Sign in required')
      expect(invoke).toHaveBeenCalled()
    }
    finally { wrapper.unmount() }
  })
})
