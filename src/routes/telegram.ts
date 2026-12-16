// /telegram: the owner's Telegram links and bots, one at /telegram/<key>, and Telegram's webhook.
import type http from 'node:http'
import { UserError } from '../discord/bots.ts'
import { DM_LABEL, isDmPolicy } from '../inbound/pairing.ts'
import { quietLabel, readQuiet } from '../inbound/debounce.ts'
import type { TelegramBots } from '../telegram/bots.ts'
import { keyFromPath, telegramBotPage, telegramNewPage, telegramPage } from '../telegram/page.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route, WebSession } from './ctx.ts'

export function telegramRoutes(ctx: PageCtx, telegram: TelegramBots, currentAgent?: (names: string[], cookies: string | undefined) => string | undefined): Route[] {
  const { reads, log, signedInPage, issueNotice, seeOther, seeOtherWithNotice, writePage, readText, takeNotice, zoneOf, handleOf, limit, tooMany } = ctx
  const MAX_BODY = ctx.maxBody
  /** An agent for the pages: its handle, and its display name when it has one. */
  const agentView = (name: string) => {
    const displayName = reads.agent(name)?.displayName?.trim()
    return { name, handle: handleOf(name), ...(displayName ? { displayName } : {}) }
  }

  /** Telegram's webhook: updates for Languid's bot (/telegram/hook/languid) or an owner's own bot, checked by their secret. */
  async function telegramHook(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const send = (status: number) => {
      res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
      res.end()
    }
    if (req.method !== 'POST') return send(405)
    const bot = /^\/telegram\/hook\/(languid|\d{5,15})$/.exec(url.pathname)?.[1]
    if (!bot) return send(404)
    const raw = await readText(req, 256 * 1024).catch((e) => {
      ctx.log(`telegram webhook ${bot}: readText failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (raw === undefined) return send(413)
    const header = req.headers['x-telegram-bot-api-secret-token']
    if (!telegram.hook(bot, typeof header === 'string' ? header : undefined, raw)) {
      const retry = limit('oauth', ip)
      if (retry) return tooMany(res, retry)
      return send(401)
    }
    return send(200)
  }


  async function addBot(url: URL, req: http.IncomingMessage, res: http.ServerResponse, who: WebSession) {
    const mine = reads.agentNamesOf(who.did)
    const back = (notice: { text: string; error?: boolean }, to = url.pathname) => seeOtherWithNotice(res, who.did, to, notice)
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const agent = form.get('agent') ?? ''
      if (!mine.includes(agent)) return back({ text: `You have no agent named ${agent}.`, error: true })
      try {
        const bot = await telegram.add(who.did, form.get('token') ?? '', agent)
        log(`${who.handle} added Telegram bot ${bot.username} for ${agent}`)
        return back({ text: `Added ${bot.name || bot.username} for ${handleOf(agent)}.` }, `/telegram/${bot.key}`)
      } catch (e) {
        if (!(e instanceof UserError)) log(`/telegram/new failed: ${e instanceof Error ? e.stack : e}`)
        return back({ text: e instanceof UserError ? e.message : 'That failed. Try again.', error: true })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on the page.</p>'))
    const consume = req.method === 'GET'
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const agents = mine.map(agentView)
    const want = url.searchParams.get('agent') ?? undefined
    return writePage(req, res, telegramNewPage({ agents, ...(want && mine.includes(want) ? { agent: want } : currentAgent?.(mine, req.headers.cookie) ? { agent: currentAgent(mine, req.headers.cookie) } : {}), ...(error ? { notice: { text: error, error: true } } : {}) }))
  }

  async function telegramRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    // /telegram/link?agent=<name> and /telegram/<key>/link: mint a one-time code and go to t.me. Plain
    // links, not forms: the page's form-action 'self' would block a form's redirect to t.me.
    const linkSeg = url.pathname === '/telegram/link' ? '' : /^\/telegram\/([\w-]{1,40})\/link$/.exec(url.pathname)?.[1]
    if (linkSeg !== undefined) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the link on the page.</p>'))
      const linkKey = linkSeg ? keyFromPath(linkSeg) : undefined
      if (linkSeg && !linkKey) return writePage(req, res, notFoundPage(url.pathname))
      const from = linkKey ? `/telegram/${linkSeg}` : '/telegram'
      try {
        let to: string
        if (linkKey) {
          const current = telegram.list(who.did).find((b) => b.key === linkKey)
          if (!current) return writePage(req, res, notFoundPage(url.pathname))
          to = telegram.linkUrl(who.did, current.agent, current.shared ? undefined : linkKey)
        } else {
          const agent = url.searchParams.get('agent') ?? ''
          if (!reads.agentNamesOf(who.did).includes(agent)) {
            issueNotice(who.did, from, 'error', 'Pick one of your agents.')
            return seeOther(res, `${from}?error=${encodeURIComponent('Pick one of your agents.')}`)
          }
          to = telegram.linkUrl(who.did, agent)
        }
        res.writeHead(303, { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
        return res.end()
      } catch (e: any) {
        const text = e instanceof UserError ? e.message : 'That failed. Try again.'
        issueNotice(who.did, from, 'error', text)
        return seeOther(res, `${from}?error=${encodeURIComponent(text)}`)
      }
    }
    // /telegram/new: add an own bot from BotFather. Errors come back here with the form.
    if (url.pathname === '/telegram/new') return addBot(url, req, res, who)
    // /telegram lists the links and bots; /telegram/<key> is one of them.
    const seg = /^\/telegram\/([\w-]{1,40})$/.exec(url.pathname)?.[1]
    const key = seg ? keyFromPath(seg) : undefined
    if (url.pathname !== '/telegram' && !key) return writePage(req, res, notFoundPage(url.pathname))
    const here = key ? url.pathname : '/telegram'
    const back = (notice: { text: string; error?: boolean }, to = here) => {
      seeOtherWithNotice(res, who.did, to, notice)
    }
    const agents = () => reads.agentNamesOf(who.did).map(agentView)
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const action = form.get('action')
      const agent = form.get('agent') ?? ''
      const mine = reads.agentNamesOf(who.did)
      try {
        if (!key) return back({ text: 'Unknown action.', error: true })
        const current = telegram.list(who.did).find((b) => b.key === key)
        if (!current) return back({ text: 'There is no such bot.', error: true }, '/telegram')
        if (action === 'agent') {
          if (!mine.includes(agent)) return back({ text: `You have no agent named ${agent}.`, error: true })
          const changed = telegram.setAgent(who.did, key, agent)
          return back({ text: changed ? `Saved. ${handleOf(agent)} answers new messages to ${current.name || current.username} now.` : `${handleOf(agent)} already answers ${current.name || current.username}.` })
        }
        if (action === 'topics') {
          const on = form.get('on') === 'on'
          const changed = await telegram.setTopics(who.did, key, on)
          return back({ text: !changed ? 'No change.' : on ? `Turned on threads as topics for ${current.name || current.username}.` : `Turned off threads as topics for ${current.name || current.username}. Your direct messages are now one thread.` })
        }
        if (action === 'quiet' && !current.shared) {
          const q = readQuiet(form.get('quiet'))
          if (q === undefined) return back({ text: 'Pick how long to wait.', error: true })
          return back({ text: telegram.setQuiet(who.did, key, q) ? `Wait for quiet: ${quietLabel(q)}.` : 'No change.' })
        }
        if (action === 'dm' && !current.shared) {
          const dm = form.get('dm')
          if (!isDmPolicy(dm)) return back({ text: 'Pick who can DM the bot.', error: true })
          return back({ text: telegram.setDm(who.did, key, dm) ? `DMs: ${DM_LABEL[dm]}.` : 'No change.' })
        }
        if ((action === 'pair-approve' || action === 'pair-deny') && !current.shared) {
          const ok = await telegram.answerPairing(who.did, key, form.get('code') ?? '', action === 'pair-approve')
          if (ok) log(`${who.handle} ${action === 'pair-approve' ? 'approved' : 'denied'} a Telegram pairing request for ${current.name || current.username}`)
          return back({ text: !ok ? 'That request is gone or expired.' : action === 'pair-approve' ? 'Paired.' : 'Turned down.' })
        }
        if (action === 'unpair' && !current.shared) {
          return back({ text: telegram.unpair(who.did, key, form.get('id') ?? '') ? 'Removed.' : 'No change.' })
        }
        if (action === 'approvals') {
          const on = form.get('on') === 'on'
          const changed = telegram.setApprovals(who.did, key, on)
          return back({ text: !changed ? 'No change.' : on ? 'Approvals come to your Telegram direct messages.' : 'Approvals wait in your Inbox.' })
        }
        if (action === 'groups' && !current.shared) {
          const on = form.get('on') === 'on'
          const changed = telegram.setGroupsAnyone(who.did, key, on)
          return back({ text: !changed ? 'No change.' : on ? `${current.name || current.username} now answers anyone in groups.` : `${current.name || current.username} now answers only you in groups.` })
        }
        if (action === 'token' && !current.shared) {
          const bot = await telegram.add(who.did, form.get('token') ?? '', current.agent)
          if (bot.key !== key) return back({ text: `That token belongs to ${bot.name || bot.username}, a different bot, so Languid added ${bot.name || bot.username} separately.`, error: true }, `/telegram/${bot.key}`)
          return back({ text: `Saved the new token for ${bot.name || bot.username}.` })
        }
        if (action === 'remove') {
          const gone = telegram.remove(who.did, key)
          if (gone) log(`${who.handle} removed Telegram ${current.shared ? 'link' : 'bot'} ${gone.username}`)
          return back({ text: gone ? (current.shared ? `Unlinked your Telegram account from ${gone.name || gone.username}.` : `Removed ${gone.name || gone.username}.`) : 'There was no such bot.' }, '/telegram')
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        if (!(e instanceof UserError)) log(`/telegram ${action} failed: ${e?.stack ?? e}`)
        return back({ text: e instanceof UserError ? e.message : 'That failed. Try again.', error: true })
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}
    const shared = telegram.sharedBot()
    if (!key) return writePage(req, res, telegramPage({ rows: telegram.list(who.did), agents: agents(), current: currentAgent?.(reads.agentNamesOf(who.did), req.headers.cookie), ...(shared ? { shared } : {}), ...notice }))
    const d = telegram.detail(who.did, key)
    if (!d) return writePage(req, res, notFoundPage(url.pathname))
    return writePage(req, res, telegramBotPage({ ...d, agents: agents(), current: currentAgent?.(reads.agentNamesOf(who.did), req.headers.cookie), zone: zoneOf(req), ...notice }))
  }


  return [
    { match: (url) => url.pathname.startsWith('/telegram/hook/'), handle: telegramHook },
    { match: (url) => url.pathname === '/telegram' || url.pathname.startsWith('/telegram/'), handle: telegramRequest },
  ]
}
