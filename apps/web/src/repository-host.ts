/** Validate and lowercase an ASCII DNS hostname, rejecting IP literals, version labels, and invalid syntax. */
export function normalizeRepositoryHostDomain(raw: string): string | undefined {
  const lower = raw.toLowerCase()
  if (!lower || lower.length > 253 || lower.startsWith('.') || lower.endsWith('.'))
    return undefined
  if (!/^[a-z0-9.-]+$/.test(lower))
    return undefined
  const labels = lower.split('.')
  if (labels.length < 2)
    return undefined
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))
      return undefined
  }
  const tld = labels.at(-1)
  if (!tld || tld.length < 2 || !/^[a-z]+$/.test(tld))
    return undefined
  return lower
}

/** Derive a concise, vendor-neutral display label for a Git platform domain. */
export function repositoryHostLabel(domain: string): string {
  const normalized = normalizeRepositoryHostDomain(domain) ?? domain.toLowerCase()
  if (normalized === 'github.com')
    return 'GitHub'
  if (normalized === 'gitlab.com')
    return 'GitLab'
  const labels = normalized.split('.')
  return labels.length > 2 && labels[0] === 'git' ? labels[1].toUpperCase() : normalized
}

/** Build the HTTPS favicon URL for a validated Git platform domain. */
export function repositoryHostFaviconUrl(domain: string): string | undefined {
  const normalized = normalizeRepositoryHostDomain(domain)
  return normalized ? `https://${normalized}/favicon.ico` : undefined
}

/** Extract a validated Git host domain from a checkout path under a `repos/<domain>/<rest>` directory. */
export function repositoryHostFromPath(path: string): string | undefined {
  const segments = path.split(/[\\/]+/).filter(Boolean)
  let index = -1
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].toLowerCase() === 'repos') {
      index = i
      break
    }
  }
  if (index === -1)
    return undefined
  const remaining = segments.length - index - 1
  if (remaining < 2)
    return undefined
  const candidate = segments[index + 1]
  if (candidate.startsWith('.'))
    return undefined
  return normalizeRepositoryHostDomain(candidate)
}
