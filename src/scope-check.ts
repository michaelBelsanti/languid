// Checks a scope change (scope-change.ts) before anyone is asked: every scope must be one Languid can ask a host for
// without the host turning the whole sign-in away. A host refuses a sign-in for a malformed scope, a scope the client
// metadata doesn't declare (server.ts declares approved ones), or a space type whose lexicon it can't resolve
// (bsky.social, 2026-12-02: "Unable to retrieve space declarations").

import dns from 'node:dns/promises'
import { normalizeAtprotoOauthScopeValue, SpacePermission } from '@atproto/oauth-scopes'
import { guardedFetch, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { requestsOf, type ScopeChange, type ScopeRequest } from './scope-change.ts'
import { parseSpaceUri, spaceRefOf } from './space-uri.ts'
import { parseInvite } from './colibri.ts'
import { extraScope, scopesOfExtra } from './scopes.ts'
import { checkMcpUrl } from './mcp-net.ts'
import { connection, connectionFor, CONNECTIONS, DELVE_APPVIEW } from './connections.ts'
import { NSID } from './records.ts'
import { LINKED_AGENT_SPACE_SCOPE, SELF_AGENT_SPACE_SCOPE, TELEMETRY_SPACE_SCOPE } from './oauth.ts'

/**
 * The scopes Languid declares up front that cover one asked for (repo:, blob:, and its own spaces), or undefined. Asking for
 * those needs no change to the client metadata, so the sign-in opens at once instead of waiting out hosts' cache of it
 * (2026-12-08: Void asked for one collection in its agent space, and the sign-in page waited ten minutes).
 */
export function declaredFor(scope: string): string[] | undefined {
  if (scope.startsWith('repo:')) return ['repo:*']
  if (scope.startsWith('blob:')) return ['blob:*/*']
  if (!scope.startsWith('space:')) return undefined
  const type = SpacePermission.fromString(scope as `space:${string}`)?.spaceType
  if (type === NSID.spaceAgent) return [SELF_AGENT_SPACE_SCOPE, LINKED_AGENT_SPACE_SCOPE]
  if (type === NSID.spaceTelemetry) return [TELEMETRY_SPACE_SCOPE]
  return undefined
}

/** At most this many things in one request. */
export const MAX_SCOPE_REQUESTS = 10

/** Whether an NSID's lexicon is published (`_lexicon.<authority>` names a repo holding com.atproto.lexicon.schema/<nsid>). */
export async function lexiconPublished(nsid: string, localPds: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return (await lexiconDoc(nsid, localPds, signal))?.id === nsid
  } catch {
    // No _lexicon record, or its repo didn't answer: not published.
    return false
  }
}

/** A published lexicon's schema record (DNS `_lexicon` TXT, then its repo's com.atproto.lexicon.schema record), or undefined. */
export async function lexiconDoc(nsid: string, localPds: string, signal?: AbortSignal): Promise<{ id?: unknown; description?: unknown; defs?: unknown } | undefined> {
  const parts = nsid.split('.')
  const authority = parts.slice(0, -1).reverse().join('.')
  const txt = (await dns.resolveTxt(`_lexicon.${authority}`)).map((r) => r.join(''))
  const did = txt.map((t) => /^did=(did:[a-z]+:\S+)$/.exec(t)?.[1]).find(Boolean)
  if (!did) return undefined
  const { pds } = await resolveRepo(did, localPds, signal)
  const rec = await guardedFetch(xrpcUrl(pds, 'com.atproto.repo.getRecord', { repo: did, collection: 'com.atproto.lexicon.schema', rkey: nsid }), [new URL(localPds).origin], signal)
  return rec?.value && typeof rec.value === 'object' ? rec.value : undefined
}

/**
 * A scope change from a call's or a caller's input, checked and normalized. Throws, with a sentence the agent can act on,
 * on anything a sign-in can't ask for. `published` decides whether a space type's lexicon resolves (lexiconPublished).
 */
