// Which XRPC methods an agent may call from its scripts, and on which collections.
//
// A request is a method NSID plus what it touches: the agent's own space ("self") or another repo
// on the network, the collection, and whether it writes. The hard floor comes first and no policy
// can lift it; then the agent's rules apply in order, the first match deciding. Nothing matched
// means denied.

import { parseServiceTarget } from './atproto/service-proxy.ts'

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
  /** Target ATProto service DID glob (or "pds"), for ai.languid.xrpc.call. */
  service?: string
  /** Inner XRPC method NSID glob, for ai.languid.xrpc.call. */
  xrpc?: string
  /** true: matches only unauthenticated GET queries (ai.languid.xrpc.call with auth "none"). */
  public?: boolean
  /** true: matches only writes (POST procedures, record writes); false: only reads. Omit to match both. */
  write?: boolean
  /**
   * true: matches only record writes into a repo that isn't the agent's own (a Tangled repository's account, written
   * through its knot). An allow rule without it never matches those writes; an ask or deny rule does.
   */
  foreign?: boolean
  effect: Effect
}

export interface Policy {
  rules: PolicyRule[]
  /**
   * A policy these rules only narrow (a Machine's permissions within the agent's policy): a request
   * is allowed only if both allow it, asks if either asks, and is denied if either denies.
   */
  within?: Policy
  /**
   * A visitor's thread (src/messaging.ts): only reads of public data and web searches run unasked. Anything else the rules
   * allow asks the owner, so someone who isn't the owner can't make the agent change, send or read private things.
   */
  visitor?: boolean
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
  /** Target ATProto service DID (or "pds"), for ai.languid.xrpc.call. */
  service?: string
  /** Inner XRPC method NSID, for ai.languid.xrpc.call. */
  xrpc?: string
  write: boolean
  /** A write aimed at a repo that isn't the agent's own (its space or its public repo). */
  foreign?: boolean
  /** The repo a foreign write names, as the agent named it: for the approval card. */
  target?: string
  /** An unauthenticated GET query (ai.languid.xrpc.call with auth "none"): no identity sent, nothing written. */
  public?: boolean
}

export interface Decision {
  effect: Effect
  reason: string
}

/** The method glob of a record-write rule: createRecord, putRecord and deleteRecord (and getRecord). */
export const WRITE_METHOD = 'com.atproto.repo.*Record'

/** Authenticated external (and PDS-native) XRPC calls as the agent's own account. */
export const XRPC_CALL_METHOD = 'ai.languid.xrpc.call'

/**
 * Rules every policy gets at its end, unless one of its own rules already covers the method: an
 * agent whose owner edited its policy before these methods existed still searches, notifies, and
 * can ask to call authenticated ATProto services.
 */
export const BUILTIN_RULES: PolicyRule[] = [
  { method: 'ai.languid.web.*', effect: 'allow' },
  { method: 'ai.languid.notify.send', effect: 'allow' },
  // Reading a blob by CID (methods.ts getBlob): its own (chat images, its records' blobs) or anyone's public one. A read, like getRecord.
  { method: 'com.atproto.sync.getBlob', effect: 'allow' },
  { method: XRPC_CALL_METHOD, effect: 'approve' },
  // The account's own Bluesky notifications (methods.ts notificationsMethod): reading them, and marking them read.
  { method: 'ai.languid.bsky.notifications', effect: 'allow' },
  // More access on the owner's account (methods.ts requestScopes): the owner says yes, then signs in again.
  { method: 'ai.languid.auth.requestScopes', effect: 'approve' },
  // A Colibri room setting (methods.ts requestColibriSetting): always the owner's yes, whatever rule allows it (its `ask`).
  { method: 'ai.languid.colibri.requestSetting', effect: 'approve' },
  // The agent's own account, app by app (methods.ts ACCOUNT_METHODS): reads never ask (2026-12-09); writes and undo go
  // through the account's own gates (src/account-gates.ts), which ask or refuse there.
  { method: 'ai.languid.account.*', effect: 'allow' },
]

/**
 * Public reads every agent makes without asking: unauthenticated GET queries (auth "none") to
 * Bluesky's public AppView. No identity goes with them and nothing is written; the agent's owner
 * asked for this (blip, 2026-11-26). A rule of the owner's naming the service decides instead.
 */
/**
 * Reading Bluesky as the account never asks (Cameron, 2026-12-03, permissions proposal: "Reading never asks"): its
 * AppView only, so a call can't carry what the agent read to another host. abilities.ts's Read Bluesky row; an owner's
 * own rule of the same shape (Ask, Never) decides instead.
 */
