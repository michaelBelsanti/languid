// Colibri listening (docs/site/colibri.md, docs/context/inbound.md#colibri). Each agent in a Colibri Space keeps
// one WebSocket to Colibri's AppView (social.colibri.beta.sync.subscribeEvents), subscribed to its communities
// (notifications: mentions of it and replies to it) and to the channels it's set to All in, plus the Colibri
// threads it owns or has talked in (every message there: messageEvent). Each message goes through the routing
// (src/colibri-route.ts): an agent wakes only for what's addressed to it, its own threads, or, on All, what no
// other agent has taken. Woken, it gets a run in the Languid thread kept for that channel or Colibri thread,
// with a <colibri> block (src/colibri-context.ts), and answers with colibri_send. While the run goes it shows
// as typing there (the Typing switch).
//
// Nothing about Colibri's messages is kept: a route (place -> thread) per place, the Colibri threads it owns,
// and in memory what it has handled and been shown. Logs say connected, disconnected and woke, never what was written.

import crypto from 'node:crypto'
import { COLIBRI, colibriEnabled, colibriLevel, spaceSettings, spaceSwitch } from './colibri.ts'
import { colibriBlock, colibriNotes, personName } from './colibri-context.ts'
import { claimWaitMs, colibriAddressing, followsPerson, namesOf, peopleOf, readMessage, routeMessage, stickyOf, threadOwnerOf, withFiles, type ColibriFile, type ColibriMsg } from './colibri-route.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, sniffImage } from './images.ts'
import { discard, readCapped, safeFetch } from './net-guard.ts'
import { audioType, MAX_AUDIO_BYTES } from './transcribe.ts'
import type { HearAudio } from './inbound/heard.ts'
import type { Addressing } from './inbound/addressing.ts'
import { Bursts } from './inbound/debounce.ts'
import { Lru } from './inbound/guard.ts'
import type { Inbound } from './inbound/index.ts'
import type { RouteStore } from './inbound/route.ts'
import type { InboundMessage, Outlet, RunView } from './inbound/types.ts'
import type { ColibriSettings } from './records.ts'
import { parseSpaceUri } from './space-uri.ts'
import { getEnv } from './config.ts'

export const SYNC = {
  subscribeEvents: 'social.colibri.beta.sync.subscribeEvents',
  subscribe: 'social.colibri.beta.sync.defs#subscribe',
  unsubscribe: 'social.colibri.beta.sync.defs#unsubscribe',
  heartbeat: 'social.colibri.beta.sync.defs#heartbeat',
  typing: 'social.colibri.beta.sync.defs#typing',
  ack: 'social.colibri.beta.sync.defs#ack',
  subscribed: 'social.colibri.beta.sync.defs#subscribed',
  notification: 'social.colibri.beta.sync.defs#notificationEvent',
  message: 'social.colibri.beta.sync.defs#messageEvent',
  typingEvent: 'social.colibri.beta.sync.defs#typingEvent',
  threadEvent: 'social.colibri.beta.sync.defs#threadEvent',
  drain: 'social.colibri.beta.sync.defs#drainNotice',
  error: 'social.colibri.beta.sync.defs#error',
  listNotifications: 'social.colibri.beta.notification.listNotifications',
  updateSeenForMessage: 'social.colibri.beta.notification.updateSeenForMessage',
  getThread: 'social.colibri.beta.thread.getThread',
  getChannel: 'social.colibri.beta.channel.getChannel',
} as const

/** A Colibri thread's space type. */
export const THREAD_TYPE = 'social.colibri.beta.channel.thread'

/** Whether a space ref is a Colibri thread (not a channel). */
export const isThreadRef = (ref: string | undefined) => !!ref && parseSpaceUri(ref)?.spaceType === THREAD_TYPE

/** Whether agents listen on Colibri (on unless LANGUID_COLIBRI_LISTEN=0, or Colibri is off: colibriEnabled). */
export const colibriListenEnabled = () => getEnv('LANGUID_COLIBRI_LISTEN') !== '0' && colibriEnabled()

/** The parts of social.colibri.beta.notification.defs#notificationView read here. */
export interface ColibriNotification {
  id: string
  kind: string
  author: { did: string; handle?: string; displayName?: string; isBot?: boolean }
  channel: string
  thread?: string
  threadName?: string
  community: string
  message?: { uri: string; rkey: string; channel?: string; text?: string; createdAt?: string }
  indexedAt?: string
  seenAt?: string
}

/** A thread view's parts read here (social.colibri.beta.thread.defs#threadView). */
export interface ThreadView {
  space: string
  channel?: string
  community?: string
  name?: string
  createdBy?: string
  messageCount?: number
  anchorMessage?: unknown
}

export type Frame =
  | { type: 'ack' }
  | { type: 'subscribed'; communities: string[] }
  | { type: 'notification'; notification: ColibriNotification }
  | { type: 'message'; channel: string; message: ColibriMsg }
  | { type: 'typing'; did: string; channel: string }
  | { type: 'thread'; event: string; thread: ThreadView }
  | { type: 'drain'; deadline?: string }
  | { type: 'error'; error: string; message?: string }
  | { type: 'other' }

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** A notificationView, if `v` has the fields a wake needs. */
export function parseNotification(v: unknown): ColibriNotification | undefined {
  const n = v as Partial<ColibriNotification> | undefined
  if (!n || !str(n.id) || !str(n.kind) || !str(n.channel) || !str(n.community) || !n.author || !str(n.author.did)) return undefined
  const m = n.message
  return { ...n, message: m && str(m.uri) && str(m.rkey) ? m : undefined } as ColibriNotification
}

/** One frame from the socket: JSON text tagged with $type. Undefined when it isn't JSON or has no $type. */
export function parseFrame(raw: unknown): Frame | undefined {
  let v: { $type?: unknown; [k: string]: unknown }
  try {
    v = JSON.parse(String(raw))
  } catch {
    return undefined
  }
  if (!v || typeof v !== 'object' || !str(v.$type)) return undefined
  switch (v.$type) {
    case SYNC.ack:
      return { type: 'ack' }
    case SYNC.subscribed:
      return { type: 'subscribed', communities: Array.isArray(v.communities) ? v.communities.filter(str) : [] }
    case SYNC.notification: {
      const notification = parseNotification(v.notification)
      return notification ? { type: 'notification', notification } : { type: 'other' }
    }
    case SYNC.message: {
      // New messages only: not edits, deletes, or history a bridge imported.
      if (v.event !== 'create' || v.imported === true || !str(v.channel)) return { type: 'other' }
      const message = readMessage(v.message, v.channel)
      return message ? { type: 'message', channel: v.channel, message } : { type: 'other' }
    }
    case SYNC.typingEvent:
      return str(v.did) && str(v.channel) ? { type: 'typing', did: v.did, channel: v.channel } : { type: 'other' }
    case SYNC.threadEvent: {
      const t = v.thread as ThreadView | undefined
      return str(v.event) && t && str(t.space) ? { type: 'thread', event: v.event, thread: t } : { type: 'other' }
    }
    case SYNC.drain:
      return { type: 'drain', ...(str(v.deadline) ? { deadline: v.deadline } : {}) }
    case SYNC.error:
      return { type: 'error', error: str(v.error) ? v.error : 'Unknown', ...(str(v.message) ? { message: v.message } : {}) }
    default:
      return { type: 'other' }
  }
}