export async function checkScopeChange(input: unknown, published: (nsid: string) => Promise<boolean>): Promise<ScopeChange> {
  const a = (input && typeof input === 'object' ? input : {}) as { requests?: unknown; scopes?: unknown; reason?: unknown; context?: unknown }
  if (Array.isArray(a.requests)) {
    for (const r of a.requests) {
      const kind = (r as { kind?: unknown } | null)?.kind
      if (kind !== 'oauth-scope' && kind !== 'space' && kind !== 'mcp-server' && kind !== 'connection')
        throw new Error(`requests: kind ${JSON.stringify(kind)} isn't one Languid can ask for (only "oauth-scope", "space", "mcp-server" or "connection")`)
      const x = r as { space?: unknown; access?: unknown; url?: unknown; name?: unknown; id?: unknown }
      if (kind === 'connection') {
        const c = connection(typeof x.id === 'string' ? x.id.trim().toLowerCase() : undefined)
        if (!c) throw new Error(`a "connection" request needs id, one of: ${CONNECTIONS.filter((y) => y.kind === 'mcp').map((y) => y.id).join(', ')}`)
        if (c.kind !== 'mcp' || !c.url)
          throw new Error(`${c.name} needs no request: call its methods with xrpc (service "${DELVE_APPVIEW}"). Your principal joins it with an invite on your Apps page in Languid.`)
        // As an MCP server request, with the catalog's address and name: the card says Connect <name>.
        Object.assign(r as object, { kind: 'mcp-server', url: c.url, name: c.name, connection: c.id })
        continue
      }
      if (kind === 'mcp-server' && typeof x.url !== 'string') throw new Error('an "mcp-server" request needs url: the server\'s https:// address')
      if (kind === 'mcp-server' && x.name !== undefined && typeof x.name !== 'string') throw new Error('an "mcp-server" request\'s name is a string')
      if (kind === 'space' && !spaceRefOf(x.space)) throw new Error('a "space" request needs space: a Space URI, like at:space/did:plc:.../<type>/<key>')
      if (kind === 'space' && x.access !== undefined && x.access !== 'read' && x.access !== 'write') throw new Error('a "space" request\'s access is "read" or "write"')
    }
  }
  const raw = requestsOf(a)
  if (!raw.length) throw new Error('requests must list what you need, like [{ kind: "oauth-scope", scope: "rpc:*?aud=did:web:api.bsky.chat#bsky_chat" }]')
  if (raw.length > MAX_SCOPE_REQUESTS) throw new Error(`at most ${MAX_SCOPE_REQUESTS} requests at once`)
  const reason = typeof a.reason === 'string' ? a.reason.replace(/\s+/g, ' ').trim().slice(0, 500) : ''
  if (!reason) throw new Error('reason is required: a sentence for your principal (and a Space\'s owner) on why you need it')
  const requests: ScopeRequest[] = []
  for (const r of raw) {
    if (r.kind === 'mcp-server') {
      // Only https servers on the public internet; the host checks again, against the agent's servers, when it adds one.
      const url = checkMcpUrl(r.url.slice(0, 2000)).toString()
      const name = r.name?.replace(/\s+/g, ' ').trim().slice(0, 40)
      const known = connectionFor(url)
      if (!requests.some((x) => x.kind === 'mcp-server' && x.url === url)) requests.push({ kind: 'mcp-server', url, ...(known ? { name: known.name, connection: known.id } : name ? { name } : {}) })
      continue
    }
    if (r.kind === 'space') {
      // The Space itself, in the current form, whatever URI inside it was given.
      const space = spaceRefOf(r.space, 'new')!
      // A Colibri invite, as a link or a code: only its code is kept, and a link must name the same community.
      let invite: string | undefined
      if (r.invite !== undefined) {
        const inv = parseInvite(r.invite.slice(0, 300))
        if (!inv?.code) throw new Error('invite must be a Colibri invite link (https://colibri.social/invite/<community DID>/<code>) or its code')
        if (!spaceRefOf(space)?.includes('/social.colibri.')) throw new Error('invite is only for a Colibri Space')
        if (inv.community && inv.community !== parseSpaceUri(space)?.spaceDid) throw new Error("that invite is for another Colibri Space than the one in space")
        invite = inv.code
      }
      const same = requests.find((x) => x.kind === 'space' && x.space === space)
      if (same && same.kind === 'space') {
        same.access = same.access === 'write' || r.access === 'write' ? 'write' : 'read'
        if (invite) same.invite = invite
      } else requests.push({ kind: 'space', space, access: r.access, ...(invite ? { invite } : {}) })
      continue
    }
    // A service Languid declares up front, by name ("colibri") or by any of its scopes: all of that service's scopes.
    const named = extraScope(r.scope)
    if (named) {
      for (const x of scopesOfExtra(named)) if (!requests.some((y) => y.kind === 'oauth-scope' && y.scope === x)) requests.push({ kind: 'oauth-scope', scope: x })
      continue
    }
    // A ScopeMissingError writes the audience's # as is; a scope string encodes it.
    const scope = normalizeAtprotoOauthScopeValue(r.scope.trim().replace(/(\baud=[^&#\s]*)#/g, '$1%23'))
    if (!scope) throw new Error(`${JSON.stringify(r.scope)} isn't an OAuth scope (see https://atproto.com/specs/permission)`)
    if (scope === 'atproto') continue
    // A call to a service Languid declares up front (Bluesky chat, Colibri): the whole service's scope, which a sign-in can ask
    // for at once, rather than one method's, which waits on hosts' metadata cache and leaves the next method failing.
    const known = extraScope(scope)
    if (known) {
      for (const x of scopesOfExtra(known)) if (!requests.some((y) => y.kind === 'oauth-scope' && y.scope === x)) requests.push({ kind: 'oauth-scope', scope: x })
      continue
    }
    if (scope.startsWith('transition:')) throw new Error(`${scope} grants far more than one task needs; ask for the rpc:, repo:, blob: or space: permission you need`)
    if (scope.startsWith('include:')) throw new Error(`${scope}: ask for its permissions one by one (rpc:, repo:, space:) instead of a permission set`)
    const covering = declaredFor(scope)
    if (covering) {
      for (const x of covering) if (!requests.some((y) => y.kind === 'oauth-scope' && y.scope === x)) requests.push({ kind: 'oauth-scope', scope: x })
      continue
    }
    if (scope.startsWith('space:')) {
      const type = SpacePermission.fromString(scope as `space:${string}`)?.spaceType
      if (type && type !== '*' && !(await published(type))) throw new Error(`${type} has no published lexicon, so a host would turn the whole sign-in away; it can't be asked for`)
    }
    if (!requests.some((x) => x.kind === 'oauth-scope' && x.scope === scope)) requests.push({ kind: 'oauth-scope', scope })
  }
  if (!requests.length) throw new Error('your sign-in has that already')
  const space = (a.context as { space?: unknown } | undefined)?.space
  return { requests, reason, ...(typeof space === 'string' && space.startsWith('at://') ? { context: { space: space.slice(0, 500) } } : {}) }
}
