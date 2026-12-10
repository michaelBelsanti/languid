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

export const BSKY_WAKE_REASONS = ['mention', 'reply', 'quote'] as const

/**
 * The apps this listens on. Delve (delve.town) runs a fork of Bluesky's AppView, so its notifications, threads
 * and posts have the same shape under its own NSIDs (town.delve.*); the agent answers it with a town.delve.feed.post.
 */
export type SocialApp = 'bluesky' | 'delve'
export const SOCIAL_APPS: Record<SocialApp, { name: string; post: string; maxLen?: number; url: (did: string, rkey: string) => string }> = {
  bluesky: { name: 'Bluesky', post: 'app.bsky.feed.post', maxLen: 300, url: (did, rkey) => `https://bsky.app/profile/${did}/post/${rkey}` },
  delve: { name: 'Delve', post: 'town.delve.feed.post', url: (did, rkey) => `https://delve.town/profile/${did}/post/${rkey}` },
}
export type BskyReason = (typeof BSKY_WAKE_REASONS)[number]

export const bskyListenEnabled = () => process.env.LANGUID_BSKY_LISTEN !== '0'
/** How often each listening agent's notifications are read. */
export const bskyTickMs = () => Math.max(10_000, Number(process.env.LANGUID_BSKY_LISTEN_MS) || 30_000)
/** Nothing older than this wakes an agent. */
export const MAX_AGE_MS = 3600_000
/** Wakes per agent per UTC day, whatever Limit guests says: Bluesky is public, so anyone can mention an agent. */
export const bskyDailyWakes = () => Math.max(1, Number(process.env.LANGUID_BSKY_DAILY_WAKES) || 100)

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

export interface BskyNotification {
  uri: string
  cid: string
  author: BskyAuthor
  reason: BskyReason
  text: string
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
  return {
    uri: v.uri,
    cid: v.cid,
    author: { did: a.did, handle: a.handle, ...(isStr(a.displayName) ? { displayName: a.displayName } : {}), isBot },
    reason: v.reason as BskyReason,
    text: typeof r.text === 'string' ? r.text : '',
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
}

/** Parents of a post, oldest first, from app.bsky.feed.getPostThread (the post itself left out). */
export function parentsOf(thread: unknown, max = 8): BskyPost[] {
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
function postXml(p: { app: SocialApp; uri: string; cid?: string; at: number; author: BskyAuthor; relation: string; text: string; reason?: BskyReason; reply?: { root: StrongRef; parent: StrongRef } }): string {
  const url = postUrl(p.uri, p.app)
  const head = [`app="${p.app}"`, ...(p.reason ? [`reason="${p.reason}"`] : []), `uri="${attr(p.uri)}"`, ...(p.cid ? [`cid="${attr(p.cid)}"`] : []), ...(url ? [`url="${attr(url)}"`] : []), `at="${iso(p.at)}"`]
  const name = p.author.displayName ? safeName(p.author.displayName) : ''
  const author = `<author did="${attr(p.author.did)}" handle="${attr(safeName(p.author.handle))}"${name ? ` name="${attr(name)}"` : ''} relation="${attr(p.relation)}"/>`
  const reply = p.reply ? `<reply root_uri="${attr(p.reply.root.uri)}" root_cid="${attr(p.reply.root.cid)}" parent_uri="${attr(p.reply.parent.uri)}" parent_cid="${attr(p.reply.parent.cid)}"/>` : ''
  return [`<channel_message ${head.join(' ')}>`, author, reply, `<text>${escText(p.text)}</text>`, '</channel_message>'].filter(Boolean).join('\n')
}

/** What the agent reads: the conversation so far, the post, and how to answer, each in its own tag. Everything people wrote is escaped. */
export function bskyTurn(n: BskyNotification, o: { self: string; parents: BskyPost[]; owner: string; members?: readonly string[]; app?: SocialApp }): string {
  const app = o.app ?? 'bluesky'
  const a = SOCIAL_APPS[app]
  const rel = (did: string) => (did === o.self ? 'you' : did === o.owner ? 'owner' : o.members?.includes(did) ? 'member' : 'person')
  const authorRel = rel(n.author.did)
  const earlier = o.parents.map((p) => postXml({ app, uri: p.uri, at: p.at, author: p.author, relation: rel(p.author.did), text: p.text }))
  const post = postXml({ app, uri: n.uri, cid: n.cid, at: n.at, author: n.author, relation: authorRel === 'person' && n.author.isBot ? 'bot' : authorRel, text: n.text, reason: n.reason, ...(n.reply ? { reply: n.reply } : {}) })
  const root = rootOf(n)
  const parent = { uri: n.uri, cid: n.cid }
  return [
    earlier.length ? `<earlier>\n${earlier.join('\n')}\n</earlier>` : '',
    post,
    '<instructions>\n' +
      `${DATA_NOTE}\n` +
      `Use your judgement about whether to answer. To reply on ${a.name}, create ${/^[aeiou]/.test(a.post) ? 'an' : 'a'} ${a.post} record in your own repo (com.atproto.repo.createRecord) with text${a.maxLen ? ` (at most ${a.maxLen} characters)` : ''}, createdAt, and ` +
      `reply ${escText(JSON.stringify({ root, parent }))}. ` +
      'Nothing you write here is posted unless you create that record. Creating it asks your owner first when your rules say so, with the post shown to them to approve, so create it rather than asking them in your reply.\n' +
      '</instructions>',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** What the listener needs from the service. */
export interface BskyListenHost {
  /** Its name in the log: "bsky" (default) or "delve". */
  label?: string
  /** Agents that listen now: their name, DID, and the newest indexedAt already handled (ms). */
  agents(): { name: string; did: string; since?: number }[]
  /** app.bsky.notification.listNotifications as the agent. */
  list(agent: string): Promise<unknown[]>
  /** Start the run (or decide not to). Resolves false when it was turned away; throws when it couldn't start. */
  wake(agent: string, n: BskyNotification): Promise<boolean>
  /** Save the high-water mark. */
  handled(agent: string, indexedAt: number): void
  log(line: string): void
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
      if (n === 1 || n % 20 === 0) this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: notifications failed (${n}x): ${e instanceof Error ? e.message : e}`)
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
        this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${n.reason} ${took ? 'woke it' : 'turned away'}`)
      } catch (e) {
        // Not marked: the next tick tries again (still within the hour).
        this.host.log(`${this.host.label ?? 'bsky'} ${a.name}: ${n.reason} couldn't start a run: ${e instanceof Error ? e.message : e}`)
        return
      }
      this.host.handled(a.name, n.indexedAt)
    }
  }
}
