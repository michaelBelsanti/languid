// Bluesky wake-on-mention: the host reads each listening agent's Bluesky notifications (mentions,
// replies, quotes) from Bluesky's AppView as that account, and a new one starts an ordinary run in the
// Languid thread kept for that Bluesky conversation (its root post). No firehose and no socket: one
// listNotifications call per listening agent per tick on the always-on host. The agent decides whether
// to answer; posting goes through its usual rules (Post/reply/like/follow).
//
// What it has handled is kept as a high-water mark (`AgentEntry.bsky.since`, the newest indexedAt woken
// for), not Bluesky's seen marker, so the account's own unread notifications are left alone. A
// notification older than an hour is never woken for (turning it on doesn't answer last week).

import { attr, DATA_NOTE, escText, iso, safeName } from './inbound/render.ts'
import type { InboundMessage } from './inbound/types.ts'
import { getEnv } from './config.ts'

export const BSKY_WAKE_REASONS = ['mention', 'reply', 'quote'] as const

/**
 * The apps this listens on. Delve (delve.town) runs a fork of Bluesky's AppView, so its notifications, threads
 * and posts have the same shape under its own NSIDs (town.delve.*); the agent answers it with a town.delve.feed.post.
 */
export type SocialApp = 'bluesky' | 'delve'
export const SOCIAL_APPS: Record<SocialApp, { name: string; post: string; maxLen?: number; url: (did: string, rkey: string) => string }> = {
  bluesky: { name: 'Bluesky', post: 'app.bsky.feed.post', maxLen: 300, url: (did, rkey) => `https://bsky.app/profile/${did}/post/${rkey}` },
  delve: { name: 'Delvetown', post: 'town.delve.feed.post', url: (did, rkey) => `https://delve.town/profile/${did}/post/${rkey}` },
}
export type BskyReason = (typeof BSKY_WAKE_REASONS)[number]

export const bskyListenEnabled = () => getEnv('LANGUID_BSKY_LISTEN') !== '0'
/** How often each listening agent's notifications are read. */
export const bskyTickMs = () => Math.max(10_000, Number(getEnv('LANGUID_BSKY_LISTEN_MS')) || 30_000)
/** Nothing older than this wakes an agent. */
export const MAX_AGE_MS = 3600_000
/** Wakes per agent per UTC day, whatever Limit guests says: Bluesky is public, so anyone can mention an agent. */
export const bskyDailyWakes = () => Math.max(1, Number(getEnv('LANGUID_BSKY_DAILY_WAKES')) || 100)

export interface StrongRef {
  uri: string
  cid: string
}

export interface BskyAuthor {
  did: string
  handle: string
  displayName?: string
  isBot: boolean
}

/**
 * What a post carries besides its text, as the agent reads it: a quoted post (its author and text), a link card,
 * images and a video (their alt text). A record-with-media is its quote and its media.
 */
export type PostEmbedPart =
  | { kind: 'quote'; handle?: string; name?: string; uri?: string; text?: string }
  | { kind: 'link'; url?: string; title?: string; description?: string }
  | { kind: 'image'; alt?: string }
  | { kind: 'video'; alt?: string }

