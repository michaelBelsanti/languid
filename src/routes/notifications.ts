// /notifications: messages from Languid, one list like an email inbox, and each message at /notifications/<key>.
import type http from 'node:http'
import { notificationPage, NOTIFICATIONS_PATH, notificationsPage, UPDATES_PATH } from '../notifications-page.ts'
import { notFoundPage } from '../web.ts'
import type { OpsMessages } from '../messages.ts'
import type { PageCtx, Route } from './ctx.ts'
import { formPage } from './form-page.ts'

/** What /notifications needs from createService besides PageCtx. */
export interface NotificationsDeps {
  opsMessages: OpsMessages
}

export function notificationsRoutes(ctx: PageCtx, deps: NotificationsDeps): Route[] {
  const { reads, log, signIn, webSession, pageLimit, tooMany, writePage, seeOther, seeOtherWithNotice, takeNotice } = ctx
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
    if (req.method === 'POST' && url.pathname !== NOTIFICATIONS_PATH) return writePage(req, res, notFoundPage(url.pathname))
    // The feed's own address moved to the Inbox's Updates (2026-12-16); its forms still post here.
    if (url.pathname === NOTIFICATIONS_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(301, { location: `${UPDATES_PATH}${url.searchParams.has('archived') ? '&archived' : ''}`, 'cache-control': 'no-store' })
      return res.end()
    }
    return formPage(ctx, req, res, {
      actions: {
        clear: async () => {
          try {
            const n = await opsMessages.dismissAll(who.did, since)
            return seeOtherWithNotice(res, who.did, '/inbox', { text: n ? `Cleared ${n} notification${n === 1 ? '' : 's'}` : 'Nothing to clear' }, '&view=updates')
          } catch (e: unknown) {
            log(`notifications: clear for ${who.handle} failed: ${e instanceof Error ? e.message : String(e)}`)
            return seeOtherWithNotice(res, who.did, '/inbox', { text: "Couldn't clear your notifications. Try again.", error: true }, '&view=updates')
          }
        },
        archive: async (form) => {
          await opsMessages.dismiss(who.did, form.get('message') ?? '')
          return go(UPDATES_PATH)
        },
        restore: async (form) => {
          const key = form.get('message') ?? ''
          await opsMessages.restore(who.did, key)
          return go(`${NOTIFICATIONS_PATH}/${encodeURIComponent(key)}`)
        },
      },
      onError: (e, action) => {
        log(`notifications: ${action} for ${who.handle} failed: ${e instanceof Error ? e.message : String(e)}`)
        return go(UPDATES_PATH)
      },
      otherwise: () => go(UPDATES_PATH),
      otherMethods: 'Use the links on the page.',
      render: async () => {
        if (!state.ops) return writePage(req, res, notificationsPage({ messages: [], read: () => true, now: Date.now() }))
        const one = /^\/notifications\/([A-Za-z0-9._:~-]{1,64})$/.exec(url.pathname)?.[1]
        if (one) {
          const m = await opsMessages.one(who.did, one, since)
          if (!m) return writePage(req, res, notFoundPage(url.pathname))
          const archived = (await opsMessages.archivedFor(who.did, since)).some((x) => x.rkey === one)
          if (req.method === 'GET') await opsMessages.markRead(who.did, one).catch((e: any) => log(`notifications: marking read failed: ${e?.message ?? e}`))
          return writePage(req, res, notificationPage(m, { archived, ...(state.ops.handle ? { from: state.ops.handle } : {}) }))
        }
        if (url.pathname !== '/inbox') return writePage(req, res, notFoundPage(url.pathname))
        const archivedList = await opsMessages.archivedFor(who.did, since)
        const showArchived = url.searchParams.has('archived')
        const messages = showArchived ? archivedList : await opsMessages.for(who.did, since)
        const consume = req.method === 'GET'
        const notice = takeNotice(who.did, '/inbox', 'done', url.searchParams.get('done'), consume) ?? takeNotice(who.did, '/inbox', 'error', url.searchParams.get('error'), consume)
        const unread = showArchived ? opsMessages.unread(who.did, since) : messages.filter((m) => !opsMessages.isRead(who.did, m.rkey)).length
        return writePage(req, res, notificationsPage({ messages, read: (k) => opsMessages.isRead(who.did, k), archived: showArchived, archivedCount: archivedList.length, now: Date.now(), unread, ...(notice ? { notice } : {}) }))
      },
    })
  }

  return [
    { match: (url) => url.pathname === NOTIFICATIONS_PATH || url.pathname.startsWith(`${NOTIFICATIONS_PATH}/`), handle: notificationsRequest },
    // The Inbox's Updates view is this feed.
    { match: (url, req) => url.pathname === '/inbox' && url.searchParams.get('view') === 'updates' && (req.method === 'GET' || req.method === 'HEAD'), handle: notificationsRequest },
  ]
}
