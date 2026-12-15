// track(): checks an event against the registry, maps its subject, checks consent, folds repeats,
// and writes events in batches to the app's private space. Best effort: an event that can't be
// written is logged and dropped, never an error for the caller.
//
// Subjects: an essential event keeps the DID (the operator may need to help that person); a usage
// event gets a keyed pseudonym, HMAC-SHA256(DID) with a key derived from the app's secret, so changing
// the secret unlinks every past pseudonym; a type with subject none keeps nobody.
//
// Batches: one record per UTC day per write, every 30 seconds or once 200 events wait, and on
// shutdown. A folded event is held until its five minutes are up (or shutdown) and written once with
// its count.

import { createHmac } from 'node:crypto'
import { type Collections, collections, errText, type EventType, noop, type PropValue, Registry, rkeyOf, typeRecord } from './registry.ts'
import { dropped } from '../dropped.ts'
import { type AnalyticsStore, RollupStep } from './rollup.ts'

const FLUSH_MS = 30_000
const MAX_BATCH = 200
const FOLD_MS = 5 * 60_000
/** Events kept in memory while the space can't be reached, at most. */
const MAX_PENDING = 5000
const ROLLUP_EVERY_MS = 3600_000

/** One event as stored in a batch. */
export interface StoredEvent {
  type: string
  subject?: string
  props: Record<string, PropValue>
  at: string
  count?: number
  lastAt?: string
}

export interface Batch {
  writer: string
  day: string
  events: StoredEvent[]
  createdAt: string
}

export type TrackResult = { ok: true; dropped?: 'consent' | 'once' } | { ok: false; reason: string }

export interface AnalyticsOptions {
  /** The lexicon namespace: ai.languid.analytics. */
  namespace: string
  /** The app's private space, opened on demand. */
  store: () => Promise<AnalyticsStore>
  types: EventType[]
  /** Pseudonyms are keyed from this; keep it secret and stable. */
  secret: string
  /** Whether a person agreed to usage events (track's `consent` option, when given, wins). */
  consent: (did: string) => boolean
  /**
   * What identifies a person: a DID (Languid's own events), or any ID an app gives (`id`, an app's
   * distinct ID), which is only ever kept as its pseudonym.
   */
  ids?: 'did' | 'id'
  /** Names this process in its batches. */
  writer?: string
  log?: (line: string) => void
  clock?: () => number
}

/** HMAC-SHA256 key for pseudonyms, derived from the app's secret so it's never the secret itself. */
export const pseudonymKey = (secret: string) => createHmac('sha256', secret).update('analytics pseudonym v1').digest()

/** A person's pseudonym: 128 bits of HMAC-SHA256(key, DID), hex. The same DID always gives the same one. */
export const pseudonym = (key: Buffer, did: string) => createHmac('sha256', key).update(did).digest('hex').slice(0, 32)

export class Analytics {
  readonly registry: Registry
  readonly nsid: Collections
  readonly rollups: RollupStep
  private opts: AnalyticsOptions
  private key: Buffer
  private clock: () => number
  private log: (line: string) => void
  private pending: StoredEvent[] = []
  /** Folded events still in their five minutes, by type, subject and props. */
  private folding = new Map<string, StoredEvent>()
  /** Subjects already seen for each once type (from firstSeen, and this process). */
  private seen = new Map<string, Set<string>>()
  private warned = new Set<string>()
  /** Events whose write failed once already. */
  private retried = new WeakSet<StoredEvent>()
  private timer?: ReturnType<typeof setInterval>
  private flushing: Promise<void> = Promise.resolve()
  private lastRollup = 0

  constructor(opts: AnalyticsOptions) {
    this.opts = opts
    this.registry = new Registry(opts.types)
    this.nsid = collections(opts.namespace)
    this.key = pseudonymKey(opts.secret)
    this.clock = opts.clock ?? Date.now
    this.log = opts.log ?? noop
    this.rollups = new RollupStep({ store: opts.store, registry: this.registry, nsid: this.nsid, log: this.log, clock: this.clock })
  }

  /** The app's space, where events, rollups and the registry are kept. */
  store(): Promise<AnalyticsStore> {
    return this.opts.store()
  }