/** Whether a notification may wake the agent: a mention of it or a reply to it, by someone else, in a message it can read. */
export function wakes(n: ColibriNotification, self: string): boolean {
  return (n.kind === 'mention' || n.kind === 'reply') && n.author.did !== self && !!n.message
}

/** The Colibri place a message lives in: the thread when it happened in one, else the channel. One Languid thread each. */
export const placeOf = (n: ColibriNotification) => n.thread ?? n.message?.channel ?? n.channel

/** Something heard on Colibri that may wake the agent: a notification (mention, reply) or a message in a place it listens to. */
export interface Heard {
  kind: 'mention' | 'reply' | 'message'
  message: ColibriMsg
  community?: string
  /** The Colibri thread it's in, if any. */
  thread?: string
  /** The channel that thread is beside, when the notification says. */
  parent?: string
  threadName?: string
  /** The notification, to mark seen once handled. */
  notification?: ColibriNotification
}

/** A notification as heard: the agent is the one mentioned or replied to. */
export function heardOf(n: ColibriNotification, self: string): Heard {
  const m = n.message!
  const place = m.channel ?? n.thread ?? n.channel
  return {
    kind: n.kind === 'reply' ? 'reply' : 'mention',
    message: {
      uri: m.uri,
      rkey: m.rkey,
      channel: place,
      author: n.author,
      text: m.text ?? '',
      at: Date.parse(m.createdAt ?? n.indexedAt ?? '') || Date.now(),
      mentions: n.kind === 'mention' ? [self] : [],
      ...(n.kind === 'reply' ? { parent: { author: self } } : {}),
    },
    community: n.community,
    ...(n.thread ? { thread: n.thread } : isThreadRef(place) ? { thread: place } : {}),
    ...((n.thread || isThreadRef(place)) && n.channel !== (n.thread ?? place) ? { parent: n.channel } : {}),
    ...(n.threadName ? { threadName: n.threadName } : {}),
    notification: n,
  }
}

/**
 * A message's id on the inbound path and its run's clientMessageId: one per message, however it's heard. A clientMessageId
 * is at most 128 characters and a message's uri is longer (2026-12-05: every wake failed on that from v596 to v598), so a hash.
 */
export const colibriId = (uri: string) => `colibri:${crypto.createHash('sha256').update(uri).digest('hex').slice(0, 40)}`

/** A message as the shared inbound path takes it (src/inbound/): its id is the message's uri, so one heard both ways starts one turn. */
export function colibriMessage(h: Heard, agent: string, owner: string, addressed: InboundMessage['addressed'], byAgent = false, members: readonly string[] = []): InboundMessage {
  const a = h.message.author
  const handle = a.handle && a.handle !== 'handle.invalid' ? a.handle : undefined
  const place = h.thread ?? h.message.channel
  return {
    app: 'colibri',
    agent,
    bot: agent,
    place: { kind: h.thread ? 'thread' : 'group', id: place, ...(h.parent ? { parent: h.parent } : {}) },
    // Another Languid agent counts as a bot for the loop guard, labelled or not.
    sender: { id: a.did, name: a.displayName || handle || a.did, ...(handle ? { handle } : {}), isBot: !!a.isBot || byAgent, relation: a.did === owner ? 'owner' : members.includes(a.did) ? 'member' : 'guest' },
    text: withFiles(h.message),
    id: colibriId(h.message.uri),
    addressed,
    at: h.message.at,
  }
}

/** Who wrote a Colibri turn, for its record: their DID (a Colibri member has one). */
export interface ColibriEntry {
  agent: string
  owner: string
  author: string
}

/** Colibri answers with colibri_send, so the inbound path posts nothing there. */
const COLIBRI_OUTLET: Outlet = {
  limits: { maxLen: 2048, split: (t) => [t] },
  post: async () => undefined,
  askOwner: async () => undefined,
}

/** What a wake needs about one agent and its Colibri places. */
export interface WakeAgent {
  agent: string
  did: string
  /** Names people call it by (src/colibri-route.ts namesOf). */
  names: string[]
  owner: { did: string; handle?: string; name?: string }
  /** The agent's members (AgentConfig.members): their turns are theirs, not a guest's. */
  members?: readonly string[]
  settings: ColibriSettings
  /** Other Languid agents by DID: names, and whether its owner owns them too. */
  agents: Map<string, { names: string[]; mine: boolean }>
  routes: RouteStore
  /** The Colibri threads it owns (opened, or first addressed in), with their channels. */
  threads: { owns(ref: string): boolean; own(ref: string, channel?: string): void; channelOf(ref: string): string | undefined }
  /** A Colibri AppView call as the agent. */
  call(nsid: string, o: { method: 'GET' | 'POST'; params?: Record<string, unknown>; body?: unknown }): Promise<unknown>
  /** The newest message time it was shown in a place (in memory). */
  shown: { get(place: string): number | undefined; set(place: string, at: number): void }
  note(line: string): void
  /** A line for the ops log too (ListenHost.trouble): an addressed turn that ended without a post. */
  trouble?(line: string): void
  /** Fetches an attachment's bytes, at most `max` (tests pass their own); undefined when it can't. */
  fetchFile?(url: string, max?: number): Promise<ArrayBuffer | undefined>
  /** Audio as text, billed to the owner (src/transcribe.ts); without it audio files are only named. */
  hear?: HearAudio
}

/**
 * Downloads a file Colibri serves, at most `max` bytes (MAX_IMAGE_BYTES); https only, every address (redirects too)
 * checked as it connects (src/net-guard.ts). Throws why it couldn't.
 */
async function fetchFile(url: string, max = MAX_IMAGE_BYTES): Promise<ArrayBuffer | undefined> {
  if (!url.startsWith('https://')) throw new Error('not https')
  const r = await safeFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000) })
  if (!r.ok) {
    await discard(r.body)
    throw new Error(`HTTP ${r.status}`)
  }
  // Read as it streams, stopping at `max`: a body that lies about its length never fills memory.
  const b = await readCapped(r, max)
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

/**
 * The images among `files`, as the model takes them: up to MAX_IMAGES, each up to MAX_IMAGE_BYTES (the preview when
 * there is one). `failed` hears why a download didn't work (no content: a status or a size).
 */
export async function colibriImages(files: ColibriFile[], get: (url: string) => Promise<ArrayBuffer | undefined> = fetchFile, failed: (why: string) => void = () => undefined): Promise<{ data: string; mimeType: string }[]> {
  const out: { data: string; mimeType: string }[] = []
  for (const f of files) {
    if (out.length >= MAX_IMAGES) break
    const type = f.mimeType.split(';')[0].trim().toLowerCase()
    if (!IMAGE_TYPES.has(type)) continue
    // The preview is smaller but may be another type (webp); its bytes say.
    for (const url of f.previewUrl ? [f.previewUrl, f.url] : [f.url]) {
      let bytes: ArrayBuffer | undefined
      try {
        bytes = await get(url)
      } catch (e) {
        failed(e instanceof Error ? e.message : String(e))
        continue
      }
      const kind = bytes ? sniffImage(new Uint8Array(bytes)) : undefined
      if (bytes && kind) {
        out.push({ data: Buffer.from(bytes).toString('base64'), mimeType: kind })
        break
      }
    }
  }
  return out
}