export const READ_BLUESKY_RULE: PolicyRule = { method: XRPC_CALL_METHOD, xrpc: 'app.bsky.*', service: 'did:web:api.bsky.app', write: false, effect: 'allow' }

const BLUESKY_APPVIEW = READ_BLUESKY_RULE.service!
/** Whether two NSID globs can match a method in common (one covers a sample of the other). */
const overlaps = (a: string, b: string) => glob(a, b.replace(/\*/g, 'x')) || glob(b, a.replace(/\*/g, 'x'))
/** The read rule as policies saved before it had `write: false` hold it (DEFAULT_POLICY, abilities.ts Read Bluesky set to Always). */
const legacyRead = (r: PolicyRule) => r.method === XRPC_CALL_METHOD && r.xrpc === READ_BLUESKY_RULE.xrpc && r.service === BLUESKY_APPVIEW && r.write === undefined && !r.public && r.effect === 'allow'
/**
 * Whether an owner's rule decides reading Bluesky itself, so the built-in read rule must not go before it: an ask or
 * deny naming the AppView or an app.bsky.* method, any deny that covers xrpc.call, or the read rule itself. The generic
 * "ask about every service" rule doesn't, and an allow can't be undercut by the read rule going first.
 */
const decidesBlueskyRead = (r: PolicyRule) =>
  !r.public &&
  r.write !== true &&
  glob(r.method, XRPC_CALL_METHOD) &&
  (r.service === undefined || glob(r.service, BLUESKY_APPVIEW)) &&
  (r.xrpc === undefined || overlaps(r.xrpc, READ_BLUESKY_RULE.xrpc!)) &&
  (r.effect === 'deny' || ((r.service !== undefined || r.xrpc !== undefined) && (r.effect === 'approve' || (r.xrpc === READ_BLUESKY_RULE.xrpc && r.service === BLUESKY_APPVIEW))))

export const PUBLIC_READ_RULES: PolicyRule[] = ['did:web:public.api.bsky.app', 'did:web:api.bsky.app'].map((service) => ({ method: XRPC_CALL_METHOD, service, public: true, effect: 'allow' }))

/**
 * Default policy: read repos, edit own blocks, rename own conversation threads, run evals on itself,
 * write records for other atproto apps (actor.rpg, app.bsky.*, ...) to its own space or public
 * repo, asking the owner before each write, upload the blobs those records reference, publish
 * static sites, asking once per publish, and set up its own routines, asking once per change. The
 * same ask covers records in other accounts' repos (Tangled, src/foreign-write.ts); the floor refuses ai.languid.* writes.
 */
export const DEFAULT_POLICY: Policy = {
  rules: [
    { method: 'com.atproto.repo.describeRepo', effect: 'allow' },
    { method: 'com.atproto.repo.getRecord', effect: 'allow' },
    { method: 'com.atproto.repo.listRecords', effect: 'allow' },
    { method: 'ai.languid.memory.*', effect: 'allow' },
    { method: 'ai.languid.file.*', repo: 'self', effect: 'allow' },
    { method: 'ai.languid.thread.rename', repo: 'self', collection: 'ai.languid.conversation.thread', effect: 'allow' },
    { method: 'ai.languid.eval.proposeChange', repo: 'self', effect: 'approve' },
    // Turning on a grader the agent wrote for itself is the owner's call (src/graders.ts): asked, or approved by Auto when they asked.
    { method: 'ai.languid.eval.enableGrader', repo: 'self', effect: 'approve' },
    { method: 'ai.languid.eval.*', repo: 'self', effect: 'allow' },
    { method: WRITE_METHOD, collection: '*', effect: 'approve' },
    // The record that references a blob asks first; a blob nothing references is discarded by the PDS.
    { method: 'com.atproto.repo.uploadBlob', effect: 'allow' },
    // Static sites (src/sites.ts): listing is a read; publishing or taking one down asks, once per call.
    { method: 'ai.languid.site.list', effect: 'allow' },
    { method: 'ai.languid.site.*', collection: 'place.wisp.fs', effect: 'approve' },
    // Routines (src/machines.ts): listing is a read; setting one up, changing or deleting it asks.
    // Each rule also covers the other name (ai.languid.wakeups.*, METHOD_ALIASES).
    { method: 'ai.languid.machine.listMachines', effect: 'allow' },
    { method: 'ai.languid.machine.*', repo: 'self', collection: 'ai.languid.machine', effect: 'approve' },
    // The web (src/web-search.ts): searching is allowed; web.fetch asks first for URLs that didn't come
    // from a search or the owner. Notifying the owner on their own channels is allowed (rate limited).
    // Unauthenticated reads of Bluesky's public AppView, and reading Bluesky as the account on its AppView, go before
    // the rule that asks about every service.
    READ_BLUESKY_RULE,
    ...PUBLIC_READ_RULES,
    ...BUILTIN_RULES,
  ],
}

