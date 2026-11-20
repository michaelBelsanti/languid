// Which XRPC methods an agent may call from its scripts, and on which collections.
//
// A request is a method NSID plus what it touches: the agent's own space ("self") or another repo
// on the network, the collection, and whether it writes. The hard floor comes first and no policy
// can lift it; then the agent's rules apply in order, the first match deciding. Nothing matched
// means denied.

export type Effect = 'allow' | 'approve' | 'deny'

export interface PolicyRule {
  /** Method NSID; `*` matches any run of characters (`com.atproto.repo.*`). */
  method: string
  /** Collection NSID glob. A rule with one never matches a request that touches no collection. */
  collection?: string
  /** Record key glob. A rule with one never matches a request that names no record key. */
  rkey?: string
  /** Omit to match both. */
  repo?: 'self' | 'network'
  effect: Effect
}

export interface Policy {
  rules: PolicyRule[]
  /**
   * A policy these rules only narrow (a Machine's permissions within the agent's policy): a request
   * is allowed only if both allow it, asks if either asks, and is denied if either denies.
   */
  within?: Policy
}

/** `rules` as a narrowing of `outer`: they can take away what `outer` allows, never add to it. */
export const narrow = (outer: Policy, rules: PolicyRule[]): Policy => ({ rules, within: outer })

const SEVERITY: Record<Effect, number> = { allow: 0, approve: 1, deny: 2 }

export interface PolicyRequest {
  method: string
  repo: 'self' | 'network'
  collection?: string
  /** The record key, when the request names one. */
  rkey?: string
  write: boolean
  /** A write aimed at a repo that isn't the agent's own (its space or its public repo). */
  foreign?: boolean
}

export interface Decision {
  effect: Effect
  reason: string
}

/** The method glob of a record-write rule: createRecord, putRecord and deleteRecord (and getRecord). */
export const WRITE_METHOD = 'com.atproto.repo.*Record'

/**
 * Rules every policy gets at its end, unless one of its own rules already covers the method: an
 * agent whose owner edited its policy before these methods existed still searches and notifies.
 */
export const BUILTIN_RULES: PolicyRule[] = [
  { method: 'ai.languid.web.*', effect: 'allow' },
  { method: 'ai.languid.notify.send', effect: 'allow' },
]

/**
 * Default policy: read repos, edit own blocks, rename own conversation threads, run evals on itself,
 * write records for other atproto apps (actor.rpg, app.bsky.*, ...) to its own space or public
 * repo, asking the owner before each write, upload the blobs those records reference, publish
 * static sites, asking once per publish, and set up its own Machines, asking once per change. The
 * floor still refuses generic writes to ai.languid.* and foreign repos.
 */
export const DEFAULT_POLICY: Policy = {
  rules: [
    { method: 'com.atproto.repo.describeRepo', effect: 'allow' },
    { method: 'com.atproto.repo.getRecord', effect: 'allow' },
    { method: 'com.atproto.repo.listRecords', effect: 'allow' },
    { method: 'ai.languid.memory.*', effect: 'allow' },
    { method: 'ai.languid.thread.rename', repo: 'self', collection: 'ai.languid.conversation.thread', effect: 'allow' },
    { method: 'ai.languid.eval.*', repo: 'self', effect: 'allow' },
    { method: WRITE_METHOD, collection: '*', effect: 'approve' },
    // The record that references a blob asks first; a blob nothing references is discarded by the PDS.
    { method: 'com.atproto.repo.uploadBlob', effect: 'allow' },
    // Static sites (src/sites.ts): listing is a read; publishing or taking one down asks, once per call.
    { method: 'ai.languid.site.list', effect: 'allow' },
    { method: 'ai.languid.site.*', collection: 'place.wisp.fs', effect: 'approve' },
    // Machines (src/machines.ts): listing is a read; setting one up, changing or deleting it asks.
    { method: 'ai.languid.machine.listMachines', effect: 'allow' },
    { method: 'ai.languid.machine.*', repo: 'self', collection: 'ai.languid.machine', effect: 'approve' },
    // The web (src/web-search.ts): searching is allowed; web.fetch asks first for URLs that didn't come
    // from a search or the owner. Notifying the owner on their own channels is allowed (rate limited).
    ...BUILTIN_RULES,
  ],
}

