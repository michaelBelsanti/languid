// /discord: the owner's Discord bots, and one bot's page at /discord/<application id>.
import type http from 'node:http'
import type { DiscordBots } from '../discord/bots.ts'
import { UserError } from '../discord/bots.ts'
import { DM_LABEL, isDmPolicy } from '../inbound/pairing.ts'
import { quietLabel, readQuiet } from '../inbound/debounce.ts'
import { discordBotPage, discordPage } from '../discord/page.ts'
import { displayNameOf } from '../state.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /discord needs from createService besides PageCtx: the bots, and the owner's computers. */
export interface DiscordDeps {
  discord: DiscordBots
  /** The owner's computers, and whether `agent` may use each. */
  agentComputers: (owner: string, agent: string) => Promise<{ name: string; online: boolean; allowed: boolean }[]>
  attachComputer: (owner: string, name: string, agents: string[]) => Promise<unknown>
  detachComputer: (owner: string, name: string, agents: string[]) => Promise<unknown>
  /** The agent the owner is using: the sidebar's current one. */
  currentAgent: (names: string[], cookies: string | undefined) => string | undefined
}

export function discordRoutes(ctx: PageCtx, deps: DiscordDeps): Route[] {
  const { reads, log, signedInPage, seeOtherWithNotice, writePage, readText, takeNotice, zoneOf, handleOf } = ctx
  const MAX_BODY = ctx.maxBody
  const { discord, agentComputers, attachComputer, detachComputer, currentAgent } = deps

  /** Bots' pictures from Discord's CDN, by URL (the hash is in it, so a new picture is a new key). */
  const discordAvatars = new Map<string, { type: string; body: Buffer }>()
  async function discordRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    // A bot's picture, fetched from Discord's CDN for the owner's page (the page's CSP allows only this origin's images).
    const pic = /^\/discord\/(\d{5,25})\/avatar$/.exec(url.pathname)?.[1]
    if (pic && (req.method === 'GET' || req.method === 'HEAD')) {
      const src = discord.avatarUrl(who.did, pic)
      const cached = src ? discordAvatars.get(src) : undefined
      const img =
        cached ??
        (src
          ? await fetch(src, { signal: AbortSignal.timeout(5000) })
              .then(async (r) => (r.ok && /^image\//.test(r.headers.get('content-type') ?? '') ? { type: r.headers.get('content-type')!, body: Buffer.from(await r.arrayBuffer()) } : undefined))
              .catch((e) => {
                ctx.log(`discord avatar fetch failed: ${e instanceof Error ? e.message : e}`)
                return undefined
              })
          : undefined)
      if (!img || img.body.length > 512_000) {
        res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
        return res.end()
      }
      if (!cached) {
        if (discordAvatars.size >= 200) discordAvatars.delete(discordAvatars.keys().next().value!)
        discordAvatars.set(src!, img)
      }
      res.writeHead(200, { 'content-type': img.type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' })
      return res.end(req.method === 'HEAD' ? undefined : img.body)
    }
    // /discord lists the bots; /discord/<application id> is one bot's page.
    const app = /^\/discord\/(\d{5,25})$/.exec(url.pathname)?.[1]
    if (url.pathname !== '/discord' && !app) return writePage(req, res, notFoundPage(url.pathname))
    // After an action, back to the page it came from, saying what happened.
    const back = (notice: { text: string; error?: boolean }, to = app ? `/discord/${app}` : '/discord') => {
      seeOtherWithNotice(res, who.did, to, notice)
    }
    const agents = () => {
      return reads.agentNamesOf(who.did).map((name) => ({ name, handle: handleOf(name), displayName: displayNameOf(reads.requireAgent(name)) }))
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const action = form.get('action')
      const agent = form.get('agent') ?? ''
      const mine = reads.agentNamesOf(who.did)
      try {
        if (!app) {
          if (action !== 'add') return back({ text: 'Unknown action.', error: true })
          if (!mine.includes(agent)) return back({ text: `You have no agent named ${agent}.`, error: true })
          const bot = await discord.add(who.did, form.get('token') ?? '', agent)
          log(`${who.handle} added Discord bot ${bot.name} for ${agent}`)
          return back({ text: `Added ${bot.name} as ${handleOf(agent)}. Next: Add to a server.` }, `/discord/${bot.appId}`)
        }
        const current = discord.list(who.did).find((b) => b.appId === app)
        if (!current) return back({ text: 'There is no such bot.', error: true }, '/discord')
        if (action === 'agent') {
          if (!mine.includes(agent)) return back({ text: `You have no agent named ${agent}.`, error: true })
          const changed = discord.setAgent(who.did, app, agent)
          return back({ text: changed ? `Saved. New threads use ${handleOf(agent)}.` : 'No change.' })
        }
        if (action === 'computers') {
          const wanted = new Set(form.getAll('computer'))
          const have = await agentComputers(who.did, current.agent)
          for (const c of have) {
            if (wanted.has(c.name) && !c.allowed) await attachComputer(who.did, c.name, [current.agent])
            if (!wanted.has(c.name) && c.allowed) await detachComputer(who.did, c.name, [current.agent])
          }
          const now = (await agentComputers(who.did, current.agent)).filter((c) => c.allowed).map((c) => c.name)
          log(`${who.handle} set ${current.agent}'s computers to ${now.join(', ') || 'none'} from /discord`)
          return back({ text: now.length ? `Saved: ${handleOf(current.agent)} may use ${now.join(', ')}.` : `Saved: ${handleOf(current.agent)} may use no computers.` })
        }
        if (action === 'quiet') {
          const q = readQuiet(form.get('quiet'))
          if (q === undefined) return back({ text: 'Pick how long to wait.', error: true })
          return back({ text: discord.setQuiet(who.did, app, q) ? `Wait for quiet: ${quietLabel(q)}.` : 'No change.' })
        }
        if (action === 'dm') {
          const dm = form.get('dm')
          if (!isDmPolicy(dm)) return back({ text: 'Pick who can DM the bot.', error: true })
          return back({ text: discord.setDm(who.did, app, dm) ? `DMs: ${DM_LABEL[dm]}.` : 'No change.' })
        }
        if (action === 'pair-approve' || action === 'pair-deny') {
          const ok = await discord.answerPairing(who.did, app, form.get('code') ?? '', action === 'pair-approve')
          if (ok) log(`${who.handle} ${action === 'pair-approve' ? 'approved' : 'denied'} a Discord pairing request for ${current.name}`)
          return back({ text: !ok ? 'That request is gone or expired.' : action === 'pair-approve' ? 'Paired.' : 'Turned down.' })
        }
        if (action === 'unpair') {
          return back({ text: discord.unpair(who.did, app, form.get('id') ?? '') ? 'Removed.' : 'No change.' })
        }
        if (action === 'options') {
          discord.setOptions(who.did, app, { listen: form.get('listen') === 'on', threads: form.get('threads') !== 'off', anyone: form.get('anyone') === 'on', approvals: form.get('approvals') !== 'off' })
          return back({ text: 'Saved.' })
        }
        if (action === 'token') {
          const bot = await discord.add(who.did, form.get('token') ?? '', current.agent)
          if (bot.appId !== app) return back({ text: `That token belongs to ${bot.name}, so Languid added ${bot.name} as a separate bot.`, error: true }, `/discord/${bot.appId}`)
          return back({ text: 'Saved the new token and reconnected.' })
        }
        if (action === 'remove') {
          const gone = discord.remove(who.did, app)
          if (gone) log(`${who.handle} removed Discord bot ${gone.name}`)
          return back({ text: gone ? `Removed ${gone.name}.` : 'There was no such bot.' }, '/discord')
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        if (!(e instanceof UserError)) log(`/discord ${action} failed: ${e?.stack ?? e}`)
        return back({ text: e instanceof UserError ? e.message : 'That failed. Try again.', error: true })
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}
    if (!app) return writePage(req, res, discordPage({ bots: discord.list(who.did), agents: agents(), current: currentAgent(reads.agentNamesOf(who.did), req.headers.cookie), ...notice }))
    const d = await discord.detail(who.did, app)
    if (!d) return writePage(req, res, notFoundPage(url.pathname))
    return writePage(req, res, discordBotPage({ ...d, agents: agents(), current: currentAgent(reads.agentNamesOf(who.did), req.headers.cookie), computers: await agentComputers(who.did, d.bot.agent), zone: zoneOf(req), ...notice }))
  }

  return [{ match: (url) => url.pathname === '/discord' || url.pathname.startsWith('/discord/'), handle: discordRequest }]
}
