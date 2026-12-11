// Who answers a Colibri message (docs/context/inbound.md#colibri). Every Languid agent in a channel
// applies the same rules to the same message, so several agents, even different owners', settle on one
// answerer without talking to each other:
//
//   1. Addressed wins: a mention, a reply, or a name at the start goes to those agents only.
//   2. A Colibri thread has an owner (the agent that opened it, or the first agent addressed in it):
//      it answers unaddressed messages there, even on Mentions; other agents need a mention.
//   3. Sticky: in a channel on All, the agent that answered this person there in the last 20 minutes
//      answers their unaddressed follow-ups.
//   4. People too: a mention of or reply to a person, or their name at the start, is to them; so is an
//      unaddressed "you" right after another person's message (followsPerson). On Mentions that's no
//      wake; on All it's claimed like any unaddressed message, and the agent is told whom it was for, so
//      it can jump in or stay silent (Cameron, 2026-12-11: "sometimes we may want agents to jump in").
//   5. Otherwise agents on All claim it: each waits a random 1.5-4s and stands down if another agent
//      started typing or posted there since (Colibri's typing event is the shared lock).
//   6. An agent answers another agent only when addressed; the shared loop guard caps those turns.
//
// Pure functions over Colibri's message views, so the rules can be tested without a socket.

import { heardNote, type Heard } from './inbound/heard.ts'
import { addressOf, type Addressing } from './inbound/addressing.ts'
import type { Addressed } from './inbound/types.ts'
import type { ColibriLevel } from './records.ts'

/** A Colibri author as message views carry it (social.colibri.beta.actor.defs#profileView). */
export interface ColibriAuthor {
  did: string
  handle?: string
  displayName?: string
  isBot?: boolean
}

/** A message as the rules and the context read it. */
export interface ColibriMsg {
  uri: string
  rkey: string
  /** The channel or thread it's in. */
  channel: string
  author: ColibriAuthor
  text: string
  at: number
  /** DIDs its mention facets name. */
  mentions: string[]
  /** The message it replies to: its uri and author, when known. */
  parent?: { uri?: string; author?: string }
  /** Attached files (attachmentView): served by the AppView's blob proxy. */
  files?: ColibriFile[]
}

export interface ColibriFile {
  url: string
  mimeType: string
  /** A smaller rendition of an image, when Colibri made one. */
  previewUrl?: string
  name?: string
  alt?: string
  size?: number
  /** An audio file's transcript, or why there isn't one (src/colibri-listen.ts hears the message's own). */
  heard?: Heard
}

/** A message's text with a note per attached file ("[image: shot.png]"; audio with its transcript when heard), so the agent knows they're there. */
export function withFiles(m: Pick<ColibriMsg, 'text' | 'files'>): string {
  const notes = (m.files ?? []).map((f) =>
    f.heard ? heardNote(`audio: ${f.name || f.mimeType}`, f.heard) : `[${f.mimeType.startsWith('image/') ? 'image' : f.mimeType.startsWith('audio/') ? 'audio' : 'file'}: ${f.name || f.mimeType}${f.alt ? ` (${f.alt.slice(0, 300)})` : ''}]`,
  )
  return [m.text, ...notes].filter(Boolean).join(' ')
}

