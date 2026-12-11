// Settings → Apps → Tangled (src/tangled-page.ts): each of the signed-in account's agents, whether Tangled
// wakes it, who may wake it by mentioning it, and the repositories it watches.
import type http from 'node:http'
import type { Harness } from '../harness.ts'
import { isTangledWho, resolveWatch, type TangledListenHost } from '../tangled-listen.ts'
import { TANGLED_PATH, tangledPage, WHO_WORDS } from '../tangled-page.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

/** At most this many Watch entries per agent. */
export const MAX_WATCH = 50

/** What the Tangled settings page needs from createService besides PageCtx. */
export interface TangledDeps {
  store: (agent: string, owner: string) => Promise<Harness>
  withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>
  api: TangledListenHost['api']
  resolveHandle: (handle: string) => Promise<string | undefined>
  /** A settings change: connect or disconnect the listener now. */
  changed: () => void
}

export function tangledRoutes(ctx: PageCtx, deps: TangledDeps): Route[] {
  const { reads, log, signedInPage, writePage, readText, seeOtherWithNotice, takeNotice } = ctx

  async function tangledSettingsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const path = TANGLED_PATH
    const mine = reads.agentNamesOf(who.did).filter((n) => reads.agent(n)?.owner === who.did)
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const name = form.get('agent') ?? ''
      if (!mine.includes(name)) return writePage(req, res, notFoundPage(path))
      const h = await deps.store(name, who.did)
      let said = ''
      try {
        const on = form.get('on')
        const whoMay = form.get('who')
        const watch = form.get('watch')
        const unwatch = form.get('unwatch')
        const now = h.tangledSettings()
        if (on === 'on' || on === 'off') {
          await deps.withLock(name, () => h.setTangled({ on: on === 'on' }))
          said = `Wakes on Tangled: ${on === 'on' ? 'On' : 'Off'}`
        } else if (isTangledWho(whoMay)) {
          await deps.withLock(name, () => h.setTangled({ who: whoMay }))
          said = `Mentions from: ${WHO_WORDS[whoMay]}`
        } else if (typeof watch === 'string' && watch.trim()) {
          const got = await resolveWatch(watch, { api: deps.api, resolveHandle: deps.resolveHandle })
          if ('error' in got) return seeOtherWithNotice(res, who.did, path, { text: got.error, error: true })
          if (!now.watch.some((w) => w.did === got.did)) {
            if (now.watch.length >= MAX_WATCH) return seeOtherWithNotice(res, who.did, path, { text: `An agent can watch at most ${MAX_WATCH}.`, error: true })
            // Watching something new turns Tangled on: that's what the owner asked for.
            await deps.withLock(name, () => h.setTangled({ watch: [...now.watch, got], on: true }))
          }
          said = `Watching ${got.label}${got.kind === 'owner' ? ', every repository' : ''}`
        } else if (typeof unwatch === 'string') {
          const gone = now.watch.find((w) => w.did === unwatch)
          if (gone) {
            await deps.withLock(name, () => h.setTangled({ watch: now.watch.filter((w) => w.did !== unwatch) }))
            said = `Stopped watching ${gone.label}`
          }
        }
      } catch (e: unknown) {
        return seeOtherWithNotice(res, who.did, path, { text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true })
      }
      if (said) {
        log(`${who.handle} set ${name}'s Tangled settings: ${said}`)
        deps.changed()
      }
      return seeOtherWithNotice(res, who.did, path, { text: said ? `Saved: ${said}.` : 'Nothing changed.' }, `#agent-${encodeURIComponent(name)}`)
    }
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'))
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'))
    const agents = await Promise.all(
      mine.map(async (name) => {
        const h = await deps.store(name, who.did)
        const t = h.tangledSettings()
        return { name, handle: h.entry.agent.handle, on: t.on, who: t.who, watch: t.watch }
      }),
    )
    return writePage(req, res, tangledPage({ agents, ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}) }))
  }

  return [{ match: (url) => url.pathname === TANGLED_PATH, handle: tangledSettingsRequest }]
}