/**
 * A policy whose allow rules ask instead: what a config record the service didn't write may say,
 * since it can then only ask the owner or take away (store.ts configTrusted). Left as it is when malformed.
 */
export function askInsteadOfAllow<T>(policy: T): T {
  const rules = (policy as { rules?: unknown })?.rules
  if (!Array.isArray(rules)) return policy
  return { ...policy, rules: rules.map((r) => (r && typeof r === 'object' && (r as { effect?: unknown }).effect === 'allow' ? { ...r, effect: 'approve' } : r)) } as T
}

export function withBuiltins(policy: Policy): Policy {
  const missing = BUILTIN_RULES.filter((b) => !policy.rules.some((r) => glob(r.method, b.method.replace('*', 'search')) || glob(b.method, r.method)))
  // A saved read rule from before `write` existed reads only, as it says.
  const upgraded = policy.rules.some(legacyRead) ? policy.rules.map((r) => (legacyRead(r) ? { ...r, write: false } : r)) : policy.rules
  let rules = missing.length ? [...upgraded, ...missing] : upgraded
  // The public reads go before the first rule that would decide any xrpc.call, unless one of the owner's names that service.
  const reads = PUBLIC_READ_RULES.filter((p) => !rules.some((r) => r.service !== undefined && glob(r.method, XRPC_CALL_METHOD) && (r.service === p.service || glob(r.service, p.service!))))
  const at = rules.findIndex((r) => glob(r.method, XRPC_CALL_METHOD) && r.service === undefined && r.xrpc === undefined && !r.public)
  if (reads.length && at >= 0) rules = [...rules.slice(0, at), ...reads, ...rules.slice(at)]
  // Reading Bluesky, unless one of the owner's rules decides it (any effect), or denies xrpc.call broadly: before the
  // first rule that would decide any xrpc.call.
  const own = rules.some(decidesBlueskyRead)
  const first = rules.findIndex((r) => glob(r.method, XRPC_CALL_METHOD) && !r.public)
  if (!own && first >= 0) rules = [...rules.slice(0, first), READ_BLUESKY_RULE, ...rules.slice(first)]
  return rules === policy.rules ? policy : { ...policy, rules }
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
  'com.atproto.memberspace.*',
  'com.atproto.temp.*',
  'tools.ozone.*',
]
/** The record writes that may name another account's repo (src/methods.ts foreignWrite). */
export const FOREIGN_WRITE_METHODS = ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord']

/** Collections only the service writes; generic record writes to them are refused (case-insensitively). */
const isServiceCollection = (collection: string) => collection.toLowerCase().startsWith('ai.languid.')

/**
 * Methods with several names (routines were Machines until 2026-12-01, then Wake-ups until 2026-12-02): a
 * rule naming any one decides them all, so policies written for ai.languid.machine.* or ai.languid.wakeups.*
 * cover ai.languid.routines.* and the other way round.
 */
const ROUTINE_NAMES: string[][] = [
  ['ai.languid.routines.list', 'ai.languid.wakeups.list', 'ai.languid.machine.listMachines'],
  ['ai.languid.routines.create', 'ai.languid.wakeups.create', 'ai.languid.machine.create'],
  ['ai.languid.routines.update', 'ai.languid.wakeups.update', 'ai.languid.machine.update'],
  ['ai.languid.routines.delete', 'ai.languid.wakeups.delete', 'ai.languid.machine.delete'],
]
/** Each name's other names. */
export const METHOD_ALIASES: Record<string, string[]> = Object.fromEntries(ROUTINE_NAMES.flatMap((names) => names.map((n) => [n, names.filter((x) => x !== n)])))
/** Whether a rule's method glob matches `method` or one of its other names. */
const methodMatches = (pattern: string, method: string) => glob(pattern, method) || (Object.hasOwn(METHOD_ALIASES, method) && METHOD_ALIASES[method].some((m) => glob(pattern, m)))

