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

/** Kinds of Bluesky data a post, reply, like, repost or follow writes on the account. */
const BSKY_WRITES = ['app.bsky.feed.post', 'app.bsky.feed.like', 'app.bsky.feed.repost', 'app.bsky.graph.follow']

export const ABILITIES: readonly Ability[] = [
  { id: 'bluesky-read', group: 'Bluesky', label: 'Read Bluesky', rules: [{ method: XRPC_CALL_METHOD, xrpc: 'app.bsky.*', service: APPVIEW }], fallback: 'always' },
  { id: 'bluesky-post', group: 'Bluesky', label: 'Post, reply, like and follow', rules: BSKY_WRITES.map((collection) => ({ method: WRITE_METHOD, collection, repo: 'network' as const })), fallback: 'ask' },
  { id: 'bluesky-chat', group: 'Bluesky', label: 'Bluesky messages', rules: [{ method: XRPC_CALL_METHOD, xrpc: 'chat.bsky.*', service: CHAT }], fallback: 'ask' },
]

const KEYS = ['method', 'collection', 'rkey', 'repo', 'service', 'xrpc', 'public'] as const
/** Whether a rule is one of a row's, whatever its effect. */
const sameShape = (r: PolicyRule, t: Omit<PolicyRule, 'effect'>) => KEYS.every((k) => r[k] === t[k])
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
