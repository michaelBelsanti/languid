// Clock helpers for schedules, now schedule Machines (src/machines-page.ts): time zones, form times,
// cadences and next runs. Times show in the time zone the owner last picked (a cookie), UTC until
// they pick one. The Schedules page itself became the Machines tab.

import type { Schedule } from './records.ts'

export const UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800 } as const

/** IANA zones the runtime knows, UTC first. */
export function zones(): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return ['UTC', ...all.filter((z) => z !== 'UTC')]
}
export const validZone = (z: string | null | undefined): z is string => {
  if (!z || z.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z })
    return true
  } catch {
    return false
  }
}

/** Minutes the zone is ahead of UTC at that instant. */
function offsetAt(zone: string, t: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t).map((x) => [x.type, x.value]))
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000) / 60000
}

/** A `datetime-local` value ("2026-11-19T09:00") read as wall time in `zone`, as an ISO instant. */
export function zonedToIso(local: string, zone: string): string | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(local)
  if (!m) return
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  if (!Number.isFinite(wall)) return
  let t = wall - offsetAt(zone, wall) * 60000
  t = wall - offsetAt(zone, t) * 60000
  return new Date(t).toISOString()
}

export function when(iso: string | number, zone: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' })
}

export function cadence(seconds: number | undefined): string {
  if (seconds === undefined) return 'Once'
  for (const [unit, size] of Object.entries(UNITS).reverse()) {
    if (seconds % size === 0) {
      const k = seconds / size
      return k === 1 ? `Every ${unit.slice(0, -1)}` : `Every ${k} ${unit}`
    }
  }
  return `Every ${seconds} seconds`
}

/** The next time it will fire, if it will. */
export function nextRun(s: Schedule, ran: boolean, now: number): number | 'due' | undefined {
  if (s.enabled !== true) return
  const start = Date.parse(s.startsAt)
  if (!Number.isFinite(start)) return
  if (s.intervalSeconds === undefined) return start > now ? start : ran ? undefined : 'due'
  if (start > now) return start
  const step = s.intervalSeconds * 1000
  return start + (Math.floor((now - start) / step) + 1) * step
}
