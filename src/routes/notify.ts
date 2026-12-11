// /settings/notifications: where the owner's agents notify them, and the browser push endpoints.
import type http from 'node:http'
import { colibriEnabled } from '../colibri.ts'
import { notifyPage } from '../notify-page.ts'
import { addPushDevice, cancelEmailChange, type ChannelDeps, type ChannelId, CHANNELS, comailConfig, confirmEmailLink, emailLinkOwner, emailOf, emailVerified, finishEmailVerification, isOn, notice, type PendingNotices, pushKey, removeEmail, removePushDevice, setOn, settingsOf, startEmailVerification, TestEmailLimiter, unconfirmedEmailOf, validEmail, vapidKeys } from '../notify.ts'
import { confirmCodeEmail, type MailDeps, sendAccountEmail } from '../account-email.ts'
import { SEARCH_ACTIONS } from '../search-settings.ts'
import { displayNameOf, saveState, updateState } from '../state.ts'
import { agentBase, esc, simplePage } from '../web.ts'
import type { DiscordBots } from '../discord/bots.ts'
import type { TelegramBots } from '../telegram/bots.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /settings/notifications needs from createService besides PageCtx. */
export interface NotifyDeps {
  pendingNotices: PendingNotices
  discord: DiscordBots
  telegram: TelegramBots
  channelDeps: (did: string, agent: string) => ChannelDeps
  serviceOrigin: () => string
  agentsOf: (state: StateView, did: string) => string[]
  accountMail: MailDeps
}