export interface BskyNotification {
  uri: string
  cid: string
  author: BskyAuthor
  reason: BskyReason
  text: string
  /** Its embed, from the record (quotes have no text there: the thread view fills it in, withViewEmbed). */
  embed?: PostEmbedPart[]
  /** The post's reply refs, when it is a reply. */
  reply?: { root: StrongRef; parent: StrongRef }
  /** When the AppView indexed it (ms). */
  indexedAt: number
  /** Its own createdAt (ms), else indexedAt. */
  at: number
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const ref = (v: unknown): StrongRef | undefined => (isObj(v) && isStr(v.uri) && isStr(v.cid) ? { uri: v.uri, cid: v.cid } : undefined)
const clip = (s: unknown, n: number) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, n) : undefined)
const kindOf = (t: unknown) => (typeof t === 'string' ? /\.embed\.(record|recordWithMedia|images|external|video)(?:#view)?$/.exec(t)?.[1] : undefined)
const prune = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

/** A post's embed, from its record (embed) or its view (post.embed in an AppView thread or feed); Bluesky's or Delve's. */
export function embedParts(e: unknown): PostEmbedPart[] {
  if (!isObj(e)) return []
  const kind = kindOf(e.$type)
  if (kind === 'recordWithMedia') return [...embedParts(e.record), ...embedParts(e.media)]
  if (kind === 'images' && Array.isArray(e.images)) return e.images.slice(0, 4).map((i) => prune({ kind: 'image' as const, alt: isObj(i) ? clip(i.alt, 1000) : undefined }))
  if (kind === 'video') return [prune({ kind: 'video' as const, alt: clip(e.alt, 1000) })]
  if (kind === 'external' && isObj(e.external)) return [prune({ kind: 'link' as const, url: clip(e.external.uri, 500), title: clip(e.external.title, 300), description: clip(e.external.description, 500) })]
  if (kind === 'record') {
    // A view nests the quoted post as record (a viewRecord, or a record#view wrapping one); a record names it by ref.
    const r = isObj(e.record) && isObj(e.record.record) && !isStr(e.record.$type) ? e.record.record : e.record
    if (!isObj(r)) return []
    const author = isObj(r.author) ? r.author : undefined
    const value = isObj(r.value) ? r.value : undefined
    // Only posts: a quoted feed, list or starter pack has no text to show.
    if (value && isStr(value.$type) && !/\.feed\.post$/.test(value.$type)) return []
    return [prune({ kind: 'quote' as const, uri: clip(r.uri, 500), handle: author && isStr(author.handle) ? author.handle : undefined, name: author ? clip(author.displayName, 100) : undefined, text: value ? clip(value.text, 3000) : undefined })]
  }
  return []
}

/** One app.bsky.notification.listNotifications item, if it's one that can wake an agent. */
export function parseNotification(v: unknown): BskyNotification | undefined {
  if (!isObj(v) || !isStr(v.uri) || !isStr(v.cid) || !isStr(v.indexedAt)) return undefined
  if (!(BSKY_WAKE_REASONS as readonly string[]).includes(String(v.reason))) return undefined
  const a = v.author
  if (!isObj(a) || !isStr(a.did) || !isStr(a.handle)) return undefined
  const r = isObj(v.record) ? v.record : {}
  const indexedAt = Date.parse(v.indexedAt)
  if (!Number.isFinite(indexedAt)) return undefined
  const created = isStr(r.createdAt) ? Date.parse(r.createdAt) : Number.NaN
  const labels = Array.isArray(a.labels) ? a.labels : []
  const isBot = labels.some((l) => isObj(l) && l.val === 'bot' && l.src === a.did)
  const reply = isObj(r.reply) ? { root: ref(r.reply.root), parent: ref(r.reply.parent) } : undefined
  const embed = embedParts(r.embed)
  return {
    uri: v.uri,
    cid: v.cid,
    author: { did: a.did, handle: a.handle, ...(isStr(a.displayName) ? { displayName: a.displayName } : {}), isBot },
    reason: v.reason as BskyReason,
    text: typeof r.text === 'string' ? r.text : '',
    ...(embed.length ? { embed } : {}),
    ...(reply?.root && reply.parent ? { reply: { root: reply.root, parent: reply.parent } } : {}),
    indexedAt,
    at: Number.isFinite(created) ? created : indexedAt,
  }
}

/** The conversation a post belongs to: its thread's root, or itself. */
export const rootOf = (n: BskyNotification): StrongRef => n.reply?.root ?? { uri: n.uri, cid: n.cid }

/** The new ones to wake for, oldest first: not the agent's own, newer than `since`, not older than MAX_AGE_MS. */
export function toWake(items: unknown[], o: { self: string; since?: number; now: number }): BskyNotification[] {
  const floor = Math.max(o.since ?? 0, o.now - MAX_AGE_MS)
  const out = new Map<string, BskyNotification>()
  for (const v of items) {
    const n = parseNotification(v)
    if (!n || n.author.did === o.self || n.indexedAt <= floor) continue
    // A reply that also mentions the agent comes as two notifications for one post: one wake.
    if (!out.has(n.uri)) out.set(n.uri, n)
  }
  return [...out.values()].sort((a, b) => a.indexedAt - b.indexedAt)
}

/** An earlier post in the conversation, for context. */
export interface BskyPost {
  uri: string
  author: BskyAuthor
  text: string
  at: number
  embed?: PostEmbedPart[]
}

/** Earlier posts read for a wake (getPostThread's parentHeight). */
export const PARENT_HEIGHT = 40
/** Characters of earlier posts (text and embeds) shown with a wake: the newest that fit, and the thread's first post. */
export const EARLIER_CHARS = 10_000

/** What a post weighs against EARLIER_CHARS. */
const weight = (p: { text: string; embed?: PostEmbedPart[] }) => p.text.length + (p.embed ? JSON.stringify(p.embed).length : 0)

/**
 * The earlier posts a wake shows, oldest first: the thread's first post, then the newest that fit in `chars`; and how
 * many were left out between them. The listener and training data made from past replies (src/social-sft.ts) both cut here.
 */
export function earlierShown<T extends { text: string; embed?: PostEmbedPart[] }>(posts: T[], chars = EARLIER_CHARS): { shown: T[]; skipped: number } {
  if (!posts.length) return { shown: [], skipped: 0 }
  const [first, ...rest] = posts
  let left = chars - weight(first)
  const kept: T[] = []
  for (let i = rest.length - 1; i >= 0 && weight(rest[i]) <= left; i--) {
    kept.unshift(rest[i])
    left -= weight(rest[i])
  }
  return { shown: [first, ...kept], skipped: rest.length - kept.length }
}

/** The post a thread view is of: its embed, as the record alone can't show a quote's text. */
export function withViewEmbed(n: BskyNotification, thread: unknown): BskyNotification {
  const post = isObj(thread) && isObj(thread.thread) && isObj(thread.thread.post) ? thread.thread.post : undefined
  if (!post || post.uri !== n.uri) return n
  const embed = embedParts(post.embed)
  return embed.length ? { ...n, embed } : n
}

/** Parents of a post, oldest first, from app.bsky.feed.getPostThread (the post itself left out). */
export function parentsOf(thread: unknown, max = PARENT_HEIGHT): BskyPost[] {
  const out: BskyPost[] = []
  let node = isObj(thread) && isObj(thread.thread) ? thread.thread.parent : undefined
  while (isObj(node) && out.length < max) {
    const p = node.post
    if (isObj(p) && isStr(p.uri) && isObj(p.author) && isStr(p.author.did) && isStr(p.author.handle)) {
      const r = isObj(p.record) ? p.record : {}
      const at = isStr(r.createdAt) ? Date.parse(r.createdAt) : isStr(p.indexedAt) ? Date.parse(p.indexedAt) : Number.NaN
      out.push({
        uri: p.uri,
        author: { did: p.author.did, handle: p.author.handle, ...(isStr(p.author.displayName) ? { displayName: p.author.displayName } : {}), isBot: false },
        text: typeof r.text === 'string' ? r.text : '',
        at,
        ...(embedParts(p.embed).length ? { embed: embedParts(p.embed) } : {}),
      })
    }
    node = node.parent
  }
  return out.reverse()
}

/** The message for the shared inbound path. */
export function bskyMessage(n: BskyNotification, agent: string, self: string, owner: string, members: readonly string[] = [], app: SocialApp = 'bluesky'): InboundMessage {
  return {
    app,
    agent,
    bot: self,
    place: { kind: 'thread', id: rootOf(n).uri },
    sender: { id: n.author.did, name: n.author.displayName || n.author.handle, handle: n.author.handle, isBot: n.author.isBot, relation: n.author.did === owner ? 'owner' : members.includes(n.author.did) ? 'member' : 'guest' },
    text: n.text,
    id: `${app}:${n.uri}`,
    ...(n.reply ? { replyTo: n.reply.parent.uri } : {}),
    addressed: n.reason === 'reply' ? 'reply' : 'mention',
    at: n.at,
  }
}

/** A post's page on bsky.app (or delve.town), from its AT URI (at://did/app.bsky.feed.post/rkey). */
export function postUrl(uri: string, app: SocialApp = 'bluesky'): string | undefined {
  const a = SOCIAL_APPS[app]
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri)
  return m && m[2] === a.post ? a.url(m[1], m[3]) : undefined
}

/** One post, every field in its own place: the post's refs on the wrapper, its author, the reply refs, then the text. */
/** An embed's parts as elements after the post's text: everything people wrote in them escaped. */
export function embedXml(parts: PostEmbedPart[] | undefined): string {
  return (parts ?? [])
    .map((e) => {
      const a = (k: string, v: string | undefined) => (v ? ` ${k}="${attr(k === 'handle' || k === 'name' ? safeName(v) : v)}"` : '')
      if (e.kind === 'quote') return `<quote${a('handle', e.handle)}${a('name', e.name)}${a('uri', e.uri)}>${escText(e.text ?? '')}</quote>`
      if (e.kind === 'link') return `<link${a('url', e.url)}${a('title', e.title)}>${escText(e.description ?? '')}</link>`
      return `<${e.kind}${a('alt', e.alt)}/>`
    })
    .join('\n')
}

function postXml(p: { app: SocialApp; uri: string; cid?: string; at: number; author: BskyAuthor; relation: string; text: string; embed?: PostEmbedPart[]; reason?: BskyReason; reply?: { root: StrongRef; parent: StrongRef } }): string {
  const url = postUrl(p.uri, p.app)
  const head = [`app="${p.app}"`, ...(p.reason ? [`reason="${p.reason}"`] : []), `uri="${attr(p.uri)}"`, ...(p.cid ? [`cid="${attr(p.cid)}"`] : []), ...(url ? [`url="${attr(url)}"`] : []), `at="${iso(p.at)}"`]
  const name = p.author.displayName ? safeName(p.author.displayName) : ''
  const author = `<author did="${attr(p.author.did)}" handle="${attr(safeName(p.author.handle))}"${name ? ` name="${attr(name)}"` : ''} relation="${attr(p.relation)}"/>`
  const reply = p.reply ? `<reply root_uri="${attr(p.reply.root.uri)}" root_cid="${attr(p.reply.root.cid)}" parent_uri="${attr(p.reply.parent.uri)}" parent_cid="${attr(p.reply.parent.cid)}"/>` : ''
  return [`<channel_message ${head.join(' ')}>`, author, reply, `<text>${escText(p.text)}</text>`, embedXml(p.embed), '</channel_message>'].filter(Boolean).join('\n')
}

/** What the agent reads: the conversation so far, the post, and how to answer, each in its own tag. Everything people wrote is escaped. */
export function bskyTurn(n: BskyNotification, o: { self: string; parents: BskyPost[]; owner: string; members?: readonly string[]; app?: SocialApp }): string {
  const app = o.app ?? 'bluesky'
  const a = SOCIAL_APPS[app]
  const rel = (did: string) => (did === o.self ? 'you' : did === o.owner ? 'owner' : o.members?.includes(did) ? 'member' : 'person')
  const authorRel = rel(n.author.did)
  const { shown, skipped } = earlierShown(o.parents)
  const earlier = shown.map((p) => postXml({ app, uri: p.uri, at: p.at, author: p.author, relation: rel(p.author.did), text: p.text, ...(p.embed ? { embed: p.embed } : {}) }))
  const post = postXml({ app, uri: n.uri, cid: n.cid, at: n.at, author: n.author, relation: authorRel === 'person' && n.author.isBot ? 'bot' : authorRel, text: n.text, ...(n.embed ? { embed: n.embed } : {}), reason: n.reason, ...(n.reply ? { reply: n.reply } : {}) })
  const root = rootOf(n)
  const parent = { uri: n.uri, cid: n.cid }
  return [
    earlier.length ? `<earlier${skipped ? ` skipped="${skipped}"` : ''}>\n${earlier.join('\n')}\n</earlier>` : '',
    post,
    '<instructions>\n' +
      `${DATA_NOTE}\n` +
      `Use your judgement about whether to answer. To reply on ${a.name}, create ${/^[aeiou]/.test(a.post) ? 'an' : 'a'} ${a.post} record in your public repo (com.atproto.repo.createRecord with repo "${o.self}") with text${a.maxLen ? ` (at most ${a.maxLen} characters)` : ''}, createdAt, and ` +
      `reply ${escText(JSON.stringify({ root, parent }))}. ` +
      'Nothing you write here is posted unless you create that record. Creating it asks your principal first when your rules say so, with the post shown to them to approve, so create it rather than asking them in your reply.\n' +
      '</instructions>',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Why a notification of this kind doesn't wake the agent, by its settings; undefined when it does. None on at all while
 * the listener still reads its notifications means the config record holding the choice wasn't sealed by the service
 * (an older or hand-written one), so the choice doesn't count: the owner has to turn it on again.
 */
export function bskyOff(wakes: ReadonlySet<BskyReason>, reason: BskyReason): string | undefined {
  if (wakes.has(reason)) return undefined
  if (!wakes.size) return "Bluesky wakes are on for this agent, but its settings don't hold them as the service wrote them; turn Wake on Bluesky on again in its Apps settings"
  return `${reason === 'reply' ? 'replies' : `${reason}s`} are off in its Bluesky settings`
}

/** What the listener needs from the service. */
export interface BskyListenHost {
  /** Its name in the log: "bsky" (default) or "delve". */
  label?: string
  /** Agents that listen now: their name, DID, and the newest indexedAt already handled (ms). */
  agents(): { name: string; did: string; since?: number }[]
  /** app.bsky.notification.listNotifications as the agent. */
  list(agent: string): Promise<unknown[]>
  /** Start the run (or decide not to). Resolves false, or why, when it was turned away; throws when it couldn't start. */
  wake(agent: string, n: BskyNotification): Promise<boolean | string>
  /** Save the high-water mark. */
  handled(agent: string, indexedAt: number): void
  log(line: string): void
  /**
   * Notifications that should have woken the agent and couldn't (unreadable, or a run that couldn't start): the ops
   * log hears it, so a missed reply isn't only in stdout.
   */
  trouble?(agent: string, line: string): void
}

export class BskyListener {
  private readonly host: BskyListenHost
  private timer: ReturnType<typeof setInterval> | undefined
  private busy = false
  private readonly failures = new Map<string, number>()
  private stopped = false
  /** Wakes today, per agent. */
  private readonly today = new Map<string, { day: string; n: number }>()

  constructor(host: BskyListenHost) {
    this.host = host
  }

  start(delayMs = 45_000) {
    if (!bskyListenEnabled() || this.timer || this.stopped) return
    const first = setTimeout(() => void this.tick(), delayMs)
    first.unref?.()
    this.timer = setInterval(() => void this.tick(), bskyTickMs())
    this.timer.unref?.()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** One pass over every listening agent, one at a time. */
  async tick(now = Date.now()) {
    if (this.busy) return
    this.busy = true
    try {
      for (const a of this.host.agents()) {
        if (this.stopped) return
        await this.poll(a, now)
      }
    } finally {
      this.busy = false
    }
  }

  async poll(a: { name: string; did: string; since?: number }, now = Date.now()) {
    let items: unknown[]
    try {
      items = await this.host.list(a.name)
      this.failures.delete(a.name)
    } catch (e) {
      // Log the first failure and then every 20th, so a broken sign-in doesn't flood the log.
      const n = (this.failures.get(a.name) ?? 0) + 1
      this.failures.set(a.name, n)
      if (n === 1 || n % 20 === 0) {
        const line = `notifications failed (${n}x): ${e instanceof Error ? e.message : e}`
        this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${line}`)
        this.host.trouble?.(a.name, line)
      }
      return
    }
    const due = toWake(items, { self: a.did, ...(a.since !== undefined ? { since: a.since } : {}), now })
    for (const n of due) {
      const day = new Date(now).toISOString().slice(0, 10)
      const count = this.today.get(a.name)?.day === day ? this.today.get(a.name)!.n : 0
      if (count >= bskyDailyWakes()) {
        if (count === bskyDailyWakes()) this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${count} wakes today, the daily cap; skipping until tomorrow (UTC)`)
        this.today.set(a.name, { day, n: count + 1 })
        this.host.handled(a.name, n.indexedAt)
        continue
      }
      this.today.set(a.name, { day, n: count + 1 })
      try {
        const took = await this.host.wake(a.name, n)
        const why = typeof took === 'string' ? took : undefined
        this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${n.reason} ${n.uri} ${took === true ? 'woke it' : `turned away${why ? `: ${why}` : ''}`}`)
      } catch (e) {
        // Not marked: the next tick tries again (still within the hour).
        const line = `${n.reason} couldn't start a run: ${e instanceof Error ? e.message : e}`
        this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${line}`)
        this.host.trouble?.(a.name, line)
        return
      }
      this.host.handled(a.name, n.indexedAt)
    }
  }
}
