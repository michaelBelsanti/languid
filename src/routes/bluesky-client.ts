// /bluesky: the signed-in owner's own Bluesky (src/bluesky-client.ts, src/bluesky-client-page.ts). GET shows Following
// or Notifications; POST posts, replies, likes, reposts, undoes a like or repost, or starts the sign-in that grants what
// the page needs. Everything is decided here; the page only renders it.
import type http from 'node:http'
import { rateLimitMessage, XrpcError, type AgentSession } from '../atproto/xrpc.ts'
import { BSKY_CLIENT_SCOPES, BskyClient, postLink, BskyLimited, bskyClientReady, type BskyNotice, type BskyPost, type BskyRef } from '../bluesky-client.ts'
import { BSKY_CLIENT_PATH, bskyClientPage, type BskyClientView } from '../bluesky-client-page.ts'
import { ago } from '../chat-page.ts'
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

/** What a feed read gives a page or an app: the list, or why there is none. */
export type BskyFeed =
  | { reconnect: true }
  | { error: string }
  | { posts: BskyPost[]; cursor?: string }
  | { notices: BskyNotice[]; cursor?: string }

/** One action from the page or an app. Refs are checked here, whoever sends them. */
export interface BskyAction {
  action: string
  text?: string
  uri?: string
  cid?: string
  parent?: { uri?: string; cid?: string }
  root?: { uri?: string; cid?: string }
}

const refOf = (r: { uri?: unknown; cid?: unknown } | undefined): BskyRef | undefined =>
  r && typeof r.uri === 'string' && typeof r.cid === 'string' && AT_URI.test(r.uri) && CID.test(r.cid) ? { uri: r.uri, cid: r.cid } : undefined

/**
 * Bluesky for the owner, shared by /bluesky and the apps' ai.languid.bluesky.* methods: one cache and one 429 hold per
 * account, whichever client asks.
 */
export class BskyService {
  client: BskyClient
  private deps: BskyClientDeps
  private log: (line: string) => void

  constructor(deps: BskyClientDeps, log: (line: string) => void) {
    this.deps = deps
    this.log = log
    this.client = deps.client ?? new BskyClient()
  }

