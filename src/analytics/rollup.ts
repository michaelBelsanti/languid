// The rollup step: daily counts per event type, written back into the same space, and retention.
//
// Each run reads the batches written since the last one (the space's op log since a saved rev, or
// every batch when there's no rev or the log no longer reaches back), and adds them into the day's
// rollup records: total, unique subjects, and counts by prop value. Once-per-subject types also keep
// firstSeen records (who had it first, and when), which funnels read and which drop repeats.
//
// A rollup keeps short hashes of the day's subjects while the day is open, so a late batch still
// counts each subject once, and drops them when the day closes, two days later. After that it holds
// only counts. Once a day, events past their type's retention are deleted from batches (a batch
// that loses some is rewritten, marked pruned, and not counted again), and old firstSeen entries go.
//
// Rebuildable: rebuild() recomputes every day that still has batches from those batches alone, and
// leaves rollups of older days as they were.

import { createHash } from 'node:crypto'
import type { Batch } from './client.ts'
import { type Collections, errText, type EventType, type Registry, rkeyOf } from './registry.ts'

/** What the step needs of a space (SpaceRepo fits). */
export interface AnalyticsStore {
  put(collection: string, rkey: string, record: Record<string, unknown>): Promise<unknown>
  get<T = unknown>(collection: string, rkey: string): Promise<{ value: T } | null>
  delete(collection: string, rkey: string): Promise<void>
  list<T = unknown>(collection: string): Promise<{ rkey: string; value: T }[]>
  opsSince?(since: string, opts?: { max?: number }): Promise<{ ops: { rev: string; collection: string; rkey: string; cid: string | null; prev?: string | null; value?: unknown }[]; complete: boolean }>
  latestCommit?(): Promise<{ rev: string }>
}

export interface Rollup {
  day: string
  type: string
  total: number
  uniqueSubjects: number
  counts: { prop: string; value: string; n: number }[]
  sums?: { prop: string; sum: number }[]
  subjects?: string[]
  closed?: boolean
  updatedAt: string
}

export interface FirstSeen {
  type: string
  subjects: { subject: string; at: string }[]
  updatedAt: string
}

interface StepState {
  cursor?: string
  lastPrune?: string
  updatedAt: string
}

const DAY_MS = 86400_000
/** Days a rollup stays open (keeps subject hashes) after its day. */
const OPEN_DAYS = 2
/** Distinct values counted per prop per day; the rest count as "other". */
const MAX_VALUES = 100
/** Ops read in one run at most; past it, a full rebuild. */
const MAX_OPS = 50_000

