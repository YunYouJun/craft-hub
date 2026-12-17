import { describe, expect, it } from 'vitest'
import { macosApplicationVersion } from '../src/adapters/macos-version.ts'

describe('macOS application update version', () => {
  it('keeps numeric alpha releases strictly increasing', () => {
    expect(macosApplicationVersion('0.0.1-alpha.2')).toBe('0.0.1002')
    expect(macosApplicationVersion('0.0.1-alpha.5')).toBe('0.0.1005')
  })

  it('sorts the stable release after its alpha releases', () => {
    expect(macosApplicationVersion('0.0.1')).toBe('0.0.1999')
  })

  it('rejects unsupported prereleases and exhausted alpha ranges', () => {
    expect(() => macosApplicationVersion('0.0.1-beta.1')).toThrow()
    expect(() => macosApplicationVersion('0.0.1-alpha.999')).toThrow()
  })
})
