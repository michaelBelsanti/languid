// What each owner's model calls used: tokens and cost, by day, agent and model, and their latest calls.
//
// Every call through `meteredModels` ends here, on the service's keys or the owner's own. A call is
// added to a day's total for its agent and model, so the record stays small however many calls there
// are: about a row per agent, model and day. The latest calls are kept as they were, for the Usage
// page's list. Days older than USAGE_DAYS are dropped.
//
// On the service, usage lives in `usage.sqlite` beside state.json (Cameron, 2026-12-09): one row per
// owner, written on each call, so a call no longer rewrites the whole state file. Without an open
// book (the CLI, most tests) it stays in `state.usage` as before.

import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { State } from './state.ts'
import type { RunKind, RunRecord, RunTally } from './runs.ts'
import type { StateView } from './state-access.ts'
import { canonicalModelId } from './model-aliases.ts'

/**
 * Why a charge happened, as the Usage page groups it. Every charge has one: a run sets it from its
 * kind, and work outside a run (summaries of quiet chats, titles, Home's suggestions, checks, apps)
 * sets its own. `other` is only for calls nothing tagged.
 */
export const USAGE_SOURCES = ['before', 'chat', 'discord', 'telegram', 'task', 'machine', 'schedule', 'pi', 'compaction', 'idle', 'title', 'backfill', 'home', 'auto', 'voice', 'search', 'api', 'eval', 'other'] as const
export type UsageSource = (typeof USAGE_SOURCES)[number]

/** Sources that spend with nobody chatting: what a Machine, a schedule or Languid did on its own. */
export const UNATTENDED: ReadonlySet<UsageSource> = new Set(['machine', 'schedule', 'idle', 'backfill'])

/** Sources started by a message from outside Languid, which may be someone other than the owner. */
export const CHANNELS: ReadonlySet<UsageSource> = new Set(['discord', 'telegram'])

/** A run's source, from its kind and the client that started it. */
export const runSource = (kind: RunKind, via?: unknown): UsageSource =>
  kind === 'helper' ? 'task' : kind === 'wakeup' ? 'schedule' : kind === 'chat' && (via === 'discord' || via === 'telegram') ? via : kind

/**
 * What a model call is for, beyond its agent: set around a Machine run, so its calls are counted to
 * the Machine, around every run, so its calls add up in its run record (src/runs.ts), and around
 * background work, so the Usage page can say why it spent.
 */
export type UsageTag = { machine?: string; run?: RunTally; source?: UsageSource }
export const usageTag = new AsyncLocalStorage<UsageTag>()

let untagged = 0
/** How many calls this process recorded with no reason at all (they count as `other`). Tests keep it at 0. */
export const untaggedUsage = () => untagged

/** Run `fn` with `source` as the reason for what it spends, keeping the rest of the tag. */
export const withSource = <T>(source: UsageSource, fn: () => T): T => usageTag.run({ ...usageTag.getStore(), source }, fn)

export const USAGE_DAYS = 90
export const RECENT_CALLS = 50

/** Totals for one agent and model on one day. `cost` is what the provider charged; `charged` is what the owner paid Languid (0 on their own key). */
export type UsageTotals = { calls: number; input: number; output: number; cached: number; cost: number; charged: number }
/** `flex`: a flexible background step (src/flex-lane.ts), run on Sail at its flex price. */
export type UsageCall = { at: string; agent: string; model: string; input: number; output: number; cached: number; cost: number; charged: number; ownKey?: boolean; flex?: true; machine?: string; source?: UsageSource }
/** A finished run, as the Usage page lists it (from its ai.languid.run record). */
export type TopRun = {
  at: string
  agent: string
  source: UsageSource
  thread: string
  machine?: string
  via?: string
  model: string
  status: RunRecord['status']
  durationMs: number
  calls: number
  input: number
  output: number
  cached: number
  cost: number
  charged: number
  ownKey?: boolean
}
export type OwnerUsage = {
  /** Day (UTC, YYYY-MM-DD) → agent → `provider/model` → totals. */
  days: Record<string, Record<string, Record<string, UsageTotals>>>
  /** Day → agent → Machine record key → totals: the calls Machine runs made (also counted in `days`). */
  machines?: Record<string, Record<string, Record<string, UsageTotals>>>
  /** Day → source → totals: why it spent (also counted in `days`). Calls before sources were kept have none. */
  sources?: Record<string, Partial<Record<UsageSource, UsageTotals>>>
  /** When the first call with a source was kept: calls before it have none. */
  sourcesSince?: string
  /** The latest calls, newest first. */
  recent: UsageCall[]
}

