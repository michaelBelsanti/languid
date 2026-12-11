// Product analytics pages (src/analytics-pages.ts): /admin/analytics and /admin/analytics/funnel for the
// installation owner, and the public /what-we-collect.
import type http from 'node:http'
import { type Analytics, dayRange, errText, type FirstSeen, funnel, type Rollup, series } from '../analytics/index.ts'
import { DEFAULT_FUNNEL } from '../analytics-events.ts'
import { adminAnalyticsPage, adminFunnelPage, whatWeCollectPage } from '../analytics-pages.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { isAdmin } from '../admins.ts'

export interface AnalyticsDeps {
  analytics: Analytics
  /** The launch numbers for the last `days` days (server.ts). */
  traffic?: (days: number) => Promise<import('../site-traffic.ts').TrafficReport>
}

export function analyticsRoutes(ctx: PageCtx, deps: AnalyticsDeps): Route[] {
  const { reads, log, webSession, pageLimit, tooMany, readText, writePage, seeOther, issueNotice, takeNotice } = ctx
  const { analytics } = deps
  const { nsid } = analytics

  /** The installation owner, or undefined once the response is sent. */
  function admin(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return void tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return void writePage(req, res, notFoundPage(url.pathname))
    return who
  }

  async function explorerRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = admin(url, req, res, ip)
    if (!who) return
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const action = new URLSearchParams(await readText(req, 4096)).get('action')
      let text: string
      try {
        await analytics.flush({ rollup: false })
        if (action === 'rebuild') {
          const r = await analytics.rollups.rebuild()
          text = `Recounted from ${r.batches} saved batch${r.batches === 1 ? '' : 'es'}.`
        } else {
          const r = await analytics.rollups.run()
          text = r.rebuilt ? `Recounted from ${r.batches} saved batch${r.batches === 1 ? '' : 'es'}.` : `Counted ${r.batches} new batch${r.batches === 1 ? '' : 'es'}.`
        }
        log(`${who.handle} ${action === 'rebuild' ? 'recounted' : 'updated'} analytics: ${text}`)
      } catch (e: unknown) {
        log(`analytics: ${action} from /admin/analytics failed: ${errText(e)}`)
        text = `Counting failed: ${errText(e)}`
      }
      issueNotice(who.did, '/admin/analytics', 'done', text)
      return seeOther(res, `/admin/analytics?done=${encodeURIComponent(text)}`)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the analytics page.</p>'))
    const types = analytics.registry.list()
    const type = analytics.registry.get(url.searchParams.get('type') ?? '') ?? types.find((t) => t.name === 'page.viewed') ?? types[0]
    const splits = Object.entries(type.props).filter(([, p]) => p.type !== 'int' && p.type !== 'duration').map(([k]) => k)
    const split = splits.find((s) => s === url.searchParams.get('split')) ?? (splits.length === 1 ? splits[0] : undefined)
    const days = [7, 30, 90].find((d) => String(d) === url.searchParams.get('days')) ?? 30
    const range = dayRange(new Date().toISOString().slice(0, 10), days)
    let rollups: Rollup[] = []
    let updatedAt: string | undefined
    let readError: string | undefined
    try {
      const store = await analytics.store()
      rollups = (await store.list<Rollup>(nsid.rollup)).map((r) => r.value).filter((r) => r.day >= range[0])
      updatedAt = (await store.get<{ updatedAt?: string }>(nsid.state, 'self'))?.value?.updatedAt
    } catch (e: unknown) {
      readError = `The ops space couldn't be read: ${errText(e)}`
    }
    const traffic = await deps.traffic?.(7).catch((e: unknown) => void log(`analytics: traffic unreadable: ${errText(e)}`))
    const totals: Record<string, number> = {}
    for (const r of rollups) totals[r.type] = (totals[r.type] ?? 0) + r.total
    const done = takeNotice(who.did, '/admin/analytics', 'done', url.searchParams.get('done'), req.method === 'GET')
    return writePage(req, res, adminAnalyticsPage({
      types, type: type.name, splits, ...(split ? { split } : {}), days, series: series(rollups, type.name, range, split), totals,
      ...(updatedAt ? { updatedAt } : {}),
      ...(traffic ? { traffic } : {}),
      ...(readError ? { notice: { text: readError, error: true } } : done ? { notice: { text: done } } : {}),
    }))
  }

  async function funnelRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = admin(url, req, res, ip)
    if (!who) return
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows the funnel.</p>'))
    const candidates = analytics.registry.list().filter((t) => t.once)
    const asked = url.searchParams.getAll('step').filter((s) => candidates.some((t) => t.name === s))
    // Steps go in registry order, which is the order an owner meets them.
    const steps = candidates.map((t) => t.name).filter((s) => (asked.length ? asked : DEFAULT_FUNNEL).includes(s))
    let firsts: FirstSeen[] = []
    try {
      const store = await analytics.store()
      firsts = (await store.list<FirstSeen>(nsid.firstSeen)).map((r) => r.value)
    } catch (e: unknown) {
      log(`analytics: funnel unreadable: ${errText(e)}`)
    }
    const f = funnel(firsts, steps)
    return writePage(req, res, adminFunnelPage({ candidates, steps, ...f }))
  }

  async function collectRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const retry = pageLimit(ip, undefined)
    if (retry) return tooMany(res, retry)
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows what Languid collects.</p>'))
    return writePage(req, res, whatWeCollectPage(analytics.registry.list()))
  }

  return [
    { match: (url) => url.pathname === '/admin/analytics', handle: explorerRequest },
    { match: (url) => url.pathname === '/admin/analytics/funnel', handle: funnelRequest },
    { match: (url) => url.pathname === '/what-we-collect', handle: collectRequest },
  ]
}
