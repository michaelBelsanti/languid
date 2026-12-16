// An agent's Apps → Tangled (src/tangled-page.ts): whether Tangled wakes it, who may wake it by mentioning it, and the
// repositories it watches, shown on /agents/<a>/apps/tangled (through tangledSettings). The controls post to
// /settings/apps/tangled with the agent; an old page address there (a GET) moves to the agent's own page.
import type http from 'node:http'
import type { Harness } from '../harness.ts'
import { isTangledWho, resolveWatch, type TangledListenHost } from '../tangled-listen.ts'
import { TANGLED_PATH, tangledSections, WHO_WORDS } from '../tangled-page.ts'
import { hasTangledProfile, joinTangled } from '../tangled-profile.ts'
import { agentBase } from '../web-assets.ts'
import { toAgentApp } from './bluesky.ts'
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
  /** The owner's current agent (the last one opened), for an old address that names none. */
  currentAgent: (names: string[], cookies: string | undefined) => string | undefined
}

export function tangledRoutes(ctx: PageCtx, deps: TangledDeps): Route[] {
  const { reads, log, signedInPage, writePage, readText, seeOtherWithNotice } = ctx

  async function tangledSettingsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const mine = reads.agentNamesOf(who.did).filter((n) => reads.agent(n)?.owner === who.did)
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const name = form.get('agent') ?? ''
      if (!mine.includes(name)) return writePage(req, res, notFoundPage(TANGLED_PATH))
      const path = `${agentBase(name)}/apps/tangled`
      const h = await deps.store(name, who.did)
      let said = ''
      try {
        const on = form.get('on')
        const whoMay = form.get('who')
        const watch = form.get('watch')
        const unwatch = form.get('unwatch')
        const now = h.tangledSettings()
        if (form.get('join') === '1') {
          const wrote = await joinTangled(h.session, { self: !!h.entry.self })
          said = wrote ? `Joined Tangled as ${h.entry.agent.handle}` : `${h.entry.agent.handle} is on Tangled already`
        } else if (on === 'on' || on === 'off') {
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
      return seeOtherWithNotice(res, who.did, path, { text: said ? `Saved: ${said}.` : 'Nothing changed.' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Not allowed', '<p>Use the controls on the page.</p>'))
    return toAgentApp(res, url, mine, deps.currentAgent(mine, req.headers.cookie), 'tangled')
  }

  return [{ match: (url) => url.pathname === TANGLED_PATH, handle: tangledSettingsRequest }]
}

/** One agent's Tangled settings, for its page under the agent's Apps. */
export async function tangledSettings(deps: Pick<TangledDeps, 'store'>, agent: string, owner: string): Promise<string> {
  const h = await deps.store(agent, owner)
  const t = h.tangledSettings()
  const joined = await hasTangledProfile(h.session, AbortSignal.timeout(5_000))
  return tangledSections({ name: agent, handle: h.entry.agent.handle, on: t.on, who: t.who, watch: t.watch, ...(joined === undefined ? {} : { joined }) })
}
