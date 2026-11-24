// /notifications: messages from Languid, one list like an email inbox, and each message at /notifications/<key>.
import type http from 'node:http'
import { notificationPage, NOTIFICATIONS_PATH, notificationsPage } from '../notifications-page.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { OpsMessages } from '../messages.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /notifications needs from createService besides PageCtx. */
export interface NotificationsDeps {
  opsMessages: OpsMessages
}

export function notificationsRoutes(ctx: PageCtx, deps: NotificationsDeps): Route[] {
  const { reads, log, signIn, webSession, pageLimit, tooMany, readText, writePage, seeOther, seeOtherWithNotice, takeNotice } = ctx
  const { opsMessages } = deps

  /**
   * `/notifications`: messages from Languid, one list like an email inbox (src/notifications-page.ts); `?archived` lists the
   * archived ones, `/notifications/<key>` opens one and marks it read, and POST archives (`archive`), archives every one (`clear`) or brings back (`restore`).
   */
  async function notificationsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const go = (location: string) => {
      seeOther(res, location)
    }
    if (!who) return go('/')
    const state = reads.view()
    const since = state.owners?.[who.did]?.createdAt
    if (req.method === 'POST') {
      if (url.pathname !== NOTIFICATIONS_PATH) return writePage(req, res, notFoundPage(url.pathname))
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const action = form.get('action')
      const key = form.get('message') ?? ''
      if (action === 'clear') {
        try {
          const n = await opsMessages.dismissAll(who.did, since)
          return seeOtherWithNotice(res, who.did, NOTIFICATIONS_PATH, { text: n ? `Cleared ${n} notification${n === 1 ? '' : 's'}` : 'Nothing to clear' })
        } catch (e: unknown) {
          log(`notifications: clear for ${who.handle} failed: ${e instanceof Error ? e.message : String(e)}`)
          return seeOtherWithNotice(res, who.did, NOTIFICATIONS_PATH, { text: "Couldn't clear your notifications. Try again.", error: true })
        }
      }
      try {
        if (action === 'archive') await opsMessages.dismiss(who.did, key)
        else if (action === 'restore') {
          await opsMessages.restore(who.did, key)
          return go(`${NOTIFICATIONS_PATH}/${encodeURIComponent(key)}`)
        }
      } catch (e: any) {
        log(`notifications: ${action} for ${who.handle} failed: ${e?.message ?? e}`)
      }
      return go(NOTIFICATIONS_PATH)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the links on the page.</p>'))
    if (!state.ops) return writePage(req, res, notificationsPage({ messages: [], read: () => true, now: Date.now() }))
    const one = /^\/notifications\/([A-Za-z0-9._:~-]{1,64})$/.exec(url.pathname)?.[1]
    if (one) {
      const m = await opsMessages.one(who.did, one, since)
      if (!m) return writePage(req, res, notFoundPage(url.pathname))
      const archived = (await opsMessages.archivedFor(who.did, since)).some((x) => x.rkey === one)
      if (req.method === 'GET') await opsMessages.markRead(who.did, one).catch((e: any) => log(`notifications: marking read failed: ${e?.message ?? e}`))
      return writePage(req, res, notificationPage(m, { archived, ...(state.ops.handle ? { from: state.ops.handle } : {}) }))
    }
    if (url.pathname !== NOTIFICATIONS_PATH) return writePage(req, res, notFoundPage(url.pathname))
    const archivedList = await opsMessages.archivedFor(who.did, since)
    const showArchived = url.searchParams.has('archived')
    const messages = showArchived ? archivedList : await opsMessages.for(who.did, since)
    const consume = req.method === 'GET'
    const notice = takeNotice(who.did, NOTIFICATIONS_PATH, 'done', url.searchParams.get('done'), consume) ?? takeNotice(who.did, NOTIFICATIONS_PATH, 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, notificationsPage({ messages, read: (k) => opsMessages.isRead(who.did, k), archived: showArchived, archivedCount: archivedList.length, now: Date.now(), ...(notice ? { notice } : {}) }))
  }

  return [
    { match: (url) => url.pathname === NOTIFICATIONS_PATH || url.pathname.startsWith(`${NOTIFICATIONS_PATH}/`), handle: notificationsRequest },
  ]
}