/** Transcribes up to three audio files among `files` in place (`heard`), when the agent can hear. */
export async function hearFiles(files: ColibriFile[], w: Pick<WakeAgent, 'hear' | 'fetchFile'>): Promise<void> {
  if (!w.hear) return
  for (const f of files.filter((x) => audioType(x.mimeType)).slice(0, 3)) {
    if ((f.size ?? 0) > MAX_AUDIO_BYTES) {
      f.heard = { error: `it's over ${MAX_AUDIO_BYTES / 1024 / 1024} MB` }
      continue
    }
    let bytes: ArrayBuffer | undefined
    let why = "it couldn't be downloaded"
    try {
      bytes = await (w.fetchFile ?? fetchFile)(f.url, MAX_AUDIO_BYTES)
    } catch (e) {
      why = `it couldn't be downloaded: ${e instanceof Error ? e.message : String(e)}`
    }
    f.heard = bytes ? await w.hear(Buffer.from(bytes), audioType(f.mimeType) ?? f.mimeType) : { error: why }
  }
}

/** What the socket knows that a wake asks about. */
export interface WakeSignals {
  /** Whether an account `isAgent` says is an agent typed or posted in `place` after `since`. */
  othersActive(place: string, since: number, isAgent: (did: string) => boolean): boolean
  /** Claims a message for this agent among the agents on this host: false when another took it. */
  claim(uri: string): boolean
  wait(ms: number): Promise<void>
}

export type WakeResult = { taken: true; run: string; place: string; typing: boolean } | { taken: false; why: string }

/** How many earlier messages a wake reads. */
const HISTORY = 30

/** Small caches of what Colibri says about channels and threads: names, descriptions, owners. */
const channelInfo = new Lru<string, { name?: string; description?: string }>(500, 10 * 60_000)
const threadInfo = new Lru<string, ThreadView>(500, 5 * 60_000)

