// An agent's own account, app by app: phase 1 (read only) of "agents as account operators" (Cameron, 2026-12-09,
// https://claude.ai/artifact/DGz41oFTAq1r5cp1qxcnPG). Every agent operates only its own account (2026-12-07): a self agent's
// is its owner's, an agent with its own account has its own. Its public repo's collections group into apps by namespace
// (app.bsky.* → Bluesky), each with a count of its records, capped at COUNT_CAP. Shared by the ai.languid.account.* methods
// (src/methods.ts), the service's XRPC queries and the agent's Apps tab (src/routes/agent-apps.ts).
//
// Reads go through the agent's own session (its OAuth or Languid PDS sign-in): no new scopes. A listing is cached for
// APPS_TTL_MS and only made when asked for, never on a timer (the host's CPU budget, docs/context/architecture.md).

import type { PdsCall } from './atproto/xrpc.ts'

/** Namespaces with a name people know; the longest match wins. Anything else is named by its reversed domain. */
export const APP_NAMES: readonly (readonly [string, string])[] = [
  ['app.bsky', 'Bluesky'],
  ['chat.bsky', 'Bluesky Chat'],
  ['sh.tangled', 'Tangled'],
  ['com.whtwnd', 'WhiteWind'],
  ['events.smokesignal', 'Smoke Signal'],
  ['fyi.unravel.frontpage', 'Frontpage'],
  ['ai.languid', 'Languid'],
  ['ing.dasl', 'Web Tiles'],
]
const BY_LENGTH = [...APP_NAMES].sort((a, b) => b[0].length - a[0].length)

/** What one kind of record is called, where its NSID's own words don't say it well. */
const KIND_NAMES: Record<string, string> = {
  'app.bsky.feed.post': 'Posts',
  'app.bsky.feed.like': 'Likes',
  'app.bsky.feed.repost': 'Reposts',
  'app.bsky.feed.generator': 'Feeds',
  'app.bsky.feed.threadgate': 'Reply settings',
  'app.bsky.feed.postgate': 'Quote settings',
  'app.bsky.graph.follow': 'Follows',
  'app.bsky.graph.block': 'Blocks',
  'app.bsky.graph.list': 'Lists',
  'app.bsky.graph.listitem': 'List members',
  'app.bsky.graph.listblock': 'Blocked lists',
  'app.bsky.graph.starterpack': 'Starter packs',
  'app.bsky.actor.profile': 'Profile',
  'chat.bsky.actor.declaration': 'Chat settings',
  'ing.dasl.masl': 'Tiles',
}

/** Most records counted per collection; past it a count reads "1000+". */
export const COUNT_CAP = 1000
const PAGE = 100
/** Most collections listed for one account; a repo with more is cut short. */
const MAX_COLLECTIONS = 200
/** How many collections are counted at once. */
const PARALLEL = 4
export const APPS_TTL_MS = 5 * 60_000
const CACHE_MAX = 100

/** An NSID: at least three dot-separated segments of letters, digits and hyphens; the name segment letters and digits only. */
const NSID_RE = /^[a-zA-Z](?:[a-zA-Z0-9-]{0,62})(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,62})){1,}\.[a-zA-Z][a-zA-Z0-9]{0,62}$/
export const isNsid = (s: unknown): s is string => typeof s === 'string' && s.length <= 317 && NSID_RE.test(s)
/** A record key, as atproto allows it. */
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/
const isRkey = (s: string) => RKEY_RE.test(s) && s !== '.' && s !== '..'

/** The app a collection belongs to: a known name, else the first two segments reversed as a domain (com.example → example.com). */
export function appOf(nsid: string): { id: string; name: string } {
  for (const [ns, name] of BY_LENGTH) if (nsid === ns || nsid.startsWith(`${ns}.`)) return { id: ns, name }
  const head = nsid.split('.').slice(0, 2)
  return { id: head.join('.'), name: [...head].reverse().join('.').toLowerCase() }
}

/** What a collection holds, in words: a known name, else its NSID past the app's namespace ("repo.issue" → "Repo issue"). */
export function kindName(nsid: string): string {
  const known = KIND_NAMES[nsid]
  if (known) return known
  const { id } = appOf(nsid)
  const rest = nsid.startsWith(`${id}.`) ? nsid.slice(id.length + 1) : nsid
  const words = rest
    .split('.')
    .flatMap((s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s-]+/))
    .filter(Boolean)
    .map((w) => w.toLowerCase())
    .join(' ')
  return words ? words[0].toUpperCase() + words.slice(1) : nsid
}