  /** The account's session when its sign-in covers Bluesky, else undefined (Reconnect). */
  async ready(did: string): Promise<AgentSession | undefined> {
    const g = await this.deps.granted(did).catch((e) => {
      this.log(`bluesky: reading ${did}'s grant failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (!g || !bskyClientReady(g.scope)) return undefined
    return this.deps.session(did).catch((e) => {
      if (!(e instanceof LoginError)) this.log(`bluesky: ${did}'s session failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
  }

  /** Following or Notifications at a cursor. Notifications' first page marks them seen once read. */
  async feed(did: string, view: 'following' | 'notifications', cursor?: string): Promise<BskyFeed> {
    const s = await this.ready(did)
    if (!s) return { reconnect: true }
    try {
      if (view === 'following') {
        const p = await this.client.timeline(s, cursor)
        return { posts: p.items, ...(p.cursor ? { cursor: p.cursor } : {}) }
      }
      const p = await this.client.notifications(s, cursor)
      if (!cursor && p.items.some((n) => !n.read)) void this.client.markSeen(s).catch((e) => this.log(`bluesky: updateSeen for ${did} failed: ${e instanceof Error ? e.message : e}`))
      return { notices: p.items, ...(p.cursor ? { cursor: p.cursor } : {}) }
    } catch (e) {
      if (!(e instanceof BskyLimited)) this.log(`bluesky: ${view} for ${did} failed: ${e instanceof Error ? e.message : e}`)
      return { error: bskyErrorText(e) }
    }
  }

  /** Post, reply, like, repost or undo one. What to tell the person, if anything; `reconnect` when the sign-in lacks it. */
  async act(did: string, a: BskyAction): Promise<{ text?: string; error?: boolean; reconnect?: true }> {
    const s = await this.ready(did)
    if (!s) return { reconnect: true }
    try {
      if (a.action === 'post') {
        const text = (a.text ?? '').replace(/\r\n/g, '\n').trim()
        if (!text) return { text: 'Write something to post.', error: true }
        const parent = refOf(a.parent)
        const root = refOf(a.root)
        await this.client.post(s, text, parent ? { parent, root: root ?? parent } : undefined)
        this.log(`${did} posted on Bluesky${parent ? ' (a reply)' : ''}`)
        return { text: parent ? 'Replied.' : 'Posted.' }
      }
      if (a.action === 'like' || a.action === 'repost') {
        const ref = refOf(a)
        if (!ref) return { text: 'That post can’t be found.', error: true }
        await (a.action === 'like' ? this.client.like(s, ref) : this.client.repost(s, ref))
        return {}
      }
      if (a.action === 'unlike' || a.action === 'unrepost') {
        await this.client.undo(s, a.uri ?? '', a.action === 'unlike' ? 'app.bsky.feed.like' : 'app.bsky.feed.repost')
        return {}
      }
      return { text: 'Unknown action.', error: true }
    } catch (e) {
      if (!(e instanceof BskyLimited)) this.log(`bluesky: ${a.action} for ${did} failed: ${e instanceof Error ? e.message : e}`)
      // Over the length: the post's own words (the count and how much to cut).
      const text = e instanceof Error && /graphemes/.test(e.message) && !(e instanceof XrpcError) ? 'Posts are at most 300 characters. Nothing was posted.' : bskyErrorText(e)
      return { text, error: true }
    }
  }
}

export function bskyClientRoutes(ctx: PageCtx, deps: BskyClientDeps & { service?: BskyService }): Route[] {
  const { log, signedInPage, writePage, readText, seeOther, issueNotice, takeNotice } = ctx
  const svc = deps.service ?? new BskyService(deps, log)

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
    const f = await svc.feed(who.did, view, cursor)
    return writePage(req, res, bskyClientPage({ ...base, ...f }))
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
    const r = await svc.act(who.did, {
      action,
      text: form.get('text') ?? '',
      uri: form.get('uri') ?? '',
      cid: form.get('cid') ?? '',
      parent: { uri: form.get('parent') ?? '', cid: form.get('parentCid') ?? '' },
      root: { uri: form.get('root') ?? '', cid: form.get('rootCid') ?? '' },
    })
    if (r.reconnect) return seeOther(res, BSKY_CLIENT_PATH)
    if (r.text && !r.error) log(`${who.handle} on /bluesky: ${r.text}`)
    return comeBack(res, who.did, back, r.text ? { text: r.text, ...(r.error ? { error: true } : {}) } : undefined)
  }

  return [
    {
      match: (url, req) => url.pathname === BSKY_CLIENT_PATH && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST'),
      handle: (url, req, res, ip) => (req.method === 'POST' ? post(url, req, res, ip) : get(url, req, res, ip)),
    },
  ]
}

const REASON_WORDS: Record<BskyNotice['reason'], string> = { like: 'liked your post', repost: 'reposted your post', follow: 'followed you', reply: 'replied', mention: 'mentioned you', quote: 'quoted your post', other: '' }

/** A post as apps draw it (ai.languid.bluesky.getFeed): times and links worked out here, so an app only lays it out. */
function appPost(p: BskyPost, now: number) {
  const url = postLink(p.uri, p.author.handle)
  return {
    uri: p.uri,
    cid: p.cid,
    root: p.root,
    author: p.author,
    text: p.text,
    time: ago(p.at, now),
    ...(url ? { url } : {}),
    replies: p.replies,
    reposts: p.reposts,
    likes: p.likes,
    ...(p.liked ? { liked: p.liked } : {}),
    ...(p.reposted ? { reposted: p.reposted } : {}),
    ...(p.repostedBy ? { context: `Reposted by ${p.repostedBy.name}` } : {}),
    ...(p.replyTo ? { replyTo: `Reply to ${p.replyTo.handle}` } : {}),
    ...(p.images?.length ? { images: p.images } : {}),
    ...(p.external ? { external: { url: p.external.uri, title: p.external.title || p.external.uri, host: hostOf(p.external.uri), ...(p.external.thumb ? { thumb: p.external.thumb } : {}) } } : {}),
    ...(p.quote ? { quote: { name: p.quote.author.name, handle: p.quote.author.handle, text: p.quote.text, ...(postLink(p.quote.uri, p.quote.author.handle) ? { url: postLink(p.quote.uri, p.quote.author.handle) } : {}) } } : {}),
  }
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, '')
  } catch {
    return u
  }
}

/** A feed as ai.languid.bluesky.getFeed answers it. `reconnect` is the web page that signs in again. */
export function appFeed(f: BskyFeed, now = Date.now()) {
  if ('reconnect' in f) return { reconnect: BSKY_CLIENT_PATH }
  if ('error' in f) return { error: f.error }
  if ('posts' in f) return { posts: f.posts.map((p) => appPost(p, now)), ...(f.cursor ? { cursor: f.cursor } : {}) }
  return {
    notices: f.notices.map((n) => {
      const url = n.post ? postLink(n.post.uri, n.author.handle) : n.reason === 'follow' ? `https://bsky.app/profile/${encodeURIComponent(n.author.handle)}` : undefined
      const subject = n.subject?.text && n.reason !== 'reply' && n.reason !== 'mention' ? n.subject.text : undefined
      return {
        uri: n.uri,
        reason: n.reason,
        author: n.author,
        words: REASON_WORDS[n.reason],
        time: ago(n.at, now),
        read: n.read,
        ...(url ? { url } : {}),
        ...(subject ? { subject } : {}),
        ...(n.post ? { post: { uri: n.post.uri, cid: n.post.cid, root: n.post.root, text: n.post.text } } : {}),
      }
    }),
    ...(f.cursor ? { cursor: f.cursor } : {}),
  }
}
