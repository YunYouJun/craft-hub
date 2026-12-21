// @vitest-environment happy-dom
/// <reference lib="dom" />

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { LoadingState } from './index'

describe('loading state', () => {
  it('announces a polite busy status with the default section variant', () => {
    const wrapper = mount(LoadingState, { props: { label: 'Loading board' } })
    const status = wrapper.get('[role="status"]')
    expect(status.attributes()).toMatchObject({
      'data-slot': 'loading-state',
      'aria-live': 'polite',
      'aria-busy': 'true',
    })
    expect(status.classes()).toContain('ui-loading-state--section')
    expect(status.text()).toBe('Loading board')
  })

  it.each(['page', 'section', 'inline'] as const)('applies the %s variant class', (variant) => {
    const wrapper = mount(LoadingState, { props: { label: 'Loading', variant } })
    expect(wrapper.get('[data-slot="loading-state"]').classes()).toContain(`ui-loading-state--${variant}`)
  })
})
