// /correct: the owner writes what an agent should have said (and thought) for one of its replies (src/corrections.ts).
// Its own page, not a fold under the reply (Cameron, 2026-12-10: "it should try and rewrite or submit a correction").
import { page, esc, notFoundPage, sentence, toast } from '../web.ts'
import { KIT_CSS, section } from '../ui-kit.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface CorrectDeps {
  /** The reply to correct, or undefined when it isn't one of this owner's agent's replies. */
  load: (who: { did: string; handle?: string }, agent: string, thread: string, message: string, after?: string) => Promise<{ who: string; message: string; prompt: string; reply: string; reasoning?: string; back: string; canContinue?: boolean } | undefined>
  /** Continue the reply from what the owner wrote of it, on the agent's own (open) model: the whole reply, and the model. */
  continue?: (who: { did: string; handle?: string }, agent: string, thread: string, message: string, prefix: string) => Promise<{ reply: string; model: string }>
  /** Save the correction, as record `rkey` when given (a second save of the same page overwrites it); returns its rkey. Throws a sentence when it can't. */
  save: (who: { did: string; handle?: string }, agent: string, thread: string, message: string, edit: { reply: string; reasoning?: string; note?: string; continuedBy?: string; rkey?: string }) => Promise<{ rkey: string }>
  /** A save, continue or load that failed: to the ops error stream (web page routes are otherwise stdout only). */
  report?: (e: unknown, where: { subject: string; method: string }) => void
}

const CSS =
  '<style>' +
  '.cx{max-width:46rem;display:grid;gap:var(--s-4)}.cx blockquote{margin:0;padding-left:var(--s-3);border-left:2px solid var(--hair);color:var(--muted);white-space:pre-wrap;font-size:var(--t-sm)}' +
  '.cx label{display:grid;gap:var(--s-2);margin:0;font-size:var(--t-sm);color:var(--muted)}.cx textarea{width:100%;min-height:9rem;font:inherit;font-size:var(--t-md);color:var(--fg);line-height:1.5;border-radius:var(--r-block);padding:var(--s-3)}' +
  '.cx textarea.reasoning{min-height:7rem;font-size:var(--t-sm)}.cx input{width:100%}.cx .go{display:flex;justify-content:flex-end;gap:var(--s-2)}' +
  '.cx .go .saved{display:inline-flex;align-items:center;gap:var(--s-1)}.cx .go .saved svg{width:1rem;height:1rem}' +
  '</style>'

const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/** A record key the page sends back for a second save (a TID). */
const RKEY = /^[a-z2-7]{13}$/

/**
 * The page, as loaded or as just posted. `saved` is the correction's record once saved, so a second save overwrites it and
 * never adds another; `justSaved`, the button says Saved until the next edit (forms.js, form[data-saved-form]).
 */
export function correctPage(v: { agent: string; thread: string; message: string; who: string; prompt: string; reply: string; reasoning?: string; back: string; canContinue?: boolean; continuedBy?: string; note?: string; saved?: string; justSaved?: boolean; notice?: { text: string; error?: boolean } }) {
  return page(
    200,
    `Correct a reply · ${v.who} · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${esc(v.back)}">${esc(v.who)}</a></p><div class="k-head"><div><h1>Correct a reply</h1></div></div>${toast(v.notice)}` +
      `<form class="cx" method="post" action="/correct"${v.justSaved ? ' data-saved-form' : ''}><input type="hidden" name="agent" value="${esc(v.agent)}"><input type="hidden" name="thread" value="${esc(v.thread)}"><input type="hidden" name="message" value="${esc(v.message)}">` +
      (v.prompt ? section('Message', `<blockquote>${esc(v.prompt)}</blockquote>`) : '') +
      (v.reasoning !== undefined ? `<label>Reasoning<textarea class="reasoning" name="reasoning">${esc(v.reasoning)}</textarea></label>` : '') +
      `<label>Reply<textarea name="reply" required>${esc(v.reply)}</textarea></label>` +
      `<label>Note<input name="note" maxlength="1000" value="${esc(v.note ?? '')}"></label>` +
      (v.continuedBy ? `<input type="hidden" name="continued_by" value="${esc(v.continuedBy)}">` : '') +
      (v.saved ? `<input type="hidden" name="saved" value="${esc(v.saved)}">` : '') +
      // Continue from here: the agent's own model writes on from the reply as it now stands (open models only).
      `<div class="go"><a class="k-btn" href="${esc(v.back)}">${v.saved ? 'Back to chat' : 'Cancel'}</a>${v.canContinue ? `<button name="action" value="continue" formnovalidate>Continue from here</button>` : ''}` +
      (v.justSaved ? `<button class="k-primary saved" name="action" value="save" data-saved>${CHECK}Saved</button>` : `<button class="k-primary" name="action" value="save">Save correction</button>`) +
      `</div></form>`,
    { path: '/correct', app: true },
  )
}

