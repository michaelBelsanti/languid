// What an agent can do, in words: the rows of Settings → Permissions (Cameron, 2026-12-03: "rethink the entire
// permissions system"; proposal "One list, one card"). Each row is Always, Ask or Never, and stands for policy rules the
// engine already decides by (policy.ts); this file only names them and reads and writes them as one choice.

import { WRITE_METHOD, XRPC_CALL_METHOD, type Effect, type PolicyRule } from './policy.ts'

export type Choice = 'always' | 'ask' | 'never'

export const CHOICE_EFFECT: Record<Choice, Effect> = { always: 'allow', ask: 'approve', never: 'deny' }
const EFFECT_CHOICE: Record<Effect, Choice> = { allow: 'always', approve: 'ask', deny: 'never' }

export interface Ability {
  id: string
  group: string
  label: string
  /** The rules the row stands for, without their effect. */
  rules: Omit<PolicyRule, 'effect'>[]
  /** What the row is when no rule of its own says: the default policy's answer. */
  fallback: Choice
}

/** Bluesky's AppView and chat service, as policy requests name them (service-proxy.ts canonical: the DID alone). */
const APPVIEW = 'did:web:api.bsky.app'
const CHAT = 'did:web:api.bsky.chat'

/** A write of one kind of Bluesky record to the account's own repo. */
const bskyWrite = (collection: string) => [{ method: WRITE_METHOD, collection, repo: 'network' as const }]

export const ABILITIES: readonly Ability[] = [
  { id: 'bluesky-read', group: 'Bluesky', label: 'Read Bluesky', rules: [{ method: XRPC_CALL_METHOD, xrpc: 'app.bsky.*', service: APPVIEW, write: false }], fallback: 'always' },
  // One row per kind of record (Cameron, 2026-12-08: "They're all collapsed into one"). A post and a reply are the same
  // record (app.bsky.feed.post), so they share a row. Older policies wrote the same four rules, so they read the same.
  { id: 'bluesky-post', group: 'Bluesky', label: 'Post and reply', rules: bskyWrite('app.bsky.feed.post'), fallback: 'ask' },
  { id: 'bluesky-like', group: 'Bluesky', label: 'Like', rules: bskyWrite('app.bsky.feed.like'), fallback: 'ask' },
  { id: 'bluesky-repost', group: 'Bluesky', label: 'Repost', rules: bskyWrite('app.bsky.feed.repost'), fallback: 'ask' },
  { id: 'bluesky-follow', group: 'Bluesky', label: 'Follow', rules: bskyWrite('app.bsky.graph.follow'), fallback: 'ask' },
  { id: 'bluesky-chat', group: 'Bluesky', label: 'Bluesky messages', rules: [{ method: XRPC_CALL_METHOD, xrpc: 'chat.bsky.*', service: CHAT }], fallback: 'ask' },
  // The web tools (src/web-search.ts), one row each (Andy's self-host trial, 2026-12-03: no switch to keep an agent off the
  // web). Never takes the tool away. Always still asks before a page that no search, listed site or owner gave it.
  { id: 'web-search', group: 'Web', label: 'Search the web', rules: [{ method: 'ai.languid.web.search' }], fallback: 'always' },
  { id: 'web-fetch', group: 'Web', label: 'Read web pages', rules: [{ method: 'ai.languid.web.fetch' }], fallback: 'always' },
  // Issues, pull requests and comments are records in the repository's own account, written through its knot
  // (src/foreign-write.ts; 2026-12-16, Schromp). The row is every org.tangled.* record in another account's repo.
  { id: 'tangled-write', group: 'Tangled', label: 'Open issues, pull requests and comments', rules: [{ method: WRITE_METHOD, collection: 'org.tangled.*', repo: 'network', foreign: true }], fallback: 'ask' },
]

/**
 * Delvetown's rows (the agent’s Apps → Delvetown, src/bluesky-page.ts): the same records as Bluesky's under town.delve.*.
 * Reading needs no row: connecting Delve allows its reads (src/connections.ts). Not on the agent's Permissions tab.
 */
export const DELVE_ABILITIES: readonly Ability[] = [
  { id: 'delve-post', group: 'Delvetown', label: 'Post and reply', rules: bskyWrite('town.delve.feed.post'), fallback: 'ask' },
  { id: 'delve-like', group: 'Delvetown', label: 'Like', rules: bskyWrite('town.delve.feed.like'), fallback: 'ask' },
  { id: 'delve-repost', group: 'Delvetown', label: 'Repost', rules: bskyWrite('town.delve.feed.repost'), fallback: 'ask' },
  { id: 'delve-follow', group: 'Delvetown', label: 'Follow', rules: bskyWrite('town.delve.graph.follow'), fallback: 'ask' },
]

const KEYS = ['method', 'collection', 'rkey', 'repo', 'service', 'xrpc', 'public', 'foreign'] as const
/** Whether a rule is one of a row's, whatever its effect. A rule saved before rules had `write` (undefined) still counts. */
const sameShape = (r: PolicyRule, t: Omit<PolicyRule, 'effect'>) => KEYS.every((k) => r[k] === t[k]) && (r.write === undefined || r.write === t.write)
/** Whether a rule belongs to the row. */
export const ruleOf = (a: Ability, r: PolicyRule) => a.rules.some((t) => sameShape(r, t))

/** The row's choice: what its own rules say when they agree, else its fallback. */
export function abilityChoice(rules: readonly PolicyRule[], a: Ability): Choice {
  const effects = a.rules.map((t) => rules.find((r) => sameShape(r, t))?.effect)
  if (effects.every((e) => e === undefined)) return a.fallback
  const first = effects[0]
  return first && effects.every((e) => e === first) ? EFFECT_CHOICE[first] : 'ask'
}

/** The rules with the row set to `c`: its own rules first, so they decide before any broader rule further down. */
export function setAbility(rules: readonly PolicyRule[], a: Ability, c: Choice): PolicyRule[] {
  const rest = rules.filter((r) => !ruleOf(a, r))
  return [...a.rules.map((t) => ({ ...t, effect: CHOICE_EFFECT[c] }) as PolicyRule), ...rest]
}

/** A row in the list for one computer's tool: bash is Run commands, edit and write are Change files together. */
export const COMPUTER_ROWS = [
  { id: 'bash', label: 'Run commands', tools: ['bash'] },
  { id: 'files', label: 'Change files', tools: ['edit', 'write'] },
] as const
