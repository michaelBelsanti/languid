// The owner's own Bluesky, in the rail (/bluesky, Cameron, 2026-12-14: "add a bluesky client to one of the tabs in the
// rail"): their Following timeline and notifications, read through their own sign-in (the PDS proxies app.bsky.* to
// Bluesky's AppView), and posts, replies, likes and reposts written to their own repo with Bluesky's own record types.
// Reads are kept 60 seconds per account, so the page never spends the PDS's hourly budget on reloads; a 429 holds every
// read for that account until the host's wait is over. Nothing here runs unless the owner opens the page.

import { XrpcError, type AgentSession } from './atproto/xrpc.ts'
import { finishPost, MAX_GRAPHEMES, type Facet } from './bsky-post.ts'
import { BSKY_APPVIEW_SCOPE, BSKY_WRITE_SCOPES, grantedExtras } from './scopes.ts'

export const BSKY_APPVIEW = 'did:web:api.bsky.app#bsky_appview'

/** Everything the page needs from a sign-in: reads through the AppView, and its three record types. */
export const BSKY_CLIENT_SCOPES = [BSKY_APPVIEW_SCOPE, ...BSKY_WRITE_SCOPES]

/** Whether a granted `repo:` scope lets the account do `action` on `collection` (a host may write the grant in its own form). */
export function repoCovers(granted: string, collection: string, action: 'create' | 'update' | 'delete'): boolean {
  return granted.split(' ').some((s) => {
    if (s !== 'repo' && !s.startsWith('repo:') && !s.startsWith('repo?')) return false
    const q = s.indexOf('?')
    const params = new URLSearchParams(q < 0 ? '' : s.slice(q + 1))
    const path = s.startsWith('repo:') ? decodeURIComponent(s.slice(5, q < 0 ? undefined : q)) : ''
    const collections = [...(path ? [path] : []), ...params.getAll('collection')]
    const actions = params.getAll('action')
    return (collections.includes('*') || collections.includes(collection)) && (actions.length === 0 || actions.includes(action))
  })
}

/** Whether a granted scope covers everything /bluesky does: Bluesky reads, and posting, liking and reposting with undo. */
export function bskyClientReady(granted: string): boolean {
  if (!grantedExtras(granted).some((e) => e.id === 'bluesky')) return false
  return (
    repoCovers(granted, 'app.bsky.feed.post', 'create') &&
    repoCovers(granted, 'app.bsky.feed.like', 'create') &&
    repoCovers(granted, 'app.bsky.feed.like', 'delete') &&
    repoCovers(granted, 'app.bsky.feed.repost', 'create') &&
    repoCovers(granted, 'app.bsky.feed.repost', 'delete')
  )
}

export interface BskyAuthor {
  did: string
  handle: string
  name: string
  /** Bluesky's CDN thumbnail, when the account has a picture. */
  avatar?: string
}

export interface BskyRef {
  uri: string
  cid: string
}

export interface BskyPost extends BskyRef {
  author: BskyAuthor
  text: string
  facets?: Facet[]
  at: string
  replies: number
  reposts: number
  likes: number
  /** The owner's like and repost of it (their record's URI), when they have one. */
  liked?: string
  reposted?: string
  /** The thread's first post, for a reply to this one: this post when it starts the thread. */
  root: BskyRef
  /** Whom it answers, when it's a reply and the timeline says. */
  replyTo?: BskyAuthor
  /** Who reposted it into the timeline. */
  repostedBy?: BskyAuthor
  images?: { thumb: string; alt: string }[]
  external?: { uri: string; title: string; description: string; thumb?: string }
  quote?: { uri: string; author: BskyAuthor; text: string }
}

export type BskyReason = 'like' | 'repost' | 'follow' | 'reply' | 'mention' | 'quote' | 'other'

export interface BskyNotice {
  uri: string
  reason: BskyReason
  author: BskyAuthor
  at: string
  read: boolean
  /** The post a reply, mention or quote is. */
  post?: BskyPost
  /** The owner's post a like, repost or quote is about: its text when the AppView still has it. */
  subject?: { uri: string; text?: string }
}

