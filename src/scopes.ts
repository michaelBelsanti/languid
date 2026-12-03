// OAuth scopes beyond what every sign-in asks for (oauth.ts): Bluesky access for an agent on its owner's account.
// No imports: methods.ts reads these as it loads.

/**
 * Calls to Bluesky's AppView as the account (ai.languid.xrpc.call proxies them through its PDS): any method, that one
 * audience. Hosts check an `rpc:` permission for every proxied call; `rpc:*?aud=*` is refused, so the AppView is named.
 * Sign-ins before 2026-12-03 lack it, and their agents' Bluesky calls fail with ScopeMissingError until the owner signs in again.
 */
export const BSKY_APPVIEW_SCOPE = 'rpc:*?aud=did:web:api.bsky.app%23bsky_appview'

/** Calls to Bluesky chat (chat.bsky.*) as the account: asked for only when an agent asks and its owner allows (EXTRA_SCOPES). */
export const BSKY_CHAT_SCOPE = 'rpc:*?aud=did:web:api.bsky.chat%23bsky_chat'

/**
 * Access an agent on its owner's account may ask for (ai.languid.auth.requestScopes), and Settings offers to grant with a
 * sign-in. Each is declared in the client metadata: a host turns away a whole sign-in asking for one it doesn't declare,
 * so agents pick from this list and never name a scope of their own.
 */
export const EXTRA_SCOPES: readonly { id: string; scope: string; what: string; aud: string }[] = [
  { id: 'bluesky', scope: BSKY_APPVIEW_SCOPE, what: 'Bluesky', aud: 'did:web:api.bsky.app#bsky_appview' },
  { id: 'bluesky-chat', scope: BSKY_CHAT_SCOPE, what: 'Bluesky chat', aud: 'did:web:api.bsky.chat#bsky_chat' },
]

/**
 * The EXTRA_SCOPES entry a name stands for: its id ("bluesky-chat"), its scope, or any `rpc:` scope for the same service, as
 * a ScopeMissingError names it ("rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app#bsky_appview"). Undefined otherwise.
 */
export function extraScope(name: string): (typeof EXTRA_SCOPES)[number] | undefined {
  const raw = name.trim()
  const byId = EXTRA_SCOPES.find((e) => e.id === raw || e.scope === raw)
  if (byId) return byId
  if (!raw.startsWith('rpc:') && !raw.startsWith('rpc?')) return undefined
  const q = raw.indexOf('?')
  // A ScopeMissingError writes the audience's # as is; a scope string encodes it as %23.
  const aud = q < 0 ? null : new URLSearchParams(raw.slice(q + 1).replace(/#/g, '%23')).get('aud')
  return aud ? EXTRA_SCOPES.find((e) => e.aud === aud) : undefined
}

/** Which EXTRA_SCOPES a granted scope covers (a host may write a grant back in its own normal form, so the audience is compared). */
export const grantedExtras = (scope: string) => EXTRA_SCOPES.filter((e) => scope.split(' ').some((s) => s === e.scope || (s.startsWith('rpc:*?') && extraScope(s)?.id === e.id)))
