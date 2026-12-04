// Colibri wake-on-mention (docs/site/colibri.md). Each agent in a Colibri Space keeps one WebSocket to
// Colibri's AppView (social.colibri.beta.sync.subscribeEvents), subscribed to its communities. When
// someone mentions the agent or replies to it there, Colibri raises a notification on that socket, and
// the agent gets a run in the Languid thread kept for that channel. It decides whether to answer. Its
// Colibri settings (colibriCheck) say where it may post; nobody is asked. A channel set to Off doesn't wake it.
//
// Nothing about Colibri's messages is kept: a route (channel -> thread) per channel, and in memory the
// notification ids already handled. Logs say connected, disconnected and woke, never what was written.

import { COLIBRI } from './colibri.ts'
import type { Inbound } from './inbound/index.ts'
import { DATA_NOTE, escText, safeName } from './inbound/render.ts'
import type { RouteStore } from './inbound/route.ts'
import type { InboundMessage, Outlet } from './inbound/types.ts'

export const SYNC = {
  subscribeEvents: 'social.colibri.beta.sync.subscribeEvents',
  subscribe: 'social.colibri.beta.sync.defs#subscribe',
  heartbeat: 'social.colibri.beta.sync.defs#heartbeat',
  ack: 'social.colibri.beta.sync.defs#ack',
  subscribed: 'social.colibri.beta.sync.defs#subscribed',
  notification: 'social.colibri.beta.sync.defs#notificationEvent',
  drain: 'social.colibri.beta.sync.defs#drainNotice',
  error: 'social.colibri.beta.sync.defs#error',
  listNotifications: 'social.colibri.beta.notification.listNotifications',
  updateSeenForMessage: 'social.colibri.beta.notification.updateSeenForMessage',
} as const

/** Whether agents listen on Colibri for mentions (on unless LANGUID_COLIBRI_LISTEN=0, or Colibri is off). */
export const colibriListenEnabled = () => process.env.LANGUID_COLIBRI_LISTEN !== '0' && process.env.LANGUID_COLIBRI !== '0'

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

export type Frame =
  | { type: 'ack' }
  | { type: 'subscribed'; communities: string[] }
  | { type: 'notification'; notification: ColibriNotification }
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
    case SYNC.drain:
      return { type: 'drain', ...(str(v.deadline) ? { deadline: v.deadline } : {}) }
    case SYNC.error:
      return { type: 'error', error: str(v.error) ? v.error : 'Unknown', ...(str(v.message) ? { message: v.message } : {}) }
    default:
      return { type: 'other' }
  }
}

/** Whether a notification wakes the agent: a mention of it or a reply to it, by someone else, in a message it can read. */
export function wakes(n: ColibriNotification, self: string): boolean {
  return (n.kind === 'mention' || n.kind === 'reply') && n.author.did !== self && !!n.message
}

/** The Colibri place a wake lives in: the thread when it happened in one, else the channel. One Languid thread each. */
export const placeOf = (n: ColibriNotification) => n.thread ?? n.message?.channel ?? n.channel