/** Compiled globs: visible() checks every method against every rule, and building each RegExp anew was
 * over a second of the host's CPU a minute under load (stall profiles, 2026-12-09). Cleared when full. */
const globs = new Map<string, RegExp>()
const GLOB_CACHE = 2000

export function glob(pattern: string, value: string): boolean {
  if (!pattern.includes('*')) return pattern === value
  let re = globs.get(pattern)
  if (!re) {
    if (globs.size >= GLOB_CACHE) globs.clear()
    re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
    globs.set(pattern, re)
  }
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
  if (req.method === XRPC_CALL_METHOD) {
    if (!req.xrpc) return `${XRPC_CALL_METHOD}: an XRPC method NSID is required`
    const inner = floorMethod(req.xrpc)
    if (inner) return `${req.xrpc} is never allowed (${inner})`
    if (req.xrpc.toLowerCase().startsWith('com.atproto.repo.')) {
      const into = FOREIGN_WRITE_METHODS.includes(req.xrpc) ? ', with `repo` the DID of the repo to write in (a Tangled repository\'s DID writes through its knot, asking your principal first)' : ''
      return `${req.xrpc} cannot be called through ${XRPC_CALL_METHOD}; call ${req.xrpc} directly${into}`
    }
    if (isServiceCollection(req.xrpc)) {
      return `${req.xrpc} cannot be called through ${XRPC_CALL_METHOD}`
    }
  }
  if (req.write && req.foreign) {
    // Records in another account's repo (a Tangled repository's, through its knot): only the record writes, keyed on
    // their collection, never Bluesky's (2026-12-16, Schromp: agents couldn't open Tangled issues or pull requests).
    if (!FOREIGN_WRITE_METHODS.includes(req.method)) return `${req.method}: an agent writes only to its own space and its own public repo`
    if (req.collection && /^app\.bsky\./i.test(req.collection)) return `${req.collection} records are written only to the agent's own public repo`
  }
  // uploadBlob names no collection: its bytes only last if a record (checked here) references them.
  const unnamedOk = req.method === 'com.atproto.repo.uploadBlob' && req.collection === undefined
  if (req.write && req.method.toLowerCase().startsWith('com.atproto.repo.') && !unnamedOk && (req.collection === undefined || isServiceCollection(req.collection))) {
    return `generic record writes to ${req.collection ?? 'unnamed collections'} are never allowed; use the ai.languid.* methods`
  }
  return undefined
}

function matches(rule: PolicyRule, req: PolicyRequest): boolean {
  if (!methodMatches(rule.method, req.method)) return false
  if (rule.repo && rule.repo !== req.repo) return false
  if (rule.collection !== undefined && (req.collection === undefined || !glob(rule.collection, req.collection))) return false
  if (rule.rkey !== undefined && (req.rkey === undefined || !glob(rule.rkey, req.rkey))) return false
  if (rule.service !== undefined && (req.service === undefined || !glob(rule.service, req.service))) return false
  if (rule.xrpc !== undefined && (req.xrpc === undefined || !glob(rule.xrpc, req.xrpc))) return false
  if (rule.public && !req.public) return false
  if (rule.write !== undefined && rule.write !== req.write) return false
  if (rule.foreign === true && !req.foreign) return false
  // An allow made for the agent's own repos never lets it write into someone else's: that takes a rule saying so.
  if (req.foreign && rule.foreign !== true && rule.effect === 'allow') return false
  return true
}

export function decide(policy: Policy, req: PolicyRequest): Decision {
  const own = decideRules(policy, req)
  const both = policy.within ? (SEVERITY[decide(policy.within, req).effect] > SEVERITY[own.effect] ? decide(policy.within, req) : own) : own
  if (policy.visitor && both.effect === 'allow' && !visitorFree(req)) return { effect: 'approve', reason: `${both.reason}; asked, since a visitor's thread asked for it` }
  return both
}

/** Methods with nothing private to read or change, which run unasked in a visitor's thread: public reads, the web, public records. */
const visitorFree = (req: PolicyRequest) =>
  !req.write && (req.public || req.method.startsWith('ai.languid.web.') || (req.repo === 'network' && !req.foreign && ['com.atproto.repo.getRecord', 'com.atproto.repo.listRecords', 'com.atproto.repo.describeRepo'].includes(req.method)))

