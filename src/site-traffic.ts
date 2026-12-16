// Site traffic: anonymous page views on the public pages, and the launch numbers the maintainer reads
// (ops_log mode "traffic", `languid stats`, ai.languid.ops.getTraffic, /admin/analytics).
//
// A page view is counted when someone with no Languid session opens a public page that answered 200:
// the page's tiny script (SITE_JS) asks for /v with its path and referrer, a ping rather than counting
// requests, so a page served from a cache still counts (languid.ai and www have been DNS only, straight
// to Fly, since 2026-12-16; sites.languid.ai is still behind Cloudflare). The path (templated, never a query string) and a referrer bucket go in the
// site.page_viewed event (src/analytics-events.ts). No cookie is set and no address is kept.
//
// Unique visitors: each view's visitor is sha256(salt, address, browser) cut to 16 hex characters,
// with a random salt made for each UTC day. The day's salt and hashes sit in that day's siteDay
// record in the ops space while the day is open, so a restart doesn't count everyone again, and are
// deleted when the day ends, leaving only counts: the day's views, uniques and referrer domains.

import { createHash, randomBytes } from 'node:crypto'
import type { AnalyticsStore, Rollup } from './analytics/index.ts'
import { errText } from './analytics/index.ts'
import { opsSpaceOff } from './ops.ts'

export const SITE_DAY_COLLECTION = 'ai.languid.analytics.siteDay'

/**
 * The public pages' view ping. A cache in front of the service may answer a page without it seeing the
 * view; this asks it for /v with the page's path and the referrer instead,
 * as an image so it needs nothing but img-src 'self'.
 */
export const SITE_JS = `(()=>{try{var i=new Image();i.src='/v?p='+encodeURIComponent(location.pathname)+'&r='+encodeURIComponent(document.referrer||'')}catch(e){}})()`
export const SITE_JS_HREF = `/v.js?v=${createHash('sha256').update(SITE_JS).digest('hex').slice(0, 10)}`

/** Referrer domains counted by name in site.page_viewed; anything else external is "other". */
export const REFERRERS = [
  'direct', 'internal', 'other',
  'bsky.app', 'leaflet.pub', 'github.com', 'tangled.org', 'google', 'bing.com', 'duckduckgo.com', 'kagi.com', 'news.ycombinator.com', 'lobste.rs',
  'reddit.com', 'x.com', 'linkedin.com', 'youtube.com', 'discord.com', 'telegram.org', 'mastodon', 'threads.net', 'facebook.com', 'substack.com', 'whtwnd.com',
  'chatgpt.com', 'perplexity.ai', 'claude.ai', 'producthunt.com', 'slack.com',
] as const
export type ReferrerBucket = (typeof REFERRERS)[number]

