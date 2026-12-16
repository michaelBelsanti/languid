// A daily credit cap per agent, and what each agent spent, for owners who run many agents (a fleet, docs/site/fleet.md).
//
// The owner sets a cap in dollars a UTC day for an agent (`languid agent cap`, ai.languid.agent.setSpendCap, or a
// fleet file). What the agent spent counts every model call it made that day, on Languid's credit (what the owner was
// charged) or on the owner's own key, such as OpenRouter (the model's list price). Once it reaches the cap, no run of
// that agent starts (routines, chats, channels, tasks) and a call mid-run is refused, until 00:00 UTC; the owner's
// Inbox says so. Raising or removing the cap lets it run again at once.
//
// Agents never see their spend or their cap (2026-12-15: agents told their spend posted "$1.68 of $5 used today"
// publicly). Caps live only in the service's own state, never in an agent's space or records; nothing here goes into a
// prompt or a tool; and what a refused run or call says names no amount (CAPPED_FOR_AGENT).

import type { State } from './state.ts'
import { displayNameOf } from './state.ts'
import type { StateView } from './state-access.ts'
import { lastDays, ownerUsage, type UsageTotals } from './usage.ts'

/** One agent's cap: dollars a UTC day, and when it was set. */
export interface SpendCap {
  dailyUsd: number
  setAt: string
}

/** The highest cap one agent can have, in dollars a day. */
export const MAX_DAILY_CAP = 10_000

/** What a run or call refused for the cap says where the agent could read it: no amounts, nothing about spend. */
export const CAPPED_FOR_AGENT = 'paused until 00:00 UTC'

/** What a model call refused for its agent's cap throws. Its message is CAPPED_FOR_AGENT. */
export class SpendCapError extends Error {
  constructor() {
    super(CAPPED_FOR_AGENT)
    this.name = 'SpendCapError'
  }
}

type CapState = Pick<StateView, 'spendCaps'>

/** An agent's cap, if it has one. */
export const spendCapOf = (s: CapState, agent: string): SpendCap | undefined => (s.spendCaps && Object.hasOwn(s.spendCaps, agent) ? s.spendCaps[agent] : undefined)

/** A cap typed by the owner: a dollar amount over 0 and up to MAX_DAILY_CAP, rounded to the cent; `null`/"off"/"none" for no cap. */
export function parseCap(v: unknown): number | null | undefined {
  if (v === null || v === 'off' || v === 'none') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\$?\d+(\.\d+)?$/.test(v.trim()) ? Number(v.trim().replace(/^\$/, '')) : NaN
  if (!Number.isFinite(n) || n <= 0 || n > MAX_DAILY_CAP) return undefined
  return Math.round(n * 100) / 100
}

/** Set or clear (`null`) an agent's cap in `s`. */
export function setSpendCap(s: State, agent: string, dailyUsd: number | null, now = new Date()) {
  if (dailyUsd === null) {
    if (s.spendCaps) delete s.spendCaps[agent]
    if (s.spendCaps && !Object.keys(s.spendCaps).length) delete s.spendCaps
    return
  }
  ;(s.spendCaps ??= {})[agent] = { dailyUsd, setAt: now.toISOString() }
}

/**
 * What a day's totals cost the owner: what Languid charged on its credit, or the model's list price on the owner's own
 * key (charged 0). A row with both counts the larger.
 */
export const spendOf = (t: Pick<UsageTotals, 'cost' | 'charged'>) => Math.max(t.cost, t.charged)

/** What `agent` of `owner` spent on the UTC day of `now`, in dollars. */
export function spentToday(s: Pick<StateView, 'usage'>, owner: string, agent: string, now = new Date()): number {
  const day = now.toISOString().slice(0, 10)
  let sum = 0
  for (const t of Object.values(ownerUsage(s, owner)?.days[day]?.[agent] ?? {})) sum += spendOf(t)
  return sum
}

/** Whether `agent` has reached its cap today. */
export function overCap(s: Pick<StateView, 'usage' | 'spendCaps'>, owner: string, agent: string, now = new Date()): boolean {
  const cap = spendCapOf(s, agent)
  return !!cap && spentToday(s, owner, agent, now) >= cap.dailyUsd
}

/** Why `entry` can't run now because of its cap, in words for its owner; undefined when it can. */
export function capRefusal(s: Pick<StateView, 'usage' | 'spendCaps'>, entry: { name: string; owner: string; displayName?: string }, now = new Date()): string | undefined {
  if (!overCap(s, entry.owner, entry.name, now)) return undefined
  // No amounts: this can reach a guest on a channel, or a thread the agent reads. Its owner sees them on /usage and the Inbox.
  return `${displayNameOf(entry)} reached the daily credit cap. Runs start again at 00:00 UTC, or now if the owner raises the cap.`
}

