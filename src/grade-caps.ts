// What grading may spend (src/grading.ts), per agent and across an owner's agents: an amount in US cents over a day,
// week or month, or no limit (Cameron, 2026-12-16: "Caps should be programmable"). Spend is counted from the grade
// records themselves (each keeps its judge cost, `costUsdMicros`), so a restart never resets it.

export type GradePer = 'day' | 'week' | 'month'
export const GRADE_PERIODS: GradePer[] = ['day', 'week', 'month']

/** A cap as config records keep it: integer cents (records hold no floats), or `none` for no limit. */
export type GradeCap = { cents: number; per: GradePer } | { none: true }

/** A cap as the service works with it: dollars over a period, or null for no limit. */
export type Cap = { usd: number; per: GradePer } | null

/** The largest cap the owner can set: $1,000 a period. */
export const MAX_CAP_CENTS = 100_000

/**
 * An agent's cap: its `gradeCap`, else the old `gradeDailyCents` read as a day cap, else `fallbackUsd` a day.
 * A malformed cap reads as the fallback.
 */
export function agentCap(evals: { gradeCap?: unknown; gradeDailyCents?: unknown } | undefined, fallbackUsd: number): Cap {
  const c = parseCap(evals?.gradeCap)
  if (c) return 'none' in c ? null : { usd: c.cents / 100, per: c.per }
  const d = evals?.gradeDailyCents
  if (typeof d === 'number' && Number.isFinite(d) && d >= 0) return { usd: d / 100, per: 'day' }
  return { usd: fallbackUsd, per: 'day' }
}

/** An owner's cap across all their agents: none set means no owner-wide limit. */
export function ownerCap(cap: unknown): Cap {
  const c = parseCap(cap)
  return c && !('none' in c) ? { usd: c.cents / 100, per: c.per } : null
}

/** A stored cap, or undefined when it isn't one. */
export function parseCap(v: unknown): GradeCap | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (o.none === true) return { none: true }
  if (typeof o.cents === 'number' && Number.isInteger(o.cents) && o.cents >= 0 && o.cents <= MAX_CAP_CENTS && GRADE_PERIODS.includes(o.per as GradePer)) return { cents: o.cents, per: o.per as GradePer }
  return undefined
}

/**
 * What a caller asked for: `usd` a number of dollars (or a string such as "0.50" or "$1"), or null / "none" for no
 * limit; `per` day (the default), week or month. Throws a message for the caller when it isn't one.
 */
export function capFromInput(usd: unknown, per: unknown): GradeCap {
  if (usd === null || usd === 'none') return { none: true }
  const n = typeof usd === 'number' ? usd : typeof usd === 'string' ? Number(usd.trim().replace(/^\$/, '')) : NaN
  if (!Number.isFinite(n) || n < 0) throw new Error('the cap is an amount in dollars, such as 0.50, or none')
  const cents = Math.round(n * 100)
  if (cents > MAX_CAP_CENTS) throw new Error(`the cap is at most $${MAX_CAP_CENTS / 100}`)
  const p = per === undefined || per === null || per === '' ? 'day' : per
  if (!GRADE_PERIODS.includes(p as GradePer)) throw new Error('per is day, week or month')
  return { cents, per: p as GradePer }
}

/** When the period holding `now` began (UTC): midnight, Monday's midnight, or the 1st of the month. */
export function periodStart(per: GradePer, now = Date.now()): number {
  const d = new Date(now)
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  if (per === 'day') return day
  if (per === 'week') return day - ((d.getUTCDay() + 6) % 7) * 86_400_000
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

/** The earliest any period can start: what a spend count must read back to (a month is at most 31 days). */
export const SPEND_WINDOW_MS = 32 * 86_400_000

/** "$0.10 a day", "$5.00 a month", "no limit". */
export function capWords(cap: Cap): string {
  return cap ? `$${cap.usd.toFixed(2)} a ${cap.per}` : 'no limit'
}

/** "this day" reads oddly: "today", "this week", "this month". */
export const periodWords = (per: GradePer) => (per === 'day' ? 'today' : `this ${per}`)

/** Dollars from a grade's judge cost in millionths of a dollar. */
export const microsToUsd = (m: unknown) => (typeof m === 'number' && Number.isFinite(m) && m > 0 ? m / 1e6 : 0)

/** Dollars as integer millionths, for a record. */
export const usdToMicros = (usd: number) => Math.max(0, Math.round(usd * 1e6))

/** What `spent` since the start of the cap's period adds up to, and whether `cost` more would go over. */
export function overCap(cap: Cap, spentUsd: number, costUsd: number): boolean {
  return !!cap && spentUsd + costUsd > cap.usd
}
