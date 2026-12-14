// /bluesky: the signed-in owner's own Bluesky (src/bluesky-client.ts, src/bluesky-client-page.ts). GET shows Following
// or Notifications; POST posts, replies, likes, reposts, undoes a like or repost, or starts the sign-in that grants what
// the page needs. Everything is decided here; the page only renders it.
import type http from 'node:http'
import { rateLimitMessage, XrpcError, type AgentSession } from '../atproto/xrpc.ts'
import { BSKY_CLIENT_SCOPES, BskyClient, BskyLimited, bskyClientReady, type BskyRef } from '../bluesky-client.ts'
import { BSKY_CLIENT_PATH, bskyClientPage, type BskyClientView } from '../bluesky-client-page.ts'
import { LoginError } from '../oauth.ts'
import { esc, sentence, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface BskyClientDeps {
  /** The account's own sign-in as a session (oauth.ts agent()); undefined or a throw when it has none or it lapsed. */
  session: (did: string) => Promise<AgentSession | undefined>
  /** What the account's sign-in granted; undefined when it isn't signed in here. */
  granted: (did: string) => Promise<{ scope: string } | undefined>
  /** Keep scopes for the account's next sign-in (server.ts keepScopes). */
  keepScopes: (did: string, scopes: string[]) => void
  client?: BskyClient
}

const AT_URI = /^at:\/\/did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,200}\/app\.bsky\.feed\.post\/[A-Za-z0-9._:~-]{1,512}$/
const CID = /^[a-z0-9]{8,128}$/

const refIn = (form: URLSearchParams, uriKey: string, cidKey: string): BskyRef | undefined => {
  const uri = form.get(uriKey) ?? ''
  const cid = form.get(cidKey) ?? ''
  return AT_URI.test(uri) && CID.test(cid) ? { uri, cid } : undefined
}

/** Where a form comes back to: this page at some view, cursor and post, never anywhere else. */
export function backOf(raw: string | null): { path: string; hash: string } {
  const s = raw ?? ''
  const i = s.indexOf('#')
  const path = i < 0 ? s : s.slice(0, i)
  const hash = i < 0 ? '' : s.slice(i)
  const ok = (path === BSKY_CLIENT_PATH || path.startsWith(`${BSKY_CLIENT_PATH}?`)) && path.length <= 1200 && /^#?[A-Za-z0-9_-]{0,80}$/.test(hash)
  return ok ? { path, hash } : { path: BSKY_CLIENT_PATH, hash: '' }
}

/** What a failed read or write says on the page. */
export function bskyErrorText(e: unknown): string {
  if (e instanceof BskyLimited) return e.message
  const limited = rateLimitMessage(e)
  if (limited) return limited
  if (e instanceof XrpcError && e.status === 400 && e.detail) return sentence(e.detail)
  return 'Bluesky didn’t answer. Try again in a minute.'
}

