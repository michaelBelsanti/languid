// /inbox: calls of the owner's agents waiting on their yes, answered from one page (Waiting); Updates (`?view=updates`) is
// the feed of messages from Languid, served by src/routes/notifications.ts.
import type { PairingRow } from '../inbound/pairing.ts'
import type http from 'node:http'
import { serviceLabel } from '../atproto/service-proxy.ts'
import { inboxPage, type McpSignInCardView, type PendingApproval, type PendingSignIn } from '../inbox-page.ts'
import type { InviteCard } from '../groups-page.ts'
import type { RoutinePauseCard } from '../routine-pause.ts'
import type { SpendCapCard } from '../spend-caps.ts'
import { sentence, simplePage } from '../web.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import type { Harness } from '../harness.ts'
import { formContent, formFields, type ElicitAction } from '../mcp-elicit.ts'
import type { PageCtx, Route } from './ctx.ts'
import { agentFilterText, matchAgents } from '../agent-filter.ts'
import { displayNameOf } from '../state.ts'

/** What /inbox needs from createService besides PageCtx. */
export interface InboxDeps {
  store: (agent: unknown, owner: string | null) => Promise<Harness>
  answerApproval: (h: Harness, requestUri: unknown, approved: boolean, o: { always?: boolean; by: string; via: string; elicit?: { action: ElicitAction; content?: Record<string, unknown> } }) => Promise<unknown>
  ownerApprovals: (did: string) => Promise<PendingApproval[]>
  /** Undo the last change to an agent's instructions (after Approve on an instruction fix). */
  undoInstructions: (h: Harness, did: string) => Promise<unknown>
  /** Invites to groups waiting for the owner's agents (src/groups-service.ts). */
  invites?: (did: string) => Promise<InviteCard[]>
  /** After Allow on more access for an agent on the owner's account: the sign-in page that grants it, if it lacks some. */
  signInAfter?: (h: Harness, requestUri: string) => Promise<string | undefined>
  /** Access the owner allowed for agents on their account that no sign-in has granted yet: one Inbox card each. */
  pendingSignIns?: (did: string) => Promise<PendingSignIn[]>
  /** MCP servers that refused a stored sign-in: one card each, with Sign in again (src/mcp-signin-cards.ts). */
  mcpSignIns?: (did: string) => McpSignInCardView[]
  /** Agents whose routines were turned off because a model's sign-in is gone: one card per agent and provider (src/routine-pause.ts). */
  routinePauses?: (did: string) => RoutinePauseCard[]
  /** Agents paused for today by their daily credit cap (src/spend-caps.ts). */
  spendCaps?: (did: string) => SpendCapCard[]
  /** Resume on one of those cards: turn the agent's routines paused for `provider` back on. Returns how many. */
  resumeRoutines?: (agent: string, provider: string) => Promise<number>
  /** Each agent's replies waiting on the owner's 👍/👎 in Training (the Inbox means you). */
  toReview?: (did: string) => Promise<{ agent: string; label: string; count: number }[]>
  /** Pairing requests waiting on the owner's Discord and Telegram bots (src/inbound/pairing.ts). */
  pairings?: (did: string) => PairingRow[]
  /** Approve or deny one; false when it's gone or expired. */
  answerPairing?: (did: string, app: string, bot: string, code: string, approve: boolean) => Promise<boolean>
  /** Messages from Languid the owner hasn't opened, for the Updates view's count. */
  unreadUpdates?: (did: string) => number
}

