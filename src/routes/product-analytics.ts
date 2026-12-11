// Product analytics for owners' own apps (src/analytics-projects.ts, docs/site/analytics*.md):
//
// - the capture API, PostHog's shape: POST /i/v0/e/ (one event) and /batch/ (many), and the same
//   bodies at /xrpc/ai.languid.analytics.capture; open to any origin, with the public project key
// - the read API for the project's owner (a sign-in key or the browser session):
//   /api/analytics/projects[/<id>[/trends|/funnel|/event-types[/<name>]]]
// - the browser script and the Node client, at /static/analytics.js and /static/analytics-node.mjs
// - the pages: /analytics and /analytics/<id>
import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import { errText, type EventType } from '../analytics/index.ts'
import { type CaptureError, type CaptureInput, MAX_BATCH_EVENTS, type Project, type Projects } from '../analytics-projects.ts'
import { parseProps, projectPage, projectsPage } from '../product-analytics-pages.ts'
import { notFoundPage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { formPage } from './form-page.ts'

export interface ProductAnalyticsDeps {
  projects: Projects
  /** The owner a request's `Authorization: Bearer` sign-in key stands for. */
  bearerOwner: (req: http.IncomingMessage) => string | undefined
  /** This service's public address, for snippets. */
  origin: () => string
}

const CAPTURE_PATHS = new Set(['/i/v0/e', '/i/v0/e/', '/e', '/e/', '/capture', '/capture/', '/batch', '/batch/', '/xrpc/ai.languid.analytics.capture'])
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }
const MAX_CAPTURE_BODY = 1024 * 1024

const sdk = (file: string) => fs.readFileSync(new URL(`../analytics-sdk/${file}`, import.meta.url), 'utf8')
const BROWSER_JS = sdk('browser.js')
const NODE_JS = sdk('node.mjs')
const etag = (s: string) => `"${crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)}"`

