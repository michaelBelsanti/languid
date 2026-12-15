// What stops a chat from running up the owner's bill: a bounded memory of messages already taken
// (dedupe), a cap on turns bots start in a row (two agents answering each other), and limits on what
// guests (anyone but the owner) may start, kept apart from the owner's own rate limit.

/** A map that forgets its oldest entries past `max`, and entries older than `ttlMs`. */
import { processEnv } from '../config.ts'

export class Lru<K, V> {
  private readonly m = new Map<K, { v: V; at: number }>()
  private readonly max: number
  private readonly ttlMs: number
  constructor(max: number, ttlMs = Number.POSITIVE_INFINITY) {
    this.max = max
    this.ttlMs = ttlMs
  }
  get(k: K, now = Date.now()): V | undefined {
    const hit = this.m.get(k)
    if (!hit) return undefined
    if (now - hit.at > this.ttlMs) {
      this.m.delete(k)
      return undefined
    }
    return hit.v
  }
  has(k: K, now = Date.now()): boolean {
    return this.get(k, now) !== undefined
  }
  set(k: K, v: V, now = Date.now()) {
    this.m.delete(k)
    this.m.set(k, { v, at: now })
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as K)
  }
  delete(k: K) {
    this.m.delete(k)
  }
  get size() {
    return this.m.size
  }
  /** Live entries, oldest first. */
  *[Symbol.iterator](): IterableIterator<[K, V]> {
    const now = Date.now()
    for (const [k, hit] of this.m) if (now - hit.at <= this.ttlMs) yield [k, hit.v]
  }
}

/** Message ids already taken, for a day: a gateway replay, a webhook retry or a catch-up doesn't start a second turn. */
export class Seen {
  private readonly ids = new Lru<string, true>(5000, 24 * 3600_000)
  /** True the first time `key` is seen. */
  first(key: string, now = Date.now()): boolean {
    if (this.ids.has(key, now)) return false
    this.ids.set(key, true, now)
    return true
  }
  /** Forget `key`, so a retry of a message that failed before anything happened is taken again. */
  forget(key: string) {
    this.ids.delete(key)
  }
}

/** Turns bots may start in one place since a person last wrote there (Hermes' max_hops). */
export const MAX_BOT_HOPS = 4

/** How many turns bots started in a row, per place. A person writing there resets it. */
export class LoopGuard {
  private readonly hops = new Lru<string, number>(5000, 24 * 3600_000)
  private readonly max: number
  constructor(max = MAX_BOT_HOPS) {
    this.max = max
  }
  /** Whether a message in `place` may start a turn; counts it when a bot wrote it. */
  allow(place: string, bot: boolean): boolean {
    if (!bot) {
      this.hops.delete(place)
      return true
    }
    const n = this.hops.get(place) ?? 0
    if (n >= this.max) return false
    this.hops.set(place, n + 1)
    return true
  }
}

/** A cap on turns in a sliding window, counted per sender, per sender in one place, or per agent. */
export interface WindowRule {
  scope: 'sender' | 'place' | 'agent'
  max: number
  windowMs: number
}

export interface GuestLimitOptions {
  /** Turn caps for Discord and Telegram guests. */
  windows: WindowRule[]
  /** Turn caps per app, where an app counts differently (Colibri). */
  apps?: Partial<Record<string, WindowRule[]>>
  /** What one guest's turns may cost per UTC day (USD). */
  usdPerDay: number
  /** What all guests' turns with one agent may cost per UTC day (USD). */
  agentUsdPerDay: number
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d)

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** Colibri's caps (v589): one author in one channel 4 per 10 min, one author 20 an hour, one agent 200 a day. */
export const colibriWindows = (env: NodeJS.ProcessEnv = processEnv()): WindowRule[] => [
  { scope: 'place', max: 4, windowMs: 10 * MIN },
  { scope: 'sender', max: 20, windowMs: HOUR },
  { scope: 'agent', max: num(env.LANGUID_COLIBRI_DAILY_WAKES, 200) || 200, windowMs: DAY },
]

/** The defaults, which LANGUID_GUEST_* environment variables change. */
export const guestLimitDefaults = (env: NodeJS.ProcessEnv = processEnv()): GuestLimitOptions => ({
  windows: [
    { scope: 'sender', max: num(env.LANGUID_GUEST_TURNS_PER_10M, 5), windowMs: 10 * MIN },
    { scope: 'sender', max: num(env.LANGUID_GUEST_TURNS_PER_DAY, 40), windowMs: DAY },
  ],
  apps: { colibri: colibriWindows(env) },
  usdPerDay: num(env.LANGUID_GUEST_USD_PER_DAY, 0.5),
  agentUsdPerDay: num(env.LANGUID_GUEST_AGENT_USD_PER_DAY, 3),
})