export function bskyClientRoutes(ctx: PageCtx, deps: BskyClientDeps): Route[] {
  const { log, signedInPage, writePage, readText, seeOther, issueNotice, takeNotice } = ctx
  const client = deps.client ?? new BskyClient()

  /** The account's session when its sign-in covers the page, else undefined (the page shows Reconnect). */
  async function ready(did: string): Promise<AgentSession | undefined> {
    const g = await deps.granted(did).catch((e) => {
      log(`bluesky: reading ${did}'s grant failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (!g || !bskyClientReady(g.scope)) return undefined
    return deps.session(did).catch((e) => {
      if (!(e instanceof LoginError)) log(`bluesky: ${did}'s session failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
  }

  function comeBack(res: http.ServerResponse, did: string, back: { path: string; hash: string }, n?: { text: string; error?: boolean }) {
    if (!n) return seeOther(res, back.path + back.hash)
    issueNotice(did, BSKY_CLIENT_PATH, n.error ? 'error' : 'done', n.text)
    const q = new URLSearchParams(n.error ? { error: n.text } : { done: n.text })
    return seeOther(res, `${back.path}${back.path.includes('?') ? '&' : '?'}${q}${back.hash}`)
  }

  async function get(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const view: BskyClientView['view'] = url.searchParams.get('view') === 'notifications' ? 'notifications' : 'following'
    const cursor = (url.searchParams.get('cursor') ?? '').slice(0, 512) || undefined
    const replyRaw = url.searchParams.get('reply') ?? ''
    const reply = AT_URI.test(replyRaw) ? replyRaw : undefined
    const done = takeNotice(who.did, BSKY_CLIENT_PATH, 'done', url.searchParams.get('done'))
    const error = takeNotice(who.did, BSKY_CLIENT_PATH, 'error', url.searchParams.get('error'))
    const base: BskyClientView = { view, handle: who.handle, ...(cursor ? { at: cursor } : {}), ...(reply ? { reply } : {}), ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}) }
    const s = await ready(who.did)
    if (!s) return writePage(req, res, bskyClientPage({ ...base, reconnect: true }))
    try {
      if (view === 'following') {
        const p = await client.timeline(s, cursor)
        return writePage(req, res, bskyClientPage({ ...base, posts: p.items, ...(p.cursor ? { cursor: p.cursor } : {}) }))
      }
      const p = await client.notifications(s, cursor)
      writePage(req, res, bskyClientPage({ ...base, notices: p.items, ...(p.cursor ? { cursor: p.cursor } : {}) }))
      // Seen once shown: the first page only, and only when something on it was new.
      if (!cursor && p.items.some((n) => !n.read)) void client.markSeen(s).catch((e) => log(`bluesky: updateSeen for ${who.handle} failed: ${e instanceof Error ? e.message : e}`))
    } catch (e) {
      if (!(e instanceof BskyLimited)) log(`bluesky: ${view} for ${who.handle} failed: ${e instanceof Error ? e.message : e}`)
      return writePage(req, res, bskyClientPage({ ...base, error: bskyErrorText(e) }))
    }
  }

  async function post(_url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const logins = ctx.logins
    if (!logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, 16 * 1024))
    const action = form.get('action') ?? ''
    const back = backOf(form.get('back'))
    if (action === 'reconnect') {
      deps.keepScopes(who.did, BSKY_CLIENT_SCOPES)
      log(`${who.handle} signs in again for Bluesky on /bluesky`)
      try {
        return writePage(req, res, await logins.startWeb(who.did, req.headers.origin, BSKY_CLIENT_PATH))
      } catch (e) {
        return writePage(req, res, simplePage(502, 'Sign-in didn’t open', `<p>${esc(e instanceof LoginError ? sentence(e.message) : 'Couldn’t open your sign-in page. Try again in a minute.')}</p><p><a href="${BSKY_CLIENT_PATH}">Back to Bluesky</a></p>`))
      }
    }
    const s = await ready(who.did)
    if (!s) return seeOther(res, BSKY_CLIENT_PATH)
    try {
      if (action === 'post') {
        const text = (form.get('text') ?? '').replace(/\r\n/g, '\n').trim()
        if (!text) return comeBack(res, who.did, back, { text: 'Write something to post.', error: true })
        const parent = refIn(form, 'parent', 'parentCid')
        const root = refIn(form, 'root', 'rootCid')
        await client.post(s, text, parent ? { parent, root: root ?? parent } : undefined)
        log(`${who.handle} posted on Bluesky from /bluesky${parent ? ' (a reply)' : ''}`)
        return comeBack(res, who.did, back, { text: parent ? 'Replied.' : 'Posted.' })
      }
      if (action === 'like' || action === 'repost') {
        const ref = refIn(form, 'uri', 'cid')
        if (!ref) return comeBack(res, who.did, back)
        await (action === 'like' ? client.like(s, ref) : client.repost(s, ref))
        return comeBack(res, who.did, back)
      }
      if (action === 'unlike' || action === 'unrepost') {
        await client.undo(s, form.get('uri') ?? '', action === 'unlike' ? 'app.bsky.feed.like' : 'app.bsky.feed.repost')
        return comeBack(res, who.did, back)
      }
      return comeBack(res, who.did, back)
    } catch (e) {
      if (!(e instanceof BskyLimited)) log(`bluesky: ${action} for ${who.handle} failed: ${e instanceof Error ? e.message : e}`)
      // Over the length: the post's own words (the count and how much to cut).
      const text = e instanceof Error && /graphemes/.test(e.message) && !(e instanceof XrpcError) ? `Posts are at most 300 characters. Nothing was posted.` : bskyErrorText(e)
      return comeBack(res, who.did, back, { text, error: true })
    }
  }

  return [
    {
      match: (url, req) => url.pathname === BSKY_CLIENT_PATH && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST'),
      handle: (url, req, res, ip) => (req.method === 'POST' ? post(url, req, res, ip) : get(url, req, res, ip)),
    },
  ]
}