export interface Page<T> {
  items: T[]
  cursor?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const cdn = (v: unknown) => {
  const s = str(v)
  return s?.startsWith('https://cdn.bsky.app/') ? s : undefined
}

export function authorOf(v: unknown): BskyAuthor | undefined {
  if (!isObj(v)) return undefined
  const did = str(v.did)
  const handle = str(v.handle)
  if (!did?.startsWith('did:') || !handle) return undefined
  const avatar = cdn(v.avatar)
  return { did, handle, name: (str(v.displayName) ?? '').trim() || handle, ...(avatar ? { avatar } : {}) }
}

const refOf = (v: unknown): BskyRef | undefined => {
  if (!isObj(v)) return undefined
  const uri = str(v.uri)
  const cid = str(v.cid)
  return uri?.startsWith('at://') && cid ? { uri, cid } : undefined
}

function facetsOf(v: unknown): Facet[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out = v.filter((f): f is Facet => isObj(f) && isObj(f.index) && typeof f.index.byteStart === 'number' && typeof f.index.byteEnd === 'number' && Array.isArray(f.features))
  return out.length ? out : undefined
}

function embedParts(embed: unknown): Pick<BskyPost, 'images' | 'external' | 'quote'> {
  if (!isObj(embed)) return {}
  const out: Pick<BskyPost, 'images' | 'external' | 'quote'> = {}
  const media = embed.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed
  if (isObj(media) && media.$type === 'app.bsky.embed.images#view' && Array.isArray(media.images)) {
    const images = media.images.flatMap((i) => {
      const thumb = isObj(i) ? cdn(i.thumb) : undefined
      return thumb ? [{ thumb, alt: (isObj(i) && str(i.alt)) || '' }] : []
    })
    if (images.length) out.images = images.slice(0, 4)
  }
  if (isObj(media) && media.$type === 'app.bsky.embed.video#view') {
    const thumb = cdn(media.thumbnail)
    if (thumb) out.images = [{ thumb, alt: str(media.alt) ?? '' }]
  }
  if (isObj(media) && media.$type === 'app.bsky.embed.external#view' && isObj(media.external)) {
    const e = media.external
    const uri = str(e.uri)
    const thumb = cdn(e.thumb)
    if (uri && /^https?:\/\//.test(uri)) out.external = { uri, title: str(e.title) ?? '', description: str(e.description) ?? '', ...(thumb ? { thumb } : {}) }
  }
  const rec = embed.$type === 'app.bsky.embed.record#view' ? embed.record : embed.$type === 'app.bsky.embed.recordWithMedia#view' && isObj(embed.record) ? embed.record.record : undefined
  if (isObj(rec) && rec.$type === 'app.bsky.embed.record#viewRecord') {
    const author = authorOf(rec.author)
    const uri = str(rec.uri)
    if (author && uri) out.quote = { uri, author, text: isObj(rec.value) ? (str(rec.value.text) ?? '') : '' }
  }
  return out
}

/** A PostView from the AppView, as the page draws it; undefined when it's missing what a post needs. */
export function postOf(v: unknown, extra: { replyTo?: BskyAuthor; repostedBy?: BskyAuthor } = {}): BskyPost | undefined {
  const ref = refOf(v)
  if (!ref || !isObj(v)) return undefined
  const author = authorOf(v.author)
  const record = isObj(v.record) ? v.record : {}
  if (!author) return undefined
  const viewer = isObj(v.viewer) ? v.viewer : {}
  const root = isObj(record.reply) ? refOf(record.reply.root) : undefined
  const facets = facetsOf(record.facets)
  const liked = str(viewer.like)
  const reposted = str(viewer.repost)
  return {
    ...ref,
    author,
    text: str(record.text) ?? '',
    ...(facets ? { facets } : {}),
    at: str(record.createdAt) ?? str(v.indexedAt) ?? '',
    replies: num(v.replyCount),
    reposts: num(v.repostCount) + num(v.quoteCount),
    likes: num(v.likeCount),
    ...(liked ? { liked } : {}),
    ...(reposted ? { reposted } : {}),
    root: root ?? ref,
    ...(extra.replyTo ? { replyTo: extra.replyTo } : {}),
    ...(extra.repostedBy ? { repostedBy: extra.repostedBy } : {}),
    ...embedParts(v.embed),
  }
}

/** getTimeline's answer as posts. */
export function timelineOf(out: unknown): Page<BskyPost> {
  if (!isObj(out) || !Array.isArray(out.feed)) return { items: [] }
  const items = out.feed.flatMap((f) => {
    if (!isObj(f)) return []
    const repostedBy = isObj(f.reason) && f.reason.$type === 'app.bsky.feed.defs#reasonRepost' ? authorOf(f.reason.by) : undefined
    const replyTo = isObj(f.reply) && isObj(f.reply.parent) ? authorOf(f.reply.parent.author) : undefined
    const p = postOf(f.post, { ...(repostedBy ? { repostedBy } : {}), ...(replyTo ? { replyTo } : {}) })
    return p ? [p] : []
  })
  const cursor = str(out.cursor)
  return { items, ...(cursor ? { cursor } : {}) }
}

const REASONS: Record<string, BskyReason> = { like: 'like', repost: 'repost', follow: 'follow', reply: 'reply', mention: 'mention', quote: 'quote', 'like-via-repost': 'like', 'repost-via-repost': 'repost' }

/** listNotifications' answer, with the owner's posts they're about (`subjects`: getPosts, by URI). */
export function noticesOf(out: unknown, subjects: Map<string, BskyPost> = new Map()): Page<BskyNotice> {
  if (!isObj(out) || !Array.isArray(out.notifications)) return { items: [] }
  const items = out.notifications.flatMap((n): BskyNotice[] => {
    if (!isObj(n)) return []
    const author = authorOf(n.author)
    const uri = str(n.uri)
    if (!author || !uri) return []
    const reason = REASONS[str(n.reason) ?? ''] ?? 'other'
    const record = isObj(n.record) ? n.record : {}
    const at = str(n.indexedAt) ?? str(record.createdAt) ?? ''
    let post: BskyPost | undefined
    if (reason === 'reply' || reason === 'mention' || reason === 'quote') {
      const cid = str(n.cid)
      const parent = isObj(record.reply) ? refOf(record.reply.root) : undefined
      const facets = facetsOf(record.facets)
      if (cid) post = { uri, cid, author, text: str(record.text) ?? '', ...(facets ? { facets } : {}), at: str(record.createdAt) ?? at, replies: 0, reposts: 0, likes: 0, root: parent ?? { uri, cid } }
    }
    const subjectUri = str(n.reasonSubject)
    const subject = subjectUri?.startsWith('at://') && reason !== 'follow' ? { uri: subjectUri, ...(subjects.get(subjectUri) ? { text: subjects.get(subjectUri)!.text } : {}) } : undefined
    return [{ uri, reason, author, at, read: n.isRead === true, ...(post ? { post } : {}), ...(subject ? { subject } : {}) }]
  })
  const cursor = str(out.cursor)
  return { items, ...(cursor ? { cursor } : {}) }
}

/** The record key of an at:// URI in `collection` of `did`'s repo, or undefined when it isn't one. */
export function rkeyIn(uri: string, did: string, collection: string): string | undefined {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([A-Za-z0-9._:~-]{1,512})$/.exec(uri)
  return m && m[1] === did && m[2] === collection ? m[3] : undefined
}

/** An at:// post URI and the bsky.app link for it (handle when known). */
export function postLink(uri: string, handle?: string): string | undefined {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._:~-]{1,512})$/.exec(uri)
  return m ? `https://bsky.app/profile/${encodeURIComponent(handle ?? m[1])}/post/${encodeURIComponent(m[2])}` : undefined
}

