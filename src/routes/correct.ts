// /correct: the owner writes what an agent should have said (and thought) for one of its replies (src/corrections.ts).
// Its own page, not a fold under the reply (Cameron, 2026-12-10: "it should try and rewrite or submit a correction").
import { page, esc, notFoundPage, sentence, toast } from '../web.ts'
import { KIT_CSS, section } from '../ui-kit.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface CorrectDeps {
  /** The reply to correct, or undefined when it isn't one of this owner's agent's replies. */
  load: (who: { did: string; handle?: string }, agent: string, thread: string, message: string) => Promise<{ who: string; prompt: string; reply: string; reasoning?: string; back: string } | undefined>
  /** Save the correction; returns where to go after. Throws a sentence when it can't. */
  save: (who: { did: string; handle?: string }, agent: string, thread: string, message: string, edit: { reply: string; reasoning?: string; note?: string }) => Promise<{ path: string; suffix?: string }>
}

const CSS =
  '<style>' +
  '.cx{max-width:46rem;display:grid;gap:var(--s-4)}.cx blockquote{margin:0;padding-left:var(--s-3);border-left:2px solid var(--hair);color:var(--muted);white-space:pre-wrap;font-size:var(--t-sm)}' +
  '.cx label{display:grid;gap:var(--s-2);margin:0;font-size:var(--t-sm);color:var(--muted)}.cx textarea{width:100%;min-height:9rem;font:inherit;font-size:var(--t-md);color:var(--fg);line-height:1.5;border-radius:var(--r-block);padding:var(--s-3)}' +
  '.cx textarea.reasoning{min-height:7rem;font-size:var(--t-sm)}.cx input{width:100%}.cx .go{display:flex;justify-content:flex-end;gap:var(--s-2)}' +
  '</style>'

export function correctPage(v: { agent: string; thread: string; message: string; who: string; prompt: string; reply: string; reasoning?: string; back: string; notice?: { text: string; error?: boolean } }) {
  return page(
    200,
    `Correct a reply · ${v.who} · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${esc(v.back)}">${esc(v.who)}</a></p><div class="k-head"><div><h1>Correct a reply</h1></div></div>${toast(v.notice)}` +
      `<form class="cx" method="post" action="/correct"><input type="hidden" name="agent" value="${esc(v.agent)}"><input type="hidden" name="thread" value="${esc(v.thread)}"><input type="hidden" name="message" value="${esc(v.message)}">` +
      (v.prompt ? section('Message', `<blockquote>${esc(v.prompt)}</blockquote>`) : '') +
      (v.reasoning !== undefined ? `<label>Reasoning<textarea class="reasoning" name="reasoning">${esc(v.reasoning)}</textarea></label>` : '') +
      `<label>Reply<textarea name="reply" required>${esc(v.reply)}</textarea></label>` +
      `<label>Note<input name="note" maxlength="1000"></label>` +
      `<div class="go"><a class="k-btn" href="${esc(v.back)}">Cancel</a><button class="k-primary">Save correction</button></div></form>`,
    { path: '/correct', app: true },
  )
}

export function correctRoutes(ctx: PageCtx, deps: CorrectDeps): Route[] {
  const { signedInPage, readText, writePage, seeOtherWithNotice, takeNotice, log } = ctx
  const ok = (x: string | null) => (x && /^[\w.:~-]{1,200}$/.test(x) ? x : undefined)
  return [
    {
      match: (url) => url.pathname === '/correct',
      handle: async (url, req, res, ip) => {
        const who = signedInPage(req, res, ip, true)
        if (!who) return
        let form: URLSearchParams | undefined
        if (req.method === 'POST') {
          if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, notFoundPage(url.pathname))
          form = new URLSearchParams(await readText(req, 64 * 1024))
        }
        const get = (k: string) => form?.get(k) ?? url.searchParams.get(k)
        const agent = get('agent') ?? ''
        const thread = ok(get('thread'))
        const message = ok(get('message'))
        if (!agent || !thread || !message) return writePage(req, res, notFoundPage(url.pathname))
        const r = await deps.load(who, agent, thread, message).catch((e: unknown) => void log(`correct: ${agent}/${thread}/${message}: ${e instanceof Error ? e.message : e}`))
        if (!r) return writePage(req, res, notFoundPage(url.pathname))
        const args = `&agent=${encodeURIComponent(agent)}&thread=${encodeURIComponent(thread)}&message=${encodeURIComponent(message)}`
        if (form) {
          try {
            const reasoning = form.get('reasoning')
            const note = form.get('note')
            const back = await deps.save(who, agent, thread, message, { reply: form.get('reply') ?? '', ...(reasoning !== null ? { reasoning } : {}), ...(note ? { note } : {}) })
            return seeOtherWithNotice(res, who.did, back.path, { text: 'Correction saved.' }, back.suffix ?? '')
          } catch (e) {
            return seeOtherWithNotice(res, who.did, '/correct', { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true }, args)
          }
        }
        const notice = takeNotice(who.did, '/correct', 'error', url.searchParams.get('error'), true)
        return writePage(req, res, correctPage({ agent, thread, message, ...r, ...(notice ? { notice: { text: notice, error: true } } : {}) }))
      },
    },
  ]
}
