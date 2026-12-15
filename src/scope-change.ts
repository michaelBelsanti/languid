// A scope change: an agent on its owner's account asks for more OAuth access (ai.languid.auth.requestScopes), or
// server code raises the same request (server.ts raiseScopeChange). This file is the shape and how it reads; the
// server checks scopes in scope-check.ts. No imports: pi and web.ts's chat.js mirror load it.

import { dropped } from './dropped.ts'

export const REQUEST_SCOPES = 'ai.languid.auth.requestScopes'

/**
 * One thing asked for. Each has a `kind`, so other kinds (a Space's access, say) slot in beside OAuth scopes:
 * add the kind here, check it in scope-check.ts, and grant it in server.ts allowScopeChange.
 */
export type ScopeRequest =
  | { kind: 'oauth-scope'; scope: string }
  /** Join a Space as a member (src/space-access.ts): any agent, not only one on its owner's account. */
  | { kind: 'space'; space: string; access: 'read' | 'write'; invite?: string }
  /** Add a remote MCP server to the agent's tools (server.ts addMcpServer): any agent. Its tools start on: Always if read-only, else Ask. */
  | { kind: 'mcp-server'; url: string; name?: string; connection?: string }

/** Whether every request joins a Space: such a change needs no new sign-in for the agent's account. */
export const onlySpaces = (rs: readonly ScopeRequest[]) => rs.length > 0 && rs.every((r) => r.kind === 'space')

/** Whether any request is OAuth access, which only an agent on its owner's account can ask for, and which takes a new sign-in. */
export const needsSignIn = (rs: readonly ScopeRequest[]) => rs.some((r) => r.kind === 'oauth-scope')

/** Which question a change asks: more OAuth access, joining Spaces, adding MCP servers, or a mix of the last two. */
export type AskKind = 'oauth' | 'space' | 'mcp-server' | 'mixed'
export const askKind = (rs: readonly ScopeRequest[]): AskKind =>
  needsSignIn(rs) ? 'oauth' : rs.every((r) => r.kind === 'space') ? 'space' : rs.every((r) => r.kind === 'mcp-server') ? 'mcp-server' : 'mixed'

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
export const describeRequest = (r: ScopeRequest) =>
  r.kind === 'space' ? describeSpace(r) : r.kind === 'mcp-server' ? (r.connection && r.name ? `Connect ${r.name} (${r.url})` : `Add the MCP server ${r.name ? `${r.name} at ` : ''}${r.url}`) : describeScope(r.scope)

/** A request as it is: the scope, or the Space's URI. */
export const requestText = (r: ScopeRequest) => (r.kind === 'space' ? r.space : r.kind === 'mcp-server' ? r.url : r.scope)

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
    case 'space':
      return spacePermissionLabel(positional ?? params.get('type') ?? '*', params)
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

/** Languid's own space types, as a permission list names them. */
const SPACE_NOUNS: Record<string, string> = {
  'ai.languid.space.agent': 'its spaces',
  'ai.languid.space.owner': 'your profile',
  'ai.languid.space.telemetry': 'its error reports',
}

/**
 * A `space:` permission in plain words, for a list of what a sign-in grants: "Delete its spaces", "Keep its training
 * data", "Create and manage its spaces". Languid's own space types by name; another app's by its domain
 * ("Write in colibri.social spaces"). Never the NSID: a card that needs it puts it in a title.
 */
function spacePermissionLabel(type: string, params: URLSearchParams): string {
  const many = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const domain = type.split('.').slice(0, 2).reverse().join('.')
  // One authority's Spaces (space_read's grant, src/space-read.ts): whose, not which app's.
  const authority = params.get('authority')
  const whose = authority && authority !== '*' && authority !== 'self' ? authority : undefined
  const noun = whose && type === '*' ? `the Spaces of ${whose}` : type === '*' ? 'any spaces' : (SPACE_NOUNS[type] ?? `${domain} spaces`)
  const manage = params.getAll('manage')
  const actions = params.getAll('action')
  const collections = params.getAll('collection')
  // Managing the spaces themselves: make them, change who's in them, delete them.
  if (manage.length && !actions.length) {
    const said = [manage.includes('create') && 'create', manage.includes('update') && 'manage', manage.includes('delete') && 'delete'].filter((x): x is string => !!x)
    return `${many(said).replace(/^./, (x) => x.toUpperCase())} ${noun}`
  }
  if (collections.length && collections.every((c) => c.startsWith('ai.languid.train.'))) return 'Keep its training data'
  if (collections.length && collections.every((c) => c === 'ai.languid.tool.approval')) return 'Answer its approval requests'
  const writes = !actions.length || actions.some((a) => a === 'create' || a === 'update' || a === 'delete')
  if (!writes) return `Read ${noun}`
  return type in SPACE_NOUNS ? `Read and write ${noun}` : `Read and write in ${noun}`
}

