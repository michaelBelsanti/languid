// Daily visits: which of the service's pages each owner opened, by day, for the operator.
//
// Only for owners who turned telemetry on (state.preferences[did].telemetry === true); nothing is
// counted for anyone else. One ai.languid.ops.visit record per owner per UTC day, in the ops space
// (src/ops.ts): when they first and last came that day, and how many times they opened each page,
// by route template (/agents/:name/settings, never a thread's id, a query string or anything typed).
//
// Counted in memory and written with the ops events (every 30 seconds, and on shutdown), each time
// as the whole day's record under one key, merged with what an earlier process wrote. Records older
// than 90 days are deleted once a day, like ops events.

import type { SpaceRepo } from './atproto/space.ts'
import { RETENTION_DAYS } from './ops.ts'
import { noop } from './noop.ts'

export const VISIT_COLLECTION = 'ai.languid.ops.visit'

/** ai.languid.ops.visit: one owner's visits on one UTC day. */
export interface Visit {
  owner: string
  handle: string
  /** YYYY-MM-DD, UTC. */
  day: string
  firstAt: string
  lastAt: string
  /** Times each page was opened (or form sent), by route template. */
  routes: Record<string, number>
  count: number
}

/** At most this many distinct routes a day per owner; past it, they count as "other". */
const MAX_ROUTES = 60

/** The record key of an owner's day: the day and their DID (both valid in a record key). */
export const visitKey = (owner: string, day: string) => `${day}_${owner}`

/**
 * The route template of a page request, or undefined when it isn't one worth counting (static
 * files, XRPC, sign-in, the sites host). Each path segment is kept only when it's a plain word, and
 * an agent's name always becomes :name, so nothing an owner typed or picked ends up in the record.
 */
export function routeTemplate(method: string, pathname: string, accept = ''): string | undefined {
  if (pathname.startsWith('/xrpc/') || pathname.startsWith('/oauth/') || pathname.startsWith('/_sites') || pathname.startsWith('/fonts/') || /\.(js|css|svg|png|jpe?g|ico|ttf|woff2?|json|txt|sh|ps1|xml)$/i.test(pathname)) return undefined
  if (method === 'GET') {
    if (!accept.includes('text/html')) return undefined
  } else if (method !== 'POST') return undefined
  const parts = pathname.split('/').filter(Boolean)
  if (parts.length > 6) return undefined
  const word = (s: string) => (/^[a-z][a-z-]{0,23}$/.test(s) ? s : ':id')
  if (parts[0] === 'agents' && parts[1] && parts[1] !== 'new') return '/' + ['agents', ':name', ...parts.slice(2).map(word)].join('/')
  if (parts[0] === 'admin' && parts[1] === 'owners') return '/admin/owners/:handle'
  if (parts[0] === 'docs' && parts.length > 1) return '/docs/:page'
  return '/' + parts.map(word).join('/')
}

/** Visits counted since the last write, by owner and day. */
export class Visits {
  /** Days counted and not yet written, by record key. */
  private pending = new Map<string, Visit>()
  /** Each day's total as this process last wrote it (today's and yesterday's only). */
  private written = new Map<string, Visit>()
  private lastPrune = 0
  private log: (line: string) => void
  private clock: () => number

  constructor(log: (line: string) => void = noop, clock: () => number = Date.now) {
    this.log = log
    this.clock = clock
  }

  /** Count one page an owner opened. Never throws. */
  note(owner: string, handle: string, route: string) {
    const at = new Date(this.clock()).toISOString()
    const day = at.slice(0, 10)
    const key = visitKey(owner, day)
    const v = this.pending.get(key) ?? { owner, handle, day, firstAt: at, lastAt: at, routes: {}, count: 0 }
    const r = route in v.routes || Object.keys(v.routes).length < MAX_ROUTES ? route : 'other'
    v.routes[r] = (v.routes[r] ?? 0) + 1
    v.count++
    v.lastAt = at
    v.handle = handle
    this.pending.set(key, v)
  }

  /** Write each day counted since the last write, merged into its record. Resolves once written or dropped. */
  async flush(repo: SpaceRepo) {
    const batch = [...this.pending.entries()]
    this.pending.clear()
    for (const [key, v] of batch) {
      try {
        // A day this process hasn't written yet may have a record from before a restart: add to that.
        const before = this.written.get(key) ?? (await repo.get<Visit>(VISIT_COLLECTION, key))?.value
        const out = before ? mergeVisits(before, v) : v
        await repo.put(VISIT_COLLECTION, key, { ...out })
        this.written.set(key, out)
      } catch (e: any) {
        this.log(`visits: ${key} not written: ${e?.message ?? e}`)
      }
    }
    // Only today's and yesterday's totals can still grow.
    const keep = new Date(this.clock() - 86400_000).toISOString().slice(0, 10)
    for (const k of [...this.written.keys()]) if (k.slice(0, 10) < keep) this.written.delete(k)
    await this.maybePrune(repo)
  }

  /** Every visit record, newest day first. */
  async list(repo: SpaceRepo): Promise<Visit[]> {
    return (await repo.list<Visit>(VISIT_COLLECTION)).map((r) => r.value).sort((a, b) => b.day.localeCompare(a.day))
  }

  /** Once a day, delete records older than the retention window. */
  private async maybePrune(repo: SpaceRepo) {
    if (this.clock() - this.lastPrune < 24 * 3600_000) return
    this.lastPrune = this.clock()
    try {
      const cutoff = new Date(this.clock() - RETENTION_DAYS * 86400_000).toISOString().slice(0, 10)
      const old = (await repo.list<Visit>(VISIT_COLLECTION)).filter((r) => r.value.day < cutoff)
      for (const r of old) await repo.delete(VISIT_COLLECTION, r.rkey)
      if (old.length) this.log(`visits: deleted ${old.length} record(s) older than ${RETENTION_DAYS} days`)
    } catch (e: any) {
      this.log(`visits: prune failed: ${e?.message ?? e}`)
    }
  }
}

/** One day's record with more of the same day's visits added. */
export function mergeVisits(a: Visit, b: Visit): Visit {
  const routes = { ...a.routes }
  for (const [r, n] of Object.entries(b.routes)) {
    const key = r in routes || Object.keys(routes).length < MAX_ROUTES ? r : 'other'
    routes[key] = (routes[key] ?? 0) + n
  }
  return {
    owner: a.owner,
    handle: b.handle || a.handle,
    day: a.day,
    firstAt: a.firstAt < b.firstAt ? a.firstAt : b.firstAt,
    lastAt: a.lastAt > b.lastAt ? a.lastAt : b.lastAt,
    routes,
    count: a.count + b.count,
  }
}