const BUCKET_HOSTS: [RegExp, ReferrerBucket][] = [
  [/(^|\.)(bsky\.app|bsky\.social|deer\.social|blacksky\.community|skywalker\.social|graysky\.app|skyfeed\.app)$/, 'bsky.app'],
  [/(^|\.)leaflet\.pub$/, 'leaflet.pub'],
  [/(^|\.)github\.(com|io)$/, 'github.com'],
  [/(^|\.)tangled\.(org|sh)$/, 'tangled.org'],
  [/(^|\.)google\.[a-z.]+$/, 'google'],
  [/(^|\.)bing\.com$/, 'bing.com'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo.com'],
  [/(^|\.)kagi\.com$/, 'kagi.com'],
  [/^news\.ycombinator\.com$/, 'news.ycombinator.com'],
  [/(^|\.)lobste\.rs$/, 'lobste.rs'],
  [/(^|\.)reddit\.com$/, 'reddit.com'],
  [/^(t\.co|(.*\.)?x\.com|(.*\.)?twitter\.com)$/, 'x.com'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin.com'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube.com'],
  [/(^|\.)(discord\.com|discordapp\.com)$/, 'discord.com'],
  [/(^|\.)(telegram\.org|t\.me)$/, 'telegram.org'],
  [/(^|\.)(mastodon\.[a-z]+|mstdn\.[a-z]+|hachyderm\.io|fosstodon\.org)$/, 'mastodon'],
  [/(^|\.)threads\.(net|com)$/, 'threads.net'],
  [/(^|\.)(facebook\.com|fb\.com)$/, 'facebook.com'],
  [/(^|\.)substack\.com$/, 'substack.com'],
  [/(^|\.)whtwnd\.com$/, 'whtwnd.com'],
  [/(^|\.)(chatgpt\.com|openai\.com)$/, 'chatgpt.com'],
  [/(^|\.)perplexity\.ai$/, 'perplexity.ai'],
  [/(^|\.)claude\.ai$/, 'claude.ai'],
  [/(^|\.)producthunt\.com$/, 'producthunt.com'],
  [/(^|\.)slack\.com$/, 'slack.com'],
]

/**
 * Where a view came from: its bucket, and the referrer's domain (lowercase, no www.) when it's
 * external. `self` holds this service's own hosts; their subdomains count as internal too.
 */
export function referrerOf(referer: string | undefined, self: string[]): { bucket: ReferrerBucket; domain?: string } {
  if (!referer) return { bucket: 'direct' }
  let host: string
  try {
    const u = new URL(referer)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { bucket: 'other', domain: u.protocol.replace(/:$/, '').slice(0, 30) || 'other' }
    host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  } catch {
    return { bucket: 'direct' }
  }
  if (!host) return { bucket: 'direct' }
  for (const s of self) {
    const h = s.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
    if (h && (host === h || host.endsWith(`.${h}`))) return { bucket: 'internal' }
  }
  const domain = host.slice(0, 80)
  for (const [re, bucket] of BUCKET_HOSTS) if (re.test(host)) return { bucket, domain }
  return { bucket: 'other', domain }
}

const BOT = /bot\b|bot\/|crawl|spider|slurp|scrape|facebookexternalhit|embedly|preview|cardyb|curl\/|wget|python|go-http|node-fetch|undici|axios|okhttp|java\/|libwww|httpclient|headless|lighthouse|pagespeed|monitor|uptime|pingdom|validator|feedfetcher|rss|mastodon\/|akkoma|pleroma|whatsapp|skypeuripreview|discordbot|telegrambot|slackbot|vercel|^$/i

/** A request a program made rather than a person, by its user agent (none counts as a program). */
export const isBot = (ua: string | undefined) => BOT.test((ua ?? '').trim()) || (ua ?? '').length > 512

/**
 * A public page's path as counted: lowercase, no trailing slash, each segment kept when it's a short
 * word (else :id), at most four segments. Undefined for what isn't a page anyone visits as a person
 * (assets, the API, admin, sign-in callbacks).
 */
export function sitePath(pathname: string): string | undefined {
  const p = pathname.toLowerCase()
  if (/^\/(xrpc|oauth|_sites|fonts|static|admin|api|i|stripe|\.well-known)(\/|$)/.test(p)) return undefined
  if (/\.[a-z0-9]{1,8}$/.test(p)) return undefined
  const parts = p.split('/').filter(Boolean)
  if (parts.length > 6) return undefined
  const word = (s: string) => (/^[a-z][a-z0-9-]{0,23}$/.test(s) ? s : ':id')
  if (parts[0] === 'agents' && parts[1] && parts[1] !== 'new') return '/agents/:name'
  return '/' + parts.slice(0, 4).map(word).join('/')
}

/** A visitor's hash for one day: sha256 over the day's salt, the address and the browser, 16 hex characters. */
export const visitorHash = (salt: string, ip: string, ua: string) => createHash('sha256').update(salt).update('\0').update(ip).update('\0').update(ua).digest('hex').slice(0, 16)

/** One UTC day of site traffic, as kept in the ops space. salt and visitors only while the day is open. */
export interface SiteDay {
  day: string
  views: number
  uniques: number
  /** Views by external referrer domain. */
  referrers: Record<string, number>
  direct: number
  salt?: string
  visitors?: string[]
  closed?: boolean
  updatedAt: string
}

/** Hashes kept for one day at most; past it, each view counts as a new visitor. */
const MAX_VISITORS = 20_000
/** Referrer domains kept for one day; the rest count as "other". */
const MAX_DOMAINS = 200
/** Views noted before the day's record was read, held at most. */
const MAX_EARLY = 2000
const WRITE_MS = 60_000

interface OpenDay {
  day: string
  salt: string
  visitors: Set<string>
  extra: number
  views: number
  direct: number
  referrers: Map<string, number>
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Counts each day's views, unique visitors and referrer domains, and keeps them in the ops space. */
export class SiteVisitors {
  private o: { store: () => Promise<AnalyticsStore>; log: (line: string) => void; clock: () => number }
  private open?: OpenDay
  private closing: OpenDay[] = []
  private early: { at: number; ip: string; ua: string; domain?: string; direct: boolean }[] = []
  private loaded = false
  private dirty = false
  private timer?: ReturnType<typeof setInterval>
  private writing: Promise<void> = Promise.resolve()

  constructor(o: { store: () => Promise<AnalyticsStore>; log?: (line: string) => void; clock?: () => number }) {
    this.o = { store: o.store, log: o.log ?? (() => undefined), clock: o.clock ?? Date.now }
  }

  start() {
    this.timer ??= setInterval(() => void this.flush(), WRITE_MS)
    this.timer.unref?.()
    void this.flush()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** Count one view. Never throws; the address and browser are only hashed. */
  note(ip: string, ua: string, ref: { bucket: ReferrerBucket; domain?: string }) {
    try {
      const at = this.o.clock()
      const direct = ref.bucket === 'direct'
      if (!this.loaded) {
        if (this.early.length < MAX_EARLY) this.early.push({ at, ip, ua, ...(ref.domain ? { domain: ref.domain } : {}), direct })
        return
      }
      this.add(at, ip, ua, ref.domain, direct)
    } catch (e: unknown) {
      this.o.log(`site traffic: view not counted: ${errText(e)}`)
    }
  }

  private add(at: number, ip: string, ua: string, domain: string | undefined, direct: boolean) {
    const day = dayOf(at)
    if (this.open && this.open.day !== day) {
      if (this.open.day < day) this.closing.push(this.open)
      else return // a view from a day already closed: dropped
      this.open = undefined
    }
    const o = (this.open ??= fresh(day))
    o.views++
    if (direct) o.direct++
    if (domain) {
      const d = o.referrers.has(domain) || o.referrers.size < MAX_DOMAINS ? domain : 'other'
      o.referrers.set(d, (o.referrers.get(d) ?? 0) + 1)
    }
    const h = visitorHash(o.salt, ip, ua)
    if (!o.visitors.has(h)) {
      if (o.visitors.size < MAX_VISITORS) o.visitors.add(h)
      else o.extra++
    }
    this.dirty = true
  }

  /** Today's counts as this process has them (nothing written yet included). */
  today(): Pick<SiteDay, 'day' | 'views' | 'uniques'> | undefined {
    const o = this.open
    return o && { day: o.day, views: o.views, uniques: o.visitors.size + o.extra }
  }

  /** Read the open day back (after a restart), close earlier days, and write what changed. */
  flush(): Promise<void> {
    const run = this.writing.then(async () => {
      let store: AnalyticsStore
      try {
        store = await this.o.store()
        if (!this.loaded) await this.load(store)
      } catch (e: unknown) {
        // Off for good (a PDS whose Spaces take only OAuth): OpsSpace said so once.
        if (opsSpaceOff(e)) return
        return this.o.log(`site traffic: ops space unavailable: ${errText(e)}`)
      }
      // A day that ended while this process ran: written once more, without its salt and hashes.
      if (this.open && this.open.day < dayOf(this.o.clock())) {
        this.closing.push(this.open)
        this.open = undefined
      }
      for (const d of this.closing.splice(0)) {
        await store.put(SITE_DAY_COLLECTION, d.day, record(d, true)).catch((e: unknown) => {
          this.closing.push(d)
          this.o.log(`site traffic: ${d.day} not closed: ${errText(e)}`)
        })
      }
      if (this.dirty && this.open) {
        this.dirty = false
        await store.put(SITE_DAY_COLLECTION, this.open.day, record(this.open, false)).catch((e: unknown) => {
          this.dirty = true
          this.o.log(`site traffic: ${this.open?.day} not written: ${errText(e)}`)
        })
      }
    })
    this.writing = run.catch((e: unknown) => this.o.log(`site traffic: write failed: ${errText(e)}`))
    return this.writing
  }

  private async load(store: AnalyticsStore) {
    const today = dayOf(this.o.clock())
    for (const r of await store.list<SiteDay>(SITE_DAY_COLLECTION)) {
      const v = r.value
      if (v.closed) continue
      if (v.day === today && typeof v.salt === 'string' && v.salt) {
        this.open = {
          day: v.day,
          salt: v.salt,
          visitors: new Set(Array.isArray(v.visitors) ? v.visitors : []),
          extra: Math.max(0, (v.uniques ?? 0) - (v.visitors?.length ?? 0)),
          views: v.views ?? 0,
          direct: v.direct ?? 0,
          referrers: new Map(Object.entries(v.referrers ?? {})),
        }
      } else if (v.day < today) {
        // A day that ended while no process was running: its salt and hashes go now.
        await store.put(SITE_DAY_COLLECTION, r.rkey, { ...record(fromRecord(v), true) })
      }
    }
    this.loaded = true
    for (const e of this.early.splice(0)) this.add(e.at, e.ip, e.ua, e.domain, e.direct)
  }
}

function fresh(day: string): OpenDay {
  return { day, salt: randomBytes(16).toString('hex'), visitors: new Set(), extra: 0, views: 0, direct: 0, referrers: new Map() }
}

function fromRecord(v: SiteDay): OpenDay {
  return { day: v.day, salt: '', visitors: new Set(v.visitors ?? []), extra: Math.max(0, (v.uniques ?? 0) - (v.visitors?.length ?? 0)), views: v.views ?? 0, direct: v.direct ?? 0, referrers: new Map(Object.entries(v.referrers ?? {})) }
}

function record(d: OpenDay, closed: boolean): Record<string, unknown> {
  const base = { day: d.day, views: d.views, uniques: d.visitors.size + d.extra, direct: d.direct, referrers: Object.fromEntries(d.referrers), updatedAt: new Date().toISOString() }
  return closed ? { ...base, closed: true } : { ...base, salt: d.salt, visitors: [...d.visitors] }
}

// The report: one window of days, from rollups, site days, usage and the credit ledger.

export const RUN_FAILURES = ['platform', 'provider', 'account', 'unclassified'] as const
export type RunFailure = (typeof RUN_FAILURES)[number]
type FailureCounts = Record<RunFailure, number>

/** Historical batches have outcome but no failure category. Keep them in the denominator, even on a mixed day. */
function failureCounts(failed: number, counts: Rollup['counts']): FailureCounts {
  const result = { platform: 0, provider: 0, account: 0, unclassified: failed }
  for (const { prop, value, n } of counts) {
    if (prop !== 'failure' || (value !== 'platform' && value !== 'provider' && value !== 'account')) continue
    result[value] += n
    result.unclassified -= n
  }
  return result
}

export interface TrafficDay {
  day: string
  views: number
  uniques: number
  signups: number
  firstChats: number
  runs: number
  chats: number
  failedRuns: number
  failures: FailureCounts
  modelCalls: number
  activeOwners: number
  purchases: number
  purchasedUsd: number
}

export interface TrafficReport {
  days: TrafficDay[]
  totals: Omit<TrafficDay, 'day' | 'activeOwners'> & { activeOwners: number }
  paths: { path: string; views: number }[]
  referrers: { domain: string; views: number }[]
  /** Runs in the window by kind, client and outcome. */
  runs: { kind: Record<string, number>; via: Record<string, number>; outcome: Record<string, number> }
  plans: { active: Record<string, number>; changes: Record<string, number> }
  /** When each source began: page views and runs are counted only since. */
  since: { views: string; runs: string }
}

export interface TrafficInput {
  rollups: Rollup[]
  siteDays: SiteDay[]
  /** Owners' model calls by day (usage.sqlite): did → day → agent → model → totals. */
  usage: Record<string, { days: Record<string, Record<string, Record<string, { calls: number }>>> }>
  /** Credit bought through Stripe: positive grants only. */
  purchases: { usd: number; at: string }[]
  /** Each owner's plans and their status. */
  billing: Record<string, Record<string, unknown>>
  /** Today's counts not yet written. */
  today?: Pick<SiteDay, 'day' | 'views' | 'uniques'>
}

export const TRAFFIC_SINCE = { views: '2026-12-11', runs: '2026-12-11' }

const bump = (m: Record<string, number>, k: string, n: number) => void (m[k] = (m[k] ?? 0) + n)
const top = (m: Record<string, number>, n: number) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n)

/** The launch numbers for `days` (UTC, oldest first). */
export function trafficReport(input: TrafficInput, days: string[], limit = 10): TrafficReport {
  const inRange = new Set(days)
  const rollups = input.rollups.filter((r) => inRange.has(r.day))
  const of = (type: string, day: string) => rollups.find((r) => r.type === type && r.day === day)
  const siteDay = new Map(input.siteDays.map((d) => [d.day, d]))
  const paths: Record<string, number> = {}
  const refs: Record<string, number> = {}
  const runs = { kind: {} as Record<string, number>, via: {} as Record<string, number>, outcome: {} as Record<string, number> }
  const changes: Record<string, number> = {}
  for (const r of rollups) {
    if (r.type === 'site.page_viewed') for (const c of r.counts ?? []) if (c.prop === 'path') bump(paths, c.value, c.n)
    if (r.type === 'run.finished') for (const c of r.counts ?? []) if (c.prop in runs) bump(runs[c.prop as keyof typeof runs], c.value, c.n)
    if (r.type === 'plan.changed') for (const c of r.counts ?? []) if (c.prop === 'pair') bump(changes, c.value, c.n)
  }
  for (const d of input.siteDays) if (inRange.has(d.day)) for (const [k, n] of Object.entries(d.referrers ?? {})) bump(refs, k, n)
  const owners = new Map<string, Set<string>>()
  const calls: Record<string, number> = {}
  for (const [did, u] of Object.entries(input.usage)) {
    for (const [day, agents] of Object.entries(u.days ?? {})) {
      if (!inRange.has(day)) continue
      let n = 0
      for (const models of Object.values(agents)) for (const t of Object.values(models)) n += t?.calls ?? 0
      if (!n) continue
      bump(calls, day, n)
      ;(owners.get(day) ?? owners.set(day, new Set()).get(day)!).add(did)
    }
  }
  const bought = new Map<string, { n: number; usd: number }>()
  for (const p of input.purchases) {
    const day = p.at.slice(0, 10)
    if (!inRange.has(day) || !(p.usd > 0)) continue
    const b = bought.get(day) ?? { n: 0, usd: 0 }
    b.n++
    b.usd += p.usd
    bought.set(day, b)
  }
  const rows: TrafficDay[] = days.map((day) => {
    const sd = siteDay.get(day)
    const live = input.today?.day === day ? input.today : undefined
    const run = of('run.finished', day)
    const chats = (run?.counts ?? []).filter((c) => c.prop === 'kind' && c.value === 'chat').reduce((a, c) => a + c.n, 0)
    const failed = (run?.counts ?? []).filter((c) => c.prop === 'outcome' && c.value === 'error').reduce((a, c) => a + c.n, 0)
    return {
      day,
      views: Math.max(live?.views ?? 0, sd?.views ?? 0, of('site.page_viewed', day)?.total ?? 0),
      uniques: Math.max(live?.uniques ?? 0, sd?.uniques ?? 0),
      signups: of('signup.completed', day)?.total ?? 0,
      firstChats: of('first_chat.sent', day)?.total ?? 0,
      runs: run?.total ?? 0,
      chats,
      failedRuns: failed,
      failures: failureCounts(failed, run?.counts ?? []),
      modelCalls: calls[day] ?? 0,
      activeOwners: owners.get(day)?.size ?? 0,
      purchases: bought.get(day)?.n ?? 0,
      purchasedUsd: Math.round((bought.get(day)?.usd ?? 0) * 100) / 100,
    }
  })
  const sum = (k: keyof Omit<TrafficDay, 'day' | 'failures'>) => rows.reduce((a, r) => a + r[k], 0)
  const failures: FailureCounts = { platform: 0, provider: 0, account: 0, unclassified: 0 }
  for (const row of rows) for (const cause of RUN_FAILURES) failures[cause] += row.failures[cause]
  const allOwners = new Set([...owners.values()].flatMap((s) => [...s]))
  const active: Record<string, number> = {}
  for (const plans of Object.values(input.billing ?? {})) {
    for (const [plan, sub] of Object.entries(plans ?? {})) {
      const status = (sub as { status?: unknown } | undefined)?.status
      if (status === 'active' || status === 'trialing') bump(active, plan, 1)
    }
  }
  return {
    days: rows,
    totals: {
      views: sum('views'), uniques: sum('uniques'), signups: sum('signups'), firstChats: sum('firstChats'), runs: sum('runs'), chats: sum('chats'),
      failedRuns: sum('failedRuns'), failures, modelCalls: sum('modelCalls'), activeOwners: allOwners.size, purchases: sum('purchases'), purchasedUsd: Math.round(sum('purchasedUsd') * 100) / 100,
    },
    paths: top(paths, limit).map(([path, views]) => ({ path, views })),
    referrers: top(refs, limit).map(([domain, views]) => ({ domain, views })),
    runs,
    plans: { active, changes },
    since: TRAFFIC_SINCE,
  }
}

const list = (m: Record<string, number>) => top(m, 20).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'

/** The report as compact text, for ops_log mode "traffic" and `languid stats`. */
export function trafficText(r: TrafficReport): string {
  const t = r.totals
  // A new CLI can be talking to a host that only returns failedRuns.
  const breakdown = (d: Pick<TrafficDay, 'failures' | 'failedRuns'>) => RUN_FAILURES.map((k) => `${k} ${d.failures?.[k] ?? (k === 'unclassified' ? d.failedRuns : 0)}`).join(', ')
  const span = r.days.length === 1 ? r.days[0]!.day : `${r.days[0]?.day} to ${r.days[r.days.length - 1]?.day}`
  const lines = [
    `Traffic ${span} (UTC). Page views and runs are counted since ${r.since.views}; uniques are per day, summed.`,
    `Totals: ${t.views} page views, ${t.uniques} visitors, ${t.signups} sign-ups, ${t.firstChats} first chats, ${t.runs} runs (${t.chats} chat, ${t.failedRuns} failed), ${t.modelCalls} model calls by ${t.activeOwners} owners, ${t.purchases} credit purchases ($${t.purchasedUsd.toFixed(2)}).`,
    '',
    `Failed runs: ${t.failedRuns} (${breakdown(t)})`,
    '',
    'Day         views  visitors  signups  runs  chats  calls  owners  bought',
    ...[...r.days].reverse().map((d) =>
      `${d.day}  ${String(d.views).padStart(5)}  ${String(d.uniques).padStart(8)}  ${String(d.signups).padStart(7)}  ${String(d.runs).padStart(4)}  ${String(d.chats).padStart(5)}  ${String(d.modelCalls).padStart(5)}  ${String(d.activeOwners).padStart(6)}  ${d.purchases ? `${d.purchases} $${d.purchasedUsd.toFixed(2)}` : '0'}`,
    ),
    '',
    ...(r.days.length > 1 ? [...r.days].reverse().filter((d) => d.failedRuns).map((d) => `${d.day} failed runs: ${d.failedRuns} (${breakdown(d)})`) : []),
    `Top pages: ${r.paths.map((p) => `${p.path} ${p.views}`).join(', ') || 'none'}`,
    `Top referrers: ${r.referrers.map((p) => `${p.domain} ${p.views}`).join(', ') || 'none'}`,
    `Runs by kind: ${list(r.runs.kind)}; by client: ${list(r.runs.via)}; by outcome: ${list(r.runs.outcome)}`,
    `Active plans: ${list(r.plans.active)}${Object.keys(r.plans.changes).length ? `; changes: ${list(r.plans.changes)}` : ''}`,
  ]
  return lines.join('\n')
}

// Stripe: what each applied webhook event adds to analytics and the ops log.

/** The changes plan.changed counts. */
export const PLAN_CHANGES = ['subscribed', 'renewed', 'canceling', 'resumed', 'ended', 'past_due', 'unpaid', 'active'] as const

const cents = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0)
const CURRENCIES = ['usd', 'eur', 'gbp', 'cad', 'aud', 'other']
const currency = (v: unknown) => (typeof v === 'string' && CURRENCIES.includes(v.toLowerCase()) ? v.toLowerCase() : 'other')

/**
 * The analytics events for one Stripe event the webhook applied, from the event and what applying
 * it did (applyStripeEvent's outcome). Amounts in cents; no card, customer or owner.
 */
type Kind = { metadata?: { kind?: unknown } }
/** The parts of a Stripe event read here. */
export interface StripeEventLike {
  type?: unknown
  data?: {
    object?: Kind & {
      mode?: unknown
      status?: unknown
      currency?: unknown
      amount_subtotal?: unknown
      amount_total?: unknown
      amount_paid?: unknown
      billing_reason?: unknown
      cancel_at_period_end?: unknown
      cancel_at?: unknown
      subscription_details?: Kind
      parent?: { subscription_details?: Kind }
      lines?: { data?: Kind[] }
    }
    previous_attributes?: Record<string, unknown>
  }
}

export function stripeAnalytics(event: StripeEventLike | undefined, outcome: string, plans: readonly string[]): { type: string; props: Record<string, unknown> }[] {
  return stripeEvents(event, outcome, plans).map((e) => (e.type === 'plan.changed' ? { ...e, props: { ...e.props, pair: `${e.props.plan}.${e.props.change}` } } : e))
}

function stripeEvents(event: StripeEventLike | undefined, outcome: string, plans: readonly string[]): { type: string; props: Record<string, unknown> }[] {
  const obj: NonNullable<NonNullable<StripeEventLike['data']>['object']> = event?.data?.object ?? {}
  const type = event?.type
  const planOf = (o: NonNullable<StripeEventLike['data']>['object'] & object) => {
    const k = o.metadata?.kind ?? o.subscription_details?.metadata?.kind ?? o.parent?.subscription_details?.metadata?.kind ?? o.lines?.data?.[0]?.metadata?.kind
    return typeof k === 'string' && plans.includes(k) ? k : undefined
  }
  if (type === 'checkout.session.completed' && obj.mode === 'subscription') {
    const plan = planOf(obj)
    return plan && outcome.startsWith('subscribed') ? [{ type: 'plan.changed', props: { plan, change: 'subscribed', cents: cents(obj.amount_subtotal ?? obj.amount_total), currency: currency(obj.currency) } }] : []
  }
  if (outcome.startsWith('granted')) return [{ type: 'credit.purchased', props: { cents: cents(obj.amount_subtotal ?? obj.amount_total), currency: currency(obj.currency) } }]
  if (outcome.startsWith('took back')) return [{ type: 'credit.refunded', props: { cents: Math.round(Number(/\$([0-9.]+)/.exec(outcome)?.[1] ?? 0) * 100), reason: outcome.includes('dispute') ? 'dispute' : 'refund' } }]
  if (type === 'customer.subscription.deleted') {
    const plan = planOf(obj)
    return plan ? [{ type: 'plan.changed', props: { plan, change: 'ended' } }] : []
  }
  if (type === 'customer.subscription.updated') {
    const plan = planOf(obj)
    const prev = event?.data?.previous_attributes ?? {}
    if (!plan) return []
    if ('cancel_at_period_end' in prev || 'cancel_at' in prev) return [{ type: 'plan.changed', props: { plan, change: obj.cancel_at_period_end || obj.cancel_at ? 'canceling' : 'resumed' } }]
    if ('status' in prev && typeof obj.status === 'string' && (PLAN_CHANGES as readonly string[]).includes(obj.status)) return [{ type: 'plan.changed', props: { plan, change: obj.status } }]
    return []
  }
  if (type === 'invoice.paid' && obj.billing_reason === 'subscription_cycle') {
    const plan = planOf(obj)
    return plan ? [{ type: 'plan.changed', props: { plan, change: 'renewed', cents: cents(obj.amount_paid), currency: currency(obj.currency) } }] : []
  }
  return []
}