export function inboxRoutes(ctx: PageCtx, deps: InboxDeps): Route[] {
  const { reads, log, signedInPage, readText, writePage, seeOther, issueNotice, takeNotice } = ctx
  const { store, answerApproval, ownerApprovals, invites, undoInstructions, signInAfter, pendingSignIns, routinePauses, spendCaps, resumeRoutines, mcpSignIns, pairings, answerPairing, toReview, unreadUpdates } = deps

  async function inboxRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const back = (notice: { text: string; error?: boolean; undo?: string }, to?: string | null) => {
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text, ...(notice.undo ? { undo: notice.undo } : {}) })
      // A path on this site only: not `//host` or `/\host`, which browsers read as another host.
      const path = to && to.startsWith('/') && !to.startsWith('//') && !/[\r\n\\]/.test(to) ? to : '/inbox'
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
      // A pairing request on one of the owner's bots (the bot's owner is checked there).
      if ((action === 'pair-approve' || action === 'pair-deny') && answerPairing) {
        try {
          const ok = await answerPairing(who.did, form.get('app') ?? '', form.get('bot') ?? '', form.get('code') ?? '', action === 'pair-approve')
          if (ok) log(`inbox: ${who.handle} ${action === 'pair-approve' ? 'approved' : 'denied'} a pairing request`)
          return back({ text: !ok ? 'That request is gone or expired.' : action === 'pair-approve' ? 'Paired.' : 'Turned down.' })
        } catch (e) {
          return back({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      const agents = reads.view().agents
      const known = Object.hasOwn(agents, agent) ? agents[agent] : undefined
      if (!known || known.owner !== who.did) return back({ text: 'No such agent.', error: true })
      if (action === 'accept' || action === 'decline' || action === 'cancel') return answerQuestion(form, agent, action, back)
      if (action === 'resume-routines' && resumeRoutines) {
        try {
          const n = await resumeRoutines(agent, form.get('provider') ?? '')
          if (n) log(`inbox: ${who.handle} resumed ${n} paused routine(s) of ${agent}`)
          return back(n ? { text: 'Resumed.' } : { text: 'Those routines are no longer paused.', error: true })
        } catch (e) {
          return back({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      if (action === 'undo-instructions') {
        try {
          await undoInstructions(await store(agent, who.did), who.did)
          log(`inbox: ${who.handle} undid the last change to ${agent}'s instructions`)
          return back({ text: 'Restored the previous instructions' })
        } catch (e) {
          return back({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      if (action !== 'allow' && action !== 'always' && action !== 'deny') return back({ text: 'Pick Allow or Deny.', error: true })
      // One card can stand for several identical requests (src/inbox-page.ts groupApprovals): answer each.
      const requests = [...new Set(form.getAll('request'))].slice(0, 200)
      try {
        const h = await store(agent, who.did)
        let out: unknown
        let answered = 0
        let first: unknown
        for (const [i, request] of requests.entries()) {
          try {
            const got = await answerApproval(h, request, action !== 'deny', { ...(action === 'always' && i === 0 ? { always: true } : {}), by: who.did, via: 'web' })
            if (i === 0) out = got
            answered++
          } catch (e) {
            // Answered elsewhere or timed out meanwhile: fine while another in the group still took the answer.
            if (!(e instanceof XrpcHttpError && e.error === 'NotWaiting')) throw e
            first ??= e
          }
        }
        if (!answered) throw first ?? new XrpcHttpError(400, 'NotWaiting', 'not waiting')
        // More access for an agent on the owner's account: Allow goes straight on to signing in again as it.
        const signIn =
          action !== 'deny' && signInAfter
            ? await signInAfter(h, requests[0]).catch((e) => {
                log(`inbox: signInAfter(${agent}) failed: ${e instanceof Error ? e.message : e}`)
                return undefined
              })
            : undefined
        if (signIn) {
          log(`inbox: ${who.handle} approved ${requests[0]} for ${agent}; on to sign in`)
          return seeOther(res, signIn)
        }
        log(`inbox: ${who.handle} ${action === 'deny' ? 'denied' : action === 'always' ? 'always allowed' : 'approved'} ${answered} request(s) ${requests[0]} for ${agent}`)
        if ((out as { instructions?: boolean } | undefined)?.instructions) return back({ text: 'Updated instructions', undo: agent }, form.get('back'))
        const verb = action === 'deny' ? 'Denied' : 'Allowed'
        const scopeChange = (out as { scopeChange?: { readyAt?: string } } | undefined)?.scopeChange
        if (scopeChange) return back({ text: `Allowed. Sign in again under Access in ${agent}’s Settings to grant it.` }, form.get('back'))
        const rule = (out as { rule?: { xrpc?: string; service?: string } } | undefined)?.rule
        const saved = rule?.xrpc ? `Allowed, and ${rule.xrpc} now runs without asking.` : rule?.service ? `Allowed, and ${serviceLabel(rule.service)} is now approved.` : answered > 1 ? `${verb} all ${answered}.` : `${verb}.`
        return back({ text: saved }, form.get('back'))
      } catch (e: any) {
        if (e instanceof XrpcHttpError && e.error === 'NotWaiting') return back({ text: 'That one already has an answer, or its time ran out.', error: true }, form.get('back'))
        if (!(e instanceof XrpcHttpError)) log(`inbox ${action} for ${agent} failed: ${e?.stack ?? e}`)
        return back({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true }, form.get('back'))
      }
    }
    async function answerQuestion(form: URLSearchParams, agent: string, action: ElicitAction, back: (n: { text: string; error?: boolean }, to?: string | null) => void) {
      try {
        const h = await store(agent, who!.did)
        const uri = form.get('request') ?? ''
        const req = h.approvalRequest(uri.slice(uri.lastIndexOf('/') + 1))
        const e = req?.uri === uri ? req.value.elicitation : undefined
        if (!e) return back({ text: 'That one already has an answer, or its time ran out.', error: true }, form.get('back'))
        let content: Record<string, unknown> | undefined
        if (action === 'accept' && e.mode === 'form') {
          const fields = formFields(JSON.parse(e.schema ?? '{}'))
          if (typeof fields === 'string') return back({ text: 'Languid can’t show this form. Decline it instead.', error: true }, form.get('back'))
          const got = formContent(fields, form)
          if ('problem' in got) return back({ text: sentence(got.problem), error: true }, form.get('back'))
          content = got.content
        }
        await answerApproval(h, uri, action === 'accept', { by: who!.did, via: 'web', elicit: { action, ...(content ? { content } : {}) } })
        log(`inbox: ${who!.handle} answered a question (${action}) for ${agent}`)
        return back({ text: action === 'accept' ? 'Sent.' : action === 'decline' ? 'Declined.' : 'Dismissed.' }, form.get('back'))
      } catch (e) {
        if (e instanceof XrpcHttpError && e.error === 'NotWaiting') return back({ text: 'That one already has an answer, or its time ran out.', error: true }, form.get('back'))
        if (!(e instanceof XrpcHttpError)) log(`inbox answer for ${agent} failed: ${e instanceof Error ? e.stack : String(e)}`)
        return back({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true }, form.get('back'))
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    const [items, waitingInvites, signIns, reviews] = await Promise.all([ownerApprovals(who.did), invites ? invites(who.did).catch(() => []) : Promise.resolve([]), pendingSignIns ? pendingSignIns(who.did).catch(() => []) : Promise.resolve([]), toReview ? toReview(who.did).catch(() => []) : Promise.resolve([])])
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/inbox', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/inbox', 'error', url.searchParams.get('error'), consume)
    const undo = done && url.searchParams.get('undo')
    const agents = reads.view().agents
    const mine = (n: string) => (Object.hasOwn(agents, n) && agents[n].owner === who.did ? agents[n] : undefined)
    // The agent filter (`?agent=`): only the cards of the owner's agents it picks out.
    const text = agentFilterText(url)
    const only = text ? new Set(matchAgents(Object.values(agents).filter((a) => a.owner === who.did).map((a) => a.name), mine, text)) : undefined
    const keep = <T>(list: T[], agent: (x: T) => string) => (only ? list.filter((x) => only.has(agent(x))) : list)
    const mcp = keep(mcpSignIns?.(who.did) ?? [], (c) => c.agent)
    const pairs = keep(pairings?.(who.did) ?? [], (p) => p.agent)
    // Cards that don't name their agent in their own words get its name from here.
    const agentNames = Object.fromEntries([...mcp, ...pairs].flatMap((x) => (mine(x.agent) ? [[x.agent, displayNameOf(mine(x.agent)!)]] : [])))
    return writePage(
      req,
      res,
      inboxPage({
        items: keep(items, (a) => a.agent),
        invites: keep(waitingInvites, (i) => i.agent.name),
        signIns: keep(signIns, (p) => p.agent),
        paused: keep(routinePauses?.(who.did) ?? [], (p) => p.agent),
        capped: keep(spendCaps?.(who.did) ?? [], (c) => c.agent),
        mcp,
        reviews: keep(reviews, (r) => r.agent),
        pairings: pairs,
        agentNames,
        ...(text ? { filter: { text, matched: only!.size } } : {}),
        ...(url.searchParams.get('view') ? { view: url.searchParams.get('view')! } : {}),
        now: Date.now(),
        unread: unreadUpdates?.(who.did) ?? 0,
        notice: error ? { text: error, error: true } : done ? { text: done } : undefined,
        ...(undo && Object.hasOwn(agents, undo) ? { undo } : {}),
      }),
    )
  }

  return [
    { match: (url, req) => url.pathname === '/inbox' && !(url.searchParams.get('view') === 'updates' && (req.method === 'GET' || req.method === 'HEAD')), handle: inboxRequest },
  ]
}