const TTL_MS = 60_000
const MAX_ENTRIES = 500

/** What a read of the page can say instead of posts. */
export class BskyLimited extends Error {
  untilMs: number
  constructor(message: string, untilMs: number) {
    super(message)
    this.untilMs = untilMs
  }
}

/**
 * Reads and writes for /bluesky as one signed-in account. `session` is the account's own sign-in (oauth.ts agent());
 * the cache and rate-limit holds are per account and shared across the page's requests.
 */
export class BskyClient {
  private cache = new Map<string, { at: number; value: unknown }>()
  private held = new Map<string, { until: number; message: string }>()
  private now: () => number

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now
  }

  /** Forget an account's cached reads (after it writes, so the page shows its own like or post). */
  drop(did: string) {
    for (const k of this.cache.keys()) if (k.startsWith(`${did}|`)) this.cache.delete(k)
  }

  private async read<T>(did: string, key: string, fetch: () => Promise<T>): Promise<T> {
    const k = `${did}|${key}`
    const hit = this.cache.get(k)
    if (hit && this.now() - hit.at < TTL_MS) return hit.value as T
    const hold = this.held.get(did)
    if (hold && hold.until > this.now()) throw new BskyLimited(hold.message, hold.until)
    try {
      const value = await fetch()
      if (this.cache.size >= MAX_ENTRIES) {
        for (const [key2, v] of this.cache) if (this.now() - v.at >= TTL_MS) this.cache.delete(key2)
        if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!)
      }
      this.cache.set(k, { at: this.now(), value })
      return value
    } catch (e) {
      this.holdOn(did, e)
      throw e
    }
  }

  /** A 429 holds the account's reads and writes here for the host's wait (at least a minute), so the page stops asking. */
  private holdOn(did: string, e: unknown) {
    if (!(e instanceof XrpcError) || e.status !== 429) return
    const until = this.now() + Math.max(60_000, Math.min(e.retryAfterMs ?? 0, 3_600_000))
    this.held.set(did, { until, message: `${e.host ?? 'Your account’s host'} is rate-limiting requests. Try again in a minute.` })
    if (this.held.size > 5000) for (const [d, h] of this.held) if (h.until <= this.now()) this.held.delete(d)
  }

  /** The hold on an account, if one is running. */
  limited(did: string): { message: string; until: number } | undefined {
    const h = this.held.get(did)
    return h && h.until > this.now() ? h : undefined
  }

  private appview = (s: AgentSession) => {
    const headers = { 'atproto-proxy': BSKY_APPVIEW }
    return <T>(nsid: string, opts: { params?: Record<string, unknown>; body?: unknown } = {}) => s.call<T>(nsid, { ...opts, headers })
  }

  timeline(s: AgentSession, cursor?: string): Promise<Page<BskyPost>> {
    return this.read(s.did, `timeline|${cursor ?? ''}`, async () => timelineOf(await this.appview(s)('app.bsky.feed.getTimeline', { params: { limit: 30, ...(cursor ? { cursor } : {}) } })))
  }

  notifications(s: AgentSession, cursor?: string): Promise<Page<BskyNotice>> {
    return this.read(s.did, `notifications|${cursor ?? ''}`, async () => {
      const call = this.appview(s)
      const out = await call<Record<string, unknown>>('app.bsky.notification.listNotifications', { params: { limit: 30, ...(cursor ? { cursor } : {}) } })
      const list = Array.isArray(out?.notifications) ? out.notifications : []
      const uris = [...new Set(list.flatMap((n) => (isObj(n) && n.reason !== 'follow' && typeof n.reasonSubject === 'string' && n.reasonSubject.startsWith('at://') ? [n.reasonSubject] : [])))].slice(0, 25)
      const subjects = new Map<string, BskyPost>()
      if (uris.length) {
        const got = await call<{ posts?: unknown[] }>('app.bsky.feed.getPosts', { params: { uris } }).catch((e) => {
          console.warn(`bluesky: getPosts for ${s.did}'s notifications failed: ${e instanceof Error ? e.message : e}`)
          return { posts: [] }
        })
        for (const p of got.posts ?? []) {
          const post = postOf(p)
          if (post) subjects.set(post.uri, post)
        }
      }
      return noticesOf(out, subjects)
    })
  }

  /** Mark the account's notifications seen up to now; the cached ones read as read. */
  async markSeen(s: AgentSession): Promise<void> {
    await this.appview(s)('app.bsky.notification.updateSeen', { body: { seenAt: new Date(this.now()).toISOString() } })
    for (const [k, v] of this.cache) {
      if (!k.startsWith(`${s.did}|notifications|`)) continue
      const page = v.value as Page<BskyNotice>
      v.value = { ...page, items: page.items.map((n) => ({ ...n, read: true })) }
    }
  }

  private async write<T>(s: AgentSession, nsid: string, body: Record<string, unknown>): Promise<T> {
    const hold = this.limited(s.did)
    if (hold) throw new BskyLimited(hold.message, hold.until)
    try {
      return await s.call<T>(nsid, { body })
    } catch (e) {
      this.holdOn(s.did, e)
      throw e
    } finally {
      this.drop(s.did)
    }
  }

  /** Post `text` (a reply when `reply` is given) as the account. Mentions and links become facets. */
  async post(s: AgentSession, text: string, reply?: { root: BskyRef; parent: BskyRef }): Promise<{ uri: string }> {
    const record = await finishPost({ $type: 'app.bsky.feed.post', text, createdAt: new Date(this.now()).toISOString(), ...(reply ? { reply } : {}) })
    return this.write(s, 'com.atproto.repo.createRecord', { repo: s.did, collection: 'app.bsky.feed.post', record })
  }

  like(s: AgentSession, subject: BskyRef) {
    return this.write(s, 'com.atproto.repo.createRecord', { repo: s.did, collection: 'app.bsky.feed.like', record: { $type: 'app.bsky.feed.like', subject, createdAt: new Date(this.now()).toISOString() } })
  }

  repost(s: AgentSession, subject: BskyRef) {
    return this.write(s, 'com.atproto.repo.createRecord', { repo: s.did, collection: 'app.bsky.feed.repost', record: { $type: 'app.bsky.feed.repost', subject, createdAt: new Date(this.now()).toISOString() } })
  }

  /** Undo the account's own like or repost (its record's URI); anything else is refused. */
  async undo(s: AgentSession, uri: string, collection: 'app.bsky.feed.like' | 'app.bsky.feed.repost') {
    const rkey = rkeyIn(uri, s.did, collection)
    if (!rkey) throw new Error('not your own like or repost')
    await this.write(s, 'com.atproto.repo.deleteRecord', { repo: s.did, collection, rkey })
  }
}

export { MAX_GRAPHEMES }