  /** Write every 30 seconds, and roll up hourly (the service calls this; tests flush by hand). */
  start() {
    // The first rollup a minute after boot, not at once: boot has enough to do.
    this.lastRollup = this.clock() - ROLLUP_EVERY_MS + 60_000
    this.timer ??= setInterval(() => void this.flush(), FLUSH_MS)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** Check an event against the registry without recording it: the reason it would be refused, or undefined. */
  problem(name: string, did: string | undefined, props: Record<string, unknown> = {}): string | undefined {
    const checked = this.registry.check(name, props)
    if (!checked.ok) return checked.reason
    if ((checked.type.subject !== 'none' || checked.type.class === 'usage') && !this.validId(did)) return this.idProblem(name)
  }

  private validId(id: string | undefined): id is string {
    if (typeof id !== 'string') return false
    return this.opts.ids === 'id' ? id.length > 0 && id.length <= 200 : id.startsWith('did:')
  }

  private idProblem(name: string) {
    return this.opts.ids === 'id' ? `${name} needs a distinct_id of 1 to 200 characters` : `${name} needs the person's DID`
  }

  /**
   * Record an event. Never throws; says why when it refuses or drops one. `at` is when it happened
   * (now when absent); `consent` says whether the person agreed to usage events, in place of the
   * service-wide check.
   */
  track(name: string, did: string | undefined, props: Record<string, unknown> = {}, opts: { at?: string; consent?: boolean } = {}): TrackResult {
    try {
      const checked = this.registry.check(name, props)
      if (!checked.ok) return this.refuse(checked.reason)
      const { type } = checked
      if (type.subject !== 'none' || type.class === 'usage') {
        if (!this.validId(did)) return this.refuse(this.idProblem(name))
      }
      if (type.class === 'usage' && !(opts.consent ?? this.opts.consent(did!))) return { ok: true, dropped: 'consent' }
      // An app's IDs are never kept as given: a type with subject did keeps the pseudonym too.
      const subject = type.subject === 'did' && this.opts.ids !== 'id' ? did : type.subject !== 'none' ? pseudonym(this.key, did!) : undefined
      if (type.once) {
        let s = this.seen.get(name)
        if (!s) this.seen.set(name, (s = new Set()))
        if (s.has(subject!)) return { ok: true, dropped: 'once' }
        s.add(subject!)
      }
      const t = opts.at ? Date.parse(opts.at) : this.clock()
      if (!Number.isFinite(t)) return this.refuse(`${name}: timestamp must be an ISO date`)
      const at = new Date(t).toISOString()
      const ev: StoredEvent = { type: name, ...(subject ? { subject } : {}), props: checked.props, at }
      if (type.fold) {
        const key = `${name}|${subject ?? ''}|${JSON.stringify(Object.entries(checked.props).sort())}`
        const open = this.folding.get(key)
        // Same UTC day too: a batch holds one day.
        if (open && t - Date.parse(open.at) < FOLD_MS && open.at.slice(0, 10) === at.slice(0, 10)) {
          open.count = (open.count ?? 1) + 1
          open.lastAt = at
          return { ok: true }
        }
        if (open) this.push(open)
        this.folding.set(key, ev)
        return { ok: true }
      }
      this.push(ev)
      return { ok: true }
    } catch (e: unknown) {
      return this.refuse(`track failed: ${errText(e)}`)
    }
  }

  private push(ev: StoredEvent) {
    this.pending.push(ev)
    if (this.pending.length > MAX_PENDING) this.pending.splice(0, this.pending.length - MAX_PENDING)
    if (this.pending.length >= MAX_BATCH && this.timer) void this.flush()
  }

  private refuse(reason: string): TrackResult {
    if (!this.warned.has(reason)) {
      // An app's events come from anywhere: the reasons logged once each stay bounded.
      if (this.warned.size >= 1000) this.warned.clear()
      this.warned.add(reason)
      this.log(`analytics: refused: ${reason}`)
    }
    return { ok: false, reason }
  }

  /** Write the registry's types into the space (those that differ), and load who has each once event. */
  async seed(): Promise<void> {
    try {
      const store = await this.opts.store()
      const have = new Map((await store.list(this.nsid.eventType)).map((r) => [r.rkey, JSON.stringify(r.value)]))
      for (const t of this.registry.list()) {
        const rec = typeRecord(t)
        const before = have.get(rkeyOf(t.name))
        if (before && sameRecord(before, rec)) continue
        await store.put(this.nsid.eventType, rkeyOf(t.name), rec)
      }
      for (const t of this.registry.list().filter((t) => t.once)) {
        const r = await store.get<{ subjects?: { subject: string }[] }>(this.nsid.firstSeen, rkeyOf(t.name))
        const s = this.seen.get(t.name) ?? new Set<string>()
        for (const f of r?.value?.subjects ?? []) s.add(f.subject)
        this.seen.set(t.name, s)
      }
    } catch (e: unknown) {
      this.log(`analytics: couldn't seed the registry: ${errText(e)}`)
    }
  }

  /**
   * Write what's waiting, then roll up if an hour has passed. `final` (shutdown) also writes folded
   * events still in their five minutes. Resolves once written or dropped.
   */
  flush(opts: { final?: boolean; rollup?: boolean } = {}): Promise<void> {
    const run = this.flushing.then(async () => {
      const t = this.clock()
      for (const [k, ev] of this.folding) {
        if (opts.final || t - Date.parse(ev.at) >= FOLD_MS || ev.at.slice(0, 10) !== new Date(t).toISOString().slice(0, 10)) {
          this.pending.push(ev)
          this.folding.delete(k)
        }
      }
      const events = this.pending.splice(0)
      if (events.length) await this.write(events)
      const due = opts.rollup ?? (!opts.final && t - this.lastRollup >= ROLLUP_EVERY_MS)
      if (due) {
        this.lastRollup = t
        await this.rollups.run().catch((e: unknown) => this.log(`analytics: rollup failed: ${errText(e)}`))
      }
    })
    this.flushing = run.catch((e) => dropped('an analytics flush that failed: its events are tried again on the next flush', e))
    return this.flushing
  }

  private async write(events: StoredEvent[]) {
    let store: AnalyticsStore
    try {
      store = await this.opts.store()
    } catch (e: unknown) {
      // Kept for the next try, up to the cap.
      this.pending.unshift(...events.slice(-MAX_PENDING))
      // A store that's off for good (OpsSpaceOff, which logged it once) isn't logged again on every try.
      if (!(e as { permanent?: boolean } | undefined)?.permanent) this.log(`analytics: ${events.length} event(s) waiting, space unavailable: ${errText(e)}`)
      return
    }
    const byDay = new Map<string, StoredEvent[]>()
    for (const ev of events) {
      const day = ev.at.slice(0, 10)
      const list = byDay.get(day) ?? []
      list.push(ev)
      byDay.set(day, list)
    }
    for (const [day, list] of byDay) {
      for (let i = 0; i < list.length; i += MAX_BATCH) {
        const batch: Batch = { writer: this.opts.writer ?? 'service', day, events: list.slice(i, i + MAX_BATCH), createdAt: new Date(this.clock()).toISOString() }
        try {
          await store.put(this.nsid.eventBatch, tidAt(this.clock()), { ...batch })
        } catch (e: unknown) {
          // Tried once more with the next write, then dropped.
          const again = batch.events.filter((ev) => !this.retried.has(ev))
          for (const ev of again) this.retried.add(ev)
          this.pending.unshift(...again)
          this.log(`analytics: ${batch.events.length} event(s) not written${again.length ? ', trying again shortly' : ''}: ${errText(e)}`)
        }
      }
    }
  }
}

const sameRecord = (json: string, rec: Record<string, unknown>) => {
  const { $type: _, ...rest } = JSON.parse(json)
  return JSON.stringify(rest) === JSON.stringify(rec)
}

const S32 = '234567abcdefghijklmnopqrstuvwxyz'
let lastTid = 0n
const clockId = BigInt(Math.floor(Math.random() * 1024))
/** A TID record key for `ms` (monotonic in this process), so batch keys sort by when they were written. */
export function tidAt(ms: number): string {
  let us = BigInt(Math.floor(ms)) * 1000n
  if (us <= lastTid) us = lastTid + 1n
  lastTid = us
  let n = (us << 10n) | clockId
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
}
