// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { DialogShell } from './components/ui/dialog'
import QuickCaptureDialog from './QuickCaptureDialog.vue'

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(api, 'workAssistantStatus').mockResolvedValue({ available: false })
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})
const stubs = { DialogShell: { props: ['open'], template: '<div v-if="open"><slot name="title"/><slot/><slot name="footer"/></div>' } }
it('previews a natural-language draft and never writes until the reviewed form is submitted', async () => {
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'one', title: '任务' }] }
    return { id: 'new', title: '跟进发布' }
  })
  const wrapper = mount(QuickCaptureDialog, { attachTo: document.body, props: { open: true }, global: { stubs } })
  await flushPromises()
  await wrapper.find('textarea').setValue('明天下午三点跟进发布 #任务 !重要')
  expect(wrapper.find<HTMLInputElement>('input[maxlength="500"]').element.value).toBe('跟进发布')
  expect(wrapper.findAll('.settings-form-group .settings-form-row')).toHaveLength(3)
  expect(invoke.mock.calls.filter(call => call[1] === 'create')).toHaveLength(0)
  const save = wrapper.find<HTMLButtonElement>('button[type="submit"]')
  expect(save.element.form).toBe(wrapper.find('form').element)
  save.element.click()
  await flushPromises()
  expect(invoke.mock.calls.find(call => call[1] === 'create')?.[2]).toMatchObject({ accountId: 'owner-key', listId: 'one', title: '跟进发布', important: true })
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(wrapper.text()).toContain('跟进发布')
  wrapper.unmount()
})
it('retains an uncertain intent across closing and reopening, so retries reuse its id', async () => {
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'one', title: 'Tasks' }] }
    throw new Error('Timeout')
  })
  const first = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await first.find('textarea').setValue('Ship release')
  await first.find('form').trigger('submit')
  await flushPromises()
  first.unmount()
  const second = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await second.find('form').trigger('submit')
  await flushPromises()
  const calls = invoke.mock.calls.filter(call => call[1] === 'create')
  expect(calls).toHaveLength(2)
  expect(calls[0]![2]!.requestId).toBe(calls[1]![2]!.requestId)
  expect(second.emitted('saved')).toBeUndefined()
  second.unmount()
})

it('resolves a list hashtag typed before lists finish loading without replacing other reviewed fields', async () => {
  let resolveLists!: (page: { items: [], collections: Array<{ id: string, title: string }> }) => void
  const page = new Promise<{ items: [], collections: Array<{ id: string, title: string }> }>((resolve) => {
    resolveLists = resolve
  })
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return page
    return { id: 'new', title: 'Follow up' }
  })
  const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await wrapper.find('textarea').setValue('Follow up #Work')
  await wrapper.find('details textarea').setValue('Keep this reviewed context')
  await wrapper.find('input[type="checkbox"]').setValue(true)
  resolveLists({ items: [], collections: [{ id: 'tasks', title: 'Tasks' }, { id: 'work', title: 'Work' }] })
  await flushPromises()
  expect(wrapper.find<HTMLInputElement>('input[maxlength="500"]').element.value).toBe('Follow up')
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('work')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(invoke.mock.calls.find(call => call[1] === 'create')?.[2]).toMatchObject({ listId: 'work', title: 'Follow up', notes: 'Keep this reviewed context', important: true })
  wrapper.unmount()
})

it('keeps a manually reviewed title and list when a later list refresh resolves the capture hashtag', async () => {
  let resolveLists!: (page: { items: [], collections: Array<{ id: string, title: string }> }) => void
  const pendingPage = new Promise<{ items: [], collections: Array<{ id: string, title: string }> }>((resolve) => {
    resolveLists = resolve
  })
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'tasks', title: 'Tasks' }, { id: 'personal', title: 'Personal' }] }
    return { id: 'new', title: 'Reviewed title' }
  })
  const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await wrapper.find('textarea').setValue('Follow up #Work')
  await wrapper.find('input[maxlength="500"]').setValue('Reviewed title')
  await wrapper.find('select').setValue('personal')
  invoke.mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return pendingPage
    return { id: 'new', title: 'Reviewed title' }
  })
  await wrapper.find('button[aria-label="Refresh connection"], button[aria-label="刷新连接"]').trigger('click')
  await flushPromises()
  resolveLists({ items: [], collections: [{ id: 'tasks', title: 'Tasks' }, { id: 'personal', title: 'Personal' }, { id: 'work', title: 'Work' }] })
  await flushPromises()
  expect(wrapper.find<HTMLInputElement>('input[maxlength="500"]').element.value).toBe('Reviewed title')
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('personal')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(invoke.mock.calls.find(call => call[1] === 'create')?.[2]).toMatchObject({ listId: 'personal', title: 'Reviewed title' })
  wrapper.unmount()
})