/** When Languid started keeping sources (the release that added them), for usage kept before sourcesSince was. */
export const SOURCES_SHIPPED = '2026-11-27T00:21:50Z'

/** How many of a day's costliest runs the Usage page lists. */
export const TOP_RUNS = 5

/** One of an agent's run records, with the agent's name. */
export type AgentRun = { agent: string; value: RunRecord }

/**
 * Every owner's usage, one row each (the OwnerUsage as JSON), kept in memory too. Not derived data:
 * it holds the only copy of past usage, so a file that won't open is left alone and nothing is opened.
 */
export class UsageBook {
  private db: DatabaseSync
  private rows = new Map<string, OwnerUsage>()
  readonly file: string

  /** A file path, or ':memory:'. */
  constructor(file: string) {
    this.file = file
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS owner_usage (did TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);')
    for (const r of this.db.prepare('SELECT did, value FROM owner_usage').all() as { did: string; value: string }[]) this.rows.set(r.did, JSON.parse(r.value))
  }

  /** `did`'s usage, for reading only. */
  get(did: string): OwnerUsage | undefined {
    return this.rows.get(did)
  }

  /** Everyone's usage, for reading only. */
  all(): Record<string, OwnerUsage> {
    return Object.fromEntries(this.rows)
  }

  /** Change `did`'s usage and save it. */
  change(did: string, fn: (u: OwnerUsage) => void) {
    const u = this.rows.get(did) ?? { days: {}, recent: [] }
    fn(u)
    this.rows.set(did, u)
    this.db.prepare('INSERT INTO owner_usage (did, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (did) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(did, JSON.stringify(u), Date.now())
  }

  delete(did: string) {
    this.rows.delete(did)
    this.db.prepare('DELETE FROM owner_usage WHERE did = ?').run(did)
  }

  /** Take usage kept in state.json: owners the book has no row for. Returns how many it took. */
  importMissing(usage: Record<string, OwnerUsage> | undefined): number {
    let n = 0
    this.db.exec('BEGIN')
    try {
      for (const [did, u] of Object.entries(usage ?? {})) {
        if (this.rows.has(did)) continue
        this.rows.set(did, u)
        this.db.prepare('INSERT INTO owner_usage (did, value, updated_at) VALUES (?, ?, ?)').run(did, JSON.stringify(u), Date.now())
        n++
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return n
  }

  close() {
    this.db.close()
  }
}

let book: UsageBook | undefined
/** Keep usage in `book` from now on (the service, at boot), or in state again (undefined). */
export function useUsageBook(b: UsageBook | undefined) {
  book = b
}
export const usageBook = () => book

/** `did`'s usage, wherever it's kept. For reading only. */
export const ownerUsage = (state: Pick<StateView, 'usage'>, did: string): OwnerUsage | undefined => (book ? book.get(did) : (state.usage as Record<string, OwnerUsage> | undefined)?.[did])
/** Every owner's usage, wherever it's kept. For reading only. */
export const allUsage = (state: Pick<StateView, 'usage'>): Record<string, OwnerUsage> => (book ? book.all() : ((state.usage as Record<string, OwnerUsage> | undefined) ?? {}))
/** Forget `did`'s usage (their account is gone). */
export function forgetUsage(state: State, did: string) {
  book?.delete(did)
  delete state.usage?.[did]
}

const zero = (): UsageTotals => ({ calls: 0, input: 0, output: 0, cached: 0, cost: 0, charged: 0 })
const add = (t: UsageTotals, c: Pick<UsageCall, 'input' | 'output' | 'cached' | 'cost' | 'charged'>, calls = 1) => {
  t.calls += calls
  t.input += c.input
  t.output += c.output
  t.cached += c.cached
  t.cost += c.cost
  t.charged += c.charged
}

/**
 * Add one finished call to `did`'s usage in `state`, and to the run it's part of. What the call
 * doesn't say (its source, Machine and run) comes from `opts.tag`: by default the code's current
 * one. `opts.fallback` is the source when neither says.
 */
export function recordUsage(state: State, did: string, call: UsageCall, opts: { tag?: UsageTag; fallback?: UsageSource } = {}) {
  const tag = 'tag' in opts ? opts.tag : usageTag.getStore()
  const fallback = opts.fallback ?? 'other'
  if (!call.source && !tag?.source && !call.machine && !tag?.machine && !opts.fallback) untagged++
  const machine = call.machine ?? tag?.machine
  const source = call.source ?? tag?.source ?? (machine ? 'machine' : fallback)
  call = { ...call, model: canonicalModelId(call.model), source, ...(machine ? { machine } : {}) }
  const c = call
  if (book) book.change(did, (u) => addCall(u, c, machine, source))
  else addCall(((state.usage ??= {})[did] ??= { days: {}, recent: [] }), c, machine, source)
  tag?.run?.addCall(call)
}

function addCall(u: OwnerUsage, call: UsageCall, machine: string | undefined, source: UsageSource) {
  const day = call.at.slice(0, 10)
  const t = (((u.days[day] ??= {})[call.agent] ??= {})[call.model] ??= zero())
  add(t, call)
  if (machine) add((((u.machines ??= {})[day] ??= {})[call.agent] ??= {})[machine] ??= zero(), call)
  add(((u.sources ??= {})[day] ??= {})[source] ??= zero(), call)
  u.sourcesSince ??= call.at
  u.recent = [call, ...u.recent].slice(0, RECENT_CALLS)
  const cutoff = new Date(Date.parse(call.at) - USAGE_DAYS * 86_400_000).toISOString().slice(0, 10)
  for (const d of Object.keys(u.days)) if (d < cutoff) delete u.days[d]
  for (const d of Object.keys(u.machines ?? {})) if (d < cutoff) delete u.machines![d]
  for (const d of Object.keys(u.sources ?? {})) if (d < cutoff) delete u.sources![d]
}

/** A run record as the Usage page lists it. */
export function topRun(agent: string, r: RunRecord): TopRun {
  return {
    at: r.startedAt,
    agent,
    source: runSource(r.kind, r.via),
    thread: r.thread,
    ...(r.machine ? { machine: r.machine } : {}),
    ...(r.via ? { via: r.via } : {}),
    model: canonicalModelId(r.model),
    status: r.status,
    durationMs: r.durationMs,
    calls: r.modelCalls ?? 0,
    input: r.inputTokens ?? 0,
    output: r.outputTokens ?? 0,
    cached: r.cachedTokens ?? 0,
    cost: (r.costUsdMicros ?? 0) / 1_000_000,
    charged: (r.chargedUsdMicros ?? 0) / 1_000_000,
    ...(r.ownKey ? { ownKey: true } : {}),
  }
}

/** What the owner paid, then what it cost, then tokens: biggest first. */
const costlier = (a: TopRun, b: TopRun) => b.charged - a.charged || b.cost - a.cost || b.input + b.output - (a.input + a.output)

/** What an agent's Machine runs used over the last `days` days, by Machine record key. */
export function machineUsage(state: StateView, did: string, agent: string, days: number, now = new Date()): Map<string, UsageTotals> {
  const out = new Map<string, UsageTotals>()
  const m = ownerUsage(state, did)?.machines ?? {}
  for (const day of lastDays(days, now)) {
    for (const [rkey, t] of Object.entries(m[day]?.[agent] ?? {})) {
      const sum = out.get(rkey) ?? zero()
      add(sum, t, t.calls)
      out.set(rkey, sum)
    }
  }
  return out
}

/** The UTC days from `days - 1` days ago to today, oldest first. */
export function lastDays(days: number, now = new Date()): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return Array.from({ length: days }, (_, i) => new Date(today - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10))
}

export type UsageSummary = {
  days: { day: string; totals: UsageTotals }[]
  total: UsageTotals
  byAgent: { name: string; totals: UsageTotals }[]
  byModel: { name: string; totals: UsageTotals }[]
  /** Why it spent. Calls from before sources were kept count as `other`. */
  bySource: { name: UsageSource; totals: UsageTotals }[]
  /** Machine runs, by `agent/rkey`: from run records when given, else from usage kept since Machines were counted. */
  byMachine: { agent: string; machine: string; totals: UsageTotals }[]
  /** What spent with nobody chatting (UNATTENDED sources). */
  unattended: UsageTotals
  /** Each day's costliest runs in range (up to TOP_RUNS a day, UTC days), costliest first. Empty without run records. */
  runs: TopRun[]
  /** Runs in range by source (all of them, from run records): how many there were. */
  runCounts: Partial<Record<UsageSource, number>>
  /** Whether run records were read, so the run counts are complete. */
  runsKnown: boolean
  /** When sources started being kept, if that's inside the range: before it, only runs say why. */
  sourcesSince?: string
  recent: UsageCall[]
}

/**
 * `did`'s usage over the last `days` days: per day, in all, and by agent and by model, biggest first. With `only`, just
 * those agents' (the page's agent filter): sources are kept per owner, not per agent, so `bySource` is empty then.
 */
export function summarizeUsage(state: StateView, did: string, days: number, now = new Date(), runRecords?: AgentRun[], only?: ReadonlySet<string>): UsageSummary {
  const u = ownerUsage(state, did)
  const range = lastDays(days, now)
  const total = zero()
  const agents = new Map<string, UsageTotals>()
  const models = new Map<string, UsageTotals>()
  const perDay = range.map((day) => {
    const totals = zero()
    for (const [agent, byModel] of Object.entries(u?.days[day] ?? {})) {
      if (only && !only.has(agent)) continue
      for (const [model, t] of Object.entries(byModel)) {
        add(totals, t, t.calls)
        add(total, t, t.calls)
        const a = agents.get(agent) ?? zero()
        add(a, t, t.calls)
        agents.set(agent, a)
        // Rows saved under an old id (model-aliases.ts) count under the model's id now.
        const id = canonicalModelId(model)
        const m = models.get(id) ?? zero()
        add(m, t, t.calls)
        models.set(id, m)
      }
    }
    return { day, totals }
  })
  const sources = new Map<string, UsageTotals>()
  const machines = new Map<string, UsageTotals>()
  const unattended = zero()
  const since = u?.sourcesSince ?? (u?.sources ? SOURCES_SHIPPED : undefined)
  const runs = (runRecords ?? []).filter((r) => (!only || only.has(r.agent)) && typeof r.value.startedAt === 'string' && r.value.startedAt.slice(0, 10) >= range[0]).map((r) => topRun(r.agent, r.value))
  const runCounts: Partial<Record<UsageSource, number>> = {}
  for (const r of runs) runCounts[r.source] = (runCounts[r.source] ?? 0) + 1
  /** Runs from before sources were kept, by UTC day: they say why for the calls the day has without one. */
  const untagged = new Map<string, TopRun[]>()
  for (const r of runs) if (!since || r.at < since) untagged.set(r.at.slice(0, 10), [...(untagged.get(r.at.slice(0, 10)) ?? []), r])
  for (const day of range) {
    // Sources are kept per owner: with an agent filter, none of them is that agent's alone.
    if (!only) {
      const known = zero()
      for (const [source, t] of Object.entries(u?.sources?.[day] ?? {})) {
        const s = sources.get(source) ?? zero()
        add(s, t, t.calls)
        sources.set(source, s)
        add(known, t, t.calls)
        if (UNATTENDED.has(source as UsageSource)) add(unattended, t, t.calls)
      }
      // Calls made before sources were kept: whatever the day's total has that its sources don't.
      // Runs from then say why for as much of it as they cover; the rest is `other`.
      const dayTotal = perDay[range.indexOf(day)].totals
      const left = { calls: dayTotal.calls - known.calls, input: dayTotal.input - known.input, output: dayTotal.output - known.output, cached: dayTotal.cached - known.cached, cost: Math.max(0, dayTotal.cost - known.cost), charged: Math.max(0, dayTotal.charged - known.charged) }
      for (const r of untagged.get(day) ?? []) {
        if (left.calls <= 0) break
        const take = { calls: Math.min(r.calls, left.calls), input: Math.min(r.input, left.input), output: Math.min(r.output, left.output), cached: Math.min(r.cached, left.cached), cost: Math.min(r.cost, left.cost), charged: Math.min(r.charged, left.charged) }
        if (!take.calls) continue
        const s = sources.get(r.source) ?? zero()
        add(s, take, take.calls)
        sources.set(r.source, s)
        if (UNATTENDED.has(r.source)) add(unattended, take, take.calls)
        for (const k of ['calls', 'input', 'output', 'cached', 'cost', 'charged'] as const) left[k] -= take[k]
      }
      if (left.calls > 0) {
        // Untagged calls on days before reasons were kept (and on the day they started) are from before; after that, `other`.
        const key = !since || day <= since.slice(0, 10) ? 'before' : 'other'
        const o = sources.get(key) ?? zero()
        add(o, left, left.calls)
        sources.set(key, o)
      }
    }
    if (runRecords) continue
    for (const [agent, byKey] of Object.entries(u?.machines?.[day] ?? {})) {
      if (only && !only.has(agent)) continue
      for (const [rkey, t] of Object.entries(byKey)) {
        const m = machines.get(`${agent}/${rkey}`) ?? zero()
        add(m, t, t.calls)
        machines.set(`${agent}/${rkey}`, m)
      }
    }
  }
  // Machines from their run records: complete, however long ago they ran.
  for (const r of runs) {
    if (r.source !== 'machine' || !r.machine) continue
    const m = machines.get(`${r.agent}/${r.machine}`) ?? zero()
    add(m, r, r.calls)
    machines.set(`${r.agent}/${r.machine}`, m)
  }
  // Biggest first: what they paid, then what it cost, then tokens, then how many calls.
  const rank = (m: Map<string, UsageTotals>) =>
    [...m].map(([name, totals]) => ({ name, totals })).sort((a, b) => b.totals.charged - a.totals.charged || b.totals.cost - a.totals.cost || b.totals.input + b.totals.output - (a.totals.input + a.totals.output) || b.totals.calls - a.totals.calls)
  // Each day's costliest few.
  const perDayRuns = new Map<string, TopRun[]>()
  for (const r of runs) {
    if (!r.calls && !r.cost && !r.charged) continue
    perDayRuns.set(r.at.slice(0, 10), [...(perDayRuns.get(r.at.slice(0, 10)) ?? []), r])
  }
  return {
    days: perDay,
    total,
    byAgent: rank(agents),
    byModel: rank(models),
    bySource: rank(sources) as { name: UsageSource; totals: UsageTotals }[],
    byMachine: rank(machines).map(({ name, totals }) => ({ agent: name.slice(0, name.indexOf('/')), machine: name.slice(name.indexOf('/') + 1), totals })),
    unattended,
    runs: [...perDayRuns.values()].flatMap((list) => list.sort(costlier).slice(0, TOP_RUNS)).sort(costlier),
    runCounts,
    runsKnown: !!runRecords,
    ...(since && since.slice(0, 10) > range[0] ? { sourcesSince: since } : {}),
    recent: (u?.recent ?? []).filter((c) => c.at.slice(0, 10) >= range[0] && (!only || only.has(c.agent))).map((c) => ({ ...c, model: canonicalModelId(c.model) })),
  }
}
