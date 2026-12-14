// An agent's wakeups held back after a failed routine run: 1, 2, 4… minutes, at most an hour. Kept in host.sqlite
// (kv namespace `wakeupBackoff`) so a restart doesn't start the count over. It lived only in memory until 2026-12-14,
// when one owner's routine on an unfunded model key failed again right after each of about twenty deploys, then 1, 2,
// 4… minutes later, most of the day's 56 failed runs (async first: nothing lives only in process memory).

export const WAKEUP_BACKOFF_NS = 'wakeupBackoff'

/** The longest wait between tries. */
export const MAX_BACKOFF_MS = 3_600_000

export interface Backoff {
  /** Not before this time (ms since the epoch). */
  after: number
  /** Failed runs in a row. */
  failures: number
}

interface Kv {
  getKv<T = unknown>(ns: string, key: string): T | undefined
  setKv(ns: string, key: string, value: unknown): void
  deleteKv(ns: string, key: string): void
}

/** The hold after one more failure: `base` × 2^failures (2^7 at most), capped at an hour; none when `base` is 0. */
export function nextBackoff(prev: Backoff | undefined, now: number, base: number): Backoff {
  const failures = (prev?.failures ?? 0) + 1
  return { failures, after: base <= 0 ? 0 : now + Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(failures, 7)) }
}

/** Each agent's hold, in the host store when there is one (in memory otherwise: tests, no data dir). */
export class WakeupBackoff {
  private kv: () => Kv | undefined
  private mem = new Map<string, Backoff>()

  constructor(kv: () => Kv | undefined) {
    this.kv = kv
  }

  get(name: string): Backoff | undefined {
    const kv = this.kv()
    return kv ? kv.getKv<Backoff>(WAKEUP_BACKOFF_NS, name) : this.mem.get(name)
  }

  /** Whether the agent's wakeups are held back right now. */
  holding(name: string, now = Date.now()): boolean {
    return (this.get(name)?.after ?? 0) > now
  }

  /** Count one more failure and hold the agent's wakeups back; returns the failures in a row. */
  fail(name: string, base: number, now = Date.now()): number {
    const next = nextBackoff(this.get(name), now, base)
    const kv = this.kv()
    if (kv) kv.setKv(WAKEUP_BACKOFF_NS, name, next)
    else this.mem.set(name, next)
    return next.failures
  }

  /** A run worked (or the owner changed something): start the count over. */
  delete(name: string) {
    const kv = this.kv()
    // Called after every routine run that works: write only when there's a hold to drop.
    if (kv) {
      if (kv.getKv(WAKEUP_BACKOFF_NS, name) !== undefined) kv.deleteKv(WAKEUP_BACKOFF_NS, name)
    } else this.mem.delete(name)
  }
}
