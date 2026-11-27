// What the dashboards show, computed from rollups and firstSeen records: an event's counts per day
// (split by a prop), and a funnel of once-per-subject types by the week subjects entered it.

import type { FirstSeen, Rollup } from './rollup.ts'

export interface Series {
  days: string[]
  /** Per day: events, unique subjects, and events by each value of the split prop. */
  rows: { day: string; total: number; unique: number; split: Record<string, number> }[]
  /** The split prop's values, most events first. */
  values: string[]
}

const DAY_MS = 86400_000

/** The last `days` UTC days up to `today`, oldest first. */
export function dayRange(today: string, days: number): string[] {
  const end = Date.parse(`${today}T00:00:00Z`)
  return Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10))
}

/** One type's rollups as a daily series over `days`, split by `prop` when given. */
export function series(rollups: Rollup[], type: string, days: string[], prop?: string): Series {
  const by = new Map(rollups.filter((r) => r.type === type).map((r) => [r.day, r]))
  const totals = new Map<string, number>()
  const rows = days.map((day) => {
    const r = by.get(day)
    const split: Record<string, number> = {}
    if (r && prop) for (const c of r.counts ?? []) if (c.prop === prop) {
      split[c.value] = (split[c.value] ?? 0) + c.n
      totals.set(c.value, (totals.get(c.value) ?? 0) + c.n)
    }
    return { day, total: r?.total ?? 0, unique: r?.uniqueSubjects ?? 0, split }
  })
  return { days, rows, values: [...totals].sort((a, b) => b[1] - a[1]).map(([v]) => v) }
}

export interface FunnelCohort {
  /** The Monday (UTC) of the week subjects reached the first step. */
  week: string
  /** Subjects that reached each step, having reached every step before it, in order. */
  reached: number[]
}

/** Monday of the UTC week holding `iso`, as YYYY-MM-DD. */
export function weekOf(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  return new Date(d.getTime() - back * DAY_MS).toISOString().slice(0, 10)
}

/**
 * A funnel over once-per-subject types, `steps` in order: each subject is in the cohort of the week
 * it first reached steps[0], and counts at a step when it reached that step and every one before it,
 * no earlier than the step before. Newest week first; `total` is every week together.
 */
export function funnel(firsts: FirstSeen[], steps: string[]): { cohorts: FunnelCohort[]; total: number[] } {
  const at = steps.map((s) => new Map((firsts.find((f) => f.type === s)?.subjects ?? []).map((x) => [x.subject, x.at])))
  const cohorts = new Map<string, number[]>()
  const total = steps.map(() => 0)
  for (const [subject, start] of at[0] ?? new Map<string, string>()) {
    const week = weekOf(start)
    const row = cohorts.get(week) ?? steps.map(() => 0)
    let prev = start
    for (let i = 0; i < steps.length; i++) {
      const t = i === 0 ? start : at[i].get(subject)
      if (!t || t < prev) break
      row[i]++
      total[i]++
      prev = t
    }
    cohorts.set(week, row)
  }
  return { cohorts: [...cohorts].sort((a, b) => b[0].localeCompare(a[0])).map(([week, reached]) => ({ week, reached })), total }
}

/**
 * A funnel over any event types, from saved events: a subject counts at a step when it did that
 * step after every step before it, in order (each step's first time after the step before). Events
 * with no subject don't count. Returns how many subjects reached each step.
 */
export function eventFunnel(events: { type: string; subject?: string; at: string }[], steps: string[]): number[] {
  const reached = steps.map(() => 0)
  if (!steps.length) return reached
  const bySubject = new Map<string, { type: string; at: string }[]>()
  for (const e of events) {
    if (!e.subject || !steps.includes(e.type)) continue
    const list = bySubject.get(e.subject) ?? []
    list.push(e)
    bySubject.set(e.subject, list)
  }
  for (const list of bySubject.values()) {
    list.sort((a, b) => a.at.localeCompare(b.at))
    let i = 0
    for (const e of list) {
      if (e.type !== steps[i]) continue
      reached[i]++
      if (++i === steps.length) break
    }
  }
  return reached
}
