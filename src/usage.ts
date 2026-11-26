// What each owner's model calls used: tokens and cost, by day, agent and model, and their latest calls.
//
// Every call through `meteredModels` ends here, on the service's keys or the owner's own. A call is
// added to a day's total for its agent and model, so the record stays small however many calls there
// are: about a row per agent, model and day. The latest calls are kept as they were, for the Usage
// page's list. Days older than USAGE_DAYS are dropped.

import { AsyncLocalStorage } from 'node:async_hooks'
import type { State } from './state.ts'
import type { RunKind, RunRecord, RunTally } from './runs.ts'
import type { StateView } from './state-access.ts'

/**
 * Why a charge happened, as the Usage page groups it. Every charge has one: a run sets it from its
 * kind, and work outside a run (summaries of quiet chats, titles, Home's suggestions, checks, apps)
 * sets its own. `other` is only for calls nothing tagged.
 */
export const USAGE_SOURCES = ['chat', 'task', 'machine', 'schedule', 'pi', 'compaction', 'idle', 'title', 'backfill', 'home', 'auto', 'voice', 'search', 'api', 'eval', 'other'] as const
export type UsageSource = (typeof USAGE_SOURCES)[number]

/** Sources that spend with nobody chatting: what a Machine, a schedule or Languid did on its own. */
export const UNATTENDED: ReadonlySet<UsageSource> = new Set(['machine', 'schedule', 'idle', 'backfill'])

/** A run's source, from its kind. */
export const runSource = (kind: RunKind): UsageSource => (kind === 'helper' ? 'task' : kind === 'wakeup' ? 'schedule' : kind)

/**
 * What a model call is for, beyond its agent: set around a Machine run, so its calls are counted to
 * the Machine, around every run, so its calls add up in its run record (src/runs.ts), and around
 * background work, so the Usage page can say why it spent.
 */
export type UsageTag = { machine?: string; run?: RunTally; source?: UsageSource }
export const usageTag = new AsyncLocalStorage<UsageTag>()

/** Run `fn` with `source` as the reason for what it spends, keeping the rest of the tag. */
export const withSource = <T>(source: UsageSource, fn: () => T): T => usageTag.run({ ...usageTag.getStore(), source }, fn)

export const USAGE_DAYS = 90
export const RECENT_CALLS = 50

/** Totals for one agent and model on one day. `cost` is what the provider charged; `charged` is what the owner paid Languid (0 on their own key). */
export type UsageTotals = { calls: number; input: number; output: number; cached: number; cost: number; charged: number }
export type UsageCall = { at: string; agent: string; model: string; input: number; output: number; cached: number; cost: number; charged: number; ownKey?: boolean; machine?: string; source?: UsageSource }
/** A finished run, kept when it was one of its day's costliest (recordRun). */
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
  /** Day → its costliest runs, costliest first (at most TOP_RUNS a day, for RUN_DAYS days). */
  runs?: Record<string, TopRun[]>
  /** The latest calls, newest first. */
  recent: UsageCall[]
}

/** How many of a day's costliest runs are kept, and for how many days. */
export const TOP_RUNS = 5
export const RUN_DAYS = 30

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
  const machine = call.machine ?? tag?.machine
  const source = call.source ?? tag?.source ?? (machine ? 'machine' : fallback)
  call = { ...call, source, ...(machine ? { machine } : {}) }
  const all = (state.usage ??= {})
  const u = (all[did] ??= { days: {}, recent: [] })
  const day = call.at.slice(0, 10)
  const t = (((u.days[day] ??= {})[call.agent] ??= {})[call.model] ??= zero())
  add(t, call)
  if (machine) add((((u.machines ??= {})[day] ??= {})[call.agent] ??= {})[machine] ??= zero(), call)
  add(((u.sources ??= {})[day] ??= {})[source] ??= zero(), call)
  u.recent = [call, ...u.recent].slice(0, RECENT_CALLS)
  const cutoff = new Date(Date.parse(call.at) - USAGE_DAYS * 86_400_000).toISOString().slice(0, 10)
  for (const d of Object.keys(u.days)) if (d < cutoff) delete u.days[d]
  for (const d of Object.keys(u.machines ?? {})) if (d < cutoff) delete u.machines![d]
  for (const d of Object.keys(u.sources ?? {})) if (d < cutoff) delete u.sources![d]
  tag?.run?.addCall(call)
}