it('preserves keyboard submission, the edited draft and the open dialog while a save is in flight', async () => {
  let finishSave!: (item: { id: string, title: string }) => void
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'tasks', title: 'Tasks' }] }
    return new Promise<{ id: string, title: string }>((resolve) => {
      finishSave = resolve
    })
  })
  const wrapper = mount(QuickCaptureDialog, { attachTo: document.body, props: { open: true } })
  await flushPromises()
  const composer = document.body.querySelector<HTMLTextAreaElement>('.capture-composer textarea')!
  composer.value = 'Keep this thought'
  composer.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
  composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
  await flushPromises()
  expect(invoke.mock.calls.filter(call => call[1] === 'create')).toHaveLength(1)
  expect(document.body.querySelector<HTMLInputElement>('input[maxlength="500"]')?.value).toBe('Keep this thought')
  expect(composer.disabled).toBe(true)
  wrapper.findComponent(DialogShell).vm.$emit('update:open', false)
  expect(wrapper.emitted('update:open')).toBeUndefined()
  finishSave({ id: 'saved', title: 'Keep this thought' })
  await flushPromises()
  expect(wrapper.emitted('saved')).toHaveLength(1)
  expect(composer.value).toBe('')
  wrapper.unmount()
})

it('clears previous account receipt and stale shared inbox selection when switching accounts or signing out', async () => {
  localStorage.setItem('craft-hub-capture-lists', JSON.stringify({ 'acc-b': 'work' }))
  let activeAccount: 'acc-a' | 'acc-b' | 'guest' = 'acc-a'
  vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection') {
      if (activeAccount === 'guest')
        return { connected: false }
      return {
        connected: true,
        accountLabel: activeAccount === 'acc-a' ? 'Account A' : 'Account B',
        session: { cacheKey: activeAccount },
        capabilities: { create: true },
      }
    }
    if (action === 'tasks') {
      return {
        items: [],
        collections: activeAccount === 'acc-a'
          ? [{ id: 'inbox', title: 'Inbox' }, { id: 'personal', title: 'Personal' }]
          : [{ id: 'inbox', title: 'Inbox' }, { id: 'work', title: 'Work' }],
      }
    }
    return { id: 'saved-a', title: 'From A' }
  })

  const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('inbox')
  await wrapper.find('textarea').setValue('Secret task from A')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('From A')

  // Close, switch to Account B with a delayed connection check: prior receipt and list names must be hidden while loading!
  await wrapper.setProps({ open: false })
  activeAccount = 'acc-b'
  let resolveDelayedConnection!: (status: { connected: boolean, accountLabel?: string, session?: { cacheKey: string }, capabilities?: { create: boolean } }) => void
  const invokeSpy = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection') {
      return new Promise((resolve) => {
        resolveDelayedConnection = resolve
      })
    }
    return { items: [], collections: [{ id: 'inbox', title: 'Inbox' }, { id: 'work', title: 'Work' }] }
  })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.text()).not.toContain('From A')
  expect(wrapper.findAll('option')).toHaveLength(0)

  resolveDelayedConnection({ connected: true, accountLabel: 'Account B', session: { cacheKey: 'acc-b' }, capabilities: { create: true } })
  await flushPromises()
  expect(wrapper.text()).not.toContain('From A')
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('work')

  // Failing connection check on reopen keeps prior receipt hidden and surfaces load error.
  await wrapper.setProps({ open: false })
  invokeSpy.mockRejectedValueOnce(new Error('network down'))
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.text()).not.toContain('From A')
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)

  // Disconnecting also clears connection-owned state cleanly.
  await wrapper.setProps({ open: false })
  invokeSpy.mockResolvedValueOnce({ connected: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.text()).not.toContain('From A')
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('')
  wrapper.unmount()
})

it('clears an active visible receipt independently on connection error or disconnect across same-account reconnect', async () => {
  for (const mode of ['error', 'guest'] as const) {
    localStorage.clear()
    let nextConnection: 'ok' | 'error' | 'guest' = 'ok'
    vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
      if (action === 'connection') {
        if (nextConnection === 'error')
          throw new Error('network down')
        if (nextConnection === 'guest')
          return { connected: false }
        return { connected: true, accountLabel: 'Account A', session: { cacheKey: 'acc-a' }, capabilities: { create: true } }
      }
      if (action === 'tasks')
        return { items: [], collections: [{ id: 'inbox', title: 'Inbox' }] }
      return { id: `saved-${mode}`, title: 'Active receipt item' }
    })

    const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
    await flushPromises()
    await wrapper.find('textarea').setValue('Active receipt item')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Active receipt item')

    nextConnection = mode
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('Active receipt item')
    if (mode === 'error')
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    else
      expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('')

    nextConnection = 'ok'
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('Active receipt item')
    wrapper.unmount()
    vi.restoreAllMocks()
  }
})