/** The attachmentViews in `v` that have a URL and a type. */
function readFiles(v: unknown): ColibriFile[] {
  const out: ColibriFile[] = []
  for (const a of Array.isArray(v) ? (v as Record<string, unknown>[]).slice(0, 10) : []) {
    if (!a || !str(a.url) || !str(a.mimeType)) continue
    out.push({
      url: a.url,
      mimeType: a.mimeType,
      ...(str(a.previewUrl) ? { previewUrl: a.previewUrl } : {}),
      ...(str(a.name) ? { name: a.name.slice(0, 256) } : {}),
      ...(str(a.alt) ? { alt: a.alt } : {}),
      ...(typeof a.size === 'number' ? { size: a.size } : {}),
    })
  }
  return out
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** A messageView (social.colibri.beta.channel.defs) as the rules read it; undefined without the fields they need. */
export function readMessage(v: unknown, channel?: string): ColibriMsg | undefined {
  const m = v as { uri?: unknown; rkey?: unknown; channel?: unknown; author?: ColibriAuthor; text?: unknown; createdAt?: unknown; facets?: unknown; attachments?: unknown; parent?: { uri?: unknown; author?: { did?: unknown } } } | undefined
  if (!m || !str(m.uri) || !m.author || !str(m.author.did)) return undefined
  const rkey = str(m.rkey) ? m.rkey : m.uri.split('/').pop() ?? ''
  const mentions: string[] = []
  for (const f of Array.isArray(m.facets) ? m.facets : []) {
    for (const x of Array.isArray((f as { features?: unknown })?.features) ? (f as { features: { $type?: string; did?: unknown }[] }).features : []) {
      if (x?.$type?.endsWith('#mention') && str(x.did) && !mentions.includes(x.did)) mentions.push(x.did)
    }
  }
  const files = readFiles(m.attachments)
  const parentUri = str(m.parent?.uri) ? m.parent.uri : undefined
  const parentAuthor = str(m.parent?.author?.did) ? m.parent.author.did : parentUri ? authorOfUri(parentUri) : undefined
  return {
    uri: m.uri,
    rkey,
    channel: str(m.channel) ? m.channel : (channel ?? ''),
    author: { did: m.author.did, ...(str(m.author.handle) ? { handle: m.author.handle } : {}), ...(str(m.author.displayName) ? { displayName: m.author.displayName } : {}), ...(m.author.isBot ? { isBot: true } : {}) },
    text: typeof m.text === 'string' ? m.text : '',
    at: Date.parse(String(m.createdAt ?? '')) || Date.now(),
    mentions,
    ...(parentUri || parentAuthor ? { parent: { ...(parentUri ? { uri: parentUri } : {}), ...(parentAuthor ? { author: parentAuthor } : {}) } } : {}),
    ...(files.length ? { files } : {}),
  }
}

/** The author's DID in a message's space URI (at:space/<space>/<type>/<skey>/<author>/<collection>/<rkey>). */
export function authorOfUri(uri: string): string | undefined {
  const parts = uri.split('/')
  const i = parts.findIndex((p) => p === 'social.colibri.beta.message')
  return i > 0 && parts[i - 1].startsWith('did:') ? parts[i - 1] : undefined
}

/** The names people call an account by: display name, handle, and the handle's first label ("scout" for scout.languid.ai). */
export function namesOf(a: { handle?: string; displayName?: string }): string[] {
  const out: string[] = []
  const add = (n?: string) => {
    const t = n?.trim()
    if (t && t.length >= 3 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t)
  }
  add(a.displayName)
  if (a.handle && a.handle !== 'handle.invalid') {
    add(a.handle)
    add(a.handle.split('.')[0])
  }
  return out
}

/**
 * Who a message is for, from this agent's side. `agents`: other agents (Languid's, and accounts labelled bots) by DID,
 * with their names; `people`: people seen in the place, so "Cameron, …" is Cameron's. A mention of or reply to anyone
 * else is theirs, unless this agent is named in it.
 */
export function colibriAddressing(m: ColibriMsg, me: { did: string; names: string[] }, agents: Map<string, string[]>, people: Map<string, string[]> = new Map()): Addressing {
  return addressOf({ me: { id: me.did, names: me.names }, agents, people, from: m.author.did, mentions: m.mentions, ...(m.parent?.author ? { replyTo: m.parent.author } : {}), text: m.text, byName: 'start' })
}

/** People (not agents, not this one) who wrote in `history`, by DID, with their names; plus `extra` (the owner). */
export function peopleOf(history: ColibriMsg[], me: string, isAgent: (did: string) => boolean, extra: { did: string; handle?: string; displayName?: string }[] = []): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const a of [...extra, ...history.map((h) => h.author)]) {
    if (a.did === me || isAgent(a.did) || out.has(a.did)) continue
    const names = namesOf(a)
    if (names.length) out.set(a.did, names)
  }
  return out
}

/** How long after a person's message an unaddressed "you" question is taken as said to them. */
export const FOLLOWS_MS = 6 * 3600_000

/**
 * The person an unaddressed message seems to be talking to, from the place's history: it says "you" and comes right
 * after (within FOLLOWS_MS) a message by another person, not an agent. Schromp, three hours after Cameron's last word in
 * #General: "are you planning on integrating colibri further like how you did for discord?" (2026-12-11). Undefined
 * when the message before is the author's own, an agent's, this agent's, or too old.
 */
