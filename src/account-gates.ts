// What an agent may do on the account it operates, by NSID (phase 2 of agents as account operators; Cameron, 2026-12-07):
// read, write and delete each Always, Ask or Never, at any level of the NSID tree. A key is an exact NSID
// (app.bsky.feed.post) or a prefix ending in * (app.bsky.*, app.bsky.graph.list*). For each action the most specific
// key that sets it wins: an exact NSID, then the longest prefix; anything unset is inherited from the level above.
//
// Under the owner's settings sit the defaults: read Always, write and delete Ask; Languid's own collections Always for
// all three. Bluesky (app.bsky.*, chat.bsky.*) is read only until the owner confirms the automation label: writes
// and deletes there are Never, whatever else is set, until `blueskyLabeled`. A floor nothing lifts keeps the
// collections the service itself keeps in the repo (the agent link, lexicon schemas, ...) out of reach.

import { FORMERLY_PUBLIC, PUBLIC_COLLECTIONS } from './records.ts'

export type GateAction = 'read' | 'write' | 'delete'
export type Gate = 'always' | 'ask' | 'never'
export const GATE_ACTIONS: readonly GateAction[] = ['read', 'write', 'delete']
export const GATES: readonly Gate[] = ['always', 'ask', 'never']

export type GateRules = Record<string, Partial<Record<GateAction, Gate>>>

/** The owner's settings, kept in the agent's config record (AgentConfig.accountGates). */
export interface AccountGates {
  rules?: GateRules
  /** The owner confirmed the Bluesky automation label: Bluesky writes and deletes follow the rules like any app. */
  blueskyLabeled?: boolean
}

/** Bluesky's namespaces: read only until the automation label. */
export const BLUESKY_NAMESPACES = ['app.bsky', 'chat.bsky'] as const
export const isBluesky = (nsidOrPattern: string) => BLUESKY_NAMESPACES.some((ns) => nsidOrPattern === ns || nsidOrPattern.startsWith(`${ns}.`) || nsidOrPattern === `${ns}*`)

export const DEFAULT_GATES: GateRules = {
  '*': { read: 'always', write: 'ask', delete: 'ask' },
  'ai.languid.*': { read: 'always', write: 'always', delete: 'always' },
}

/** Collections an agent never writes or deletes through its account tools: the service's own, and the repo's lexicon schemas. */
export function floorRefuses(nsid: string): boolean {
  const lower = nsid.toLowerCase()
  return lower.startsWith('com.atproto.') || [...PUBLIC_COLLECTIONS, ...FORMERLY_PUBLIC].includes(nsid)
}

/** A gate key: an NSID, or a prefix of one ending in *, or * alone. */
const PATTERN_RE = /^(?:\*|[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+)*(?:\.?\*)?)$/
export const isGatePattern = (s: unknown): s is string => typeof s === 'string' && s.length <= 320 && PATTERN_RE.test(s)
export const isGate = (s: unknown): s is Gate => s === 'always' || s === 'ask' || s === 'never'
export const isGateAction = (s: unknown): s is GateAction => s === 'read' || s === 'write' || s === 'delete'

/** How specific a key is for `nsid`: -1 when it doesn't match; an exact NSID beats every prefix, a longer prefix a shorter one. */
export function specificity(pattern: string, nsid: string): number {
  if (pattern === nsid) return Number.MAX_SAFE_INTEGER
  if (!pattern.endsWith('*')) return -1
  const prefix = pattern.slice(0, -1)
  return nsid.startsWith(prefix) ? prefix.length : -1
}

/** Where a gate came from: the key that set it, and whether the owner set it (else a default). */
export interface Resolved {
  gate: Gate
  /** The key that decided it; `floor` and `bluesky` for the two rules nothing lifts. */
  from: string
  owner: boolean
}

/** The defaults and the owner's rules, the owner's winning key by key and action by action. */
function merged(g: AccountGates | undefined): { rules: GateRules; owner: GateRules } {
  const owner = clean(g?.rules)
  const rules: GateRules = {}
  for (const [k, v] of Object.entries(DEFAULT_GATES)) rules[k] = { ...v }
  for (const [k, v] of Object.entries(owner)) rules[k] = { ...rules[k], ...v }
  return { rules, owner }
}