async function getThread(w: WakeAgent, ref: string): Promise<ThreadView | undefined> {
  const hit = threadInfo.get(ref)
  if (hit) return hit
  const r = (await w.call(SYNC.getThread, { method: 'GET', params: { thread: ref } }).catch((e) => {
    console.warn(`colibri getThread(${ref}) failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })) as { thread?: ThreadView } | undefined
  if (r?.thread) threadInfo.set(ref, r.thread)
  return r?.thread
}

async function getChannel(w: WakeAgent, ref: string): Promise<{ name?: string; description?: string }> {
  const hit = channelInfo.get(ref)
  if (hit) return hit
  const r = (await w.call(SYNC.getChannel, { method: 'GET', params: { channel: ref } }).catch((e) => {
    console.warn(`colibri getChannel(${ref}) failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })) as { channel?: { name?: string; description?: string } } | undefined
  const v = { ...(str(r?.channel?.name) ? { name: r.channel.name } : {}), ...(str(r?.channel?.description) ? { description: r.channel.description } : {}) }
  channelInfo.set(ref, v)
  return v
}

/**
 * One heard message for one agent: the routing decides whether it answers (claiming it when no one is
 * addressed), then the shared inbound path starts its run with the <colibri> block. Resolves with why it
 * didn't wake, if it didn't; throws when the run couldn't start, so a notification stays unseen and the
 * next catch-up tries again.
 */
export async function colibriWake(
  inbound: Inbound<ColibriEntry>,
  w: WakeAgent,
  heard: Heard,
  signals: WakeSignals,
  where: { community?: string; channel?: string } = {},
  /** Earlier messages of the same burst in the place (Wait for quiet), oldest first. */
  burst: Heard[] = [],
): Promise<WakeResult> {
  // A burst: the latest message addressed to this agent leads (else the latest); those after it are shown with it.
  const known0 = new Map<string, string[]>()
  for (const [did, a] of w.agents) if (did !== w.did) known0.set(did, a.names)
  const all = [...burst, heard].filter((x) => x.message.author.did !== w.did)
  if (!all.length) return { taken: false, why: 'its own message' }
  const toMe = (x: Heard) => x.kind !== 'message' || colibriAddressing(x.message, { did: w.did, names: w.names }, known0).to === 'you'
  const h = [...all].reverse().find(toMe) ?? all[all.length - 1]
  const after = all.filter((x) => x !== h && x.message.at >= h.message.at).map((x) => x.message)
  const m = h.message
  const place = h.thread ?? m.channel
  const thread = h.thread ? await getThread(w, h.thread) : undefined
  const channel = (h.thread ? (thread?.channel ?? w.threads.channelOf(h.thread) ?? h.parent) : m.channel) ?? m.channel
  const level = colibriLevel(w.settings, place, channel)
  if (level === 'off') return { taken: false, why: 'this channel is off' }

  // Before reading anything more: what's plainly not for it (most messages in a busy channel).
  const known = new Map<string, string[]>()
  for (const [did, a] of w.agents) if (did !== w.did) known.set(did, a.names)
  if (m.author.isBot && !known.has(m.author.did)) known.set(m.author.did, namesOf(m.author))
  if (h.kind === 'message') {
    const first = colibriAddressing(m, { did: w.did, names: w.names }, known)
    if (first.to === 'other') return { taken: false, why: `addressed to ${first.others.join(' and ')}` }
    if (first.to !== 'you' && known.has(m.author.did)) return { taken: false, why: 'an agent wrote it, not to this one' }
    if (first.to !== 'you' && !h.thread && level !== 'all') return { taken: false, why: 'not addressed to it' }
  }

  // What came before, oldest first: for the routing (sticky, the thread's owner) and the block.
  const listed = (await w.call(COLIBRI.listMessages, { method: 'GET', params: { channel: place, limit: HISTORY } }).catch((e) => {
    console.warn(`colibri listMessages(${place}) failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })) as { messages?: unknown[] } | undefined
  const read = (listed?.messages ?? []).map((v) => readMessage(v, place)).filter((x): x is ColibriMsg => !!x)
  const history = read.filter((x) => x.uri !== m.uri && x.at <= m.at).sort((a, b) => a.at - b.at)
  // A notification's message has no attachments: the listing's copy does.
  if (!m.files) {
    const files = read.find((x) => x.uri === m.uri)?.files
    if (files) m.files = files
  }

  // Agents: Languid's, and accounts Colibri labels bots.
  const agents = new Map(known)
  for (const x of [...history, m]) if (x.author.isBot && x.author.did !== w.did && !agents.has(x.author.did)) agents.set(x.author.did, namesOf(x.author).length ? namesOf(x.author) : [personName(x.author)])
  const isAgent = (did: string) => agents.has(did)
  const people = peopleOf([...history, m], w.did, isAgent, [{ did: w.owner.did, ...(w.owner.handle ? { handle: w.owner.handle } : {}), ...(w.owner.name ? { displayName: w.owner.name } : {}) }])

  let addressing: Addressing = h.kind === 'message' ? colibriAddressing(m, { did: w.did, names: w.names }, agents, people) : { to: 'you', how: h.kind, others: [] }
  // An unaddressed "you" right after another person: shown as said to them.
  const follows = h.kind === 'message' && addressing.to === 'none' ? followsPerson(history, m, w.did, isAgent) : undefined
  if (follows) addressing = { to: 'person', others: [people.get(follows)?.[0] ?? personName(history.find((x) => x.author.did === follows)?.author ?? { did: follows })], guessed: true }
  const owned = h.thread ? w.threads.owns(h.thread) : false
  // The thread's start is in `history` only when the thread is short.
  const whole = (thread?.messageCount ?? Infinity) <= HISTORY
  const owner = h.thread ? threadOwnerOf({ owned, ...(thread?.createdBy ? { createdBy: thread.createdBy } : {}), history: whole ? history : [], me: w.did, isAgent }) : undefined
  const route = routeMessage({
    level,
    byAgent: isAgent(m.author.did),
    addressing,
    ...(owner ? { thread: owner } : {}),
    sticky: owner === 'me' || owner === 'other' ? 'none' : stickyOf(history, m.author.did, m.at, w.did, isAgent),
  })
  if (route.go === 'skip') return { taken: false, why: route.why }
  if (route.go === 'claim') {
    await signals.wait(claimWaitMs())
    if (signals.othersActive(place, m.at, isAgent) || !signals.claim(m.uri)) return { taken: false, why: 'another agent took it' }
  }
  const addressed = route.go === 'answer' ? route.addressed : 'none'
  if (h.thread && (owner === 'me' || (route.go === 'answer' && route.claimThread))) w.threads.own(h.thread, channel)

  const [info, threadName] = await Promise.all([getChannel(w, channel), Promise.resolve(h.threadName ?? thread?.name)])
  const community = where.community ?? h.community ?? parseSpaceUri(channel)?.spaceDid ?? 'a Space'
  const channelName = (h.thread ? info.name : (where.channel ?? info.name)) ?? '?'
  const space = spaceSettings(w.settings, channel)
  const threads = spaceSwitch(w.settings, channel, 'threads')
  const anchor = h.thread && w.routes.get(place) === undefined && thread?.anchorMessage ? readMessage(thread.anchorMessage) : undefined
  const seenThrough = w.shown.get(place)
  // Audio attached to the message (and those shown after it) reaches the agent as its transcript.
  await hearFiles([m, ...after].flatMap((x) => x.files ?? []), w)
  const block = colibriBlock({
    space: community,
    channel: channelName,
    ...(threadName ? { thread: threadName } : {}),
    ...(h.thread ? { ownsThread: owner === 'me' || (route.go === 'answer' && !!route.claimThread) } : {}),
    you: w.names[0] ?? w.agent,
    me: w.did,
    owner: w.owner,
    agents: new Map([...w.agents].map(([did, a]) => [did, { mine: a.mine }])),
    instructions: { ...(info.description ? { channel: info.description } : {}), ...(space.instructions ? { space: space.instructions } : {}) },
    history,
    ...(seenThrough !== undefined ? { seenThrough } : {}),
    message: m,
    addressing,
    ...(anchor ? { anchor } : {}),
    ...(after.length ? { after } : {}),
    ...(w.settings.zone ? { zone: w.settings.zone } : {}),
  })
  const msg = colibriMessage(h, w.agent, w.owner.did, addressed, isAgent(m.author.did), w.members)
  // Images go to the model as images: the message's own, then those of the messages shown after it.
  const files = [m, ...after].flatMap((x) => x.files ?? [])
  const images = await colibriImages(files, w.fetchFile, (why) => w.note(`an image attachment couldn't be fetched (${why})`))
  if (images.length) msg.images = images
  const placeWords = `Colibri, ${community} #${channelName}${threadName ? `, thread "${threadName}"` : ''}`
  const got = await inbound.receive(msg, {
    entry: { agent: w.agent, owner: w.owner.did, author: m.author.did },
    policy: { dm: 'off', place: level === 'all' ? 'anytime' : 'mentions', guests: true, bots: true, decided: true },
    routes: w.routes,
    outlet: COLIBRI_OUTLET,
    title: threadName ? `Colibri: ${threadName}` : `Colibri: #${channelName}${community ? ` in ${community}` : ''}`,
    placeWords,
    render: () => block,
    instructions: colibriNotes({ replyTo: m.uri, inThread: !!h.thread, threads, addressed: addressed !== 'none', ...(addressing.to === 'person' ? { toPeople: addressing.others } : {}) }),
    silent: true,
    reminder: () => '',
    errorText: () => '',
    // A turn addressed to it that posted nothing is never told to anyone (silent): say so, with what the run did, so
    // "Void isn't answering" has an answer (2026-12-14: its turns ran ~10s and ended; nothing said whether it posted).
    ...(addressed !== 'none' ? { ended: async (r: RunView) => {
      const line = unansweredTurn(r)
      if (line) (w.trouble ?? w.note)(line)
    } } : {}),
    buttonPrefix: 'c',
    note: (t) => w.note(t),
  })
  if (!got.taken) {
    if (got.why.startsWith("couldn't start")) throw new Error(got.why)
    return { taken: false, why: got.why }
  }
  w.shown.set(place, Math.max(m.at, ...after.map((x) => x.at)))
  return { taken: true, run: got.sent.run, place, typing: spaceSwitch(w.settings, channel, 'typing') }
}

/**
 * Why an addressed Colibri turn has no post, in words, or undefined when it posted, reacted or dismissed: the run's
 * status, its error, and the tools it called (names only, no content).
 */
export function unansweredTurn(r: RunView): string | undefined {
  const calls = new Map<string, string>()
  const tools: string[] = []
  for (const ev of r.events) {
    if (ev.type === 'tool_call' && ev.tool) {
      if (ev.tool === 'dismiss') return undefined
      tools.push(ev.tool)
      if (ev.id) calls.set(ev.id, ev.tool)
    } else if (ev.type === 'tool_result' && ev.id && calls.get(ev.id) === 'colibri_send' && !ev.isError) {
      let action = 'post'
      for (const e of r.events) if (e.type === 'tool_call' && e.id === ev.id) action = readAction(e.arguments) ?? 'post'
      if (action === 'post' || action === 'react' || action === 'thread') return undefined
    }
  }
  const counts = [...new Set(tools)].map((t) => { const n = tools.filter((x) => x === t).length; return n > 1 ? `${t} x${n}` : t })
  const how = r.status === 'error' ? `failed${r.error ? `: ${r.error.replace(/\s+/g, ' ').slice(0, 200)}` : ''}` : r.stopped ? 'was stopped' : 'ended'
  return `an addressed turn ${how} without a colibri_send post (tools: ${counts.length ? counts.join(', ') : 'none'})`
}

function readAction(args: string | undefined): string | undefined {
  try {
    const a = JSON.parse(args ?? '')?.action
    return typeof a === 'string' ? a : undefined
  } catch {
    return undefined
  }
}

/** The wait before reconnect attempt `n` (0-based): doubling from 1s to 5 minutes, with up to 20% jitter. */
export function backoffMs(n: number, random = Math.random): number {
  const base = Math.min(300_000, 1000 * 2 ** Math.min(n, 9))
  return Math.round(base * (1 + 0.2 * random()))
}

/** The WebSocket URL for subscribeEvents at an AppView's https endpoint, with the service-auth token. */
export function socketUrl(endpoint: string, token: string): string {
  const u = new URL(`/xrpc/${SYNC.subscribeEvents}`, endpoint)
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:'
  u.searchParams.set('auth', token)
  return u.toString()
}

/** The bits of a WebSocket used here; tests pass their own. */
export interface SocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown; code?: number }) => void): void
}

export interface ListenAgent {
  name: string
  did: string
  /** Marked as in a Colibri Space (AgentEntry.colibri). Unmarked agents listed are asked once a while whether they are. */
  member: boolean
  /** It runs as its owner's own account: it listens only if that account says it's an agent (ListenHost.isAgent). */
  ownersAccount?: boolean
}

/** A Space and its channels, as the listener read them. */
export interface SpaceChannels {
  did: string
  name?: string
  channels: { space: string; type?: string; name?: string }[]
}

/** What the listener needs from the service. */
export interface ListenHost {
  /** The agents that may listen: those marked as in a Colibri Space, and accounts that may be in one already. Never an owner's own account. */
  agents(): ListenAgent[]
  /** Whether an owner's own account is labelled as an agent (a bot), not a person. */
  isAgent?(agent: string): Promise<boolean>
  /** A fresh socket URL (service-auth token in it) for the agent. */
  url(agent: string): Promise<string>
  /** A call to Colibri's AppView as the agent. */
  call(agent: string, nsid: string, o: { method: 'GET' | 'POST'; params?: Record<string, unknown>; body?: unknown }): Promise<unknown>
  /** Colibri lists a Space for the agent (true) or none (false): its mark changes to match. */
  member(agent: string, member: boolean): void
  /** The channels and Colibri threads the agent hears every message in: its All channels, and the threads it owns or talked in. */
  listensIn?(agent: string, spaces: SpaceChannels[]): Promise<string[]> | string[]
  /** One heard message (colibriWake), with the earlier ones of its burst. Resolves with the run it started, or why not; throws when the run couldn't start. */
  wake(agent: string, h: Heard, where: { community?: string; channel?: string }, signals: WakeSignals, burst?: Heard[]): Promise<WakeResult>
  /** Wait for quiet in the message's place, in ms (0: no wait). */
  quietMs?(agent: string, h: Heard): number | Promise<number>
  /** Whether a run is still going (typing lasts as long). */
  running?(run: string): boolean
  log(line: string): void
  /**
   * Why a mention or reply didn't start a run, or why the agent isn't listening (2026-12-13: Void left two thread
   * mentions unanswered and nothing but stdout said why). The service puts these in the ops log, kind inbound.
   */
  trouble?(agent: string, line: string): void
  socket?: (url: string) => SocketLike
}

export interface ListenOptions {
  heartbeatMs?: number
  /** Between one agent's socket opening and the next, at boot. */
  staggerMs?: number
  /** How often the agent list is compared with the open sockets. */
  syncMs?: number
  /** How often an open socket re-reads its Spaces and channels. */
  refreshMs?: number
  /** How long a socket may take to open before it's tried again. */
  connectTimeoutMs?: number
  /** How long an agent found in no Space waits before it's asked again (unless it's marked as a member). */
  recheckMs?: number
  /** Unseen mentions at most this old are answered after a reconnect. */
  catchUpMs?: number
  /** Messages in places it hears everything in, at most this old, are answered after a reconnect (default 10 minutes). */
  missedMs?: number
  /** Between typing frames while a run goes. */
  typingMs?: number
  backoff?: (n: number) => number
  /** The claim's wait (tests pass a short one). */
  wait?: (ms: number) => Promise<void>
}

const OPEN = 1

/** At most this many places are read for missed messages after a reconnect. */
const MISSED_PLACES = 20

/** Typing stops after this long even if the run goes on. */
const TYPING_MAX_MS = 10 * 60_000

class Conn {
  private ws?: SocketLike
  private beat?: ReturnType<typeof setInterval>
  private retry?: ReturnType<typeof setTimeout>
  private refresher?: ReturnType<typeof setInterval>
  private acked = true
  private attempts = 0
  private stopped = false
  private names = new Map<string, string>()
  /** What this socket is subscribed to. */
  private communities = new Set<string>()
  private channels = new Set<string>()
  /** Channels it hears every message in (All): new threads there are added. */
  private allChannels = new Set<string>()
  /** Who typed or posted where, lately: place -> [did, at]. */
  private activity = new Map<string, [string, number][]>()
  /** Messages a run was started for: a notification for the same one is skipped. */
  private taken = new Lru<string, true>(1000, 24 * 3600_000)
  private typingIn = new Map<string, ReturnType<typeof setInterval>>()
  /** Messages waiting for their place to be quiet (Wait for quiet), and each burst's one wake. */
  private bursts = new Bursts<Heard>()
  private burstRuns = new WeakMap<Heard[], Promise<WakeResult>>()
  online = false

  private readonly l: ColibriListener
  readonly agent: ListenAgent
  constructor(l: ColibriListener, agent: ListenAgent) {
    this.l = l
    this.agent = agent
  }

  start() {
    this.stopped = false
    void this.connect()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.retry)
    this.drop(1000)
  }

  private drop(code: number) {
    clearInterval(this.beat)
    clearInterval(this.refresher)
    this.beat = undefined
    for (const t of this.typingIn.values()) clearInterval(t)
    this.typingIn.clear()
    const ws = this.ws
    this.ws = undefined
    if (this.online) this.l.counted(-1)
    this.online = false
    try {
      ws?.close(code)
    } catch (e) {
      this.l.host.log(`colibri ${this.agent.name}: close failed: ${e instanceof Error ? e.message : e}`)
    }
  }

  /** A line for stdout and the ops log. */
  private trouble(line: string) {
    this.l.host.log(`colibri ${this.agent.name}: ${line}`)
    this.l.host.trouble?.(this.agent.name, line)
  }

  private later(why: string) {
    if (this.stopped) return
    // A lapsed sign-in doesn't come back by trying again: stop until the owner signs in again (ColibriListener.signedIn).
    if (signInLapsed(why)) return this.l.pause(this.agent.name, why)
    const wait = (this.l.o.backoff ?? backoffMs)(this.attempts++)
    this.l.host.log(`colibri ${this.agent.name}: ${why}; reconnecting in ${Math.round(wait / 1000)}s`)
    // A drain or a dropped connection is routine; a failure to connect (a dead sign-in, Colibri down) is trouble.
    if (why.startsWith("couldn't connect")) this.l.host.trouble?.(this.agent.name, `not listening: ${why}`)
    clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.connect(), wait)
  }

  /** The agent's Spaces and what it listens to in them. Undefined when Colibri lists none (it stops listening). */
  private async read(): Promise<{ communities: string[]; channels: string[] } | undefined> {
    const { host } = this.l
    const r = (await host.call(this.agent.name, COLIBRI.listCommunities, { method: 'GET' })) as { communities?: { did: string; name?: string }[] }
    const communities = (r?.communities ?? []).filter((c) => str(c?.did))
    if (!communities.length) return undefined
    for (const c of communities) if (c.name) this.names.set(c.did, c.name)
    const spaces: SpaceChannels[] = await Promise.all(
      communities.map(async (c) => {
        const ch = (await host.call(this.agent.name, COLIBRI.listChannels, { method: 'GET', params: { community: c.did } }).catch(() => ({}))) as { channels?: { space: string; type?: string; name?: string }[] }
        const channels = (ch?.channels ?? []).filter((x) => str(x?.space))
        for (const x of channels) if (str(x.name)) this.names.set(x.space, x.name)
        return { did: c.did, ...(c.name ? { name: c.name } : {}), channels }
      }),
    )
    const listen = (await host.listensIn?.(this.agent.name, spaces)) ?? []
    this.allChannels = new Set(listen.filter((x) => !isThreadRef(x)))
    return { communities: communities.map((c) => c.did), channels: [...new Set(listen)] }
  }

  private async connect() {
    if (this.stopped) return
    const { host } = this.l
    let want: { communities: string[]; channels: string[] } | undefined
    let url: string
    try {
      // A person's own account never listens: mentions of it are theirs, not an agent's.
      // Still marked as in its Spaces, so its tools, the Channels row and the Apps row show (and the page shows Listening: Off).
      if (this.agent.ownersAccount && !(await host.isAgent?.(this.agent.name))) {
        // A person's own account not listening is the usual case, not trouble (about 20 of them at every boot).
        host.log(`colibri ${this.agent.name}: runs as its owner's own account, which isn't labelled as a bot; not listening`)
        const r = (await host.call(this.agent.name, COLIBRI.listCommunities, { method: 'GET' })) as { communities?: { did?: unknown }[] } | undefined
        const inOne = (r?.communities ?? []).some((c) => str(c?.did))
        if (inOne !== this.agent.member) host.member(this.agent.name, inOne)
        this.l.forget(this.agent.name)
        return
      }
      want = await this.read()
      if (!want) {
        this.trouble('Colibri lists no Space for it; not listening')
        host.member(this.agent.name, false)
        this.l.forget(this.agent.name)
        return
      }
      if (!this.agent.member) host.member(this.agent.name, true)
      url = await host.url(this.agent.name)
    } catch (e) {
      return this.later(`couldn't connect (${e instanceof Error ? e.message : e})`)
    }
    if (this.stopped) return
    const subscribe = want
    const ws = (host.socket ?? ((u: string) => new WebSocket(u) as unknown as SocketLike))(url)
    this.ws = ws
    // A handshake that never finishes reconnects.
    const opening = setTimeout(() => {
      if (this.ws !== ws || ws.readyState === OPEN) return
      this.drop(4000)
      this.later('the connection timed out')
    }, this.l.o.connectTimeoutMs ?? 20_000)
    ws.addEventListener('open', () => {
      clearTimeout(opening)
      if (this.ws !== ws) return
      this.communities = new Set(subscribe.communities)
      this.channels = new Set(subscribe.channels)
      ws.send(JSON.stringify({ $type: SYNC.subscribe, communities: subscribe.communities, ...(subscribe.channels.length ? { channels: subscribe.channels } : {}) }))
      this.acked = true
      clearInterval(this.beat)
      this.beat = setInterval(() => {
        if (!this.acked) {
          this.drop(4000)
          return this.later('no heartbeat answer')
        }
        this.acked = false
        if (ws.readyState === OPEN) ws.send(JSON.stringify({ $type: SYNC.heartbeat }))
      }, this.l.o.heartbeatMs ?? 30_000)
      clearInterval(this.refresher)
      this.refresher = setInterval(() => void this.refresh(), this.l.o.refreshMs ?? 10 * 60_000)
      this.refresher.unref?.()
    })
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      const f = parseFrame(ev.data)
      if (f) void this.onFrame(f)
    })
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return
      this.drop(1000)
      this.later(`disconnected (${ev.code ?? '?'})`)
    })
    ws.addEventListener('error', () => {
      // A close event follows; it reconnects.
    })
  }

  private send(v: unknown) {
    if (this.ws?.readyState === OPEN) this.ws.send(JSON.stringify(v))
  }

  /** Re-read the Spaces and what to listen to, and change the subscription to match (a join, a new thread, a settings change). */
  async refresh() {
    if (!this.online || !this.ws) return
    let want: { communities: string[]; channels: string[] } | undefined
    try {
      want = await this.read()
    } catch (e) {
      return this.l.host.log(`colibri ${this.agent.name}: couldn't refresh: ${e instanceof Error ? e.message : e}`)
    }
    if (!want) return
    this.change(want.communities, want.channels)
  }

  /** Subscribe to what's new, unsubscribe from what's gone. */
  private change(communities: string[], channels: string[]) {
    const addC = communities.filter((c) => !this.communities.has(c))
    const addCh = channels.filter((c) => !this.channels.has(c))
    const dropC = [...this.communities].filter((c) => !communities.includes(c))
    const dropCh = [...this.channels].filter((c) => !channels.includes(c))
    if (addC.length || addCh.length) this.send({ $type: SYNC.subscribe, ...(addC.length ? { communities: addC } : {}), ...(addCh.length ? { channels: addCh } : {}) })
    if (dropC.length || dropCh.length) this.send({ $type: SYNC.unsubscribe, ...(dropC.length ? { communities: dropC } : {}), ...(dropCh.length ? { channels: dropCh } : {}) })
    this.communities = new Set(communities)
    this.channels = new Set(channels)
    if (addC.length + addCh.length + dropC.length + dropCh.length) this.l.host.log(`colibri ${this.agent.name}: listening in ${this.communities.size} Space${this.communities.size === 1 ? '' : 's'}, ${this.channels.size} channel${this.channels.size === 1 ? '' : 's'} and threads`)
  }

  private seenActivity(place: string, did: string) {
    const now = Date.now()
    const list = (this.activity.get(place) ?? []).filter(([, at]) => now - at < 120_000)
    list.push([did, now])
    this.activity.set(place, list.slice(-30))
    if (this.activity.size > 500) this.activity.delete(this.activity.keys().next().value as string)
  }

  private signals(): WakeSignals {
    return {
      othersActive: (place, since, isAgent) => (this.activity.get(place) ?? []).some(([did, at]) => at > since && did !== this.agent.did && isAgent(did)),
      claim: (uri) => this.l.claim(uri, this.agent.name),
      wait: this.l.o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    }
  }

  private async onFrame(f: Frame) {
    const { host } = this.l
    if (f.type === 'ack') this.acked = true
    else if (f.type === 'subscribed') {
      if (!this.online) {
        this.l.counted(1)
        this.online = true
        this.attempts = 0
        host.log(`colibri ${this.agent.name}: listening in ${f.communities.length} Space${f.communities.length === 1 ? '' : 's'}${this.channels.size ? ` and ${this.channels.size} channel${this.channels.size === 1 ? '' : 's'}` : ''}`)
        await this.catchUp()
      }
    } else if (f.type === 'notification') {
      const n = f.notification
      if (!wakes(n, this.agent.did)) return
      await this.handle(heardOf(n, this.agent.did))
    } else if (f.type === 'message') {
      const place = f.message.channel || f.channel
      this.seenActivity(place, f.message.author.did)
      if (f.message.author.did === this.agent.did) return
      await this.handle({ kind: 'message', message: { ...f.message, channel: place }, ...(isThreadRef(place) ? { thread: place } : {}), ...(parseSpaceUri(place)?.spaceDid ? { community: parseSpaceUri(place)!.spaceDid } : {}) })
    } else if (f.type === 'typing') this.seenActivity(f.channel, f.did)
    else if (f.type === 'thread') {
      // A thread opened beside a channel it hears everything in: it hears the thread too.
      const t = f.thread
      if (f.event === 'create' && t.channel && this.allChannels.has(t.channel) && !this.channels.has(t.space)) {
        if (t.name) this.names.set(t.space, t.name)
        this.change([...this.communities], [...this.channels, t.space])
      }
    } else if (f.type === 'drain') {
      // This node is going away: move to another now (a fresh connect lands on a live node).
      this.drop(1000)
      this.attempts = 0
      this.later('the node is draining')
    } else if (f.type === 'error') host.log(`colibri ${this.agent.name}: Colibri said ${f.error}`)
  }

  /** Unseen mentions raised while the socket was down (a restart, a deploy), from the last little while. */
  private async catchUp() {
    const since = Date.now() - (this.l.o.catchUpMs ?? 60 * 60_000)
    try {
      const r = (await this.l.host.call(this.agent.name, SYNC.listNotifications, { method: 'GET', params: { limit: 50 } })) as { notifications?: unknown[] }
      const list = (r?.notifications ?? []).map(parseNotification).filter((n): n is ColibriNotification => !!n && !n.seenAt && Date.parse(n.indexedAt ?? '') >= since)
      for (const n of list.reverse()) if (wakes(n, this.agent.did)) await this.handle(heardOf(n, this.agent.did), { wait: false })
    } catch (e) {
      this.l.host.log(`colibri ${this.agent.name}: catching up failed: ${e instanceof Error ? e.message : e}`)
    }
    // Messages in places it hears everything in (All channels, its threads): no notification raises those, so one
    // posted while the socket was down was lost (2026-12-09: "Void are you…" during a deploy went unanswered).
    const missedSince = Date.now() - (this.l.o.missedMs ?? 10 * 60_000)
    for (const place of [...this.channels].slice(0, MISSED_PLACES)) {
      try {
        await this.catchUpPlace(place, missedSince)
      } catch (e) {
        this.l.host.log(`colibri ${this.agent.name}: catching up on a place failed: ${e instanceof Error ? e.message : e}`)
      }
    }
  }

  /** The messages in `place` since `since` that came after the last agent post there (its own or a bot's), as one burst. */
  private async catchUpPlace(place: string, since: number) {
    const r = (await this.l.host.call(this.agent.name, COLIBRI.listMessages, { method: 'GET', params: { channel: place, limit: 20 } })) as { messages?: unknown[] } | undefined
    const list = (r?.messages ?? []).map((v) => readMessage(v, place)).filter((x): x is ColibriMsg => !!x).sort((a, b) => a.at - b.at)
    const lastAgent = Math.max(0, ...list.filter((x) => x.author.did === this.agent.did || x.author.isBot).map((x) => x.at))
    const missed = list.filter((x) => x.author.did !== this.agent.did && !x.author.isBot && x.at > lastAgent && x.at >= since && !this.taken.has(x.uri))
    if (!missed.length) return
    const community = parseSpaceUri(place)?.spaceDid
    const items: Heard[] = missed.map((x) => ({ kind: 'message', message: { ...x, channel: place }, ...(isThreadRef(place) ? { thread: place } : {}), ...(community ? { community } : {}) }))
    const got = await this.wakeBurst(items)
    if (!got.taken) this.l.host.log(`colibri ${this.agent.name}: ${items.length} missed message${items.length === 1 ? '' : 's'} not woken: ${got.why}`)
  }

  /** A notification, or a message in a place it listens to: the routing and the run are colibriWake's (through host.wake). */
  async handle(h: Heard, o: { wait?: boolean } = {}) {
    const { host } = this.l
    const n = h.notification
    // Taken already (heard the other way): only the notification's seen mark is left.
    if (n && this.taken.has(h.message.uri)) return this.markSeen(n)
    let got: WakeResult
    try {
      // Wait for quiet: the place's burst wakes once, when it's quiet (not on a catch-up: those are old already).
      const ms = o.wait === false ? 0 : ((await host.quietMs?.(this.agent.name, h)) ?? 0)
      const items = await this.bursts.add(h.thread ?? h.message.channel, h, ms)
      let run = this.burstRuns.get(items)
      if (!run) {
        run = this.wakeBurst(items)
        this.burstRuns.set(items, run)
      }
      got = await run
    } catch (e) {
      // Not seen: the next catch-up tries it again.
      const why = `couldn't wake on a ${h.kind}: ${e instanceof Error ? e.message : e}`
      if (h.kind === 'message') host.log(`colibri ${this.agent.name}: ${why}`)
      else this.trouble(why)
      return
    }
    if (!got.taken && h.kind !== 'message') this.trouble(`a ${h.kind} not woken: ${got.why}`)
    if (n) await this.markSeen(n)
  }

  /** One wake for a burst (its latest message, the rest with it), and what follows a taken one. */
  private async wakeBurst(items: Heard[]): Promise<WakeResult> {
    const { host } = this.l
    // One message heard both ways (a notification and a message event) is one item, the notification.
    const byUri = new Map<string, Heard>()
    for (const x of items) if (!byUri.has(x.message.uri) || x.notification) byUri.set(x.message.uri, x)
    const list = [...byUri.values()].sort((a, b) => a.message.at - b.message.at)
    const h = list[list.length - 1]
    const community = h.community ? this.names.get(h.community) : undefined
    const channel = h.thread ? undefined : this.names.get(h.message.channel)
    const got = await host.wake(this.agent.name, h, { ...(community ? { community } : {}), ...(channel ? { channel } : {}) }, this.signals(), list.slice(0, -1))
    if (got.taken) {
      for (const x of list) this.taken.set(x.message.uri, true)
      host.log(`colibri ${this.agent.name}: woke on ${list.length > 1 ? `a burst of ${list.length}` : `a ${h.kind}`}`)
      // Heard every message there from now on (a thread it talked in).
      if (!this.channels.has(got.place) && isThreadRef(got.place)) this.change([...this.communities], [...this.channels, got.place])
      if (got.typing) this.type(got.place, got.run)
    }
    return got
  }

  /** Seen, so neither a restart nor another of the account's clients raises it again. */
  private async markSeen(n: ColibriNotification) {
    const m = n.message!
    await this.l.host
      .call(this.agent.name, SYNC.updateSeenForMessage, { method: 'POST', body: { channel: m.channel ?? n.thread ?? n.channel, message: { did: n.author.did, rkey: m.rkey } } })
      .catch((e: unknown) => this.l.host.log(`colibri ${this.agent.name}: marking seen failed: ${e instanceof Error ? e.message : e}`))
  }

  /** Typing in `place` while the run goes (a frame every few seconds, Colibri's indicator fades without them). */
  private type(place: string, run: string) {
    if (!run || this.typingIn.has(place)) return
    const started = Date.now()
    const frame = () => this.send({ $type: SYNC.typing, channel: place })
    frame()
    const t = setInterval(() => {
      if (!this.l.host.running?.(run) || Date.now() - started > TYPING_MAX_MS || !this.ws) {
        clearInterval(t)
        this.typingIn.delete(place)
        return
      }
      frame()
    }, this.l.o.typingMs ?? 4000)
    t.unref?.()
    this.typingIn.set(place, t)
  }
}

