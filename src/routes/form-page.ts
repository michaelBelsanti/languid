// A page that renders on GET and HEAD and takes a form POST dispatched by its `action` field: the
// same-origin check, the form content type, the body limit and the 405 for other methods, once.
// Sign-in stays with the caller, which runs this once it knows who is asking.
import type http from 'node:http'
import { simplePage } from '../web.ts'
import type { PageCtx } from './ctx.ts'

export interface FormPage {
  /** POST handlers by the form's `action`. Looked up as own keys only, so `action=constructor` is unknown. */
  actions: Record<string, (form: URLSearchParams) => unknown>
  /** A POST with no `action`, or one not in `actions`. */
  otherwise: (form: URLSearchParams, action: string | null) => unknown
  /** An action handler threw. Without it the error propagates. */
  onError?: (e: unknown, action: string) => unknown
  /** GET and HEAD. */
  render: () => unknown
  /** The line on the 405 page other methods get, e.g. "Use the form on the page." */
  otherMethods: string
  /** The form body limit in bytes; 16 KiB when absent. */
  maxBody?: number
}

export const FORM_PAGE_MAX_BODY = 16 * 1024

export async function formPage(ctx: Pick<PageCtx, 'logins' | 'readText' | 'writePage'>, req: http.IncomingMessage, res: http.ServerResponse, page: FormPage): Promise<unknown> {
  const { readText, writePage } = ctx
  if (req.method === 'POST') {
    if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
    const form = new URLSearchParams(await readText(req, page.maxBody ?? FORM_PAGE_MAX_BODY))
    const action = form.get('action')
    if (action === null || !Object.hasOwn(page.actions, action)) return page.otherwise(form, action)
    if (!page.onError) return page.actions[action](form)
    try {
      return await page.actions[action](form)
    } catch (e) {
      return page.onError(e, action)
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', `<p>${page.otherMethods}</p>`))
  return page.render()
}
