// A scope change: an agent on its owner's account asks for more OAuth access (ai.languid.auth.requestScopes), or
// server code raises the same request (server.ts raiseScopeChange). This file is the shape and how it reads; the
// server checks scopes in scope-check.ts. No imports: pi and web.ts's chat.js mirror load it.

export const REQUEST_SCOPES = 'ai.languid.auth.requestScopes'

/**
 * One thing asked for. Each has a `kind`, so other kinds (a Space's access, say) slot in beside OAuth scopes:
 * add the kind here, check it in scope-check.ts, and grant it in server.ts allowScopeChange.
 */
export type ScopeRequest = { kind: 'oauth-scope'; scope: string }

/** What a scope change asks for, why, and what it's about (a Space's URI, for one that leads to a Space). */
export interface ScopeChange {
  requests: ScopeRequest[]
  reason: string
  context?: { space?: string }
}

/** Services known by name, for the summary line. */
const AUDIENCES: Record<string, string> = { 'did:web:api.bsky.app#bsky_appview': 'Bluesky', 'did:web:api.bsky.chat#bsky_chat': 'Bluesky chat' }

/** Control and formatting characters as visible escapes: a scope can't break a line of a terminal prompt. */
const visible = (t: string) => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`)

/** One OAuth scope in words: "Call any method on Bluesky", "Create, change and delete app.bsky.feed.post on your account". */
export function describeScope(scope: string): string {
  const q = scope.indexOf('?')
  const c = scope.indexOf(':')
  const prefix = scope.slice(0, Math.min(...[q, c, scope.length].filter((i) => i >= 0)))
  const positional = c >= 0 && (q < 0 || c < q) ? decodeURIComponent(scope.slice(c + 1, q < 0 ? undefined : q)) : undefined
  let params: URLSearchParams
  try {
    params = new URLSearchParams(q < 0 ? '' : scope.slice(q + 1))
  } catch {
    params = new URLSearchParams()
  }
  const list = (key: string) => [...(positional ? [positional] : []), ...params.getAll(key)]
  const many = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const verbs = (actions: string[], all: string) => {
    const words: Record<string, string> = { create: 'create', update: 'change', delete: 'delete', read_self: 'read', manage: 'manage' }
    const said = actions.map((a) => words[a] ?? a)
    return said.length ? many(said).replace(/^./, (x) => x.toUpperCase()) : all
  }
  switch (prefix) {
    case 'atproto':
      return 'Sign in'
    case 'rpc': {
      const aud = params.get('aud') ?? '*'
      const where = aud === '*' ? 'any service' : (AUDIENCES[aud] ?? aud.replace(/^did:web:/, ''))
      const lxm = list('lxm')
      return `Call ${lxm.includes('*') || !lxm.length ? 'any method' : many(lxm)} on ${where}`
    }
    case 'repo': {
      const what = list('collection')
      return `${verbs(params.getAll('action'), 'Create, change and delete')} ${what.includes('*') || !what.length ? 'any kind of data' : many(what)} on your account`
    }
    case 'blob':
      return `Upload files${list('accept').length && !list('accept').includes('*/*') ? ` (${many(list('accept'))})` : ''}`
    case 'space': {
      const type = positional ?? params.get('type') ?? 'any'
      return `${verbs(params.getAll('action'), 'Use')} ${type === '*' ? 'any' : type} spaces`
    }
    case 'account':
      return `Change your account settings (${list('attr').join(', ') || 'any'})`
    case 'identity':
      return `Change your handle or identity (${list('attr').join(', ') || 'any'})`
    case 'include':
      return `The ${positional ?? 'named'} set of permissions`
    default:
      return scope
  }
}

/** The requests in a call's arguments: `requests`, or `scopes` (plain scope strings) for short. Unchecked. */
export function requestsOf(a: { requests?: unknown; scopes?: unknown } | undefined): ScopeRequest[] {
  const out: ScopeRequest[] = []
  if (Array.isArray(a?.requests)) for (const r of a.requests) if (r && typeof r === 'object' && (r as { kind?: unknown }).kind === 'oauth-scope' && typeof (r as { scope?: unknown }).scope === 'string') out.push({ kind: 'oauth-scope', scope: (r as { scope: string }).scope })
  if (Array.isArray(a?.scopes)) for (const s of a.scopes) if (typeof s === 'string') out.push({ kind: 'oauth-scope', scope: s })
  return out
}

/** A scope change's question in words: each request summed up, the scopes themselves, and the reason. */
export function scopeChangeView(argumentsJson: string): { lines: string[]; scopes: string[]; reason?: string } | undefined {
  let a: { requests?: unknown; scopes?: unknown; reason?: unknown } | undefined
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  const requests = requestsOf(a)
  if (!requests.length) return undefined
  const reason = typeof a?.reason === 'string' ? visible(a.reason.replace(/\s+/g, ' ').trim()) : ''
  return { lines: requests.map((r) => visible(describeScope(r.scope))), scopes: requests.map((r) => visible(r.scope)), ...(reason ? { reason } : {}) }
}