/** What a sign-in grants, one line per scope, in plain words (describeScope), with the scope itself for a title. */
export function permissionLabels(scopes: readonly string[], says?: (scope: string) => string | undefined): { label: string; scope: string }[] {
  const out: { label: string; scope: string }[] = []
  for (const scope of scopes) {
    const label = says?.(scope) ?? describeScope(scope)
    const same = out.find((x) => x.label === label)
    if (same) same.scope = `${same.scope} ${scope}`
    else out.push({ label, scope })
  }
  return out
}

/** The requests in a call's arguments: `requests`, or `scopes` (plain scope strings) for short. Unchecked. */
export function requestsOf(a: { requests?: unknown; scopes?: unknown } | undefined): ScopeRequest[] {
  const out: ScopeRequest[] = []
  if (Array.isArray(a?.requests)) {
    for (const r of a.requests as { kind?: unknown; scope?: unknown; space?: unknown; access?: unknown; invite?: unknown; url?: unknown; name?: unknown; connection?: unknown }[]) {
      if (r?.kind === 'oauth-scope' && typeof r.scope === 'string') out.push({ kind: 'oauth-scope', scope: r.scope })
      else if (r?.kind === 'space' && typeof r.space === 'string') out.push({ kind: 'space', space: r.space, access: r.access === 'write' ? 'write' : 'read', ...(typeof r.invite === 'string' ? { invite: r.invite } : {}) })
      else if (r?.kind === 'mcp-server' && typeof r.url === 'string')
        out.push({ kind: 'mcp-server', url: r.url, ...(typeof r.name === 'string' && r.name.trim() ? { name: r.name.trim() } : {}), ...(typeof r.connection === 'string' ? { connection: r.connection } : {}) })
    }
  }
  if (Array.isArray(a?.scopes)) for (const s of a.scopes) if (typeof s === 'string') out.push({ kind: 'oauth-scope', scope: s })
  return out
}

/** The question's first two lines: who would like what, and what Allow leads to. */
export function scopeQuestion(who: string, kind: AskKind): { q: string; sub: string } {
  if (kind === 'space') return { q: `${who} would like to join a Space`, sub: 'Allow, and the Space’s owner approves' }
  if (kind === 'mcp-server') return { q: `${who} would like to add an MCP server`, sub: 'Allow to turn on its tools' }
  if (kind === 'mixed') return { q: `${who} would like more access`, sub: 'Allow to grant it' }
  return { q: `${who} would like more access`, sub: 'Allow, then sign in again to grant it' }
}

/** A scope change's question in words: each request summed up, the scopes themselves, and the reason. */
export function scopeChangeView(argumentsJson: string): { lines: string[]; scopes: string[]; reason?: string; ask: AskKind } | undefined {
  let a: { requests?: unknown; scopes?: unknown; reason?: unknown } | undefined
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  const requests = requestsOf(a)
  if (!requests.length) return undefined
  const reason = typeof a?.reason === 'string' ? visible(a.reason.replace(/\s+/g, ' ').trim()) : ''
  return { lines: requests.map((r) => visible(describeRequest(r))), scopes: requests.map((r) => visible(requestText(r))), ...(reason ? { reason } : {}), ask: askKind(requests) }
}

/** The read grant an OAuth sign-in needs on a Space's authority before its PDS mints delegation tokens for it (src/space-read.ts). */
export const spaceReadScope = (authority: string) => `space:*?authority=${authority}&action=read`

/** The authority a read grant (spaceReadScope) is for, or undefined for any other scope. */
export const readGrantAuthority = (scope: string): string | undefined => /^space:\*\?authority=(did:[a-z]+:[^&\s]+)&action=read$/.exec(scope)?.[1]

/**
 * For an agent that is its owner's own account: a request to read a Space becomes the read grant on its authority. The
 * account is the owner's, so it is a member already where the owner is (cameron.stream asked to join Delve's Deep space,
 * which Cameron had joined, 2026-12-10); reading only needs the grant. Writing still asks to join.
 */
export function readsAsGrants(change: ScopeChange): ScopeChange {
  const requests: ScopeRequest[] = []
  for (const r of change.requests) {
    const authority = r.kind === 'space' && r.access === 'read' ? /^(?:at:space\/|at:\/\/)(did:[^/]+)/.exec(r.space)?.[1] : undefined
    const x: ScopeRequest = authority ? { kind: 'oauth-scope', scope: spaceReadScope(authority) } : r
    if (!requests.some((y) => JSON.stringify(y) === JSON.stringify(x))) requests.push(x)
  }
  return { ...change, requests }
}

/** How a Space's owner reads on a card: its name (from its handle, or its own) and handle. */
export interface OwnerName {
  name: string
  handle?: string
}

/** A name for an account from its handle: a group's slug (deep-space.groups.delve.town → Deep space), else the handle. */
export function nameFromHandle(handle: string): string {
  const labels = handle.split('.')
  if (labels.length >= 3 && (labels[0].includes('-') || labels[1] === 'groups')) {
    const words = labels[0].replace(/[-_]+/g, ' ').trim()
    if (words) return words[0].toUpperCase() + words.slice(1)
  }
  return handle
}