export const rollupKey = (day: string, type: string) => `${day}_${rkeyOf(type)}`
const subjectHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export class RollupStep {
  private o: { store: () => Promise<AnalyticsStore>; registry: Registry; nsid: Collections; log: (line: string) => void; clock: () => number }
  private running?: Promise<{ batches: number; rebuilt: boolean }>

  constructor(o: RollupStep['o']) {
    this.o = o
  }

  /** One run: new batches into rollups, and once a day retention. One at a time. */
  run(): Promise<{ batches: number; rebuilt: boolean }> {
    this.running ??= this.step().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async step(): Promise<{ batches: number; rebuilt: boolean }> {
    const { nsid } = this.o
    const store = await this.o.store()
    const state: StepState = (await store.get<StepState>(nsid.state, 'self'))?.value ?? { updatedAt: '' }
    let batches: Batch[] | undefined
    let cursor = state.cursor
    if (state.cursor && store.opsSince) {
      try {
        const r = await store.opsSince(state.cursor, { max: MAX_OPS })
        if (r.complete) {
          // A rewrite (pruned, or an update) was counted when it was made.
          const ops = r.ops.filter((op) => op.rev !== state.cursor)
          batches = ops.filter((op) => op.collection === nsid.eventBatch && op.cid && !op.prev && op.value && !(op.value as { pruned?: boolean }).pruned).map((op) => op.value as Batch)
          if (ops.length) cursor = ops[ops.length - 1].rev
        } else this.o.log('analytics: too many new ops since the last rollup; rebuilding')
      } catch (e: unknown) {
        this.o.log(`analytics: op log unreadable since ${state.cursor} (${errText(e)}); rebuilding`)
      }
    }
    let rebuilt = false
    let count = 0
    if (batches) {
      await this.apply(store, batches)
      count = batches.length
    } else {
      const r = await this.rebuildWith(store)
      cursor = r.cursor
      count = r.batches
      rebuilt = true
    }
    const now = this.o.clock()
    let lastPrune = state.lastPrune
    if (!lastPrune || now - Date.parse(lastPrune) >= DAY_MS) {
      await this.prune(store)
      lastPrune = new Date(now).toISOString()
    }
    await store.put(nsid.state, 'self', { ...(cursor ? { cursor } : {}), ...(lastPrune ? { lastPrune } : {}), updatedAt: new Date(now).toISOString() })
    return { batches: count, rebuilt }
  }

  /** Recompute every day that still has batches, from the batches alone. Older days' rollups stay. */
  async rebuild(): Promise<{ batches: number }> {
    const store = await this.o.store()
    const r = await this.rebuildWith(store)
    const prev = (await store.get<StepState>(this.o.nsid.state, 'self'))?.value
    await store.put(this.o.nsid.state, 'self', { ...(r.cursor ? { cursor: r.cursor } : {}), ...(prev?.lastPrune ? { lastPrune: prev.lastPrune } : {}), updatedAt: new Date(this.o.clock()).toISOString() })
    return { batches: r.batches }
  }

  private async rebuildWith(store: AnalyticsStore): Promise<{ cursor?: string; batches: number }> {
    const { nsid } = this.o
    // The rev first: a batch written while listing is read again next run, never missed.
    const commit = store.latestCommit ? await store.latestCommit().catch((e) => {
      console.warn(`analytics rollup: latestCommit failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    }) : undefined
    const batches = (await store.list<Batch>(nsid.eventBatch)).map((r) => r.value)
    const days = new Set(batches.map((b) => b.day))
    const earliest = [...days].sort()[0]
    // firstSeen: keep what's older than every batch still kept, replay the rest.
    for (const t of this.o.registry.list().filter((t) => t.once)) {
      const r = await store.get<FirstSeen>(nsid.firstSeen, rkeyOf(t.name))
      if (!r) continue
      const keep = earliest ? r.value.subjects.filter((s) => s.at.slice(0, 10) < earliest) : r.value.subjects
      await store.put(nsid.firstSeen, rkeyOf(t.name), { ...r.value, subjects: keep, updatedAt: new Date(this.o.clock()).toISOString() })
    }
    for (const r of await store.list<Rollup>(nsid.rollup)) if (days.has(r.value.day)) await store.delete(nsid.rollup, r.rkey)
    await this.apply(store, batches)
    return { ...(commit ? { cursor: commit.rev } : {}), batches: batches.length }
  }

  /** Add batches into the rollups and firstSeen records. */
  private async apply(store: AnalyticsStore, batches: Batch[]) {
    if (!batches.length) return
    const { nsid, registry } = this.o
    const now = this.o.clock()
    const events = batches.flatMap((b) => b.events ?? []).filter((e) => e && typeof e.type === 'string' && typeof e.at === 'string')
    events.sort((a, b) => a.at.localeCompare(b.at))
    const firsts = new Map<string, { rec: FirstSeen; by: Map<string, string>; changed: boolean }>()
    const firstOf = async (t: EventType) => {
      let f = firsts.get(t.name)
      if (!f) {
        const rec = (await store.get<FirstSeen>(nsid.firstSeen, rkeyOf(t.name)))?.value ?? { type: t.name, subjects: [], updatedAt: '' }
        f = { rec, by: new Map(rec.subjects.map((s) => [s.subject, s.at])), changed: false }
        firsts.set(t.name, f)
      }
      return f
    }
    const rollups = new Map<string, { r: Rollup; subjects: Set<string> }>()
    const rollupOf = async (day: string, type: string) => {
      const key = rollupKey(day, type)
      let x = rollups.get(key)
      if (!x) {
        const r = (await store.get<Rollup>(nsid.rollup, key))?.value ?? { day, type, total: 0, uniqueSubjects: 0, counts: [], updatedAt: '' }
        x = { r: { ...r, counts: [...(r.counts ?? [])], ...(r.sums ? { sums: [...r.sums] } : {}) }, subjects: new Set(r.subjects ?? []) }
        rollups.set(key, x)
      }
      return x
    }
    for (const e of events) {
      const t = registry.get(e.type)
      // A type no longer in the registry still counts, without props.
      if (t?.once && e.subject) {
        const f = await firstOf(t)
        if (f.by.has(e.subject)) continue
        f.by.set(e.subject, e.at)
        f.changed = true
      }
      const day = e.at.slice(0, 10)
      const x = await rollupOf(day, e.type)
      const n = Number.isSafeInteger(e.count) && e.count! > 0 ? e.count! : 1
      x.r.total += n
      if (e.subject) {
        const h = subjectHash(e.subject)
        if (x.r.closed) {
          // Closed: the hashes are gone, so a late subject can only be guessed new.
          if (!x.subjects.has(h)) x.r.uniqueSubjects++
          x.subjects.add(h)
        } else if (!x.subjects.has(h)) {
          x.subjects.add(h)
          x.r.uniqueSubjects = x.subjects.size
        }
      }
      for (const [prop, p] of Object.entries(t?.props ?? {})) {
        const v = e.props?.[prop]
        if (v === undefined) continue
        if (p.type === 'int' || p.type === 'duration') {
          const sums = (x.r.sums ??= [])
          const s = sums.find((s) => s.prop === prop)
          if (s) s.sum += Number(v) * n
          else sums.push({ prop, sum: Number(v) * n })
          continue
        }
        let value = String(v)
        const ofProp = x.r.counts.filter((c) => c.prop === prop)
        if (!ofProp.some((c) => c.value === value) && ofProp.length >= MAX_VALUES) value = 'other'
        const c = x.r.counts.find((c) => c.prop === prop && c.value === value)
        if (c) c.n += n
        else x.r.counts.push({ prop, value, n })
      }
    }
    const closeBefore = dayOf(now - OPEN_DAYS * DAY_MS)
    const at = new Date(now).toISOString()
    for (const { r, subjects } of rollups.values()) {
      await store.put(nsid.rollup, rollupKey(r.day, r.type), closedOrOpen({ ...r, updatedAt: at }, subjects, closeBefore))
    }
    for (const f of firsts.values()) {
      if (!f.changed) continue
      const subjects = [...f.by].map(([subject, at]) => ({ subject, at })).sort((a, b) => a.at.localeCompare(b.at))
      await store.put(nsid.firstSeen, rkeyOf(f.rec.type), { type: f.rec.type, subjects, updatedAt: at })
    }
  }

  /** Delete events past retention, close old rollups, and drop old firstSeen entries. */
  private async prune(store: AnalyticsStore) {
    const { nsid, registry, log } = this.o
    const now = this.o.clock()
    const cutoff = (type: string) => dayOf(now - (registry.get(type)?.retentionDays ?? 90) * DAY_MS)
    let deleted = 0
    let dropped = 0
    for (const r of await store.list<Batch & { pruned?: boolean }>(nsid.eventBatch)) {
      const events = r.value.events ?? []
      const keep = events.filter((e) => r.value.day >= cutoff(e.type))
      if (keep.length === events.length) continue
      if (!keep.length) {
        await store.delete(nsid.eventBatch, r.rkey)
        deleted++
      } else {
        await store.put(nsid.eventBatch, r.rkey, { ...r.value, events: keep, pruned: true })
        dropped += events.length - keep.length
      }
    }
    for (const t of registry.list().filter((t) => t.once)) {
      const r = await store.get<FirstSeen>(nsid.firstSeen, rkeyOf(t.name))
      if (!r) continue
      const keep = r.value.subjects.filter((s) => s.at.slice(0, 10) >= cutoff(t.name))
      if (keep.length !== r.value.subjects.length) await store.put(nsid.firstSeen, rkeyOf(t.name), { ...r.value, subjects: keep, updatedAt: new Date(now).toISOString() })
    }
    const closeBefore = dayOf(now - OPEN_DAYS * DAY_MS)
    for (const r of await store.list<Rollup>(nsid.rollup)) {
      if (r.value.closed || r.value.day >= closeBefore) continue
      await store.put(nsid.rollup, r.rkey, closedOrOpen(r.value, new Set(), closeBefore))
    }
    if (deleted || dropped) log(`analytics: pruned ${deleted} batch(es) and ${dropped} event(s) past retention`)
  }
}

/** A rollup as written: with its subject hashes while open, counts only once closed. */
function closedOrOpen(r: Rollup, subjects: Set<string>, closeBefore: string): Record<string, unknown> {
  const { subjects: _, closed: __, ...rest } = r
  if (r.closed || r.day < closeBefore) return { ...rest, closed: true }
  return { ...rest, subjects: [...subjects] }
}
