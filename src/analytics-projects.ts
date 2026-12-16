// Product analytics for owners' own apps (docs/site/analytics*.md): projects, the capture API's
// checks, and the counts and funnels the read API and /analytics show. Built on src/analytics/.
//
// A project is a private space the owner makes (at://<owner>/space/ai.languid.space.analytics/<id>),
// with the service's ops account as a member that writes the project's events, registry and rollups
// into its own repo there. The owner can read everything in it; nobody else can. A pointer to each
// project (owner, name, public key, space) is kept in the ops space, so the list rebuilds from the
// PDS on every start.
//
// The capture API mirrors PostHog's (POST /i/v0/e/ and /batch/ with a public project key), with
// Languid's rules: every event and property must be defined first, as closed types; distinct IDs are
// kept only as keyed pseudonyms; usage events need the person's consent, sent as `$consent: true`.

import crypto from 'node:crypto'
import { Analytics, type AnalyticsStore, type Batch, dayRange, definitionErrors, errText, eventFunnel, type EventType, type PropType, type Rollup, rkeyOf, type Series, series } from './analytics/index.ts'
import { ANALYTICS_NS } from './analytics-events.ts'
import { type Actor, SpaceRepo } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { formatSpaceUri } from './space-uri.ts'

export const PROJECT_SPACE_TYPE = 'ai.languid.space.analytics'
/** In the ops space: one pointer per project, keyed by its id. */
export const PROJECT_COLLECTION = 'ai.languid.analytics.project'
export const projectSpaceRef = (owner: string, id: string) => formatSpaceUri({ spaceDid: owner, spaceType: PROJECT_SPACE_TYPE, skey: id })

export interface Project {
  id: string
  owner: string
  name: string
  /** The public project key: write-only, safe to put in a web page. */
  key: string
  space: string
  createdAt: string
}

const SINCE = '2026-11-27T00:00:00Z'

/** The types every project has. PostHog's $pageview, with closed props only. */
export const BUILTIN_TYPES: EventType[] = [
  {
    name: '$pageview',
    description: 'Opened a page. Saved: the page as a pattern like /blog/:id, and the kind of device, browser and operating system.',
    class: 'usage',
    subject: 'pseudonym',
    props: {
      pathname: { type: 'route' },
      device_type: { type: 'enum', values: ['desktop', 'mobile', 'tablet'] },
      browser: { type: 'enum', values: ['chrome', 'firefox', 'safari', 'edge', 'opera', 'other'] },
      os: { type: 'enum', values: ['windows', 'macos', 'ios', 'android', 'linux', 'chromeos', 'other'] },
    },
    retentionDays: 90,
    since: SINCE,
  },
]
const BUILTIN = new Set(BUILTIN_TYPES.map((t) => t.name))

/** PostHog's own events, which its libraries send on their own: accepted and not saved. */
const IGNORED_EVENT = /^\$/
/** Properties read from an event and never saved as props. */
const PERSON_PROPS = new Set(['$set', '$set_once', '$unset', '$groups', '$anon_distinct_id', 'distinct_id', 'token', '$consent'])

export const MAX_BATCH_EVENTS = 1000
const RECENT = 50
const SEEN_MAX = 50
const FRESH_MS = 30_000
const MAX_AGE_MS = 31 * 86400_000
const MAX_AHEAD_MS = 10 * 60_000

/** One error, in PostHog's shape. */
export interface CaptureError {
  type: 'validation_error' | 'authentication_error'
  code: string
  detail: string
  attr?: string
}

/** One event as the capture API takes it. */
export interface CaptureInput {
  event?: unknown
  distinct_id?: unknown
  properties?: unknown
  timestamp?: unknown
}

/** What happened to one event lately, for the project's page: never a prop of a refused one. */
export interface RecentEvent {
  at: string
  event: string
  result: 'saved' | 'no-consent' | 'once' | 'ignored' | 'refused'
  detail?: string
  props?: Record<string, string | number | boolean>
}

