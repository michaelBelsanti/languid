// OAuth scopes beyond what every sign-in asks for (oauth.ts): Bluesky access for an agent on its owner's account.
// No imports: methods.ts reads these as it loads.

/**
 * Calls to Bluesky's AppView as the account (ai.languid.xrpc.call proxies them through its PDS): any method, that one
 * audience. Hosts check an `rpc:` permission for every proxied call; `rpc:*?aud=*` is refused, so the AppView is named.
 * Sign-ins before 2026-12-03 lack it, and their agents' Bluesky calls fail with ScopeMissingError until the owner signs in again.
 */
export const BSKY_APPVIEW_SCOPE = 'rpc:*?aud=did:web:api.bsky.app%23bsky_appview'

/**
 * What /bluesky writes to the owner's own repo (src/bluesky-client.ts): posts, and likes and reposts with undo, Bluesky's
 * own record types and nothing else. Declared in the client metadata; asked for when the owner presses Reconnect there.
 */
export const BSKY_WRITE_SCOPES: readonly string[] = [
  'repo:app.bsky.feed.post?action=create',
  'repo:app.bsky.feed.like?action=create&action=delete',
  'repo:app.bsky.feed.repost?action=create&action=delete',
]

/** Calls to Bluesky chat (chat.bsky.*) as the account: asked for only when an agent asks and its owner allows (EXTRA_SCOPES). */
export const BSKY_CHAT_SCOPE = 'rpc:*?aud=did:web:api.bsky.chat%23bsky_chat'

/**
 * Calls to Colibri's AppView as the account (colibri.ts: joining, reading channels, posting through the polyfill): any
 * method there. Declared up front, so a sign-in can ask for it at once (2026-12-03: Void's Colibri join failed with
 * ScopeMissingError, then its narrow join-only scope waited on hosts' metadata cache).
 */
export const COLIBRI_APPVIEW_SCOPE = 'rpc:*?aud=did:web:api.colibri.social%23colibri_appview'

/**
 * Posting in a Colibri channel where the account's repo is native (colibri.ts post): the message is written into the
 * channel's Space, whose authority is the community, from the account's own PDS (com.atproto.space.createRecord). The
 * AppView scope doesn't cover that (2026-12-03: Void joined, then its post failed with ScopeMissingError). It names its
 * collection, so the authorization server doesn't need Colibri's space type declaration to show it.
 */
export const COLIBRI_SPACE_SCOPE = 'space:social.colibri.beta.channel.text?authority=*&collection=social.colibri.beta.message&collection=social.colibri.beta.reaction&action=create&action=update&action=delete'

/**
 * Posting and reacting in a Colibri thread (its own space type) where the account's repo is native: the thread's first
 * message after colibri_send opens it, and every post there (2026-12-05, Cameron chose to widen Colibri's access so
 * own-account agents can work in threads). Named collections again, so no type lookup.
 */
export const COLIBRI_THREAD_SCOPE = 'space:social.colibri.beta.channel.thread?authority=*&collection=social.colibri.beta.message&collection=social.colibri.beta.reaction&action=create&action=update&action=delete'

/** Colibri's channel scope before 2026-12-05 (messages only): still declared, so grants that hold it keep working until their owner signs in again. */
export const COLIBRI_SPACE_SCOPE_V1 = 'space:social.colibri.beta.channel.text?authority=*&collection=social.colibri.beta.message&action=create&action=update&action=delete'

/**
 * Access an agent on its owner's account may ask for (ai.languid.auth.requestScopes), and Settings offers to grant with a
 * sign-in. Each is declared in the client metadata: a host turns away a whole sign-in asking for one it doesn't declare,
 * so agents pick from this list and never name a scope of their own.
 */
/** `also`: scopes granted with it, as one (Colibri needs its AppView, and posting and reacting in channels and threads). */
export const EXTRA_SCOPES: readonly { id: string; scope: string; also?: readonly string[]; what: string; says: string; aud: string }[] = [
  { id: 'bluesky', scope: BSKY_APPVIEW_SCOPE, what: 'Bluesky', says: 'Read feeds, profiles and notifications on Bluesky as you', aud: 'did:web:api.bsky.app#bsky_appview' },
  { id: 'bluesky-chat', scope: BSKY_CHAT_SCOPE, what: 'Bluesky chat', says: 'Read and send Bluesky direct messages', aud: 'did:web:api.bsky.chat#bsky_chat' },
  { id: 'colibri', scope: COLIBRI_APPVIEW_SCOPE, also: [COLIBRI_SPACE_SCOPE, COLIBRI_THREAD_SCOPE], what: 'Colibri', says: 'Join Colibri communities, and read, post and react there as you', aud: 'did:web:api.colibri.social#colibri_appview' },
]

/**
 * The EXTRA_SCOPES entry a name stands for: its id ("bluesky-chat"), its scope, or any `rpc:` scope for the same service, as
 * a ScopeMissingError names it ("rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app#bsky_appview"). Undefined otherwise.
 */
export function extraScope(name: string): (typeof EXTRA_SCOPES)[number] | undefined {
  const raw = name.trim()
  const byId = EXTRA_SCOPES.find((e) => e.id === raw || e.scope === raw || e.also?.includes(raw))
  if (byId) return byId
  // Writing into a Colibri channel's Space, however a ScopeMissingError words it.
  if (/^space:social\.colibri\./.test(raw)) return EXTRA_SCOPES.find((e) => e.id === 'colibri')
  if (!raw.startsWith('rpc:') && !raw.startsWith('rpc?')) return undefined
  const q = raw.indexOf('?')
  // A ScopeMissingError writes the audience's # as is; a scope string encodes it as %23.
  const aud = q < 0 ? null : new URLSearchParams(raw.slice(q + 1).replace(/#/g, '%23')).get('aud')
  return aud ? EXTRA_SCOPES.find((e) => e.aud === aud) : undefined
}

/** Every scope an EXTRA_SCOPES entry stands for. */
export const scopesOfExtra = (e: (typeof EXTRA_SCOPES)[number]) => [e.scope, ...(e.also ?? [])]

/** Which EXTRA_SCOPES a granted scope covers, all of each (a host may write a grant back in its own normal form, so the audience is compared). */
export const grantedExtras = (scope: string) => {
  const held = scope.split(' ')
  return EXTRA_SCOPES.filter((e) => held.some((s) => s === e.scope || (s.startsWith('rpc:*?') && extraScope(s)?.id === e.id)) && (e.also ?? []).every((x) => held.includes(x)))
}

/**
 * At start: scopes the client metadata lists now that it didn't at the last start get the time they were added (`clientAt`), so the
 * sign-in page waits out hosts' cached copy of the metadata for them too, as for scopes declared while running
 * (2026-12-05: Void's sign-in right after v597 added Colibri's thread scope sat at its host). The first start that
 * records a list stamps nothing. True when something changed.
 */
export function stampClientScopes(o: { client?: string[]; clientAt?: Record<string, string> }, clientScope: string, now = new Date()): boolean {
  const list = [...new Set(clientScope.split(' ').filter(Boolean))].sort()
  const before = o.client
  if (before && before.length === list.length && before.every((x, i) => x === list[i])) return false
  if (before) {
    const at = (o.clientAt ??= {})
    for (const x of list) if (!before.includes(x)) at[x] = now.toISOString()
    // Only what a deploy may still be waiting on.
    for (const x of Object.keys(at)) if (!list.includes(x) || now.getTime() - Date.parse(at[x]) > 24 * 3600_000) delete at[x]
  }
  o.client = list
  return true
}