/** Whether a failure to connect is the account's sign-in having lapsed (oauth.ts LoginError 401, OwnerSignInRequired). */
export const signInLapsed = (why: string) => /sign-in (with your atproto account )?has lapsed|OwnerSignInRequired/.test(why)

/** One socket per listening agent: opened lazily, staggered at boot, closed when the agent leaves Colibri or is gone. */
export class ColibriListener {
  private conns = new Map<string, Conn>()
  private timer?: ReturnType<typeof setInterval>
  private queue: ListenAgent[] = []
  private draining?: ReturnType<typeof setTimeout>
  private online = 0
  private stopped = false
  /** Agents Colibri listed no Space for, and when: not asked again for a while unless they're marked as members. */
  private out = new Map<string, number>()
  /** Unaddressed messages claimed by an agent on this host: message uri -> agent. */
  private claims = new Lru<string, string>(2000, 3600_000)
  /**
   * Agents whose account's sign-in lapsed, and when: not tried again until it's signed in again (signedIn), or after
   * recheckMs. Trying every few minutes only made a 401 each time (cameron.pds-test, 2026-12-14).
   */
  private paused = new Map<string, number>()

  readonly host: ListenHost
  readonly o: ListenOptions
  constructor(host: ListenHost, o: ListenOptions = {}) {
    this.host = host
    this.o = o
  }