const day = (now: number) => new Date(now).toISOString().slice(0, 10)

/** Who a turn is from, for the limits. */
export interface GuestKey {
  agent: string
  app: string
  /** The sender's id in the app. */
  sender: string
  /** The place, for per-place caps. */
  place: string
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const span = (ms: number) => (ms >= DAY ? 'a day' : ms >= HOUR ? plural(Math.round(ms / HOUR), 'hour') : plural(Math.round(ms / MIN), 'minute'))

/**
 * Limits on turns guests start: turn caps in sliding windows, and what their turns may cost a day.
 * Off unless the agent's owner turns on Limit guests (Cameron, 2026-12-04: pairing gates DMs, and
 * groups have their own access controls). They never touch the owner's own rate limit. Always on:
 * after a turn fails for want of credit, no guest or bot starts another with that agent until its
 * owner writes.
 */
export class GuestLimits {
  private readonly o: GuestLimitOptions
  private readonly hits = new Lru<string, number[]>(20_000, 2 * DAY)
  private readonly usd = new Lru<string, { day: string; usd: number }>(20_000, 2 * DAY)
  private readonly pausedFor = new Set<string>()
  constructor(o: Partial<GuestLimitOptions> = {}) {
    const d = guestLimitDefaults()
    this.o = { ...d, ...o, apps: { ...d.apps, ...o.apps } }
  }

  private rules(app: string): WindowRule[] {
    return this.o.apps?.[app] ?? this.o.windows
  }

  private key(k: GuestKey, r: WindowRule, i: number) {
    const who = r.scope === 'agent' ? '' : r.scope === 'place' ? `${k.sender}\u0000${k.place}` : k.sender
    return `${k.agent}\u0000${k.app}\u0000${i}\u0000${who}`
  }

  private spentToday(key: string, now: number): number {
    const t = this.usd.get(key, now)
    return t && t.day === day(now) ? t.usd : 0
  }

  /** Whether guests wait for the owner, after a turn failed for want of credit. Always on, whatever the agent's limits. */
  paused(agent: string): boolean {
    return this.pausedFor.has(agent)
  }

  /** Why this guest may not start a turn now under the caps, or undefined when they may. Only for agents whose owner turned Limit guests on. */
  check(k: GuestKey, now = Date.now()): string | undefined {
    if (this.spentToday(`agent\u0000${k.agent}`, now) >= this.o.agentUsdPerDay) return "guests have used today's allowance for this agent"
    if (this.spentToday(`sender\u0000${k.agent}\u0000${k.app}\u0000${k.sender}`, now) >= this.o.usdPerDay) return "this sender has used today's allowance"
    for (const [i, r] of this.rules(k.app).entries()) {
      const key = this.key(k, r, i)
      const recent = (this.hits.get(key, now) ?? []).filter((t) => now - t < r.windowMs)
      if (recent.length >= r.max) return `the ${r.scope} cap (${r.max} in ${span(r.windowMs)})`
    }
    return undefined
  }

  /** A guest's turn started. */
  took(k: GuestKey, now = Date.now()) {
    for (const [i, r] of this.rules(k.app).entries()) {
      const key = this.key(k, r, i)
      const recent = (this.hits.get(key, now) ?? []).filter((t) => now - t < r.windowMs)
      recent.push(now)
      this.hits.set(key, recent, now)
    }
  }

  /** What a guest's turn cost, once it ended. */
  spent(k: GuestKey, usd: number, now = Date.now()) {
    if (!(usd > 0)) return
    for (const key of [`agent\u0000${k.agent}`, `sender\u0000${k.agent}\u0000${k.app}\u0000${k.sender}`]) this.usd.set(key, { day: day(now), usd: this.spentToday(key, now) + usd }, now)
  }

  /** A turn failed for want of credit: guests and bots wait for the owner. */
  outOfCredit(agent: string) {
    this.pausedFor.add(agent)
  }

  /** The owner wrote: guests may start turns again. */
  ownerWrote(agent: string) {
    this.pausedFor.delete(agent)
  }
}

/** Whether an error is the owner's credit running out (startRun's BudgetExhausted). */
export const isCreditError = (e: unknown): boolean => {
  const x = e as { status?: number; error?: string; message?: string } | undefined
  return x?.status === 402 || x?.error === 'BudgetExhausted' || /BudgetExhausted/.test(String(x?.message ?? ''))
}