/** Keep a finished run on `did`'s usage if it's among its day's costliest. Runs that used nothing aren't kept. */
export function recordRun(state: State, did: string, agent: string, r: RunRecord) {
  if (!r.modelCalls && !r.costUsdMicros && !r.chargedUsdMicros) return
  const u = ((state.usage ??= {})[did] ??= { days: {}, recent: [] })
  const run: TopRun = {
    at: r.startedAt,
    agent,
    source: runSource(r.kind),
    thread: r.thread,
    ...(r.machine ? { machine: r.machine } : {}),
    ...(r.via ? { via: r.via } : {}),
    model: r.model,
    status: r.status,
    durationMs: r.durationMs,
    calls: r.modelCalls,
    input: r.inputTokens,
    output: r.outputTokens,
    cached: r.cachedTokens,
    cost: r.costUsdMicros / 1_000_000,
    charged: r.chargedUsdMicros / 1_000_000,
    ...(r.ownKey ? { ownKey: true } : {}),
  }
  const runs = (u.runs ??= {})
  const day = r.startedAt.slice(0, 10)
  runs[day] = [...(runs[day] ?? []), run].sort(costlier).slice(0, TOP_RUNS)
  const cutoff = new Date(Date.parse(r.startedAt) - RUN_DAYS * 86_400_000).toISOString().slice(0, 10)
  for (const d of Object.keys(runs)) if (d < cutoff) delete runs[d]
}

/** What the owner paid, then what it cost, then tokens: biggest first. */
const costlier = (a: TopRun, b: TopRun) => b.charged - a.charged || b.cost - a.cost || b.input + b.output - (a.input + a.output)

/** What an agent's Machine runs used over the last `days` days, by Machine record key. */
export function machineUsage(state: StateView, did: string, agent: string, days: number, now = new Date()): Map<string, UsageTotals> {
  const out = new Map<string, UsageTotals>()
  const m = state.usage?.[did]?.machines ?? {}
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
  /** Machine runs, by `agent/rkey`. */
  byMachine: { agent: string; machine: string; totals: UsageTotals }[]
  /** What spent with nobody chatting (UNATTENDED sources). */
  unattended: UsageTotals
  /** The costliest runs in range, costliest first. */
  runs: TopRun[]
  recent: UsageCall[]
}

/** `did`'s usage over the last `days` days: per day, in all, and by agent and by model, biggest first. */
export function summarizeUsage(state: StateView, did: string, days: number, now = new Date()): UsageSummary {
  const u = state.usage?.[did]
  const range = lastDays(days, now)
  const total = zero()
  const agents = new Map<string, UsageTotals>()
  const models = new Map<string, UsageTotals>()
  const perDay = range.map((day) => {
    const totals = zero()
    for (const [agent, byModel] of Object.entries(u?.days[day] ?? {})) {
      for (const [model, t] of Object.entries(byModel)) {
        add(totals, t, t.calls)
        add(total, t, t.calls)
        const a = agents.get(agent) ?? zero()
        add(a, t, t.calls)
        agents.set(agent, a)
        const m = models.get(model) ?? zero()
        add(m, t, t.calls)
        models.set(model, m)
      }
    }
    return { day, totals }
  })
  const sources = new Map<string, UsageTotals>()
  const machines = new Map<string, UsageTotals>()
  const unattended = zero()
  for (const day of range) {
    const known = zero()
    for (const [source, t] of Object.entries(u?.sources?.[day] ?? {})) {
      const s = sources.get(source) ?? zero()
      add(s, t, t.calls)
      sources.set(source, s)
      add(known, t, t.calls)
      if (UNATTENDED.has(source as UsageSource)) add(unattended, t, t.calls)
    }
    // Calls made before sources were kept: whatever the day's total has that its sources don't.
    const dayTotal = perDay[range.indexOf(day)].totals
    if (dayTotal.calls > known.calls) {
      const o = sources.get('other') ?? zero()
      add(o, { input: dayTotal.input - known.input, output: dayTotal.output - known.output, cached: dayTotal.cached - known.cached, cost: Math.max(0, dayTotal.cost - known.cost), charged: Math.max(0, dayTotal.charged - known.charged) }, dayTotal.calls - known.calls)
      sources.set('other', o)
    }
    for (const [agent, byKey] of Object.entries(u?.machines?.[day] ?? {})) {
      for (const [rkey, t] of Object.entries(byKey)) {
        const m = machines.get(`${agent}/${rkey}`) ?? zero()
        add(m, t, t.calls)
        machines.set(`${agent}/${rkey}`, m)
      }
    }
  }
  // Biggest first: what they paid, then what it cost, then how many calls.
  const rank = (m: Map<string, UsageTotals>) =>
    [...m].map(([name, totals]) => ({ name, totals })).sort((a, b) => b.totals.charged - a.totals.charged || b.totals.cost - a.totals.cost || b.totals.calls - a.totals.calls)
  return {
    days: perDay,
    total,
    byAgent: rank(agents),
    byModel: rank(models),
    bySource: rank(sources) as { name: UsageSource; totals: UsageTotals }[],
    byMachine: rank(machines).map(({ name, totals }) => ({ agent: name.slice(0, name.indexOf('/')), machine: name.slice(name.indexOf('/') + 1), totals })),
    unattended,
    runs: range.flatMap((day) => u?.runs?.[day] ?? []).sort(costlier),
    recent: (u?.recent ?? []).filter((c) => c.at.slice(0, 10) >= range[0]),
  }
}
