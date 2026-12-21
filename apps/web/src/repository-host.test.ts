import { describe, expect, it } from 'vitest'
import {
  normalizeRepositoryHostDomain,
  repositoryHostFaviconUrl,
  repositoryHostFromPath,
  repositoryHostLabel,
} from './repository-host'

describe('repository-host helpers', () => {
  it('normalizes valid ASCII DNS domains and rejects invalid values', () => {
    expect(normalizeRepositoryHostDomain('GitHub.COM')).toBe('github.com')
    expect(normalizeRepositoryHostDomain('git.example.com')).toBe('git.example.com')
    expect(normalizeRepositoryHostDomain('code.example.org')).toBe('code.example.org')
    expect(normalizeRepositoryHostDomain('sub-1.git.example.co.uk')).toBe('sub-1.git.example.co.uk')

    for (const invalid of [
      '',
      'localhost',
      '127.0.0.1',
      'v1.0',
      '.example.com',
      'example.com.',
      '-bad.example.com',
      'bad-.example.com',
      'has space.example.com',
      'bad_host.example.com',
      'a..b.com',
      '123.456',
      'exämple.com',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(127)}com`,
    ]) {
      expect(normalizeRepositoryHostDomain(invalid)).toBeUndefined()
    }
  })

  it('derives short display labels', () => {
    expect(repositoryHostLabel('github.com')).toBe('GitHub')
    expect(repositoryHostLabel('GitHub.COM')).toBe('GitHub')
    expect(repositoryHostLabel('gitlab.com')).toBe('GitLab')
    expect(repositoryHostLabel('git.example.com')).toBe('EXAMPLE')
    expect(repositoryHostLabel('code.example.org')).toBe('code.example.org')
  })

  it('builds HTTPS favicon URLs only for valid domains', () => {
    expect(repositoryHostFaviconUrl('GIT.Example.COM')).toBe('https://git.example.com/favicon.ico')
    expect(repositoryHostFaviconUrl('127.0.0.1')).toBeUndefined()
    expect(repositoryHostFaviconUrl('invalid')).toBeUndefined()
  })

  it('extracts domains from repos/<domain>/<rest> paths', () => {
    expect(repositoryHostFromPath('/Users/dev/repos/git.example.com/org/app')).toBe('git.example.com')
    expect(repositoryHostFromPath('/Users/dev/repos/GitHub.com/owner/repo')).toBe('github.com')
    expect(repositoryHostFromPath('C:\\repos\\code.example.org\\team\\service')).toBe('code.example.org')
    expect(repositoryHostFromPath('/Users/dev/repos/v1.0/project')).toBeUndefined()
    expect(repositoryHostFromPath('/Users/dev/repos/git.example.com')).toBeUndefined()
    expect(repositoryHostFromPath('/Users/dev/code/git.example.com/org/app')).toBeUndefined()
  })
})