/** The gate for one action on one collection, and where it came from. */
export function resolveGate(g: AccountGates | undefined, nsid: string, action: GateAction): Resolved {
  if (action !== 'read' && floorRefuses(nsid)) return { gate: 'never', from: 'floor', owner: false }
  if (action !== 'read' && isBluesky(nsid) && !g?.blueskyLabeled) return { gate: 'never', from: 'bluesky', owner: false }
  const { rules, owner } = merged(g)
  let best: { key: string; score: number } | undefined
  for (const [key, set] of Object.entries(rules)) {
    if (!set[action]) continue
    const score = specificity(key, nsid)
    if (score >= 0 && (!best || score > best.score)) best = { key, score }
  }
  if (!best) return { gate: action === 'read' ? 'always' : 'ask', from: '*', owner: false }
  return { gate: rules[best.key][action]!, from: best.key, owner: owner[best.key]?.[action] !== undefined }
}

/**
 * The gate a key would show on the Apps tab: what it resolves to for the collections under it. For a prefix key that's
 * the rule decided at that key or above (a collection under it can still set its own); `owner` when that key sets it.
 */
export function gateAt(g: AccountGates | undefined, key: string, action: GateAction): Resolved {
  // A prefix key stands for the collections under it: resolve a name only it and broader keys can match.
  const probe = key.endsWith('*') ? `${key.slice(0, -1)}\u0000` : key
  const r = resolveGate(g, probe, action)
  if (r.from === 'floor' || r.from === 'bluesky') return r
  return { ...r, owner: clean(g?.rules)[key]?.[action] !== undefined }
}

/** Owner rules with anything malformed left out. */
export function clean(rules: unknown): GateRules {
  const out: GateRules = {}
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return out
  for (const [k, v] of Object.entries(rules as Record<string, unknown>).slice(0, 500)) {
    if (!isGatePattern(k) || !v || typeof v !== 'object') continue
    const set: Partial<Record<GateAction, Gate>> = {}
    for (const a of GATE_ACTIONS) {
      const x = (v as Record<string, unknown>)[a]
      if (isGate(x)) set[a] = x
    }
    if (Object.keys(set).length) out[k] = set
  }
  return out
}

/**
 * The owner's settings with one gate set (`gate`) or cleared so it inherits again (undefined). Bluesky writes and
 * deletes can't be set while it is read only: that goes through the label's confirmation (needsBlueskyLabel).
 */
export function setGate(g: AccountGates | undefined, key: string, action: GateAction, gate: Gate | undefined): AccountGates {
  if (!isGatePattern(key)) throw new Error(`${key} is not an NSID or a prefix ending in *`)
  const rules = clean(g?.rules)
  const set = { ...rules[key] }
  if (gate) set[action] = gate
  else delete set[action]
  if (Object.keys(set).length) rules[key] = set
  else delete rules[key]
  return { ...g, rules }
}

/** Whether setting `gate` on a Bluesky key needs the owner to confirm the automation label first. */
export const needsBlueskyLabel = (g: AccountGates | undefined, key: string, action: GateAction, gate: Gate | undefined) =>
  action !== 'read' && isBluesky(key) && !g?.blueskyLabeled && gate !== undefined && gate !== 'never'

/** The next value a gate cell cycles to: Always, Ask, Never, then back to inheriting (where the key has something to inherit from). */
export function nextGate(current: Gate | undefined, canInherit: boolean): Gate | undefined {
  if (current === undefined) return 'always'
  if (current === 'always') return 'ask'
  if (current === 'ask') return 'never'
  return canInherit ? undefined : 'always'
}

/** The bot self-label added to a Bluesky profile record, keeping its other fields and labels. */
export function withBotLabel(profile: Record<string, unknown> | undefined): Record<string, unknown> {
  const p = { ...(profile ?? {}) }
  const labels = p.labels && typeof p.labels === 'object' ? (p.labels as { values?: unknown }) : undefined
  const values = Array.isArray(labels?.values) ? (labels.values as { val?: unknown }[]).filter((v) => v && typeof v === 'object') : []
  if (!values.some((v) => v.val === 'bot')) values.push({ val: 'bot' })
  return { ...p, $type: 'app.bsky.actor.profile', labels: { $type: 'com.atproto.label.defs#selfLabels', values } }
}
