// The installation owner's ops pages: /admin/logs, /admin/feedback and /admin/messages.
import type http from 'node:http'
import { adminFeedbackPage, adminLogsPage, adminMessagesPage } from '../admin.ts'
import { type feedbackInbox, type SharedAgent, triageFilter } from '../feedback-triage.ts'
import { opsAuthority } from '../manager.ts'
import { KINDS, LEVELS, type OpsLog } from '../ops.ts'
import { TELEMETRY_RECIPIENT } from '../telemetry.ts'
import { notFoundPage, sentence, simplePage } from '../web.ts'
import type { OpsMessages } from '../messages.ts'
import type { PageCtx, Route } from './ctx.ts'

type FeedbackInbox = ReturnType<typeof feedbackInbox>

/** What /admin/logs, /admin/feedback and /admin/messages needs from createService besides PageCtx. */
export interface AdminOpsDeps {
  ops: OpsLog
  opsMessages: OpsMessages
  feedbackItems: FeedbackInbox['items']
  triageFeedback: FeedbackInbox['triage']
  maintainerDids: () => string[]
  sharedWith: (dids: string[], n: number) => Promise<SharedAgent[]>
}

export function adminOpsRoutes(ctx: PageCtx, deps: AdminOpsDeps): Route[] {
  const { readState, reads, log, webSession, pageLimit, tooMany, readText, writePage, seeOther, issueNotice, takeNotice } = ctx
  const { ops, opsMessages, feedbackItems, triageFeedback, maintainerDids, sharedWith } = deps

  /** `/admin/logs`: the ops events, for the installation owner only (everyone else gets not-found). */
  async function adminLogsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !install || who.did !== install) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows logs.</p>'))
    const level = url.searchParams.get('level') ?? undefined
    const kind = url.searchParams.get('kind') ?? undefined
    const { events, fromMemory } = await ops.list()
    return writePage(req, res, adminLogsPage({ events, fromMemory, ...(level && (LEVELS as readonly string[]).includes(level) ? { level } : {}), ...(kind && (KINDS as readonly string[]).includes(kind) ? { kind } : {}) }))
  }

  /** `/admin/feedback`: what agents sent the maintainer, from every agent whose owner shares it. Installation owner only. */
  async function adminFeedbackRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !install || who.did !== install) return writePage(req, res, notFoundPage(url.pathname))
    const kind = url.searchParams.get('kind') ?? undefined
    let status: string | undefined
    try { status = triageFilter(url.searchParams.get('status') ?? undefined) }
    catch { return writePage(req, res, simplePage(400, 'Bad request', '<p>Status must be open, resolved, or all.</p>')) }
    // Only feedback with no reply to the agent yet.
    const open = url.searchParams.get('open') === '1'
    const view = async (notice?: { text: string; error?: boolean }) => {
      const agents = await sharedWith(maintainerDids(), Number.MAX_SAFE_INTEGER)
      const feedback = await feedbackItems({ limit: 500 }, agents)
      const notSharing = Object.keys(reads.view().agents).length - agents.length
      return adminFeedbackPage({ feedback, sharing: agents.length, notSharing, destination: TELEMETRY_RECIPIENT(), kind, status, notice, ...(open ? { open } : {}) })
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', '<p>Use the form on this service.</p>'))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      try {
        await triageFeedback({ feedback: form.get('feedback'), status: form.get('status'), note: form.get('note') ?? '', fix: form.get('fix') ?? '' }, who.did)
        issueNotice(who.did, '/admin/feedback', 'done', 'Private triage saved. No message was sent.')
        const back = new URLSearchParams({ ...(kind ? { kind } : {}), ...(status ? { status } : {}), ...(open ? { open: '1' } : {}), done: 'Private triage saved. No message was sent.' })
        return seeOther(res, `/admin/feedback?${back}`)
      } catch (e: any) { return writePage(req, res, await view({ text: e.message ?? 'Triage could not be saved.', error: true })) }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the feedback page.</p>'))
    const notice = takeNotice(who.did, '/admin/feedback', 'done', url.searchParams.get('done'), req.method === 'GET')
    return writePage(req, res, await view(notice ? { text: notice } : undefined))
  }

  /** `/admin/messages`: send a message to owners' Inboxes from the ops account, or delete one. Installation owner only. */
  async function adminMessagesRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !install || who.did !== install) return writePage(req, res, notFoundPage(url.pathname))
    const view = async (notice?: { text: string; error?: boolean }) => {
      const state = reads.view()
      const owners = Object.entries(state.owners ?? {}).map(([did, o]) => ({ did, handle: o.handle }))
      if (state.owner && !owners.some((o) => o.did === state.owner!.did)) owners.push({ did: state.owner.did, handle: state.owner.handle })
      owners.sort((a, b) => a.handle.localeCompare(b.handle))
      const messages = await opsMessages.all()
      return adminMessagesPage({ messages, dismissed: opsMessages.dismissals(), owners, from: reads.ops()?.handle, ...(notice ? { notice } : {}) })
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 64 * 1024))
      const action = form.get('action')
      try {
        if (action === 'send') {
          const to = form.get('to') || undefined
          const state = reads.view()
          if (to && !state.owners?.[to] && state.owner?.did !== to) return writePage(req, res, await view({ text: 'Pick someone who has signed up.', error: true }))
          const title = form.get('title') ?? '', body = form.get('body') ?? ''
          if (!title.trim() || !body.trim()) return writePage(req, res, await view({ text: 'Write a title and a message.', error: true }))
          if (!state.ops) await opsAuthority(readState)
          const m = await opsMessages.send({ title, body, ...(to ? { to } : {}) })
          log(`messages: sent ${m.rkey} to ${to ?? 'everyone'}`)
          return writePage(req, res, await view({ text: to ? `Sent to ${state.owners?.[to]?.handle ?? state.owner?.handle ?? to}.` : 'Sent to everyone.' }))
        }
        if (action === 'delete') {
          await opsMessages.remove(form.get('message') ?? '')
          return writePage(req, res, await view({ text: 'Deleted.' }))
        }
      } catch (e: any) {
        log(`messages: ${action} failed: ${e?.stack ?? e}`)
        return writePage(req, res, await view({ text: sentence(e?.message ?? 'That failed. Try again.'), error: true }))
      }
      return writePage(req, res, await view({ text: 'Pick Send or Delete.', error: true }))
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on the page.</p>'))
    return writePage(req, res, await view())
  }

  return [
    { match: (url) => url.pathname === '/admin/logs', handle: adminLogsRequest },
    { match: (url) => url.pathname === '/admin/feedback', handle: adminFeedbackRequest },
    { match: (url) => url.pathname === '/admin/messages', handle: adminMessagesRequest },
  ]
}
