// Settings → Layout (src/layout-page.ts): the page, and its one switch. The choice is the owner's, kept with their other
// preferences on the service (state.preferences), so every client gets the same layout from the server.
import type http from 'node:http'
import { LAYOUT_PATH, layoutPage } from '../layout-page.ts'
import { saveState } from '../state.ts'
import { simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

export function layoutRoutes(ctx: PageCtx): Route[] {
  const { reads, readState, readText, signedInPage, writePage, seeOther, log } = ctx

  async function layoutRequest(_url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    if (req.method === 'GET' || req.method === 'HEAD') return writePage(req, res, layoutPage({ messenger: reads.preferences(who.did)?.messenger === true }))
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the switch on Layout in Settings.</p>'))
    if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, 1024))
    const state = readState()
    const prefs = ((state.preferences ??= {})[who.did] ??= {})
    if (form.get('messenger') === 'on') prefs.messenger = true
    else delete prefs.messenger
    saveState(state)
    log(`${who.handle} turned the Messenger layout ${prefs.messenger ? 'on' : 'off'}`)
    return seeOther(res, LAYOUT_PATH)
  }

  return [{ match: (url) => url.pathname === LAYOUT_PATH, handle: layoutRequest }]
}