  start() {
    if (!colibriListenEnabled() || this.stopped || this.timer) return
    const all = this.host.agents()
    this.host.log(`colibri: ${all.length} agent${all.length === 1 ? '' : 's'} may listen (${all.map((a) => `${a.name}${a.member ? '' : ' unmarked'}`).join(', ')})`)
    this.sync()
    this.timer = setInterval(() => this.sync(), this.o.syncMs ?? 60_000)
    this.timer.unref?.()
  }

  stop() {
    this.stopped = true
    clearInterval(this.timer)
    clearTimeout(this.draining)
    this.queue = []
    for (const c of this.conns.values()) c.stop()
    this.conns.clear()
  }

  /** Open sockets for agents that listen now, and close those of agents that don't. */
  sync() {
    const now = Date.now()
    const want = new Map(
      this.host
        .agents()
        .filter((a) => {
          const lapsed = this.paused.get(a.name)
          if (lapsed !== undefined) {
            if (now - lapsed <= (this.o.recheckMs ?? 6 * 3600_000)) return false
            this.paused.delete(a.name)
          }
          const at = this.out.get(a.name)
          if (at === undefined) return true
          if ((a.member && !a.ownersAccount) || now - at > (this.o.recheckMs ?? 6 * 3600_000)) return void this.out.delete(a.name), true
          return false
        })
        .map((a) => [a.name, a]),
    )
    for (const [name, c] of this.conns) {
      if (want.get(name)?.did === c.agent.did) continue
      c.stop()
      this.conns.delete(name)
    }
    this.queue = this.queue.filter((a) => want.has(a.name))
    for (const a of want.values()) if (!this.conns.has(a.name) && !this.queue.some((q) => q.name === a.name)) this.queue.push(a)
    this.drain()
  }