export function notifyRoutes(ctx: PageCtx, deps: NotifyDeps): Route[] {
  const { readState, reads, log, webSession, pageLimit, tooMany, readText, readJson, writePage, seeOther, sendJson, takeNotice, seeOtherWithNotice, zoneOf } = ctx
  const MAX_BODY = ctx.maxBody
  const { pendingNotices, discord, telegram, channelDeps, serviceOrigin, agentsOf, accountMail } = deps
  const testEmails = new TestEmailLimiter()

  /**
   * `/settings/email/confirm?t=`: the link sign-up emails. The token alone proves the inbox, so it works
   * signed out too. Opening it only shows a Confirm button, so mail scanners that open links confirm nothing;
   * the button posts the token back from this page.
   */
  async function confirmRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const retry = pageLimit(ip, undefined)
    if (retry) return tooMany(res, retry)
    const expired = () => writePage(req, res, simplePage(400, 'Link expired', '<p>This link has expired or was already used. Add your email again on <a href="/settings/notifications">Notifications</a> in Settings.</p>'))
    if (req.method === 'GET' || req.method === 'HEAD') {
      const token = url.searchParams.get('t') ?? ''
      if (!emailLinkOwner(reads.view(), token)) return expired()
      return writePage(req, res, simplePage(200, 'Confirm your email', `<p>Confirm this address as your Languid account email.</p><form method="post" action="/settings/email/confirm"><input type="hidden" name="t" value="${esc(token)}"><button>Confirm</button></form>`))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Open the link from your email.</p>'))
    if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
    const form = new URLSearchParams(await readText(req, 4096))
    const state = readState()
    const did = confirmEmailLink(state, form.get('t') ?? '')
    // Agents' notifications by email stay off until the owner turns them on: sign-up asked only for an account email.
    if (did) setOn(state, did, 'email', false)
    if (!did) return expired()
    saveState(state)
    log(`${reads.view().owners?.[did]?.handle ?? did} confirmed their account email`)
    return writePage(req, res, simplePage(200, 'Email confirmed', '<p>Your account email is confirmed. Change it any time on <a href="/settings/notifications">Notifications</a> in Settings.</p>'))
  }

  /** /settings/notifications: where the owner's agents notify them. */
  async function notifyRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const json = url.pathname !== '/settings/notifications'
    if (!who) {
      if (json) return sendJson(res, 401, { error: 'AuthRequired', message: 'Sign in first.' })
      return seeOther(res, '/')
    }
    // The service worker asks what to show when a push arrives.
    if (url.pathname === '/notifications/pending') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'MethodNotAllowed' })
      const since = Number(url.searchParams.get('since')) || 0
      const list = pendingNotices.since(who.did, Math.max(since, Date.now() - 10 * 60_000))
      return sendJson(res, 200, { notifications: list.map(({ id, from, title, text, url, at }) => ({ id, from, title, text, url, at })) })
    }
    if (url.pathname === '/settings/notifications/push') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'MethodNotAllowed' })
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return sendJson(res, 403, { error: 'Forbidden', message: "This request didn't come from this service's own page." })
      if (!vapidKeys()) return sendJson(res, 501, { error: 'NotConfigured', message: "Browser notifications aren't available on this service yet." })
      const body = await readJson(req, MAX_BODY.register).catch((e) => {
        log(`notify push register bad body: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
      const state = readState()
      try {
        const d = addPushDevice(state, who.did, body?.subscription, typeof body?.label === 'string' ? body.label : '')
        setOn(state, who.did, 'push', true)
        saveState(state)
        log(`${who.handle} turned on browser notifications (${d.label})`)
        return sendJson(res, 200, { notice: `Notifications on for ${d.label}.` })
      } catch (e: any) {
        return sendJson(res, 400, { error: 'InvalidRequest', message: `Couldn't turn it on: ${e?.message ?? e}` })
      }
    }
    let action: string | null = null
    const back = (notice: { text: string; error?: boolean }, anchor?: string) => {
      // An error from the address field (Send code, Change) shows under the field rather than as a notice.
      const field = notice.error && action === 'email-add' ? '&field=email' : ''
      seeOtherWithNotice(res, who.did, url.pathname, notice, field + (anchor ? `#${anchor}` : ''))
    }
    /** What a person sees when an email didn't go: a limit's own sentence, or a plain one with comail's code kept for the log. */
    const sendFailed = (sent: { outcome: string; error?: string }, what: string) => {
      if (sent.outcome !== 'failed') return sent.error ?? ''
      log(`${who.handle} /settings/notifications ${what} not sent: ${sent.error}`)
      return `Couldn't send the ${what}. Try again later.`
    }
    /** An agent's display name, for the page and the tests; never the handle. */
    const nameOf = (agent: string) => { const e = reads.agent(agent); return e ? displayNameOf(e) : '' }
    const bots = () => discord.list(who.did).map((b) => ({ agent: b.agent, name: nameOf(b.agent) || b.name, key: b.agent }))
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      action = form.get('action')
      // Web search moved to Model connections; forms from an old copy of this page go there.
      if (action && SEARCH_ACTIONS.includes(action)) {
        res.writeHead(307, { location: '/settings/models', 'cache-control': 'no-store' })
        return res.end()
      }
      const state = readState()
      try {
        if (action === 'toggle') {
          const ch = form.get('channel') as ChannelId
          if (!['discord', 'telegram', 'email', 'push'].includes(ch)) return back({ text: 'Unknown channel.', error: true })
          const on = form.get('on') === 'on'
          setOn(state, who.did, ch, on)
          saveState(state)
          const name = ch === 'push' ? 'Browser' : ch === 'email' ? 'Email' : ch === 'telegram' ? 'Telegram' : 'Discord'
          return back({ text: `${name} notifications ${on ? 'on' : 'off'}.` })
        }
        if (action === 'email-add') {
          const cfg = comailConfig()
          if (!cfg) return back({ text: "Email isn't available on this service yet.", error: true })
          const address = (form.get('email') ?? '').trim()
          if (!validEmail(address)) return back({ text: "That doesn't look like an email address.", error: true })
          const code = startEmailVerification(state, who.did, address)
          const sent = await sendAccountEmail({ ...accountMail, cfg }, 'confirm', address, confirmCodeEmail(code, serviceOrigin()))
          if (sent.error) return back({ text: sendFailed(sent, 'confirmation code'), error: true })
          // The send can take seconds: write the new code into a fresh copy of state, not the one read before it.
          const email = state.notify![who.did].email
          updateState(state, (fresh) => {
            fresh.notify = { ...fresh.notify, [who.did]: { ...fresh.notify?.[who.did], email } }
          })
          return back({ text: `Sent a code to ${address}.` })
        }
        if (action === 'email-verify') {
          const err = finishEmailVerification(state, who.did, form.get('code') ?? '')
          saveState(state)
          if (err) return back({ text: err, error: true })
          setOn(state, who.did, 'email', true)
          saveState(state)
          log(`${who.handle} confirmed their account email`)
          return back({ text: 'Email confirmed.' })
        }
        if (action === 'email-cancel') {
          cancelEmailChange(state, who.did)
          saveState(state)
          return back({ text: 'Kept your email as it was.' })
        }
        if (action === 'email-remove') {
          removeEmail(state, who.did)
          saveState(state)
          return back({ text: 'Email removed.' })
        }
        if (action === 'push-remove') {
          const removed = removePushDevice(state, who.did, form.get('device') ?? '')
          saveState(state)
          return back(removed ? { text: 'Browser removed.' } : { text: 'That browser is already removed.', error: true })
        }
        if (action === 'test') {
          const ch = form.get('channel') as ChannelId
          const channel = CHANNELS.find((c) => c.id === ch)
          if (!channel) return back({ text: 'Unknown channel.', error: true })
          const agent = ch === 'discord' ? bots()[0]?.key ?? '' : ch === 'telegram' ? (telegram.list(who.did).find((b) => b.linked)?.agent ?? '') : agentsOf(state, who.did)[0] ?? ''
          const deps = channelDeps(who.did, agent)
          if (!channel.attached(deps)) return back({ text: `Set up ${channel.name} first.`, error: true })
          const name = nameOf(agent) || 'Languid'
          const settingsUrl = `${serviceOrigin()}/settings/notifications`
          if (ch === 'email') {
            const to = emailOf(settingsOf(deps.state, who.did))!
            const held = testEmails.take(who.did)
            if (held) return back({ text: held, error: true })
            const sent = await sendAccountEmail({ ...accountMail, shared: true }, 'confirm', to, { subject: 'Languid can reach you here', text: 'When something needs your attention, your agents will email this address.\n\nLanguid' })
            if (sent.error) return back({ text: sendFailed(sent, 'test email'), error: true })
          } else if (ch === 'push') await channel.send(deps, notice(agent, name, '', 'When something needs your attention, your agents will reach you here.', settingsUrl))
          else await channel.send(deps, notice(agent, name, 'Test notification from Languid', 'Notifications from your agents arrive here.', settingsUrl))
          return back({ text: `Test sent. Check ${ch === 'email' ? 'your inbox' : ch === 'push' ? 'this device' : channel.name}.` })
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: any) {
        log(`${who.handle} /settings/notifications ${action} failed: ${e?.message ?? e}`)
        return back({ text: String(e?.message ?? e), error: true })
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const state = readState()
    const settings = settingsOf(state, who.did)
    const vk = vapidKeys()
    return writePage(
      req,
      res,
      notifyPage({
        discord: { bots: bots(), on: isOn(settings, 'discord') },
        telegram: { linked: telegram.list(who.did).filter((b) => b.linked).map((b) => ({ agent: b.agent, name: nameOf(b.agent) || b.username })), on: isOn(settings, 'telegram') },
        colibri: agentsOf(state, who.did).filter((a) => colibriEnabled() && state.agents[a]?.colibri).map((a) => ({ name: nameOf(a) || a, href: `${agentBase(a)}/settings/colibri` })),
        email: { configured: !!comailConfig(), address: emailOf(settings), newAddress: unconfirmedEmailOf(settings), verified: emailVerified(settings), pending: !!settings?.email?.codeHash, linkSent: !!settings?.email?.linkHash, on: isOn(settings, 'email') },
        push: { configured: !!vk, publicKey: vk?.publicKey, devices: (settings?.push ?? []).map((d) => ({ id: d.id, label: d.label, createdAt: d.createdAt, key: pushKey(settings, d.id) })), on: isOn(settings, 'push') },
        zone: zoneOf(req),
        ...(error && url.searchParams.get('field') === 'email' ? { emailError: error } : error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  return [
    { match: (url) => url.pathname === '/settings/email/confirm', handle: confirmRequest },
    { match: (url) => url.pathname === '/settings/notifications' || url.pathname === '/settings/notifications/push' || url.pathname === '/notifications/pending', handle: notifyRequest },
  ]
}