export function correctRoutes(ctx: PageCtx, deps: CorrectDeps): Route[] {
  const { signedInPage, readText, writePage, takeNotice, log } = ctx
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
        const asked = ok(get('message'))
        const after = ok(get('after'))
        if (!agent || !thread || (!asked && !after)) return writePage(req, res, notFoundPage(url.pathname))
        const r = await deps.load(who, agent, thread, asked ?? '', after).catch((e: unknown) => {
          log(`correct: ${agent}/${thread}/${asked ?? after}: ${e instanceof Error ? e.message : e}`)
          deps.report?.(e, { subject: agent, method: 'correct load' })
        })
        if (!r) return writePage(req, res, notFoundPage(url.pathname))
        const message = r.message
        if (form) {
          // What the owner wrote stays on the page whatever happens: a failure says so above it, never on a fresh copy.
          const reasoning = form.get('reasoning')
          const posted = { agent, thread, ...r, reply: form.get('reply') ?? '', ...(reasoning !== null ? { reasoning } : {}), note: form.get('note') ?? '' }
          const continuedBy = form.get('continued_by') || undefined
          const savedAs = form.get('saved')
          const rkey = savedAs && RKEY.test(savedAs) ? savedAs : undefined
          const failed = (e: unknown, what: string) => {
            log(`correct: ${what} ${agent}/${thread}/${message} failed: ${e instanceof Error ? e.message : e}`)
            deps.report?.(e, { subject: agent, method: `correct ${what}` })
            const text = sentence(e instanceof Error && e.message ? e.message : 'That didn’t save. Try again.')
            return writePage(req, res, correctPage({ ...posted, ...(continuedBy ? { continuedBy } : {}), ...(rkey ? { saved: rkey } : {}), notice: { text, error: true } }))
          }
          if (form.get('action') === 'continue' && deps.continue && r.canContinue) {
            try {
              const got = await deps.continue(who, agent, thread, message, posted.reply)
              return writePage(req, res, correctPage({ ...posted, reply: got.reply, continuedBy: got.model, ...(rkey ? { saved: rkey } : {}) }))
            } catch (e) {
              return failed(e, 'continue')
            }
          }
          try {
            const note = form.get('note')
            const out = await deps.save(who, agent, thread, message, { reply: posted.reply, ...(reasoning !== null ? { reasoning } : {}), ...(note ? { note } : {}), ...(continuedBy ? { continuedBy } : {}), ...(rkey ? { rkey } : {}) })
            return writePage(req, res, correctPage({ ...posted, ...(continuedBy ? { continuedBy } : {}), saved: out.rkey, justSaved: true, notice: { text: 'Correction saved.' } }))
          } catch (e) {
            return failed(e, 'save')
          }
        }
        const notice = takeNotice(who.did, '/correct', 'error', url.searchParams.get('error'), true)
        return writePage(req, res, correctPage({ agent, thread, ...r, ...(notice ? { notice: { text: notice, error: true } } : {}) }))
      },
    },
  ]
}