  private drain() {
    if (this.draining) return
    const next = this.queue.shift()
    if (!next) return
    const c = new Conn(this, next)
    this.conns.set(next.name, c)
    c.start()
    this.draining = setTimeout(() => {
      this.draining = undefined
      this.drain()
    }, this.o.staggerMs ?? 2000)
    this.draining.unref?.()
  }

  /** Ask again at once whether an agent listens, closing its socket first (its account's bot label changed, or it joined a Space). */
  relisten(name: string) {
    this.out.delete(name)
    this.conns.get(name)?.stop()
    this.conns.delete(name)
    this.queue = this.queue.filter((a) => a.name !== name)
    this.sync()
  }

  /** Called by a socket whose account's sign-in lapsed: it stops until the account signs in again. */
  pause(name: string, why: string) {
    this.paused.set(name, Date.now())
    this.conns.get(name)?.stop()
    this.conns.delete(name)
    this.host.log(`colibri ${name}: ${why}; not listening until its account signs in again`)
    this.host.trouble?.(name, 'not listening: its account\'s sign-in has lapsed; paused until it signs in again')
  }

  /** An account signed in again: its agents that stopped on a lapsed sign-in listen again. */
  signedIn(did: string) {
    let any = false
    for (const a of this.host.agents()) {
      if (a.did !== did || !this.paused.has(a.name)) continue
      this.paused.delete(a.name)
      any = true
    }
    if (any) this.sync()
  }

  /** Whether an agent is paused on a lapsed sign-in. */
  isPaused(name: string): boolean {
    return this.paused.has(name)
  }

  /** Re-read an agent's Spaces and what it listens to (a join, a new thread, a settings change). */
  refresh(name: string) {
    void this.conns.get(name)?.refresh()
  }

  /** The first agent on this host to claim an unaddressed message has it. */
  claim(uri: string, agent: string): boolean {
    const had = this.claims.get(uri)
    if (had && had !== agent) return false
    this.claims.set(uri, agent)
    return true
  }

  /** Called by a socket that found the agent in no Space. */
  forget(name: string) {
    this.out.set(name, Date.now())
    this.conns.get(name)?.stop()
    this.conns.delete(name)
  }

  counted(d: number) {
    this.online += d
  }

  /** Sockets open and listening, and sockets kept (some reconnecting). */
  status() {
    return { online: this.online, sockets: this.conns.size }
  }

  /** A notification for an agent, as if its socket had sent it (tests). */
  deliver(name: string, n: ColibriNotification) {
    const c = this.conns.get(name)
    return c && wakes(n, c.agent.did) ? c.handle(heardOf(n, c.agent.did)) : undefined
  }
}