it('preserves pending capture retry destination over hashtag resolution across disconnect and reconnect', async () => {
  localStorage.setItem('craft-hub-capture-lists', JSON.stringify({ 'acc-a': 'work' }))
  let status: 'acc-a' | 'guest' = 'acc-a'
  let failSave = true
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection') {
      if (status === 'guest')
        return { connected: false }
      return { connected: true, accountLabel: 'Account A', session: { cacheKey: 'acc-a' }, capabilities: { create: true } }
    }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'inbox', title: 'Inbox' }, { id: 'personal', title: 'Personal' }, { id: 'work', title: 'Work' }] }
    if (failSave) {
      failSave = false
      throw new Error('Timeout')
    }
    return { id: 'retried-hashtag-1', title: 'Retry personal note' }
  })

  const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await wrapper.find('textarea').setValue('Retry personal note #Work')
  await wrapper.find('select').setValue('personal')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  const firstRequestId = invoke.mock.calls.find(call => call[1] === 'create')?.[2]?.requestId
  expect(firstRequestId).toBeTruthy()

  status = 'guest'
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('')

  status = 'acc-a'
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('personal')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  const createCalls = invoke.mock.calls.filter(call => call[1] === 'create')
  expect(createCalls).toHaveLength(2)
  expect(createCalls[1]![2]!).toMatchObject({ listId: 'personal', requestId: firstRequestId })
  expect(wrapper.text()).toContain('Retry personal note')
  wrapper.unmount()
})

it('restores a pending capture retry destination across temporary disconnect and same-account reconnect', async () => {
  localStorage.setItem('craft-hub-capture-lists', JSON.stringify({ 'acc-a': 'work' }))
  let status: 'acc-a' | 'guest' = 'acc-a'
  let failSave = true
  const invoke = vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection') {
      if (status === 'guest')
        return { connected: false }
      return { connected: true, accountLabel: 'Account A', session: { cacheKey: 'acc-a' }, capabilities: { create: true } }
    }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'inbox', title: 'Inbox' }, { id: 'personal', title: 'Personal' }, { id: 'work', title: 'Work' }] }
    if (failSave) {
      failSave = false
      throw new Error('Timeout')
    }
    return { id: 'retried-1', title: 'Retry personal note' }
  })

  const wrapper = mount(QuickCaptureDialog, { props: { open: true }, global: { stubs } })
  await flushPromises()
  await wrapper.find('textarea').setValue('Retry personal note')
  await wrapper.find('select').setValue('personal')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  const firstRequestId = invoke.mock.calls.find(call => call[1] === 'create')?.[2]?.requestId
  expect(firstRequestId).toBeTruthy()

  // Disconnect clears list selection cleanly without losing retry destination when the same account reconnects.
  status = 'guest'
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('')

  status = 'acc-a'
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.find<HTMLSelectElement>('select').element.value).toBe('personal')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  const createCalls = invoke.mock.calls.filter(call => call[1] === 'create')
  expect(createCalls).toHaveLength(2)
  expect(createCalls[1]![2]!).toMatchObject({ listId: 'personal', requestId: firstRequestId })
  expect(wrapper.text()).toContain('Retry personal note')
  wrapper.unmount()
})

it('prefills title and notes from a seed when empty, and preserves an existing unsaved draft', async () => {
  vi.spyOn(api, 'invokeIntegrationAction').mockImplementation(async (_integration, action) => {
    if (action === 'connection')
      return { connected: true, accountLabel: 'Owner', session: { cacheKey: 'owner-key' }, capabilities: { create: true } }
    if (action === 'tasks')
      return { items: [], collections: [{ id: 'one', title: 'Tasks' }] }
    return { id: 'new', title: 'Follow up spec' }
  })

  const emptyWrapper = mount(QuickCaptureDialog, {
    props: { open: true, seed: { id: 1, title: 'Follow up spec', notes: 'From document: Release Plan' } },
    global: { stubs },
  })
  await flushPromises()
  expect(emptyWrapper.find<HTMLInputElement>('input[maxlength="500"]').element.value).toBe('Follow up spec')
  expect(emptyWrapper.find<HTMLTextAreaElement>('details textarea').element.value).toBe('From document: Release Plan')
  expect(emptyWrapper.find('[data-testid="capture-seed-notice"]').exists()).toBe(false)

  await emptyWrapper.setProps({
    seed: { id: 2, title: 'Incoming checklist item', notes: 'Should not overwrite' },
  })
  await flushPromises()
  expect(emptyWrapper.find<HTMLInputElement>('input[maxlength="500"]').element.value).toBe('Follow up spec')
  expect(emptyWrapper.find<HTMLTextAreaElement>('details textarea').element.value).toBe('From document: Release Plan')
  expect(emptyWrapper.find('[data-testid="capture-seed-notice"]').exists()).toBe(true)
  emptyWrapper.unmount()
})
