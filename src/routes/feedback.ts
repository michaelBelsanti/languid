// /feedback: the signed-in owner sends feedback to Languid's maintainer, the same way an agent's
// feedback tool does (saved with one of their agents, marked as the owner's), from any app page.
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

export function feedbackRoutes(ctx: PageCtx, deps: FeedbackDeps): Route[] {
  const { reads, log, signedInPage, readText, writePage, seeOtherWithNotice, takeNotice, limit, tooMany } = ctx

  /** The owner's agents, by name, with what the page calls them. */
  function ownAgents(did: string) {
    const state = reads.view()
    return deps.agentsOf(state, did).filter((n) => state.agents[n]?.owner === did).map((n) => ({ name: n, displayName: displayNameOf(state.agents[n]) }))
  }
  /** An agent named in a path, by name or handle, among the owner's. */
  const pick = (agents: { name: string }[], path: string | undefined) => {
    const a = agentOfPath(path)
    if (!a) return undefined
    return agents.find((x) => x.name === a || ctx.handleOf(x.name) === a)?.name
  }

  async function feedbackRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    if (ctx.opts.telemetry === false) return writePage(req, res, simplePage(404, 'Not found', '<p>Feedback is off on this service.</p>'))
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const retry = limit('feedback', who.did)
      if (retry) return tooMany(res, retry, 'Too much feedback at once. Try again in a minute.')
      const form = new URLSearchParams(await readText(req, 32 * 1024))
      const from = feedbackPath(form.get('from'))
      const suffix = from ? `&from=${encodeURIComponent(from)}` : ''
      const back = (n: { text: string; error?: boolean }) => seeOtherWithNotice(res, who.did, '/feedback', n, suffix)
      const name = form.get('agent') ?? ''
      const agent = ownAgents(who.did).find((a) => a.name === name)
      if (!agent) return back({ text: 'Pick one of your agents.', error: true })
      const text = form.get('text') ?? ''
      if (!text.trim()) return back({ text: 'Write something first.', error: true })
      let out
      try {
        out = await deps.submitFeedback(agent.name, form.get('kind'), text, { source: 'owner', ...(from ? { page: from } : {}) }, 'web')
      } catch (e) {
        if (e instanceof TelemetryError) return back({ text: 'Write something first.', error: true })
        throw e
      }
      if (!out.saved) return back({ text: 'That was just sent. Try again in a minute.', error: true })
      let shared = out.shared
      if (!shared && form.get('share') === '1') {
        try {
          await deps.shareFeedback(agent.name, who.did)
          shared = true
          log(`${who.handle} shared ${agent.name}'s error reports and feedback from /feedback`)
        } catch (e) {
          if (!(e instanceof TelemetryError)) throw e
          log(`/feedback: sharing ${agent.name}'s feedback failed: ${e.message}`)
        }
      }
      return back({ text: shared ? 'Thanks. Your feedback is on its way.' : `Thanks. Your feedback is saved, and stays private until you share ${agent.displayName}’s feedback in their settings.` })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on the page.</p>'))
    const from = feedbackPath(url.searchParams.get('from')) ?? undefined
    const own = ownAgents(who.did)
    const agents = await Promise.all(
      own.map(async (a) => {
        let shared = false
        try {
          shared = await deps.isShared(a.name)
        } catch (e) {
          log(`/feedback: couldn't read whether ${a.name} shares feedback: ${e instanceof Error ? e.message : String(e)}`)
        }
        return { ...a, shared }
      }),
    )
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/feedback', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/feedback', 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, feedbackPage({ agents, agent: pick(own, from), from: from === '/feedback' ? undefined : from, notice: error ? { text: error, error: true } : done ? { text: done } : undefined }))
  }

  return [{ match: (url) => url.pathname === '/feedback', handle: feedbackRequest }]
}