function decideRules(policy: Policy, req: PolicyRequest): Decision {
  const refused = floor(req)
  if (refused) return { effect: 'deny', reason: refused }
  const where = req.service
    ? `${req.xrpc ? `${req.xrpc} on ` : ''}${req.service}`
    : `${req.repo === 'self' ? 'your space' : 'the network'}${req.collection ? `, ${req.collection}` : ''}${req.rkey ? `/${req.rkey}` : ''}`
  for (const rule of policy.rules) {
    if (!matches(rule, req) && !blockRuleCovers(rule, req)) continue
    return { effect: rule.effect, reason: `${req.method} on ${where}: ${rule.effect} (rule ${JSON.stringify(rule)})` }
  }
  return { effect: 'deny', reason: `${req.method} on ${where}: no policy rule allows it` }
}

/**
 * A rule for memory blocks (ai.languid.memory.*, written before memory was files, 2026-12-10) decides the same
 * call on memory files: an owner who set memory edits to ask, say, still gets asked.
 */
function blockRuleCovers(rule: PolicyRule, req: PolicyRequest): boolean {
  if (!req.method.startsWith('ai.languid.file.') || !rule.method.startsWith('ai.languid.memory.')) return false
  if (!glob(rule.method, 'ai.languid.memory.editBlock')) return false
  if (rule.collection && rule.collection !== 'ai.languid.memory.block') return false
  if (rule.rkey) return false
  return matches({ ...rule, method: req.method, collection: undefined }, req)
}

/** What a method's requests can carry: whether they name a collection or remote service, and which repos they reach. */
export interface MethodShape {
  collection: boolean
  /** A generic record write, which the floor refuses on languid's own collections. */
  write?: boolean
  /** Targets an ATProto service and inner XRPC method (ai.languid.xrpc.call). */
  service?: boolean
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
    if (!methodMatches(rule.method, method)) continue
    if ((rule.collection !== undefined || rule.rkey !== undefined) && !shape.collection) continue
    if ((rule.service !== undefined || rule.xrpc !== undefined) && !shape.service) continue
    if (rule.repo && !shape.repos.includes(rule.repo)) continue
    // A rule for languid's own collections can't make a generic write possible: the floor refuses those.
    if (shape.write && rule.collection !== undefined && isServiceCollection(rule.collection)) continue
    // A rule naming only floor-refused inner XRPC methods can't make ai.languid.xrpc.call possible.
    if (shape.service && rule.xrpc !== undefined && (floorMethod(rule.xrpc) || rule.xrpc.toLowerCase().startsWith('com.atproto.repo.') || isServiceCollection(rule.xrpc))) continue
    const all =
      rule.collection === undefined &&
      rule.rkey === undefined &&
      rule.service === undefined &&
      rule.xrpc === undefined &&
      (rule.repo === undefined || shape.repos.every((r) => r === rule.repo))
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
      if (r.service !== undefined && (typeof r.service !== 'string' || !r.service)) throw new Error(`${at}.service must be a non-empty string`)
      if (r.xrpc !== undefined && (typeof r.xrpc !== 'string' || !r.xrpc)) throw new Error(`${at}.xrpc must be a non-empty string`)
      if (!EFFECTS.has(r.effect)) throw new Error(`${at}.effect must be allow, approve or deny`)
      const rule: PolicyRule = { method: r.method, effect: r.effect }
      if (r.collection !== undefined) rule.collection = r.collection
      if (r.rkey !== undefined) rule.rkey = r.rkey
      if (r.repo !== undefined) rule.repo = r.repo
      if (r.service !== undefined) rule.service = r.service
      if (r.xrpc !== undefined) rule.xrpc = r.xrpc
      if (r.public !== undefined && typeof r.public !== 'boolean') throw new Error(`${at}.public must be true or false`)
      if (r.public) rule.public = true
      if (r.write !== undefined && typeof r.write !== 'boolean') throw new Error(`${at}.write must be true or false`)
      if (r.write !== undefined) rule.write = r.write
      if (r.foreign !== undefined && typeof r.foreign !== 'boolean') throw new Error(`${at}.foreign must be true or false`)
      if (r.foreign) rule.foreign = true
      return rule
    }),
  }
}

// ---- record writes and authenticated services, as the settings page manages them

/** A rule the settings page's "Record writes" card made and lists: a collection, maybe a key and a repo. */
export function isWriteRule(r: PolicyRule): boolean {
  return r.method === WRITE_METHOD && r.collection !== undefined && r.effect !== 'deny'
}