export function followsPerson(history: ColibriMsg[], m: ColibriMsg, me: string, isAgent: (did: string) => boolean): string | undefined {
  if (!/\b(you|your|yours|you're|youre|you've|you'll|you'd|u|ur)\b/i.test(m.text)) return undefined
  const prev = [...history].reverse().find((h) => h.uri !== m.uri && h.at <= m.at)
  if (!prev || m.at - prev.at > FOLLOWS_MS) return undefined
  const did = prev.author.did
  if (did === m.author.did || did === me || isAgent(did) || prev.author.isBot) return undefined
  return did
}

/** How long an agent keeps answering the person it answered, in one place. */
export const STICKY_MS = 20 * 60_000

/**
 * The agent that answered `author` in this place in the last STICKY_MS before `now`: the newest message by an
 * agent (or this one) that replies to them, mentions them, or comes right after one of theirs. `history` oldest first.
 */
export function stickyOf(history: ColibriMsg[], author: string, now: number, me: string, isAgent: (did: string) => boolean): 'me' | 'other' | 'none' {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i]
    if (now - h.at > STICKY_MS) break
    if (h.at > now || h.author.did === author) continue
    if (h.author.did !== me && !isAgent(h.author.did)) continue
    const answered = h.parent?.author === author || h.mentions.includes(author) || history[i - 1]?.author.did === author
    if (answered) return h.author.did === me ? 'me' : 'other'
  }
  return 'none'
}

/**
 * Who owns a Colibri thread, from this agent's side: it does when it's listed as owning it or opened it; another agent
 * does when that agent opened it; else the first agent a person addressed there (by mention or reply), from `history`
 * (oldest first, from the thread's start when it's short). None when no agent has been addressed yet.
 */
export function threadOwnerOf(o: { owned: boolean; createdBy?: string; history: ColibriMsg[]; me: string; isAgent: (did: string) => boolean }): 'me' | 'other' | 'none' {
  if (o.owned || o.createdBy === o.me) return 'me'
  if (o.createdBy && o.isAgent(o.createdBy)) return 'other'
  const agent = (d: string | undefined) => !!d && (d === o.me || o.isAgent(d))
  for (const h of o.history) {
    if (agent(h.author.did)) continue
    const to = h.mentions.find(agent) ?? (agent(h.parent?.author) ? h.parent!.author : undefined)
    if (to) return to === o.me ? 'me' : 'other'
  }
  return 'none'
}

export interface RouteInput {
  level: ColibriLevel
  /** Written by an agent or a bot (not this one). */
  byAgent: boolean
  addressing: Addressing
  /** In a Colibri thread: who owns it. */
  thread?: 'me' | 'other' | 'none'
  sticky: 'me' | 'other' | 'none'
}

export type Route = { go: 'answer'; addressed: Addressed; claimThread?: boolean } | { go: 'claim' } | { go: 'skip'; why: string }

/** The rules at the top of this file, for one agent and one message (never its own). */
export function routeMessage(r: RouteInput): Route {
  if (r.level === 'off') return { go: 'skip', why: 'this channel is off' }
  const a = r.addressing
  if (a.to === 'you') return { go: 'answer', addressed: a.how ?? 'mention', ...(r.thread === 'none' && !r.byAgent ? { claimThread: true } : {}) }
  if (a.to === 'other') return { go: 'skip', why: `addressed to ${a.others.join(' and ')}` }
  if (r.byAgent) return { go: 'skip', why: 'an agent wrote it, not to this one' }
  if (r.thread === 'me') return { go: 'answer', addressed: 'none' }
  if (r.thread === 'other') return { go: 'skip', why: "another agent's thread" }
  if (r.level !== 'all') return { go: 'skip', why: 'not addressed to it' }
  if (r.sticky === 'me') return { go: 'answer', addressed: 'none' }
  if (r.sticky === 'other') return { go: 'skip', why: 'another agent is talking with them' }
  return { go: 'claim' }
}

/** How long an agent on All waits before it claims an unaddressed message: 1.5-4s. */
export const claimWaitMs = (random = Math.random) => Math.round(1500 + 2500 * random())
