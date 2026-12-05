// Wait for quiet (Cameron, 2026-12-05: "can we add debouncing as well, made configurable"): in a group or
// thread, a message that would wake an agent waits until the place has been quiet for a while, so a burst
// ("hey" / "can you" / "look at this") starts one run, not three. Each new message there resets the wait,
// up to a cap. DMs don't wait. The setting is per bot (Discord, Telegram) or per Colibri Space.

// No imports: colibri.ts and records' readers load this early.
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** The choices, in seconds: 0 is Off. */
export const QUIET_CHOICES = [0, 2, 5, 15, 30] as const
/** What a place waits when its owner chose nothing. */
export const DEFAULT_QUIET = 5
/** A burst never waits longer than this many windows, nor this long. */
const CAP_WINDOWS = 4
const CAP_MS = 60_000

export const quietLabel = (s: number) => (s ? `${s}s` : 'Off')

/** A stored or submitted choice, in seconds, if it's one of QUIET_CHOICES. */
export function readQuiet(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && (QUIET_CHOICES as readonly number[]).includes(n) ? n : undefined
}

/** The wait for a place, in ms: none in a DM, else the setting (default DEFAULT_QUIET). */
export const quietMs = (kind: 'dm' | 'group' | 'thread', seconds: number | undefined) => (kind === 'dm' ? 0 : (readQuiet(seconds) ?? DEFAULT_QUIET) * 1000)

/** The Wait for quiet control: a menu that saves on change (Save without scripts). */
export function quietControl(action: string, seconds: number | undefined, hidden: Record<string, string> = { action: 'quiet' }): string {
  const current = readQuiet(seconds) ?? DEFAULT_QUIET
  return (
    `<form method="post" action="${esc(action)}">${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}` +
    `<select name="quiet" data-submit aria-label="Wait for quiet">${QUIET_CHOICES.map((s) => `<option value="${s}"${s === current ? ' selected' : ''}>${quietLabel(s)}</option>`).join('')}</select>` +
    `<noscript><button class="small">Save</button></noscript></form>`
  )
}

interface Pending<T> {
  items: T[]
  first: number
  timer?: ReturnType<typeof setTimeout>
  waiters: ((items: T[]) => void)[]
}

/**
 * Groups what arrives in one place until it's quiet for `windowMs` (each arrival resets the wait; never longer
 * than 4 windows or a minute from the first). Every caller's promise resolves with the whole burst, in order.
 */
export class Bursts<T> {
  private readonly open = new Map<string, Pending<T>>()
  private readonly now: () => number

  constructor(o: { now?: () => number } = {}) {
    this.now = o.now ?? Date.now
  }

  add(key: string, item: T, windowMs: number): Promise<T[]> {
    if (windowMs <= 0) return Promise.resolve([item])
    const now = this.now()
    let p = this.open.get(key)
    if (!p) {
      p = { items: [], first: now, waiters: [] }
      this.open.set(key, p)
    }
    p.items.push(item)
    const done = new Promise<T[]>((resolve) => p!.waiters.push(resolve))
    clearTimeout(p.timer)
    const cap = p.first + Math.min(CAP_WINDOWS * windowMs, CAP_MS)
    const at = Math.min(now + windowMs, cap)
    const flush = () => {
      if (this.open.get(key) !== p) return
      this.open.delete(key)
      for (const w of p!.waiters) w(p!.items)
    }
    p.timer = setTimeout(flush, Math.max(0, at - now))
    return done
  }

  /** Places waiting now (tests, status). */
  get size() {
    return this.open.size
  }
}
