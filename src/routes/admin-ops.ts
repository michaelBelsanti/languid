// The installation owner's ops pages: /admin/logs, /admin/feedback, /admin/messages, /admin/system and /errors.
import type http from 'node:http'
import { adminFeedbackPage, adminLogsPage, adminMessagesPage, adminSystemPage } from '../admin.ts'
import { type feedbackInbox, type SharedAgent, triageFilter } from '../feedback-triage.ts'
import { opsAuthority } from '../manager.ts'
import { KINDS, LEVELS, type OpsLog } from '../ops.ts'
import { TELEMETRY_RECIPIENT } from '../telemetry.ts'
import { esc, notFoundPage, page, sentence, simplePage } from '../web.ts'
import type { OpsMessages } from '../messages.ts'
import type { SystemNote } from '../system-note.ts'
import type { PageCtx, Route } from './ctx.ts'
import { formPage } from './form-page.ts'
import { isAdmin } from '../admins.ts'

type FeedbackInbox = ReturnType<typeof feedbackInbox>

/** What /admin/logs, /admin/feedback and /admin/messages needs from createService besides PageCtx. */
export interface AdminOpsDeps {
  ops: OpsLog
  opsMessages: OpsMessages
  /** The languid-system block's text, and pushing a change to the agents loaded now (how many it reached). */
  systemNote: SystemNote
  pushSystemNote: () => Promise<number>
  feedbackItems: FeedbackInbox['items']
  triageFeedback: FeedbackInbox['triage']
  maintainerDids: () => string[]
  sharedWith: (dids: string[], n: number) => Promise<SharedAgent[]>
}