/** An event the project hasn't defined, as seen in refused events: its name and its props' names, with a guessed type. */
export interface SeenEvent {
  name: string
  count: number
  lastAt: string
  props: Record<string, 'bool' | 'int' | 'enum' | 'route'>
}

const SEGMENT = /^(?:[a-z][a-z0-9-]{0,23}|:[a-z][a-z0-9]{0,15})$/
/**
 * A path or URL as a route template: the query and fragment go, and any part that isn't a short
 * lowercase word becomes :id, so names, emails and IDs in paths are never saved.
 */
export function routeOf(value: string): string {
  let path = value
  try {
    if (/^https?:\/\//i.test(value)) path = new URL(value).pathname
  } catch {
    return '/'
  }
  path = path.split(/[?#]/)[0]
  const parts = path.split('/').filter(Boolean).slice(0, 8).map((s) => {
    let p = s
    try {
      p = decodeURIComponent(s)
    } catch {
      p = s
    }
    return SEGMENT.test(p) ? p : ':id'
  })
  return `/${parts.join('/')}`
}

const NAME_OK = /^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,30}){0,3}$/
const PROP_OK = /^[a-z][a-zA-Z0-9_]{0,31}$/

/** An eventType record back into an EventType (props listed become a map), or undefined if it doesn't parse. */
export function typeFromRecord(v: unknown): EventType | undefined {
  const r = v as { name?: unknown; description?: unknown; class?: unknown; subject?: unknown; props?: unknown; retentionDays?: unknown; fold?: unknown; once?: unknown; since?: unknown }
  if (!r || typeof r.name !== 'string' || !Array.isArray(r.props)) return undefined
  const props: Record<string, PropType> = {}
  for (const p of r.props as { name?: unknown; type?: unknown; values?: unknown }[]) {
    if (typeof p?.name !== 'string' || typeof p.type !== 'string') return undefined
    props[p.name] = (p.type === 'enum' ? { type: 'enum', values: Array.isArray(p.values) ? p.values.map(String) : [] } : { type: p.type }) as PropType
  }
  const t: EventType = {
    name: r.name,
    description: String(r.description ?? ''),
    class: r.class as EventType['class'],
    subject: r.subject as EventType['subject'],
    props,
    retentionDays: Number(r.retentionDays),
    ...(r.fold === true ? { fold: true } : {}),
    ...(r.once === true ? { once: true } : {}),
    since: String(r.since ?? SINCE),
  }
  return definitionErrors(t).length ? undefined : t
}

/** Problems with an event type an owner defines for a project; empty when it's fine. */
export function projectTypeErrors(t: EventType): string[] {
  const out: string[] = []
  if (t.name?.startsWith('$')) out.push(`names starting with $ are kept for built-in events`)
  else if (!NAME_OK.test(t.name ?? '')) out.push(`name "${t.name}" must be lowercase words joined by dots or underscores, like signed_up or plan.upgraded`)
  if (t.subject === 'did') out.push('subject must be pseudonym or none')
  if (t.retentionDays > 400) out.push('events can be kept 400 days at most')
  for (const k of Object.keys(t.props ?? {})) if (!PROP_OK.test(k)) out.push(`property "${k}" must be a short lowercase word, like plan or signup_method`)
  return out.length ? out : definitionErrors(t)
}

interface Live {
  analytics: Analytics
  ready: Promise<void>
  recent: RecentEvent[]
  seen: Map<string, SeenEvent>
  freshAt: number
}

export interface ProjectsOptions {
  /** The ops space, where project pointers are kept. */
  ops: () => Promise<AnalyticsStore>
  /** The ops account, which writes into every project's space. */
  writer: () => Promise<Actor>
  /** Acts as an owner (to make or delete their project's space). */
  ownerActor: (did: string) => Promise<Actor>
  /** Pseudonyms are keyed from this and each project's id. */
  secret: string
  log: (line: string) => void
  clock?: () => number
  /** The writer's repo in a project's space (tests pass a fake). */
  repo?: (writer: Actor, space: string) => AnalyticsStore
}

export class Projects {
  private o: ProjectsOptions
  private clock: () => number
  private loading?: Promise<Map<string, Project>>
  /** The list once read, for known(). */
  private loaded?: Map<string, Project>
  private live = new Map<string, Live>()
  private writerActor?: Promise<Actor>

  constructor(o: ProjectsOptions) {
    this.o = o
    this.clock = o.clock ?? Date.now
  }

  /** Every project, read from the ops space once per process. */
  private all(): Promise<Map<string, Project>> {
    this.loading ??= (async () => {
      const ops = await this.o.ops()
      const map = new Map<string, Project>()
      for (const r of await ops.list<Project>(PROJECT_COLLECTION)) {
        const p = r.value
        if (p && typeof p.key === 'string' && typeof p.owner === 'string' && typeof p.space === 'string') map.set(r.rkey, { id: r.rkey, owner: p.owner, name: String(p.name ?? r.rkey), key: p.key, space: p.space, createdAt: String(p.createdAt ?? '') })
      }
      this.loaded = map
      return map
    })().catch((e: unknown) => {
      this.loading = undefined
      throw e
    })
    return this.loading
  }

  private writer(): Promise<Actor> {
    this.writerActor ??= this.o.writer().catch((e: unknown) => {
      this.writerActor = undefined
      throw e
    })
    return this.writerActor
  }

  async list(owner: string): Promise<Project[]> {
    return [...(await this.all()).values()].filter((p) => p.owner === owner).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /** The owner's project by id, or undefined. */
  async get(owner: string, id: string): Promise<Project | undefined> {
    const p = (await this.all()).get(id)
    return p && p.owner === owner ? p : undefined
  }

  async byKey(key: string): Promise<Project | undefined> {
    if (typeof key !== 'string' || !key.startsWith('lpk_')) return undefined
    const want = Buffer.from(key)
    for (const p of (await this.all()).values()) {
      const have = Buffer.from(p.key)
      if (have.length === want.length && crypto.timingSafeEqual(have, want)) return p
    }
    return undefined
  }

  /**
   * Whether the owner has a project, as far as this process has read (their agents get the analytics
   * tool). The first call starts reading the list and says no.
   */
  known(owner: string): boolean {
    if (!owner) return false
    if (!this.loaded) {
      this.all().catch((e) => this.o.log?.(`analytics projects: initial load failed: ${e instanceof Error ? e.message : e}`))
      return false
    }
    for (const p of this.loaded.values()) if (p.owner === owner) return true
    return false
  }

  /** Make a project: its space under the owner, the ops account as its writer, and a pointer in the ops space. */
  async create(owner: string, name: string): Promise<Project> {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!clean) throw new Error('Give the project a name.')
    if ((await this.list(owner)).length >= 20) throw new Error('You can have 20 projects at most. Delete one first.')
    const id = randomId()
    const space = projectSpaceRef(owner, id)
    const actor = await this.o.ownerActor(owner)
    const writer = await this.writer()
    try {
      await actor.call('com.atproto.space.createSpace', { body: { spaceType: PROJECT_SPACE_TYPE, skey: id, policy: { $type: 'com.atproto.memberspace.policy' } } })
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw e
    }
    await actor.call('com.atproto.memberspace.putMembers', {
      body: { space, members: [{ did: owner, read: true, write: true }, ...(writer.did === owner ? [] : [{ did: writer.did, read: true, write: true }])] },
    })
    const p: Project = { id, owner, name: clean, key: `lpk_${crypto.randomBytes(18).toString('base64url')}`, space, createdAt: new Date(this.clock()).toISOString() }
    await (await this.o.ops()).put(PROJECT_COLLECTION, id, { ...p })
    ;(await this.all()).set(id, p)
    await this.open(p).ready
    this.o.log(`analytics: ${owner} made project ${id}`)
    return p
  }

  /** Delete a project: its events, registry and pointer. */
  async remove(p: Project): Promise<void> {
    const live = this.live.get(p.id)
    live?.analytics.stop()
    this.live.delete(p.id)
    await (await this.o.ops()).delete(PROJECT_COLLECTION, p.id)
    ;(await this.all()).delete(p.id)
    try {
      const actor = await this.o.ownerActor(p.owner)
      await actor.call('com.atproto.space.deleteSpace', { body: { space: p.space } })
    } catch (e: unknown) {
      this.o.log(`analytics: project ${p.id}'s space not deleted: ${errText(e)}`)
    }
    this.o.log(`analytics: ${p.owner} deleted project ${p.id}`)
  }

  /** The project's analytics client, made on first use with the types saved in its space. */
  private open(p: Project): Live {
    let live = this.live.get(p.id)
    if (live) return live
    const repo: Promise<AnalyticsStore> = this.writer().then((w) => (this.o.repo ? this.o.repo(w, p.space) : new SpaceRepo(w, p.space)))
    // A failed open is tried again on the next use.
    repo.catch(() => this.live.get(p.id) === live && this.live.delete(p.id))
    const analytics = new Analytics({
      namespace: ANALYTICS_NS,
      store: () => repo,
      types: BUILTIN_TYPES,
      secret: `${this.o.secret}:analytics-project:${p.id}`,
      consent: () => false,
      ids: 'id',
      writer: 'capture',
      log: (line) => this.o.log(`${line} (project ${p.id})`),
      clock: this.clock,
    })
    const ready = (async () => {
      const store = await repo
      const custom = (await store.list(analytics.nsid.eventType)).map((r) => typeFromRecord(r.value)).filter((t): t is EventType => !!t && !BUILTIN.has(t.name))
      analytics.registry.replace([...BUILTIN_TYPES, ...custom])
      await analytics.seed()
      analytics.start()
    })()
    live = { analytics, ready, recent: [], seen: new Map(), freshAt: 0 }
    ready.catch((e: unknown) => {
      this.o.log(`analytics: project ${p.id} didn't open: ${errText(e)}`)
      if (this.live.get(p.id) === live) this.live.delete(p.id)
    })
    this.live.set(p.id, live)
    return live
  }

  private async ready(p: Project): Promise<Live> {
    const live = this.open(p)
    await live.ready
    return live
  }

  async types(p: Project): Promise<EventType[]> {
    return (await this.ready(p)).analytics.registry.list()
  }

  /** Define an event type, or change one. Throws with what's wrong. */
  async define(p: Project, t: EventType): Promise<void> {
    const errors = projectTypeErrors(t)
    if (errors.length) throw new Error(errors.join('; '))
    const live = await this.ready(p)
    const { analytics } = live
    const types = analytics.registry.list().filter((x) => x.name !== t.name)
    analytics.registry.replace([...types, t])
    await analytics.seed()
    live.seen.delete(t.name)
  }

  /** Stop accepting an event type. Its saved events and counts stay. */
  async undefine(p: Project, name: string): Promise<boolean> {
    if (BUILTIN.has(name)) throw new Error(`${name} is built in`)
    const { analytics } = await this.ready(p)
    if (!analytics.registry.get(name)) return false
    analytics.registry.replace(analytics.registry.list().filter((x) => x.name !== name))
    await (await analytics.store()).delete(analytics.nsid.eventType, rkeyOf(name))
    return true
  }

  /**
   * Take events for a project: check each, keep the good ones. Returns, per event, nothing when it
   * was taken (saved, or skipped for consent), or why it was refused.
   */
  async capture(p: Project, inputs: CaptureInput[]): Promise<{ accepted: number; ignored: number; rejected: { index: number; error: CaptureError }[]; skipped: { index: number; reason: 'no_consent' | 'once' }[] }> {
    const live = await this.ready(p)
    const { analytics } = live
    const now = this.clock()
    let accepted = 0
    let ignored = 0
    const rejected: { index: number; error: CaptureError }[] = []
    // Taken but not saved: a usage event without consent, or a once-per-person event seen before.
    const skipped: { index: number; reason: 'no_consent' | 'once' }[] = []
    const note = (e: RecentEvent) => {
      live.recent.unshift(e)
      if (live.recent.length > RECENT) live.recent.length = RECENT
    }
    inputs.forEach((input, index) => {
      const refuse = (code: string, detail: string, attr?: string) => {
        rejected.push({ index, error: { type: 'validation_error', code, detail, ...(attr ? { attr } : {}) } })
        note({ at: new Date(now).toISOString(), event: typeof input?.event === 'string' ? input.event.slice(0, 80) : '(none)', result: 'refused', detail })
      }
      if (!input || typeof input !== 'object') return refuse('invalid_payload', 'each event must be a JSON object')
      const event = input.event
      if (typeof event !== 'string' || !event) return refuse('invalid_payload', 'event is required: a name like signed_up', 'event')
      const props = input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties) ? (input.properties as Record<string, unknown>) : {}
      const distinct = typeof input.distinct_id === 'string' || typeof input.distinct_id === 'number' ? String(input.distinct_id) : typeof props.distinct_id === 'string' ? props.distinct_id : undefined
      const type = analytics.registry.get(event)
      if (!type) {
        if (IGNORED_EVENT.test(event)) {
          ignored++
          note({ at: new Date(now).toISOString(), event: event.slice(0, 80), result: 'ignored', detail: 'PostHog event Languid does not save' })
          return
        }
        this.sawUnknown(live, event, props, now)
        return refuse('unknown_event', `${event} isn't defined in this project. Define it on its page in Languid first; until then, these events aren't saved.`, 'event')
      }
      // PostHog's $ properties: the ones the type has (without the $) are kept, the rest dropped.
      const clean: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(props)) {
        if (PERSON_PROPS.has(k)) continue
        const name = k.startsWith('$') ? k.slice(1) : k
        if (k.startsWith('$') && !type.props[name]) continue
        clean[name] = v
      }
      if (type.props.pathname && clean.pathname === undefined && typeof props.$current_url === 'string') clean.pathname = props.$current_url
      for (const [k, t] of Object.entries(type.props)) if (t.type === 'route' && typeof clean[k] === 'string') clean[k] = routeOf(clean[k] as string)
      let at: string | undefined
      if (input.timestamp !== undefined) {
        const t = typeof input.timestamp === 'string' || typeof input.timestamp === 'number' ? new Date(input.timestamp).getTime() : NaN
        if (!Number.isFinite(t)) return refuse('invalid_payload', 'timestamp must be an ISO 8601 date', 'timestamp')
        if (t < now - MAX_AGE_MS || t > now + MAX_AHEAD_MS) return refuse('invalid_payload', 'timestamp must be within the last 31 days', 'timestamp')
        at = new Date(t).toISOString()
      }
      const problem = analytics.problem(event, distinct, clean)
      if (problem) {
        const attr = /needs a distinct_id/.test(problem) ? 'distinct_id' : undefined
        return refuse(attr ? 'missing_distinct_id' : 'invalid_property', problem.replace(/ has no prop /, ' has no property '), attr)
      }
      const r = analytics.track(event, distinct, clean, { consent: props.$consent === true, ...(at ? { at } : {}) })
      if (!r.ok) return refuse('invalid_property', r.reason)
      accepted++
      if (r.dropped === 'consent' || r.dropped === 'once') skipped.push({ index, reason: r.dropped === 'consent' ? 'no_consent' : 'once' })
      const shown: Record<string, string | number | boolean> = {}
      for (const [k, v] of Object.entries(clean)) if (type.props[k] && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) shown[k] = v
      note({ at: at ?? new Date(now).toISOString(), event, result: r.dropped === 'consent' ? 'no-consent' : r.dropped === 'once' ? 'once' : 'saved', props: shown })
    })
    return { accepted, ignored, rejected, skipped }
  }

  /** Note an event the project hasn't defined: its name and its props' names, for the page's Define form. */
  private sawUnknown(live: Live, event: string, props: Record<string, unknown>, now: number) {
    if (!NAME_OK.test(event)) return
    let s = live.seen.get(event)
    if (!s) {
      if (live.seen.size >= SEEN_MAX) return
      s = { name: event, count: 0, lastAt: '', props: {} }
      live.seen.set(event, s)
    }
    s.count++
    s.lastAt = new Date(now).toISOString()
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('$') || PERSON_PROPS.has(k) || !PROP_OK.test(k) || Object.keys(s.props).length >= 8) continue
      s.props[k] = typeof v === 'boolean' ? 'bool' : Number.isSafeInteger(v) ? 'int' : typeof v === 'string' && v.startsWith('/') ? 'route' : 'enum'
    }
  }

  /** What happened to the project's latest events (in this process), newest first. */
  async recent(p: Project): Promise<RecentEvent[]> {
    return [...(await this.ready(p)).recent]
  }

  /** Events the project was sent and hasn't defined, most seen first. */
  async seen(p: Project): Promise<SeenEvent[]> {
    return [...(await this.ready(p)).seen.values()].sort((a, b) => b.count - a.count)
  }

  /** Write what's waiting and count it, at most every 30 seconds per project, so reads are current. */
  private async fresh(live: Live) {
    if (this.clock() - live.freshAt < FRESH_MS) return
    live.freshAt = this.clock()
    await live.analytics.flush({ rollup: true })
  }

  /** One event's counts per day over the last `days`, split by a prop; and every type's total. */
  async trends(p: Project, q: { event?: string; days?: number; split?: string }): Promise<{ event: string; days: number; split?: string; series: Series; totals: Record<string, number>; types: EventType[] }> {
    const live = await this.ready(p)
    await this.fresh(live)
    const { analytics } = live
    const types = analytics.registry.list()
    const type = analytics.registry.get(q.event ?? '') ?? types.find((t) => !BUILTIN.has(t.name)) ?? types[0]
    const days = Math.min(Math.max(Math.trunc(q.days ?? 30) || 30, 1), 400)
    const split = q.split && type.props[q.split] && type.props[q.split].type !== 'int' && type.props[q.split].type !== 'duration' ? q.split : undefined
    const range = dayRange(new Date(this.clock()).toISOString().slice(0, 10), days)
    const store = await analytics.store()
    const rollups = (await store.list<Rollup>(analytics.nsid.rollup)).map((r) => r.value).filter((r) => r.day >= range[0])
    const totals: Record<string, number> = {}
    for (const r of rollups) totals[r.type] = (totals[r.type] ?? 0) + r.total
    return { event: type.name, days, ...(split ? { split } : {}), series: series(rollups, type.name, range, split), totals, types }
  }

  /** How many people did each step, in order, over the last `days` (from saved events). */
  async funnel(p: Project, q: { steps: string[]; days?: number }): Promise<{ steps: { event: string; count: number }[]; days: number }> {
    const live = await this.ready(p)
    await this.fresh(live)
    const { analytics } = live
    const steps = q.steps.filter((s) => analytics.registry.get(s)).slice(0, 10)
    const days = Math.min(Math.max(Math.trunc(q.days ?? 30) || 30, 1), 90)
    const from = dayRange(new Date(this.clock()).toISOString().slice(0, 10), days)[0]
    const store = await analytics.store()
    const events = (await store.list<Batch>(analytics.nsid.eventBatch)).filter((b) => b.value.day >= from).flatMap((b) => b.value.events ?? [])
    const counts = eventFunnel(events, steps)
    return { steps: steps.map((event, i) => ({ event, count: counts[i] })), days }
  }

  /** Write every project's waiting events (on shutdown). */
  async flushAll(): Promise<void> {
    await Promise.all([...this.live.values()].map((l) => l.analytics.flush({ final: true }).catch((e) => this.o.log?.(`analytics projects: flush failed: ${e instanceof Error ? e.message : e}`))))
  }
}