/** One Inbox card: an agent paused for today by its cap. */
export interface SpendCapCard {
  agent: string
  agentName: string
  dailyUsd: number
  spentUsd: number
}

/** The owner's agents that reached their cap today, for the Inbox. */
export function capCards(s: Pick<StateView, 'usage' | 'spendCaps' | 'agents'>, owner: string, now = new Date()): SpendCapCard[] {
  const out: SpendCapCard[] = []
  for (const [agent, cap] of Object.entries(s.spendCaps ?? {})) {
    const entry = Object.hasOwn(s.agents, agent) ? s.agents[agent] : undefined
    if (!entry || entry.owner !== owner) continue
    const spent = spentToday(s, owner, agent, now)
    if (spent >= cap.dailyUsd) out.push({ agent, agentName: displayNameOf(entry), dailyUsd: cap.dailyUsd, spentUsd: spent })
  }
  return out
}

/** One agent's spend, for `languid usage --by agent` and ai.languid.usage.byAgent. */
export interface AgentSpend {
  agent: string
  handle?: string
  /** Its model now, as provider/id, when the service knows it without loading the agent. */
  model?: string
  calls: number
  input: number
  output: number
  /** Dollars over the range: spendOf each day's totals. */
  spentUsd: number
  /** Of which on Languid's credit (what the owner was charged). */
  chargedUsd: number
  /** Dollars today (UTC). */
  todayUsd: number
  dailyCapUsd?: number
  /** It reached its cap today. */
  paused?: true
  /** Models it used over the range, costliest first. */
  models: { model: string; calls: number; spentUsd: number }[]
}

/** Every agent of `owner`'s spend over the last `days` UTC days (today included), costliest first. Agents with no calls are listed too. */
export function agentSpend(s: Pick<StateView, 'usage' | 'spendCaps' | 'agents'>, owner: string, days: number, now = new Date(), modelOf?: (agent: string) => string | undefined): AgentSpend[] {
  const u = ownerUsage(s, owner)
  const today = now.toISOString().slice(0, 10)
  const rows = new Map<string, AgentSpend & { byModel: Map<string, { calls: number; spentUsd: number }> }>()
  const row = (agent: string) => {
    let r = rows.get(agent)
    if (!r) {
      const entry = Object.hasOwn(s.agents, agent) ? s.agents[agent] : undefined
      const cap = spendCapOf(s, agent)
      const model = modelOf?.(agent)
      r = { agent, ...(entry ? { handle: entry.agent.handle } : {}), ...(model ? { model } : {}), calls: 0, input: 0, output: 0, spentUsd: 0, chargedUsd: 0, todayUsd: 0, ...(cap ? { dailyCapUsd: cap.dailyUsd } : {}), models: [], byModel: new Map() }
      rows.set(agent, r)
    }
    return r
  }
  for (const entry of Object.values(s.agents)) if (entry.owner === owner) row(entry.name)
  for (const day of lastDays(days, now)) {
    for (const [agent, byModel] of Object.entries(u?.days[day] ?? {})) {
      // '' holds calls made for the owner, not an agent.
      if (!agent) continue
      const r = row(agent)
      for (const [model, t] of Object.entries(byModel)) {
        const spent = spendOf(t)
        r.calls += t.calls
        r.input += t.input
        r.output += t.output
        r.spentUsd += spent
        r.chargedUsd += t.charged
        if (day === today) r.todayUsd += spent
        const m = r.byModel.get(model) ?? { calls: 0, spentUsd: 0 }
        m.calls += t.calls
        m.spentUsd += spent
        r.byModel.set(model, m)
      }
    }
  }
  const round = (n: number) => Math.round(n * 1e6) / 1e6
  return [...rows.values()]
    .map(({ byModel, ...r }) => ({
      ...r,
      spentUsd: round(r.spentUsd),
      chargedUsd: round(r.chargedUsd),
      todayUsd: round(r.todayUsd),
      ...(r.dailyCapUsd !== undefined && r.todayUsd >= r.dailyCapUsd ? { paused: true as const } : {}),
      models: [...byModel].map(([model, m]) => ({ model, calls: m.calls, spentUsd: round(m.spentUsd) })).sort((a, b) => b.spentUsd - a.spentUsd || b.calls - a.calls),
    }))
    .sort((a, b) => b.spentUsd - a.spentUsd || b.calls - a.calls || a.agent.localeCompare(b.agent))
}

/** Dollars as the owner reads them: cents, or more places under a cent. */
export function usd(n: number): string {
  if (n === 0) return '$0.00'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}