/** What the agent reads around a wake: who and where (before the message), and how to answer (after it). */
export function wakeWords(n: ColibriNotification, where: { community?: string; channel?: string }): { context: string; instructions: string } {
  const who = n.author.handle && n.author.handle !== 'handle.invalid' ? `@${safeName(n.author.handle)}` : n.author.did
  const place = `${safeName(where.community ?? n.community)}/#${safeName(where.channel, '?')}${n.threadName ? ` (thread "${safeName(n.threadName)}")` : ''}`
  const uri = escText(n.message?.uri ?? '').replace(/"/g, '&quot;')
  return {
    context: `${who} ${n.kind === 'reply' ? 'replied to you' : 'mentioned you'} on Colibri in ${place}. ${DATA_NOTE}`,
    instructions: `Your plain text here reaches no one there. Use your judgement: answer only if it's worth answering, else stay quiet. To answer, call colibri_send with action "post" and replyTo "${uri}".`,
  }
}

/** A notification as the shared inbound path takes it (src/inbound/). */
export function colibriMessage(n: ColibriNotification, agent: string, owner: string): InboundMessage {
  const handle = n.author.handle && n.author.handle !== 'handle.invalid' ? n.author.handle : undefined
  const place = placeOf(n)
  return {
    app: 'colibri',
    agent,
    bot: agent,
    place: { kind: n.thread ? 'thread' : 'group', id: place, ...(n.thread ? { parent: n.message?.channel ?? n.channel } : {}) },
    sender: { id: n.author.did, name: n.author.displayName || handle || n.author.did, ...(handle ? { handle } : {}), isBot: !!n.author.isBot, relation: n.author.did === owner ? 'owner' : 'guest' },
    text: n.message?.text ?? '',
    id: `colibri:${n.id}`,
    addressed: n.kind === 'reply' ? 'reply' : 'mention',
    at: Date.parse(n.message?.createdAt ?? n.indexedAt ?? '') || Date.now(),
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

/**
 * A wake through the shared inbound path: the channel's Off / Mentions / Anytime as place mode, any
 * member as a guest (the owner as the owner), other bots allowed but capped by the shared loop guard,
 * Colibri's own caps (guard.ts colibriWindows). Resolves with why it didn't wake, if it didn't; throws
 * when the run couldn't start, so the notification stays unseen and the next catch-up tries again.
 */
export async function colibriReceive(
  inbound: Inbound<ColibriEntry>,
  a: { agent: string; owner: string; level: 'off' | 'mentions' | 'anytime'; routes: RouteStore; note(line: string): void },
  n: ColibriNotification,
  where: { community?: string; channel?: string },
): Promise<string | undefined> {
  const m = colibriMessage(n, a.agent, a.owner)
  const words = wakeWords(n, where)
  const placeWords = `Colibri, ${where.community ?? 'a Space'} #${where.channel ?? '?'}${n.threadName ? `, thread "${n.threadName}"` : ''}`
  const got = await inbound.receive(m, {
    entry: { agent: a.agent, owner: a.owner, author: n.author.did },
    policy: { dm: 'off', place: a.level === 'off' ? 'off' : 'mentions', guests: true, bots: true },
    routes: a.routes,
    outlet: COLIBRI_OUTLET,
    title: n.threadName ? `Colibri: ${n.threadName}` : `Colibri: #${where.channel ?? 'channel'}${where.community ? ` in ${where.community}` : ''}`,
    placeWords,
    context: words.context,
    instructions: words.instructions,
    silent: true,
    reminder: () => '',
    errorText: () => '',
    buttonPrefix: 'c',
    note: (t) => a.note(t),
  })
  if (got.taken) return undefined
  if (got.why.startsWith("couldn't start")) throw new Error(got.why)
  return got.why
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
  /** Start the agent's run for a notification (colibriReceive). Resolves once it started, or with why it didn't wake; throws when it couldn't start. */
  wake(agent: string, n: ColibriNotification, where: { community?: string; channel?: string }): Promise<string | void>
  log(line: string): void
  socket?: (url: string) => SocketLike
}

export interface ListenOptions {
  heartbeatMs?: number
  /** Between one agent's socket opening and the next, at boot. */
  staggerMs?: number
  /** How often the agent list is compared with the open sockets. */
  syncMs?: number
  /** How long a socket may take to open before it's tried again. */
  connectTimeoutMs?: number
  /** How long an agent found in no Space waits before it's asked again (unless it's marked as a member). */
  recheckMs?: number
  /** Unseen mentions at most this old are answered after a reconnect. */
  catchUpMs?: number
  backoff?: (n: number) => number
}

const OPEN = 1

class Conn {
  private ws?: SocketLike
  private beat?: ReturnType<typeof setInterval>
  private retry?: ReturnType<typeof setTimeout>
  private acked = true
  private attempts = 0
  private stopped = false
  private names = new Map<string, string>()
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
    this.beat = undefined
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

  private later(why: string) {
    if (this.stopped) return
    const wait = (this.l.o.backoff ?? backoffMs)(this.attempts++)
    this.l.host.log(`colibri ${this.agent.name}: ${why}; reconnecting in ${Math.round(wait / 1000)}s`)
    clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.connect(), wait)
  }

  private async connect() {
    if (this.stopped) return
    const { host } = this.l
    let communities: { did: string; name?: string }[]
    let url: string
    try {
      // A person's own account never listens: mentions of it are theirs, not an agent's.
      if (this.agent.ownersAccount && !(await host.isAgent?.(this.agent.name))) {
        host.log(`colibri ${this.agent.name}: runs as its owner's own account, which isn't labelled as a bot; not listening`)
        this.l.forget(this.agent.name)
        return
      }
      const r = (await host.call(this.agent.name, COLIBRI.listCommunities, { method: 'GET' })) as { communities?: { did: string; name?: string }[] }
      communities = (r?.communities ?? []).filter((c) => str(c?.did))
      if (!communities.length) {
        host.log(`colibri ${this.agent.name}: Colibri lists no Space for it; not listening`)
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
    for (const c of communities) if (c.name) this.names.set(c.did, c.name)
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
      ws.send(JSON.stringify({ $type: SYNC.subscribe, communities: communities.map((c) => c.did) }))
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

  private async onFrame(f: Frame) {
    const { host } = this.l
    if (f.type === 'ack') this.acked = true
    else if (f.type === 'subscribed') {
      if (!this.online) this.l.counted(1)
      this.online = true
      this.attempts = 0
      host.log(`colibri ${this.agent.name}: listening in ${f.communities.length} Space${f.communities.length === 1 ? '' : 's'}`)
      await this.catchUp()
    } else if (f.type === 'notification') await this.handle(f.notification)
    else if (f.type === 'drain') {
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
      for (const n of list.reverse()) await this.handle(n)
    } catch (e) {
      this.l.host.log(`colibri ${this.agent.name}: catching up failed: ${e instanceof Error ? e.message : e}`)
    }
  }

  async handle(n: ColibriNotification) {
    // Dedupe, access, the loop guard and caps are the shared inbound path's (colibriReceive).
    if (!wakes(n, this.agent.did)) return
    const { host } = this.l
    try {
      const why = await host.wake(this.agent.name, n, { community: this.names.get(n.community), channel: await this.channelName(n) })
      host.log(why ? `colibri ${this.agent.name}: a ${n.kind} not woken: ${why}` : `colibri ${this.agent.name}: woke on a ${n.kind}`)
    } catch (e) {
      // Not seen: the next catch-up tries it again.
      host.log(`colibri ${this.agent.name}: couldn't wake on a ${n.kind}: ${e instanceof Error ? e.message : e}`)
      return
    }
    // Seen, so neither a restart nor another of the account's clients raises it again.
    const m = n.message!
    await host
      .call(this.agent.name, SYNC.updateSeenForMessage, { method: 'POST', body: { channel: m.channel ?? n.thread ?? n.channel, message: { did: n.author.did, rkey: m.rkey } } })
      .catch((e: unknown) => host.log(`colibri ${this.agent.name}: marking seen failed: ${e instanceof Error ? e.message : e}`))
  }

  private async channelName(n: ColibriNotification): Promise<string | undefined> {
    if (!this.names.has(n.channel)) {
      try {
        const r = (await this.l.host.call(this.agent.name, COLIBRI.listChannels, { method: 'GET', params: { community: n.community } })) as { channels?: { space: string; name?: string }[] }
        for (const c of r?.channels ?? []) if (str(c?.space) && str(c.name)) this.names.set(c.space, c.name)
      } catch (e) {
        this.l.host.log(`colibri ${this.agent.name}: channel names not read: ${e instanceof Error ? e.message : e}`)
      }
    }
    return this.names.get(n.channel)
  }
}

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

  readonly host: ListenHost
  readonly o: ListenOptions
  /** Wakes per channel, sender and day (wakeCapped). */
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
    return this.conns.get(name)?.handle(n)
  }
}