export function productAnalyticsRoutes(ctx: PageCtx, deps: ProductAnalyticsDeps): Route[] {
  const { log, webSession, limit, tooMany, readText, writePage, seeOther, seeOtherWithNotice, takeNotice, sendJson, signedInPage } = ctx
  const { projects, bearerOwner } = deps

  const fail = (res: http.ServerResponse, status: number, error: CaptureError, extra: Record<string, unknown> = {}) => sendJson(res, status, { ...error, ...extra }, CORS)

  async function captureRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      return res.end()
    }
    if (req.method !== 'POST') return fail(res, 405, { type: 'validation_error', code: 'method_not_allowed', detail: 'Send events with POST.' })
    const byIp = limit('captureIp', ip)
    if (byIp) return tooMany(res, byIp)
    let body: Record<string, unknown>
    try {
      const text = await readText(req, MAX_CAPTURE_BODY)
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      body = parsed as Record<string, unknown>
    } catch (e: unknown) {
      const big = e instanceof Error && /over \d+ bytes/.test(e.message)
      return fail(res, big ? 413 : 400, { type: 'validation_error', code: 'invalid_payload', detail: big ? 'The request is over 1 MB. Send fewer events at once.' : 'The body must be a JSON object.' })
    }
    const key = typeof body.api_key === 'string' ? body.api_key : typeof body.token === 'string' ? body.token : ''
    if (!key) return fail(res, 401, { type: 'authentication_error', code: 'invalid_api_key', detail: 'Add api_key: your project key, which starts with lpk_.', attr: 'api_key' })
    let project: Project | undefined
    try {
      project = await projects.byKey(key)
    } catch (e: unknown) {
      log(`analytics: projects unreadable: ${errText(e)}`)
      return fail(res, 503, { type: 'validation_error', code: 'unavailable', detail: 'Languid can’t take events right now. Try again shortly.' })
    }
    if (!project) return fail(res, 401, { type: 'authentication_error', code: 'invalid_api_key', detail: 'No project has this key. Copy the key from your project’s page in Languid.', attr: 'api_key' })
    const byKey = limit('captureKey', project.id)
    if (byKey) return tooMany(res, byKey)
    const batch = Array.isArray(body.batch) ? (body.batch as CaptureInput[]) : undefined
    if (batch && batch.length > MAX_BATCH_EVENTS) return fail(res, 400, { type: 'validation_error', code: 'invalid_payload', detail: `A batch holds ${MAX_BATCH_EVENTS} events at most.`, attr: 'batch' })
    const inputs: CaptureInput[] = batch ?? [{ event: body.event, distinct_id: body.distinct_id, properties: body.properties, timestamp: body.timestamp }]
    let r: Awaited<ReturnType<Projects['capture']>>
    try {
      r = await projects.capture(project, inputs)
    } catch (e: unknown) {
      log(`analytics: capture for project ${project.id} failed: ${errText(e)}`)
      return fail(res, 503, { type: 'validation_error', code: 'unavailable', detail: 'Languid can’t take events right now. Try again shortly.' })
    }
    const skipped = r.skipped.length ? { skipped: r.skipped } : {}
    if (!r.rejected.length) return sendJson(res, 200, { status: 'Ok', accepted: r.accepted, ...(r.ignored ? { ignored: r.ignored } : {}), ...skipped }, CORS)
    if (!batch) return fail(res, 400, r.rejected[0].error)
    const n = r.rejected.length
    return fail(res, 400, { type: 'validation_error', code: 'some_events_rejected', detail: `${n} of ${inputs.length} event${inputs.length === 1 ? '' : 's'} weren’t saved; the others were. See rejected.` }, { accepted: r.accepted, rejected: r.rejected, ...skipped })
  }

  function staticRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, notFoundPage(url.pathname))
    const browser = url.pathname === '/static/analytics.js'
    const body = browser ? BROWSER_JS : NODE_JS
    const tag = etag(body)
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, { etag: tag, 'access-control-allow-origin': '*' })
      return res.end()
    }
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'x-content-type-options': 'nosniff',
      etag: tag,
      ...(browser ? {} : { 'content-disposition': 'inline; filename="languid-analytics.mjs"' }),
    })
    return res.end(req.method === 'HEAD' ? undefined : body)
  }

  /** The read API's caller: a sign-in key, or the browser's session. */
  function apiOwner(req: http.IncomingMessage): string | undefined {
    if (req.headers.authorization) return bearerOwner(req)
    return ctx.logins ? webSession(req.headers.cookie)?.did : undefined
  }

  const typeJson = (t: EventType) => ({ ...t })
  const projectJson = (p: Project) => ({ id: p.id, name: p.name, api_key: p.key, created_at: p.createdAt })

  async function apiRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const owner = apiOwner(req)
    const retry = owner ? limit('owner', owner) : limit('authFailures', ip)
    if (retry) return tooMany(res, retry)
    if (!owner) return sendJson(res, 401, { type: 'authentication_error', code: 'not_signed_in', detail: 'Send Authorization: Bearer with your Languid sign-in key, or sign in.' })
    // A browser's session cookie changes things only from Languid's own pages, as JSON.
    if (!req.headers.authorization && req.method !== 'GET' && req.method !== 'HEAD') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return sendJson(res, 403, { type: 'authentication_error', code: 'wrong_origin', detail: 'Send this request from Languid, or with Authorization: Bearer.' })
      if (req.method === 'POST' && !/^application\/json(;|$)/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, { type: 'validation_error', code: 'unsupported_media_type', detail: 'Send JSON.' })
    }
    const parts = url.pathname.replace(/\/+$/, '').split('/').slice(3) // after /api/analytics
    try {
      if (parts[0] !== 'projects') return sendJson(res, 404, { type: 'validation_error', code: 'not_found', detail: `Nothing at ${url.pathname}.` })
      if (parts.length === 1) {
        if (req.method === 'GET') return sendJson(res, 200, { results: (await projects.list(owner)).map(projectJson) })
        if (req.method === 'POST') {
          const body = await ctx.readJson(req, 4096)
          const p = await projects.create(owner, String(body.name ?? ''))
          return sendJson(res, 201, projectJson(p))
        }
        return sendJson(res, 405, { type: 'validation_error', code: 'method_not_allowed', detail: 'Use GET or POST.' })
      }
      const p = await projects.get(owner, parts[1])
      if (!p) return sendJson(res, 404, { type: 'validation_error', code: 'not_found', detail: 'You have no project with this id.' })
      const days = Number(url.searchParams.get('days')) || undefined
      if (parts.length === 2 && req.method === 'GET') return sendJson(res, 200, { ...projectJson(p), event_types: (await projects.types(p)).map(typeJson) })
      if (parts[2] === 'trends' && parts.length === 3 && req.method === 'GET') {
        const t = await projects.trends(p, { event: url.searchParams.get('event') ?? undefined, days, split: url.searchParams.get('breakdown') ?? url.searchParams.get('split') ?? undefined })
        return sendJson(res, 200, {
          event: t.event, days: t.days, ...(t.split ? { breakdown: t.split } : {}),
          results: t.series.rows.map((r) => ({ day: r.day, count: r.total, people: r.unique, ...(t.split ? { breakdown: r.split } : {}) })),
          totals: t.totals,
        })
      }
      if (parts[2] === 'funnel' && parts.length === 3 && req.method === 'GET') {
        const steps = url.searchParams.getAll('steps').flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean)
        if (steps.length < 2) return sendJson(res, 400, { type: 'validation_error', code: 'invalid_steps', detail: 'Pass two events or more in steps, in order: steps=signed_up,plan_upgraded', attr: 'steps' })
        const f = await projects.funnel(p, { steps, days })
        if (f.steps.length < steps.length) return sendJson(res, 400, { type: 'validation_error', code: 'unknown_event', detail: `Not defined in this project: ${steps.filter((s) => !f.steps.some((x) => x.event === s)).join(', ')}`, attr: 'steps' })
        return sendJson(res, 200, { days: f.days, results: f.steps.map((s, i) => ({ event: s.event, order: i, count: s.count, ...(i ? { conversion_from_previous: f.steps[i - 1].count ? s.count / f.steps[i - 1].count : 0 } : {}) })) })
      }
      if (parts[2] === 'event-types') {
        if (parts.length === 3 && req.method === 'GET') return sendJson(res, 200, { results: (await projects.types(p)).map(typeJson) })
        if (parts.length === 3 && req.method === 'POST') {
          const body = await ctx.readJson(req, 16 * 1024)
          const t = typeFromBody(body)
          try {
            await projects.define(p, t)
          } catch (e: unknown) {
            return sendJson(res, 400, { type: 'validation_error', code: 'invalid_event_type', detail: errText(e) })
          }
          return sendJson(res, 201, typeJson(t))
        }
        if (parts.length === 4 && req.method === 'DELETE') {
          const name = decodeURIComponent(parts[3])
          const gone = await projects.undefine(p, name).catch((e: unknown) => sendJson(res, 400, { type: 'validation_error', code: 'invalid_event_type', detail: errText(e) }))
          if (res.headersSent) return
          return gone ? sendJson(res, 200, { deleted: name }) : sendJson(res, 404, { type: 'validation_error', code: 'not_found', detail: `${name} isn't defined.` })
        }
      }
      return sendJson(res, 404, { type: 'validation_error', code: 'not_found', detail: `Nothing at ${req.method} ${url.pathname}.` })
    } catch (e: unknown) {
      const status = (e as { status?: number })?.status
      if (status === 400 || status === 413) return sendJson(res, status, { type: 'validation_error', code: 'invalid_payload', detail: errText(e) })
      log(`analytics: ${req.method} ${url.pathname} failed: ${errText(e)}`)
      return sendJson(res, 503, { type: 'server_error', code: 'unavailable', detail: `Languid couldn’t read your analytics just now (${errText(e)}). Try again shortly.` })
    }
  }

  async function pagesRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const path = url.pathname.replace(/\/+$/, '')
    const id = /^\/analytics\/([a-z2-7]{10})$/.exec(path)?.[1]
    if (path !== '/analytics' && !id) return writePage(req, res, notFoundPage(url.pathname))
    const consume = req.method === 'GET'
    const noticeFor = (p: string) => {
      const done = takeNotice(who.did, p, 'done', url.searchParams.get('done'), consume)
      const error = takeNotice(who.did, p, 'error', url.searchParams.get('error'), consume)
      return error ? { text: error, error: true } : done ? { text: done } : undefined
    }
    if (!id) {
      return formPage(ctx, req, res, {
        actions: {
          create: async (form) => {
            try {
              const p = await projects.create(who.did, form.get('name') ?? '')
              return seeOtherWithNotice(res, who.did, `/analytics/${p.id}`, { text: `Made ${p.name}. Paste the snippet into your site, or send the test event.` })
            } catch (e: unknown) {
              log(`analytics: ${who.handle} couldn't make a project: ${errText(e)}`)
              return seeOtherWithNotice(res, who.did, '/analytics', { text: `The project wasn’t made: ${errText(e)}`, error: true })
            }
          },
        },
        otherwise: () => seeOther(res, '/analytics'),
        otherMethods: 'Use the form on the page.',
        render: async () => {
          let list: Project[] = []
          let readError: string | undefined
          try {
            list = await projects.list(who.did)
          } catch (e: unknown) {
            readError = `Your projects couldn’t be read just now: ${errText(e)}`
          }
          const n = readError ? { text: readError, error: true } : noticeFor('/analytics')
          return writePage(req, res, projectsPage({ projects: list, ...(n ? { notice: n } : {}) }))
        },
      })
    }
    const p = await projects.get(who.did, id).catch((e) => {
      ctx.log(`product-analytics: get project ${id} failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (!p) return writePage(req, res, notFoundPage(url.pathname))
    const base = `/analytics/${p.id}`
    return formPage(ctx, req, res, {
      maxBody: 32 * 1024,
      actions: {
        define: async (form) => {
          const t: EventType = {
            name: (form.get('name') ?? '').trim(),
            description: (form.get('description') ?? '').trim(),
            class: form.get('class') === 'essential' ? 'essential' : 'usage',
            subject: form.get('subject') === 'none' ? 'none' : 'pseudonym',
            props: parseProps(form.get('props') ?? ''),
            retentionDays: Math.trunc(Number(form.get('retention'))) || 90,
            ...(form.get('once') ? { once: true } : {}),
            since: new Date().toISOString(),
          }
          await projects.define(p, t)
          return seeOtherWithNotice(res, who.did, base, { text: `Saved. ${p.name} now saves ${t.name}.` }, '#define')
        },
        undefine: async (form) => {
          const name = form.get('name') ?? ''
          await projects.undefine(p, name)
          return seeOtherWithNotice(res, who.did, base, { text: `${p.name} no longer saves ${name}. Its saved events and counts stay.` })
        },
        delete: async () => {
          await projects.remove(p)
          return seeOtherWithNotice(res, who.did, '/analytics', { text: `Deleted ${p.name}.` })
        },
      },
      onError: (e, action) => {
        log(`analytics: ${action} on project ${p.id} failed: ${errText(e)}`)
        return seeOtherWithNotice(res, who.did, base, { text: `That didn’t work: ${errText(e)}`, error: true }, action === 'define' ? '#define' : '')
      },
      otherwise: () => seeOther(res, base),
      otherMethods: 'Use the forms on the page.',
      render: async () => {
        try {
          const days = Number(url.searchParams.get('days')) || 30
          const trends = await projects.trends(p, { event: url.searchParams.get('event') ?? undefined, days, split: url.searchParams.get('split') ?? undefined })
          const steps = url.searchParams.getAll('step')
          const funnel = await projects.funnel(p, { steps, days: Number(url.searchParams.get('fdays')) || 30 })
          const [recent, seen] = [await projects.recent(p), await projects.seen(p)]
          const want = url.searchParams.get('define')
          const define = want ? (seen.find((s) => s.name === want) ?? { name: want, count: 0, lastAt: '', props: {} }) : undefined
          const n = noticeFor(base)
          return writePage(req, res, projectPage({ origin: deps.origin(), project: p, types: trends.types, recent, seen, trends, funnel, ...(define ? { define } : {}), ...(n ? { notice: n } : {}) }))
        } catch (e: unknown) {
          log(`analytics: project ${p.id} page failed: ${errText(e)}`)
          const empty = { event: '', days: 30, series: { days: [], rows: [], values: [] }, totals: {} }
          return writePage(req, res, projectPage({ origin: deps.origin(), project: p, types: [], recent: [], seen: [], trends: empty, funnel: { steps: [], days: 30 }, readError: `This project couldn’t be read just now: ${errText(e)}` }))
        }
      },
    })
  }

  return [
    { match: (url) => CAPTURE_PATHS.has(url.pathname), handle: captureRequest },
    { match: (url) => url.pathname === '/static/analytics.js' || url.pathname === '/static/analytics-node.mjs', handle: (url, req, res) => staticRequest(url, req, res) },
    { match: (url) => url.pathname === '/api/analytics' || url.pathname.startsWith('/api/analytics/'), handle: apiRequest },
    { match: (url) => url.pathname === '/analytics' || url.pathname === '/analytics/' || url.pathname.startsWith('/analytics/'), handle: pagesRequest },
  ]
}

/** An event type from the read API's JSON (PostHog has no equivalent; props as { name: { type, values } }). */
function typeFromBody(b: Record<string, unknown>): EventType {
  const props: EventType['props'] = {}
  const raw = b.properties ?? b.props
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const t = typeof v === 'string' ? { type: v } : (v as { type?: unknown; values?: unknown })
      props[k] = (t?.type === 'enum' ? { type: 'enum', values: Array.isArray(t.values) ? t.values.map(String) : [] } : { type: String(t?.type) }) as EventType['props'][string]
    }
  }
  return {
    name: String(b.name ?? ''),
    description: String(b.description ?? ''),
    class: b.class === 'essential' ? 'essential' : 'usage',
    subject: b.subject === 'none' ? 'none' : 'pseudonym',
    props,
    retentionDays: Math.trunc(Number(b.retention_days ?? b.retentionDays)) || 90,
    ...(b.once === true ? { once: true } : {}),
    ...(b.fold === true ? { fold: true } : {}),
    since: new Date().toISOString(),
  }
}
