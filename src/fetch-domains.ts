// The sites an agent reads without asking (Cameron, 2026-12-01: "per agent domains"): one list per agent, kept in its
// config record (`fetchDomains`), which only counts when the service sealed it, so an agent can't grant itself a site.
// web_fetch opens a URL on a listed domain at once, in chats and Machine runs alike; any other URL asks its owner, whose
// "Always allow <domain>" adds it. An entry is a host ("github.com", that host only) or "*.example.com" (its subdomains).

/** At most this many domains on an agent's list. */
export const MAX_FETCH_DOMAINS = 200

/** A host label run: letters, digits and dashes, with a dot between, and a top level of letters. */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/

/**
 * An entry as typed, made canonical: "https://www.GitHub.com/x" → "www.github.com", "*.Example.com" → "*.example.com".
 * Undefined for anything that isn't a public hostname (an IP address, localhost, a bare word).
 */
export function normalizeDomain(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  let s = input.trim().toLowerCase()
  if (!s) return undefined
  const wild = s.startsWith('*.')
  if (wild) s = s.slice(2)
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      s = new URL(s).hostname
    } catch {
      return undefined
    }
  }
  s = s.replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '')
  if (!HOST.test(s)) return undefined
  return wild ? `*.${s}` : s
}

/** The host of an http(s) URL, lowercased; undefined for anything else. */
export function hostOf(url: string): string | undefined {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    return u.hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return undefined
  }
}

/** Whether `host` is on the list: the host itself, or under a "*." entry (not the bare domain: list it too for that). */
export function hostAllowed(host: string | undefined, list: readonly string[] | undefined): boolean {
  if (!host || !list?.length) return false
  for (const entry of list) {
    if (entry.startsWith('*.')) {
      if (host.endsWith(entry.slice(1))) return true
    } else if (host === entry) return true
  }
  return false
}

/** A list with `domain` added (first, once), or removed; entries that aren't domains are dropped. */
export function withDomain(list: readonly string[] | undefined, domain: string, add: boolean): string[] {
  const clean = (list ?? []).map(normalizeDomain).filter((d): d is string => !!d)
  const d = normalizeDomain(domain)
  const rest = clean.filter((x) => x !== d)
  return [...new Set(add && d ? [d, ...rest] : rest)].slice(0, MAX_FETCH_DOMAINS)
}
