// What stops a chat from running up the owner's bill: a bounded memory of messages already taken
// (dedupe), a cap on turns bots start in a row (two agents answering each other), and limits on what
// guests (anyone but the owner) may start, kept apart from the owner's own rate limit.

/** A map that forgets its oldest entries past `max`, and entries older than `ttlMs`. */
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

export interface GuestLimitOptions {
  /** Turns one guest may start per window. */
  perWindow: number
  windowMs: number
  /** Turns one guest may start per UTC day. */
  perDay: number
  /** What one guest's turns may cost per UTC day (USD). */
  usdPerDay: number
  /** What all guests' turns with one agent may cost per UTC day (USD). */
  agentUsdPerDay: number
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d)

/** The defaults, which LANGUID_GUEST_* environment variables change. */
export const guestLimitDefaults = (env: NodeJS.ProcessEnv = process.env): GuestLimitOptions => ({
  perWindow: num(env.LANGUID_GUEST_TURNS_PER_10M, 5),
  windowMs: 10 * 60_000,
  perDay: num(env.LANGUID_GUEST_TURNS_PER_DAY, 40),
  usdPerDay: num(env.LANGUID_GUEST_USD_PER_DAY, 0.5),
  agentUsdPerDay: num(env.LANGUID_GUEST_AGENT_USD_PER_DAY, 3),
})

const day = (now: number) => new Date(now).toISOString().slice(0, 10)

interface Tally {
  day: string
  turns: number
  usd: number
  recent: number[]
}

/**
 * Limits on turns guests start, per agent and sender (`<app>:<sender id>`). They never touch the
 * owner's own rate limit, so a stranger can't lock the owner out of their agent. After a turn fails
 * for want of credit, no guest or bot starts another with that agent until its owner writes.
 */
export class GuestLimits {
  private readonly o: GuestLimitOptions
  private readonly senders = new Lru<string, Tally>(10_000, 2 * 24 * 3600_000)
  private readonly agents = new Lru<string, Tally>(5_000, 2 * 24 * 3600_000)
  private readonly paused = new Set<string>()
  constructor(o: Partial<GuestLimitOptions> = {}) {
    this.o = { ...guestLimitDefaults(), ...o }
  }

  private tally(lru: Lru<string, Tally>, key: string, now: number): Tally {
    const t = lru.get(key, now)
    if (t && t.day === day(now)) return t
    const fresh = { day: day(now), turns: 0, usd: 0, recent: [] }
    lru.set(key, fresh, now)
    return fresh
  }

  /** Why `sender` may not start a turn with `agent` now, or undefined when it may. */
  check(agent: string, sender: string, now = Date.now()): string | undefined {
    if (this.paused.has(agent)) return "the agent's owner is out of credit"
    const a = this.tally(this.agents, agent, now)
    if (a.usd >= this.o.agentUsdPerDay) return "guests have used today's allowance for this agent"
    const s = this.tally(this.senders, `${agent}\u0000${sender}`, now)
    if (s.usd >= this.o.usdPerDay) return "you have used today's allowance"
    if (s.turns >= this.o.perDay) return "you have sent today's messages"
    s.recent = s.recent.filter((t) => now - t < this.o.windowMs)
    if (s.recent.length >= this.o.perWindow) return 'too many messages; try again in a few minutes'
    return undefined
  }

  /** A guest's turn started. */
  took(agent: string, sender: string, now = Date.now()) {
    const s = this.tally(this.senders, `${agent}\u0000${sender}`, now)
    s.turns++
    s.recent.push(now)
  }

  /** What a guest's turn cost, once it ended. */
  spent(agent: string, sender: string, usd: number, now = Date.now()) {
    if (!(usd > 0)) return
    this.tally(this.senders, `${agent}\u0000${sender}`, now).usd += usd
    this.tally(this.agents, agent, now).usd += usd
  }

  /** A turn failed for want of credit: guests and bots wait for the owner. */
  outOfCredit(agent: string) {
    this.paused.add(agent)
  }

  /** The owner wrote: guests may start turns again. */
  ownerWrote(agent: string) {
    this.paused.delete(agent)
  }
}

/** Whether an error is the owner's credit running out (startRun's BudgetExhausted). */
export const isCreditError = (e: unknown): boolean => {
  const x = e as { status?: number; error?: string; message?: string } | undefined
  return x?.status === 402 || x?.error === 'BudgetExhausted' || /BudgetExhausted/.test(String(x?.message ?? ''))
}
