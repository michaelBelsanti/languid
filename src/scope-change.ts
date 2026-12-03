// A scope change: an agent on its owner's account asks for more OAuth access (ai.languid.auth.requestScopes), or
// server code raises the same request (server.ts raiseScopeChange). This file is the shape and how it reads; the
// server checks scopes in scope-check.ts. No imports: pi and web.ts's chat.js mirror load it.

export const REQUEST_SCOPES = 'ai.languid.auth.requestScopes'

/**
 * One thing asked for. Each has a `kind`, so other kinds (a Space's access, say) slot in beside OAuth scopes:
 * add the kind here, check it in scope-check.ts, and grant it in server.ts allowScopeChange.
 */
export type ScopeRequest =
  | { kind: 'oauth-scope'; scope: string }
  /** Join a Space as a member (src/space-access.ts): any agent, not only one on its owner's account. */
  | { kind: 'space'; space: string; access: 'read' | 'write'; invite?: string }

/** Whether every request joins a Space: such a change needs no new sign-in for the agent's account. */
export const onlySpaces = (rs: readonly ScopeRequest[]) => rs.length > 0 && rs.every((r) => r.kind === 'space')

/** A Space URI's key and type, as "club-notes (app.example.chat)", either URI form. */
function spaceName(uri: string): string {
  const m = /^(?:at:space\/|at:\/\/)(did:[^/]+)\/(?:space\/)?([^/]+)\/([^/]+)/.exec(uri)
  return m ? `${m[3]} (${m[2]})` : uri
}

/** A Space request in words, by who keeps its members (as space-access.ts spaceHostOf): Colibri and groups admit members, not readers or writers. */
function describeSpace(r: { space: string; access: 'read' | 'write' }): string {
  const type = /^(?:at:space\/|at:\/\/)did:[^/]+\/(?:space\/)?([^/]+)/.exec(r.space)?.[1] ?? ''
  if (type.startsWith('social.colibri.')) return 'Join a Colibri Space'
  if (type.startsWith('org.atgrp.') || type.startsWith('fyi.opensocial.')) return 'Join an Atmosphere group'
  return `${r.access === 'write' ? 'Read and write in' : 'Read'} ${spaceName(r.space)}`
}

/** One request in words: describeScope for a scope, "Read and write in club-notes (app.example.chat)" for a Space. */
export const describeRequest = (r: ScopeRequest) => (r.kind === 'space' ? describeSpace(r) : describeScope(r.scope))

/** A request as it is: the scope, or the Space's URI. */
export const requestText = (r: ScopeRequest) => (r.kind === 'space' ? r.space : r.scope)

/** What a scope change asks for, why, and what it's about (a Space's URI, for one that leads to a Space). */
export interface ScopeChange {
  requests: ScopeRequest[]
  reason: string
  context?: { space?: string }
}

/** Services known by name, for the summary line. */
const AUDIENCES: Record<string, string> = { 'did:web:api.bsky.app#bsky_appview': 'Bluesky', 'did:web:api.bsky.chat#bsky_chat': 'Bluesky chat', 'did:web:api.colibri.social#colibri_appview': 'Colibri' }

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
  if (Array.isArray(a?.requests)) {
    for (const r of a.requests as { kind?: unknown; scope?: unknown; space?: unknown; access?: unknown; invite?: unknown }[]) {
      if (r?.kind === 'oauth-scope' && typeof r.scope === 'string') out.push({ kind: 'oauth-scope', scope: r.scope })
      else if (r?.kind === 'space' && typeof r.space === 'string') out.push({ kind: 'space', space: r.space, access: r.access === 'write' ? 'write' : 'read', ...(typeof r.invite === 'string' ? { invite: r.invite } : {}) })
    }
  }
  if (Array.isArray(a?.scopes)) for (const s of a.scopes) if (typeof s === 'string') out.push({ kind: 'oauth-scope', scope: s })
  return out
}

/** The question's first two lines: who would like what, and what Allow leads to. */
export const scopeQuestion = (who: string, spaces: boolean) =>
  spaces ? { q: `${who} would like to join a Space`, sub: 'Allow, and the Space’s owner approves' } : { q: `${who} would like more access`, sub: 'Allow, then sign in again to grant it' }

/** A scope change's question in words: each request summed up, the scopes themselves, and the reason. */
export function scopeChangeView(argumentsJson: string): { lines: string[]; scopes: string[]; reason?: string; spaces: boolean } | undefined {
  let a: { requests?: unknown; scopes?: unknown; reason?: unknown } | undefined
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  const requests = requestsOf(a)
  if (!requests.length) return undefined
  const reason = typeof a?.reason === 'string' ? visible(a.reason.replace(/\s+/g, ' ').trim()) : ''
  return { lines: requests.map((r) => visible(describeRequest(r))), scopes: requests.map((r) => visible(requestText(r))), ...(reason ? { reason } : {}), spaces: onlySpaces(requests) }
}