export function adminOpsRoutes(ctx: PageCtx, deps: AdminOpsDeps): Route[] {
  const { readState, reads, log, webSession, signedInPage, pageLimit, tooMany, readText, writePage, seeOther, issueNotice, takeNotice } = ctx
  const { ops, opsMessages, systemNote, pushSystemNote, feedbackItems, triageFeedback, maintainerDids, sharedWith } = deps

  /** `/admin/logs`: the ops events, for the installation owner only (everyone else gets not-found). */
  async function adminLogsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows logs.</p>'))
    const level = url.searchParams.get('level') ?? undefined
    const kind = url.searchParams.get('kind') ?? undefined
    const subject = url.searchParams.get('subject')?.trim().slice(0, 300) || undefined
    const { events, fromMemory } = await ops.list()
    return writePage(req, res, adminLogsPage({ events, fromMemory, ...(subject ? { subject } : {}), ...(level && (LEVELS as readonly string[]).includes(level) ? { level } : {}), ...(kind && (KINDS as readonly string[]).includes(kind) ? { kind } : {}) }))
  }

  /** `/admin/feedback`: what agents sent the maintainer, from every agent whose owner shares it. Installation owner only. */
  async function adminFeedbackRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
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
    // Writes to every owner's Inbox or every agent's prompt: the installation owner only, not every admin.
    if (!who || who.did !== install) return writePage(req, res, notFoundPage(url.pathname))
    const view = async (notice?: { text: string; error?: boolean }) => {
      const state = reads.view()
      const owners = Object.entries(state.owners ?? {}).map(([did, o]) => ({ did, handle: o.handle }))
      if (state.owner && !owners.some((o) => o.did === state.owner!.did)) owners.push({ did: state.owner.did, handle: state.owner.handle })
      owners.sort((a, b) => a.handle.localeCompare(b.handle))
      const messages = await opsMessages.all()
      return adminMessagesPage({ messages, dismissed: opsMessages.dismissals(), owners, from: reads.ops()?.handle, ...(notice ? { notice } : {}) })
    }
    return formPage(ctx, req, res, {
      maxBody: 64 * 1024,
      actions: {
        send: async (form) => {
          const to = form.get('to') || undefined
          const state = reads.view()
          if (to && !state.owners?.[to] && state.owner?.did !== to) return writePage(req, res, await view({ text: 'Pick someone who has signed up.', error: true }))
          const title = form.get('title') ?? '', body = form.get('body') ?? ''
          if (!title.trim() || !body.trim()) return writePage(req, res, await view({ text: 'Write a title and a message.', error: true }))
          if (!state.ops) await opsAuthority(readState)
          const m = await opsMessages.send({ title, body, ...(to ? { to } : {}) })
          log(`messages: sent ${m.rkey} to ${to ?? 'everyone'}`)
          return writePage(req, res, await view({ text: to ? `Sent to ${state.owners?.[to]?.handle ?? state.owner?.handle ?? to}.` : 'Sent to everyone.' }))
        },
        delete: async (form) => {
          await opsMessages.remove(form.get('message') ?? '')
          return writePage(req, res, await view({ text: 'Deleted.' }))
        },
      },
      onError: async (e, action) => {
        log(`messages: ${action} failed: ${e instanceof Error ? e.stack : String(e)}`)
        return writePage(req, res, await view({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true }))
      },
      otherwise: async () => writePage(req, res, await view({ text: 'Pick Send or Delete.', error: true })),
      otherMethods: 'Use the form on the page.',
      render: async () => writePage(req, res, await view()),
    })
  }

  /** `/admin/system`: edit the languid-system block every agent carries, see its versions, restore one. Installation owner only. */
  async function adminSystemRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    // Writes to every owner's Inbox or every agent's prompt: the installation owner only, not every admin.
    if (!who || who.did !== install) return writePage(req, res, notFoundPage(url.pathname))
    const view = async (notice?: { text: string; error?: boolean }) => {
      await systemNote.load(true)
      return adminSystemPage({ text: systemNote.current(), builtIn: systemNote.isBuiltIn(), history: systemNote.history(), ...(notice ? { notice } : {}) })
    }
    const saved = async (text: string | undefined, what: string) => {
      if (!reads.view().ops) await opsAuthority(readState)
      await systemNote.save(text, who.did)
      const n = await pushSystemNote()
      log(`system note: ${what}, pushed to ${n} loaded agents`)
      return writePage(req, res, await view({ text: `${what}. ${n} agent${n === 1 ? '' : 's'} running now ${n === 1 ? 'has' : 'have'} it; the rest get it when they next load.` }))
    }
    return formPage(ctx, req, res, {
      maxBody: 64 * 1024,
      actions: {
        save: async (form) => saved(form.get('text') ?? '', 'Saved'),
        builtIn: async () => saved(undefined, 'Back to the built-in text'),
        restore: async (form) => {
          const v = systemNote.history().find((x) => x.rkey === form.get('version'))
          if (!v) return writePage(req, res, await view({ text: 'That version is gone.', error: true }))
          return saved(v.builtIn ? undefined : v.text, 'Restored')
        },
      },
      onError: async (e, action) => {
        log(`system note: ${action} failed: ${e instanceof Error ? e.stack : String(e)}`)
        return writePage(req, res, await view({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true }))
      },
      otherwise: async () => writePage(req, res, await view({ text: 'Pick Save.', error: true })),
      otherMethods: 'Use the form on the page.',
      render: async () => writePage(req, res, await view()),
    })
  }

  /** `/errors`: the error reports and feedback owners shared with the maintainer. */
  async function sharedErrorsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    // The maintainer's page: everyone else gets not-found, as on /admin.
    const owner = reads.installOwner()
    if (!owner || who.did !== owner) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows reports.</p>'))
    const agents = await sharedWith(maintainerDids(), 100)
    const all = agents.flatMap((a) => a.reports.map((r) => ({ ...r, handle: a.handle }))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    const rows = all.length
      ? `<ul class="rows">` +
        all
          .map(
            (r) =>
              `<li><span class="what"><code>${esc(r.name)}</code> <span class="tag">${esc(r.source)}</span> ${esc(r.message)}` +
              `<small>${esc(r.handle)} · ${esc(r.createdAt.replace('T', ' ').slice(0, 16))} UTC${r.method ? ` · ${esc(r.method)}` : ''}${r.provider ? ` · ${esc(r.provider)}/${esc(r.model ?? '')}` : ''}${r.version ? ` · ${esc(r.version)}` : ''}${r.platform ? ` · ${esc(r.platform)}` : ''}</small></span>` +
              (r.stack ? `<details><summary>Stack</summary><pre>${esc(r.stack)}</pre></details>` : '') +
              `</li>`,
          )
          .join('') +
        `</ul>`
      : '<p>None yet.</p>'
    const css =
      '<style>.rows{list-style:none;padding:0}.rows li{padding:.5rem 0;border-bottom:1px solid var(--line)}.rows li::before{content:none}' +
      '.rows small{display:block;color:var(--muted);font-size:.85rem}.rows pre{white-space:pre-wrap;word-break:break-word;font-size:.8rem;max-height:20rem;overflow:auto}' +
      '.tag{font-size:.75rem;padding:0 .4rem;border-radius:6px;border:1px solid var(--line);color:var(--muted)}</style>'
    const feedback = agents.flatMap((a) => a.feedback.map((f) => ({ ...f, handle: a.handle }))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    const feedbackRows = feedback.length
      ? `<h2>Feedback</h2><ul class="rows">` +
        feedback
          .map(
            (f) =>
              `<li><span class="tag">${esc(f.kind)}</span> <span style="white-space:pre-wrap">${esc(f.text)}</span>` +
              `<small>${esc(f.handle)} · ${esc(f.createdAt.replace('T', ' ').slice(0, 16))} UTC${f.provider ? ` · ${esc(f.provider)}/${esc(f.model ?? '')}` : ''}${f.version ? ` · ${esc(f.version)}` : ''}</small></li>`,
          )
          .join('') +
        `</ul>`
      : ''
    const intro = `<p>${all.length} report${all.length === 1 ? '' : 's'} and ${feedback.length} feedback from ${agents.length} agent${agents.length === 1 ? '' : 's'}, shared with you.</p>`
    return writePage(req, res, page(200, 'Error reports · Languid', `${css}<h1>Error reports</h1>${intro}${feedbackRows}${feedback.length ? '<h2>Errors</h2>' : ''}${rows}`, { app: true, path: '/errors' }))
  }

  return [
    { match: (url) => url.pathname === '/errors', handle: sharedErrorsRequest },
    { match: (url) => url.pathname === '/admin/system', handle: adminSystemRequest },
    { match: (url) => url.pathname === '/admin/logs', handle: adminLogsRequest },
    { match: (url) => url.pathname === '/admin/feedback', handle: adminFeedbackRequest },
    { match: (url) => url.pathname === '/admin/messages', handle: adminMessagesRequest },
  ]
}