/** A kind's name for many of it, lower case: "posts", "repo issues", "blog entries". */
export function kindPlural(nsid: string): string {
  const k = kindName(nsid).toLowerCase()
  if (k.endsWith('s') || k === 'profile' || k.endsWith('settings')) return k
  return /[^aeiou]y$/.test(k) ? `${k.slice(0, -1)}ies` : `${k}s`
}

/** One of a kind, lower case, with its article: "a post", "a repo issue", "the profile". */
export function kindOne(nsid: string): string {
  const k = kindName(nsid).toLowerCase()
  if (k === 'profile' || k.endsWith('settings')) return `the ${k}`
  const one = KIND_NAMES[nsid] ? (k.endsWith('ies') ? `${k.slice(0, -3)}y` : k.endsWith('s') && !k.endsWith('ss') ? k.slice(0, -1) : k) : k
  return `${/^[aeiou]/.test(one) ? 'an' : 'a'} ${one}`
}

export interface AppCollection {
  nsid: string
  name: string
  /** Records in it, up to COUNT_CAP; undefined when it couldn't be read. */
  count?: number
  /** More than COUNT_CAP. */
  capped?: boolean
  /** The newest createdAt on its newest page, when the records carry one. */
  latest?: string
}

export interface AccountApp {
  id: string
  name: string
  count: number
  /** Some collection has more than COUNT_CAP, so the total is at least `count`. */
  capped: boolean
  latest?: string
  collections: AppCollection[]
}

/** The newest valid createdAt among some records' values. */
function latestOf(records: { value?: unknown }[]): string | undefined {
  let best: number | undefined
  for (const r of records) {
    const at = (r.value as { createdAt?: unknown } | undefined)?.createdAt
    if (typeof at !== 'string') continue
    const t = Date.parse(at)
    if (Number.isFinite(t) && (best === undefined || t > best)) best = t
  }
  return best === undefined ? undefined : new Date(best).toISOString()
}

/** Count a collection's records a page at a time, stopping at COUNT_CAP. */
export async function countCollection(call: PdsCall, did: string, collection: string): Promise<{ count: number; capped: boolean; latest?: string }> {
  let count = 0
  let latest: string | undefined
  let cursor: string | undefined
  let first = true
  do {
    const page = await call<{ records?: { value?: unknown }[]; cursor?: string }>('com.atproto.repo.listRecords', { params: { repo: did, collection, limit: PAGE, ...(cursor ? { cursor } : {}) } })
    const records = Array.isArray(page?.records) ? page.records : []
    if (first) latest = latestOf(records)
    first = false
    count += records.length
    cursor = records.length && typeof page?.cursor === 'string' && page.cursor ? page.cursor : undefined
  } while (cursor && count < COUNT_CAP)
  return { count: Math.min(count, COUNT_CAP), capped: count >= COUNT_CAP && !!cursor, ...(latest ? { latest } : {}) }
}

/** Collections grouped into apps: the biggest app first, and in each, the biggest collection first. */
export function groupApps(collections: AppCollection[]): AccountApp[] {
  const apps = new Map<string, AccountApp>()
  for (const c of collections) {
    const { id, name } = appOf(c.nsid)
    let app = apps.get(id)
    if (!app) apps.set(id, (app = { id, name, count: 0, capped: false, collections: [] }))
    app.collections.push(c)
    app.count += c.count ?? 0
    if (c.capped) app.capped = true
    if (c.latest && (!app.latest || c.latest > app.latest)) app.latest = c.latest
  }
  const byCount = <T extends { count?: number; name: string }>(a: T, b: T) => (b.count ?? -1) - (a.count ?? -1) || a.name.localeCompare(b.name)
  for (const app of apps.values()) app.collections.sort(byCount)
  return [...apps.values()].sort(byCount)
}