/**
 * An access request's card, as every client draws it (thin clients: the service writes it into the request's arguments):
 * the question, what each request lets the agent do (only when the question doesn't say it all), what happens after
 * Allow, and the protocol details behind a fold. Never raw DIDs or URIs outside `details`.
 */
export interface AccessCard {
  q: string
  what: string[]
  next: string
  details: string[]
}

export function accessCard(who: string, change: ScopeChange, names: Record<string, OwnerName> = {}): AccessCard {
  const nameOf = (did: string) => names[did]?.name ?? 'an account’s Spaces'
  const handleOf = (did: string) => names[did]?.handle
  const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const rs = change.requests
  const reads = rs.flatMap((r) => (r.kind === 'oauth-scope' && readGrantAuthority(r.scope) ? [readGrantAuthority(r.scope)!] : []))
  const spaceOf = (uri: string) => /^(?:at:space\/|at:\/\/)(did:[^/]+)\/(?:space\/)?([^/]+)/.exec(uri)
  const details = [...(change.reason ? [`Why: ${change.reason}`] : []), ...rs.map((r) => requestText(r).replace(/%23/g, '#'))]
  const signIn = 'You’ll sign in again to allow it.'
  // Only reads: "Let cameron.stream read Deep space?"
  if (reads.length === rs.length) {
    const handles = reads.map(handleOf).filter((h): h is string => !!h && !reads.some((d) => names[d]?.name === h))
    return { q: `Let ${who} read ${list(reads.map(nameOf))}?`, what: handles.map((h) => `Everything you can read at ${h}`), next: signIn, details }
  }
  // Only joins: by who decides.
  if (rs.every((r) => r.kind === 'space')) {
    const spaces = rs as Extract<ScopeRequest, { kind: 'space' }>[]
    // Several Spaces of one owner (a group's) read as that owner.
    const owners = new Set(spaces.map((r) => spaceOf(r.space)?.[1]))
    const one = spaces.length === 1 || owners.size === 1 ? spaces[0] : undefined
    const m = one ? spaceOf(one.space) : null
    const type = m?.[2] ?? ''
    const where = m ? nameOf(m[1]) : `${spaces.length} Spaces`
    if (type.startsWith('org.atgrp.') || type.startsWith('fyi.opensocial.')) return { q: `Let ${who} ask to join ${where}?`, what: [], next: 'The group’s admins decide in the group’s app.', details }
    if (type.startsWith('social.colibri.')) return { q: `Let ${who} join ${where} on Colibri?`, what: [], next: one?.invite ? `The invite lets ${who} in at once.` : 'Colibri’s moderators decide.', details }
    // A member-list Space by its key, and whose it is.
    const key = one && spaces.length === 1 ? /^(?:at:space\/|at:\/\/)did:[^/]+\/(?:space\/)?[^/]+\/([^/]+)/.exec(one.space)?.[1] : undefined
    const verb = one ? (one.access === 'write' ? 'read and write in' : 'read') : 'join'
    return { q: `Let ${who} ${verb} ${key ?? where}?`, what: key && m ? [`A Space of ${names[m[1]]?.handle ?? names[m[1]]?.name ?? 'another account'}`] : [], next: `If it’s your Space, ${who} joins at once. Otherwise its owner approves.`, details }
  }
  // MCP servers only.
  if (rs.every((r) => r.kind === 'mcp-server')) {
    const servers = rs as Extract<ScopeRequest, { kind: 'mcp-server' }>[]
    const hosts = servers.map((r) => r.name ?? new URL(r.url).host)
    // Connections (src/connections.ts) by name: "Let Void connect Sentry and Linear?"
    const verb = servers.every((r) => r.connection) ? 'connect' : 'add'
    return { q: `Let ${who} ${verb} ${list(hosts)}?`, what: [], next: 'Its read-only tools run without asking. The rest ask you first.', details }
  }
  // Anything else: each thing in words, once.
  const what = [...new Set(rs.map((r) => (r.kind === 'oauth-scope' && readGrantAuthority(r.scope) ? `Read ${nameOf(readGrantAuthority(r.scope)!)}` : describeRequest(r))))]
  return { q: `Let ${who} have more access?`, what, next: needsSignIn(rs) ? signIn : 'Allow to grant it.', details }
}

/** The card a request's arguments carry (written by the service), if any. */
export function cardOf(argumentsJson: string): AccessCard | undefined {
  try {
    const c = JSON.parse(argumentsJson)?.card
    if (c && typeof c.q === 'string' && typeof c.next === 'string' && Array.isArray(c.what) && Array.isArray(c.details)) return { q: c.q, next: c.next, what: c.what.map(String), details: c.details.map(String) }
  } catch (e) {
    dropped('Not JSON: no card', e)
  }
  return undefined
}
