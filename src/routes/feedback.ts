// /feedback: the signed-in owner sends feedback to Languid's maintainer, the same way an agent's
// feedback tool does (saved with one of their agents, marked as the owner's). App pages open a small
// box from the megaphone (NAV_JS in src/web.ts) that sends JSON here; the page is the no-script fallback.
// Sending counts as the owner's yes to share that agent's feedback, as feedback_share does.
import type http from 'node:http'
import { feedbackPage } from '../feedback-page.ts'
import { displayNameOf } from '../state.ts'
import { feedbackPage as feedbackPath, TelemetryError } from '../telemetry.ts'
import { simplePage } from '../web.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /feedback needs from createService besides PageCtx. */
export interface FeedbackDeps {
  agentsOf: (state: StateView, did: string) => string[]
  /** Save feedback the way every other path does (server.ts submitFeedback). */
  submitFeedback: (agent: string, kind: unknown, text: unknown, extra: { source: 'owner'; page?: string }, via: string) => Promise<{ saved: boolean; shared: boolean }>
  /** Share the agent's error reports and feedback with the maintainer, as the feedback_share tool does. */
  shareFeedback: (agent: string, by: string) => Promise<unknown>
  /** Whether the agent's feedback already reaches the maintainer, without making their space. */
  isShared: (agent: string) => Promise<boolean>
}

/** The agent an app path is about: /agents/<name>/… */
export function agentOfPath(path: string | undefined): string | undefined {
  const m = path?.match(/^\/agents\/([^/?#]+)/)
  if (!m || m[1] === 'new') return undefined
  try {
    return decodeURIComponent(m[1])
  } catch {
    return undefined
  }
}

const MAX_BODY = 32 * 1024

export function feedbackRoutes(ctx: PageCtx, deps: FeedbackDeps): Route[] {
  const { reads, log, signedInPage, readText, readJson, writePage, seeOtherWithNotice, takeNotice, limit, sendJson } = ctx

  /** The agent feedback from `from` goes with: the one the page is about, else the owner's first. */
  function agentFor(did: string, from: string | undefined) {
    const state = reads.view()
    const own = deps.agentsOf(state, did).filter((n) => state.agents[n]?.owner === did)
    const named = agentOfPath(from)
    const name = (named && own.find((n) => n === named || ctx.handleOf(n) === named)) || own[0]
    return name ? { name, displayName: displayNameOf(state.agents[name]) } : undefined
  }
  async function sharedOf(agent: string) {
    try {
      return await deps.isShared(agent)
    } catch (e) {
      log(`/feedback: couldn't read whether ${agent} shares feedback: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  }

  /** Save it, and share the agent's feedback when it isn't shared yet. A status and a line for the owner. */
  async function send(who: { did: string; handle: string }, text: unknown, fromRaw: unknown): Promise<{ status: number; message: string }> {
    const retry = limit('feedback', who.did)
    if (retry) return { status: 429, message: 'Too much feedback at once. Try again in a minute.' }
    const from = feedbackPath(fromRaw)
    const agent = agentFor(who.did, from)
    if (!agent) return { status: 400, message: 'Make an agent first.' }
    if (typeof text !== 'string' || !text.trim()) return { status: 400, message: 'Write something first.' }
    let out
    try {
      out = await deps.submitFeedback(agent.name, 'other', text, { source: 'owner', ...(from ? { page: from } : {}) }, 'web')
    } catch (e) {
      if (e instanceof TelemetryError) return { status: 400, message: 'Write something first.' }
      throw e
    }
    if (!out.saved) return { status: 429, message: 'That was just sent. Try again in a minute.' }
    if (!out.shared) {
      try {
        await deps.shareFeedback(agent.name, who.did)
        log(`${who.handle} shared ${agent.name}'s error reports and feedback by sending feedback`)
      } catch (e) {
        if (!(e instanceof TelemetryError)) throw e
        log(`/feedback: sharing ${agent.name}'s feedback failed: ${e.message}`)
      }
    }
    return { status: 200, message: 'Sent, thanks.' }
  }

  async function feedbackRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const json = /application\/json/i.test(req.headers.accept ?? '')
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    if (ctx.opts.telemetry === false) return json ? sendJson(res, 404, { message: 'Feedback is off on this service.' }) : writePage(req, res, simplePage(404, 'Not found', '<p>Feedback is off on this service.</p>'))
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return json ? sendJson(res, 403, { message: 'Not from this page.' }) : writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const type = req.headers['content-type'] ?? ''
      // The box on app pages: JSON in, JSON out.
      if (/^application\/json(;|$)/i.test(type)) {
        const body = await readJson(req, MAX_BODY)
        const out = await send(who, body.text, body.from)
        return sendJson(res, out.status, { ok: out.status === 200, message: out.message })
      }
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(type)) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY))
      const from = feedbackPath(form.get('from'))
      const out = await send(who, form.get('text'), from)
      return seeOtherWithNotice(res, who.did, '/feedback', { text: out.message, error: out.status !== 200 }, from ? `&from=${encodeURIComponent(from)}` : '')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on the page.</p>'))
    const from = feedbackPath(url.searchParams.get('from'))
    const agent = agentFor(who.did, from)
    const shared = agent ? await sharedOf(agent.name) : false
    // The box asks which agent the feedback goes with, and whether sending will share.
    if (json) return sendJson(res, 200, agent ? { agent: agent.name, name: agent.displayName, shared } : { agent: null })
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/feedback', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/feedback', 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, feedbackPage({ agent: agent && { ...agent, shared }, from: from === '/feedback' ? undefined : from, notice: error ? { text: error, error: true } : done ? { text: done } : undefined }))
  }

  return [{ match: (url) => url.pathname === '/feedback', handle: feedbackRequest }]
}