/** The product_analytics tool's answer (src/tools.ts), as text for an agent. */
export async function analyticsReport(projects: Projects, owner: string, input: Record<string, unknown>): Promise<string> {
  const list = await projects.list(owner)
  if (!list.length) return 'Your principal has no analytics projects. They can make one at /analytics in Languid.'
  const report = typeof input.report === 'string' ? input.report : 'projects'
  const days = typeof input.days === 'number' ? input.days : undefined
  const want = typeof input.project === 'string' ? input.project.trim().toLowerCase() : ''
  if (report === 'projects') {
    const out: string[] = []
    for (const p of list) {
      const t = await projects.trends(p, { days: days ?? 30 })
      out.push(`Project ${p.name} (id ${p.id}), totals for the last ${t.days} days:`)
      for (const x of t.types) out.push(`- ${x.name}: ${t.totals[x.name] ?? 0} (${x.class === 'usage' ? 'with consent only' : 'always saved'}; ${x.description}${Object.keys(x.props).length ? ` Properties: ${Object.entries(x.props).map(([k, v]) => `${k} ${v.type === 'enum' ? `(${v.values.join('|')})` : `(${v.type})`}`).join(', ')}.` : ''})`)
    }
    return out.join('\n')
  }
  const p = want ? list.find((x) => x.id === want || x.name.toLowerCase() === want) : list.length === 1 ? list[0] : undefined
  if (!p) return `Name a project: ${list.map((x) => `${x.name} (${x.id})`).join(', ')}`
  if (report === 'trends') {
    const event = typeof input.event === 'string' ? input.event : undefined
    const t = await projects.trends(p, { event, days: days ?? 30, split: typeof input.split === 'string' ? input.split : undefined })
    if (event && t.event !== event) return `${p.name} has no event ${event}. Its events: ${t.types.map((x) => x.name).join(', ')}`
    const lines = t.series.rows.filter((r) => r.total).map((r) => `${r.day}: ${r.total} events, ${r.unique} people${t.split ? ` (${Object.entries(r.split).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`)
    return `${t.event} in ${p.name}, last ${t.days} days (UTC; days with none left out):\n${lines.join('\n') || 'No events.'}`
  }
  if (report === 'funnel') {
    const steps = Array.isArray(input.steps) ? input.steps.filter((s): s is string => typeof s === 'string') : []
    if (steps.length < 2) return 'Give two steps or more, in order.'
    const f = await projects.funnel(p, { steps, days })
    if (f.steps.length < steps.length) return `Not events in ${p.name}: ${steps.filter((s) => !f.steps.some((x) => x.event === s)).join(', ')}`
    return `Funnel in ${p.name}, last ${f.days} days:\n${f.steps.map((s, i) => `${i + 1}. ${s.event}: ${s.count} people${i ? ` (${f.steps[i - 1].count ? Math.round((s.count / f.steps[i - 1].count) * 100) : 0}% of the step before)` : ''}`).join('\n')}`
  }
  return 'report must be projects, trends or funnel'
}

const ID = 'abcdefghijklmnopqrstuvwxyz234567'
/** A project id: 10 lowercase letters and digits, a valid space key. */
function randomId(): string {
  const bytes = crypto.randomBytes(10)
  let out = ''
  for (const b of bytes) out += ID[b % 32]
  return /^[a-z]/.test(out) ? out : `p${out.slice(1)}`
}