export function withBuiltins(policy: Policy): Policy {
  const missing = BUILTIN_RULES.filter((b) => !policy.rules.some((r) => glob(r.method, b.method.replace('*', 'search')) || glob(b.method, r.method)))
  return missing.length ? { ...policy, rules: [...policy.rules, ...missing] } : policy
}

/**
 * Never callable, whatever the policy says: account, credential and moderation methods (some of
 * them are GETs that mint tokens, such as getServiceAuth), and raw space access, which goes through
 * the service so it stays the single writer.
 */
const FLOOR_METHODS = [
  'com.atproto.server.*',
  'com.atproto.admin.*',
  'com.atproto.identity.*',
  'com.atproto.space.*',
  'com.atproto.temp.*',
  'tools.ozone.*',
]
/** Collections only the service writes; generic record writes to them are refused (case-insensitively). */
const isServiceCollection = (collection: string) => collection.toLowerCase().startsWith('ai.languid.')

export function glob(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  return re.test(value)
}

function floorMethod(method: string) {
  const lower = method.toLowerCase()
  return FLOOR_METHODS.find((p) => glob(p, lower))
}

/** Why the floor refuses a request, if it does. */
export function floor(req: PolicyRequest): string | undefined {
  const m = floorMethod(req.method)
  if (m) return `${req.method} is never allowed (${m})`
  if (req.write && req.foreign) return `${req.method}: an agent writes only to its own space and its own public repo`
  // uploadBlob names no collection: its bytes only last if a record (checked here) references them.
  const unnamedOk = req.method === 'com.atproto.repo.uploadBlob' && req.collection === undefined
  if (req.write && req.method.toLowerCase().startsWith('com.atproto.repo.') && !unnamedOk && (req.collection === undefined || isServiceCollection(req.collection))) {
    return `generic record writes to ${req.collection ?? 'unnamed collections'} are never allowed; use the ai.languid.* methods`
  }
  return undefined
}

function matches(rule: PolicyRule, req: PolicyRequest): boolean {
  if (!glob(rule.method, req.method)) return false
  if (rule.repo && rule.repo !== req.repo) return false
  if (rule.collection !== undefined && (req.collection === undefined || !glob(rule.collection, req.collection))) return false
  if (rule.rkey !== undefined && (req.rkey === undefined || !glob(rule.rkey, req.rkey))) return false
  return true
}

export function decide(policy: Policy, req: PolicyRequest): Decision {
  const own = decideRules(policy, req)
  if (!policy.within) return own
  const outer = decide(policy.within, req)
  return SEVERITY[outer.effect] > SEVERITY[own.effect] ? outer : own
}

function decideRules(policy: Policy, req: PolicyRequest): Decision {
  const refused = floor(req)
  if (refused) return { effect: 'deny', reason: refused }
  const where = `${req.repo === 'self' ? 'your space' : 'the network'}${req.collection ? `, ${req.collection}` : ''}${req.rkey ? `/${req.rkey}` : ''}`
  for (const rule of policy.rules) {
    if (!matches(rule, req)) continue
    return { effect: rule.effect, reason: `${req.method} on ${where}: ${rule.effect} (rule ${JSON.stringify(rule)})` }
  }
  return { effect: 'deny', reason: `${req.method} on ${where}: no policy rule allows it` }
}

/** What a method's requests can carry: whether they name a collection, and which repos they reach. */
export interface MethodShape {
  collection: boolean
  /** A generic record write, which the floor refuses on languid's own collections. */
  write?: boolean
  repos: ('self' | 'network')[]
}

const ANY_SHAPE: MethodShape = { collection: true, repos: ['self', 'network'] }

/**
 * Whether some request to `method` could be allowed: such methods are shown to the agent, the rest
 * are hidden. Rules that can't match the method's requests (a collection rule for a method without
 * collections, a repo the method never reaches) are skipped; a rule that matches all of them decides
 * outright; a narrower one that allows makes the method visible.
 */