const COLLECTION_GLOB = /^[a-zA-Z*][a-zA-Z0-9*-]*(\.[a-zA-Z0-9*][a-zA-Z0-9*-]*)*$/
const RKEY_GLOB = /^[A-Za-z0-9._:~*-]{1,512}$/

/** A record-write rule from the card's fields. Throws, with a sentence for the owner, on anything off. `where` "other" is other accounts' repos (Tangled repositories). */
export function writeRule(collection: string, rkey: string, where: string, effect: string): PolicyRule {
  collection = collection.trim()
  rkey = rkey.trim()
  if (!collection) throw new Error('Name a collection, like app.bsky.feed.post')
  if (!COLLECTION_GLOB.test(collection) || !collection.includes('.') && collection !== '*') throw new Error(`${collection} isn't a collection NSID (app.bsky.feed.post, or app.bsky.feed.* for several)`)
  if (collection.toLowerCase().startsWith('ai.languid')) throw new Error("languid's own ai.languid.* records can't be written by scripts")
  if (rkey && !RKEY_GLOB.test(rkey)) throw new Error(`${rkey} isn't a record key`)
  if (where !== 'self' && where !== 'network' && where !== 'both' && where !== 'other') throw new Error('Pick where it may write')
  if (effect !== 'allow' && effect !== 'approve') throw new Error('Pick whether it asks first')
  if (where === 'other') {
    if (/^app\.bsky\./i.test(collection)) throw new Error("Bluesky records go only to the agent's own account")
    if (collection === '*') throw new Error('Name the kind of data, like org.tangled.*: other accounts never take every kind')
    return { method: WRITE_METHOD, collection, ...(rkey ? { rkey } : {}), repo: 'network', foreign: true, effect }
  }
  return { method: WRITE_METHOD, collection, ...(rkey ? { rkey } : {}), ...(where === 'both' ? {} : { repo: where }), effect }
}

/** A rule the settings page's "Authenticated services" card made and lists: one service DID (or "pds"). */
export function isServiceRule(r: PolicyRule): boolean {
  return r.method === XRPC_CALL_METHOD && r.service !== undefined && r.xrpc === undefined && !r.public && r.effect !== 'deny'
}

/** An authenticated-service rule from the card's or CLI's input. Throws, with a sentence for the owner, on anything off. */
export function serviceRule(service: string, effect: string): PolicyRule {
  const raw = service.trim()
  if (!raw) throw new Error('Name a service, like api.delve.town, api.bsky.app, or pds')
  const target = parseServiceTarget(raw)
  if (effect !== 'allow' && effect !== 'approve') throw new Error('Pick whether it asks first')
  return { method: XRPC_CALL_METHOD, service: target.canonical, effect }
}
/** NSID or namespace glob for an XRPC grant: app.bsky.feed.getActorLikes, or app.bsky.feed.* for a namespace. */
const XRPC_GRANT = /^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9-]+)*(\.[a-zA-Z][a-zA-Z0-9]*|\.\*)$/

/**
 * A rule the "Always allow" on an XRPC call saves, and the settings page and CLI list: one method NSID
 * (or a namespace, app.bsky.feed.*) on any service. Rules that name a service (isServiceRule) are the
 * older, per-host kind; they still decide calls to their service.
 */
export function isXrpcRule(r: PolicyRule): boolean {
  return r.method === XRPC_CALL_METHOD && r.xrpc !== undefined && r.service === undefined && !r.public && r.effect !== 'deny'
}

/** An XRPC method rule from an approval's Always allow, or the CLI's input. Throws, with a sentence for the owner, on anything off. */
export function xrpcRule(nsid: string, effect: string): PolicyRule {
  const raw = nsid.trim()
  if (!raw) throw new Error('Name a method, like app.bsky.feed.getActorLikes, or app.bsky.feed.* for all of a namespace')
  if (!XRPC_GRANT.test(raw) || raw.split('.').length < 3) throw new Error(`${raw} isn't a method NSID (app.bsky.feed.getActorLikes, or app.bsky.feed.* for all of a namespace)`)
  if (floorMethod(raw) || raw.toLowerCase().startsWith('ai.languid.') || raw.toLowerCase().startsWith('com.atproto.repo.')) throw new Error(`${raw} can't be allowed here: scripts reach those through their own methods`)
  if (effect !== 'allow' && effect !== 'approve') throw new Error('Pick whether it asks first')
  return { method: XRPC_CALL_METHOD, xrpc: raw, effect }
}
