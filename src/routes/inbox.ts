// /inbox: calls of the owner's agents waiting on their yes, answered from one page.
import type http from 'node:http'
import { serviceLabel } from '../atproto/service-proxy.ts'
import { inboxPage, type PendingApproval } from '../inbox-page.ts'
import { sentence, simplePage } from '../web.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import type { Harness } from '../harness.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /inbox needs from createService besides PageCtx. */
export interface InboxDeps {
  store: (agent: unknown, owner: string | null) => Promise<Harness>
  answerApproval: (h: Harness, requestUri: unknown, approved: boolean, o: { always?: boolean; by: string; via: string }) => Promise<unknown>
  ownerApprovals: (did: string) => Promise<PendingApproval[]>
}

export function inboxRoutes(ctx: PageCtx, deps: InboxDeps): Route[] {
  const { reads, log, signedInPage, readText, writePage, seeOther, issueNotice, takeNotice } = ctx
  const { store, answerApproval, ownerApprovals } = deps

  async function inboxRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const back = (notice: { text: string; error?: boolean }, to?: string | null) => {
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })
      const path = to && to.startsWith('/') && !to.startsWith('//') && !/[\r\n]/.test(to) ? to : '/inbox'
      const targetPath = new URL(path, 'http://x').pathname
      issueNotice(who.did, targetPath, notice.error ? 'error' : 'done', notice.text)
      seeOther(res, `${path}${path.includes('?') ? '&' : '?'}${q}`)
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const agent = form.get('agent') ?? ''
      const action = form.get('action')
      const agents = reads.view().agents
      const known = Object.hasOwn(agents, agent) ? agents[agent] : undefined
      if (!known || known.owner !== who.did) return back({ text: 'No such agent.', error: true })
      if (action !== 'allow' && action !== 'always' && action !== 'deny') return back({ text: 'Pick Allow or Deny.', error: true })
      try {
        const out = await answerApproval(await store(agent, who.did), form.get('request'), action !== 'deny', { ...(action === 'always' ? { always: true } : {}), by: who.did, via: 'web' })
        log(`inbox: ${who.handle} ${action === 'deny' ? 'denied' : action === 'always' ? 'always allowed' : 'approved'} ${form.get('request')} for ${agent}`)
        const saved = (out as any)?.rule?.service ? `Allowed, and ${serviceLabel((out as any).rule.service)} is now approved.` : action === 'deny' ? 'Denied.' : 'Allowed.'
        return back({ text: saved }, form.get('back'))
      } catch (e: any) {
        if (e instanceof XrpcHttpError && e.error === 'NotWaiting') return back({ text: 'That one already has an answer, or its time ran out.', error: true }, form.get('back'))
        if (!(e instanceof XrpcHttpError)) log(`inbox ${action} for ${agent} failed: ${e?.stack ?? e}`)
        return back({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true }, form.get('back'))
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    const state = reads.view()
    const items = await ownerApprovals(who.did)
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/inbox', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/inbox', 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, inboxPage({ items, now: Date.now(), notice: error ? { text: error, error: true } : done ? { text: done } : undefined }))
  }

  return [
    { match: (url) => url.pathname === '/inbox', handle: inboxRequest },
  ]
}