export function visible(policy: Policy, method: string, shape: MethodShape = ANY_SHAPE): boolean {
  if (policy.within && !visible(policy.within, method, shape)) return false
  if (floorMethod(method)) return false
  for (const rule of policy.rules) {
    if (!glob(rule.method, method)) continue
    if ((rule.collection !== undefined || rule.rkey !== undefined) && !shape.collection) continue
    if (rule.repo && !shape.repos.includes(rule.repo)) continue
    // A rule for languid's own collections can't make a generic write possible: the floor refuses those.
    if (shape.write && rule.collection !== undefined && isServiceCollection(rule.collection)) continue
    const all = rule.collection === undefined && rule.rkey === undefined && (rule.repo === undefined || shape.repos.every((r) => r === rule.repo))
    if (all) return rule.effect !== 'deny'
    if (rule.effect !== 'deny') return true
  }
  return false
}

const EFFECTS = new Set<Effect>(['allow', 'approve', 'deny'])

/** A policy from a config record. Throws on anything malformed, so a typo can't widen access. */
export function parsePolicy(value: unknown): Policy {
  const rules = (value as Policy | undefined)?.rules
  if (!Array.isArray(rules)) throw new Error('policy.rules must be an array')
  return {
    rules: rules.map((r, i) => {
      const at = `policy.rules[${i}]`
      if (!r || typeof r !== 'object') throw new Error(`${at} must be an object`)
      if (typeof r.method !== 'string' || !r.method) throw new Error(`${at}.method must be a non-empty string`)
      if (r.collection !== undefined && (typeof r.collection !== 'string' || !r.collection)) throw new Error(`${at}.collection must be a non-empty string`)
      if (r.rkey !== undefined && (typeof r.rkey !== 'string' || !r.rkey)) throw new Error(`${at}.rkey must be a non-empty string`)
      if (r.repo !== undefined && r.repo !== 'self' && r.repo !== 'network') throw new Error(`${at}.repo must be "self" or "network"`)
      if (!EFFECTS.has(r.effect)) throw new Error(`${at}.effect must be allow, approve or deny`)
      const rule: PolicyRule = { method: r.method, effect: r.effect }
      if (r.collection !== undefined) rule.collection = r.collection
      if (r.rkey !== undefined) rule.rkey = r.rkey
      if (r.repo !== undefined) rule.repo = r.repo
      return rule
    }),
  }
}

// ---- record writes, as the settings page manages them

/** A rule the settings page's "Record writes" card made and lists: a collection, maybe a key and a repo. */
export function isWriteRule(r: PolicyRule): boolean {
  return r.method === WRITE_METHOD && r.collection !== undefined && r.effect !== 'deny'
}

const COLLECTION_GLOB = /^[a-zA-Z*][a-zA-Z0-9*-]*(\.[a-zA-Z0-9*][a-zA-Z0-9*-]*)*$/
const RKEY_GLOB = /^[A-Za-z0-9._:~*-]{1,512}$/

/** A record-write rule from the card's fields. Throws, with a sentence for the owner, on anything off. */
export function writeRule(collection: string, rkey: string, where: string, effect: string): PolicyRule {
  collection = collection.trim()
  rkey = rkey.trim()
  if (!collection) throw new Error('Name a collection, like app.bsky.feed.post')
  if (!COLLECTION_GLOB.test(collection) || !collection.includes('.') && collection !== '*') throw new Error(`${collection} isn't a collection NSID (app.bsky.feed.post, or app.bsky.feed.* for several)`)
  if (collection.toLowerCase().startsWith('ai.languid')) throw new Error("languid's own ai.languid.* records can't be written by scripts")
  if (rkey && !RKEY_GLOB.test(rkey)) throw new Error(`${rkey} isn't a record key`)
  if (where !== 'self' && where !== 'network' && where !== 'both') throw new Error('Pick where it may write')
  if (effect !== 'allow' && effect !== 'approve') throw new Error('Pick whether it asks first')
  return { method: WRITE_METHOD, collection, ...(rkey ? { rkey } : {}), ...(where === 'both' ? {} : { repo: where }), effect }
}