/** Run `f` over `items`, `n` at a time, keeping their order. */
async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await f(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

/** Read an account's apps: its collections (describeRepo), each counted. A collection that fails to count has no count. */
export async function readApps(call: PdsCall, did: string): Promise<AccountApp[]> {
  const repo = await call<{ collections?: unknown[] }>('com.atproto.repo.describeRepo', { params: { repo: did } })
  const nsids = [...new Set((repo?.collections ?? []).filter(isNsid))].slice(0, MAX_COLLECTIONS)
  const counted = await pool(nsids, PARALLEL, async (nsid): Promise<AppCollection> => {
    const base = { nsid, name: kindName(nsid) }
    try {
      return { ...base, ...(await countCollection(call, did, nsid)) }
    } catch {
      return base
    }
  })
  return groupApps(counted)
}

const cache = new Map<string, { at: number; apps: Promise<AccountApp[]> }>()

/** readApps, kept for APPS_TTL_MS per account; a failed read isn't kept. */
export function listApps(call: PdsCall, did: string, now = Date.now()): Promise<AccountApp[]> {
  const hit = cache.get(did)
  if (hit && now - hit.at < APPS_TTL_MS) return hit.apps
  const apps = readApps(call, did)
  const entry = { at: now, apps }
  cache.delete(did)
  cache.set(did, entry)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
  apps.catch(() => cache.get(did) === entry && cache.delete(did))
  return apps
}

/** Forget one account's cached listing (after a write), or every one (tests). */
export const clearAppsCache = (did?: string) => (did === undefined ? cache.clear() : cache.delete(did))

/** The account a method reads: always the agent's own. */
export interface OwnAccount {
  did: string
  handle: string
}

/** A collection NSID from a caller, or why it isn't one. */
export function needCollection(collection: unknown): string {
  if (!isNsid(collection)) throw new Error('collection must be a collection NSID, such as app.bsky.feed.post')
  return collection
}

/** A URI part decoded, or as it is when it isn't valid percent-encoding. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** An at:// URI in the agent's own repo, split; anything in another account's repo is refused. */
export function ownRecordUri(uri: unknown, self: OwnAccount): { collection: string; rkey: string } {
  const m = typeof uri === 'string' ? /^at:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(uri.trim()) : null
  if (!m) throw new Error('uri must be an at:// URI of one record: at://<your DID>/<collection>/<record key>')
  const [, authority, collection, rkey] = m
  const who = safeDecode(authority)
  if (who !== self.did && who.toLowerCase() !== self.handle.toLowerCase()) throw new Error(`only records in your own account (${self.handle}) can be read here; ${who} is another account`)
  if (!isNsid(collection)) throw new Error(`${collection} is not a collection NSID`)
  if (!isRkey(rkey)) throw new Error(`${rkey} is not a record key`)
  return { collection, rkey }
}

export interface OwnRecord {
  uri: string
  cid?: string
  value: unknown
}

const clampLimit = (limit: unknown) => {
  const n = Number(limit ?? 25)
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 100) : 25
}

/** One page of a collection in the agent's own repo, newest first. */
export async function listOwnRecords(call: PdsCall, self: OwnAccount, args: { collection?: unknown; limit?: unknown; cursor?: unknown }): Promise<{ records: OwnRecord[]; cursor?: string }> {
  const collection = needCollection(args.collection)
  const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor.slice(0, 512) : undefined
  const page = await call<{ records?: { uri: string; cid?: string; value: unknown }[]; cursor?: string }>('com.atproto.repo.listRecords', {
    params: { repo: self.did, collection, limit: clampLimit(args.limit), ...(cursor ? { cursor } : {}) },
  })
  const records = (page?.records ?? []).map((r) => ({ uri: r.uri, ...(r.cid ? { cid: r.cid } : {}), value: r.value }))
  return { records, ...(records.length && page?.cursor ? { cursor: page.cursor } : {}) }
}

/** One record of the agent's own repo, in full. */
export async function getOwnRecord(call: PdsCall, self: OwnAccount, args: { uri?: unknown }): Promise<OwnRecord> {
  const { collection, rkey } = ownRecordUri(args.uri, self)
  const r = await call<{ uri?: string; cid?: string; value: unknown }>('com.atproto.repo.getRecord', { params: { repo: self.did, collection, rkey } })
  return { uri: r.uri ?? `at://${self.did}/${collection}/${rkey}`, ...(r.cid ? { cid: r.cid } : {}), value: r.value }
}

/** A count as a page shows it: 2,184, or 1,000+ past the cap. */
export const countLabel = (count: number | undefined, capped?: boolean) => (count === undefined ? '' : `${count.toLocaleString('en-US')}${capped ? '+' : ''}`)
