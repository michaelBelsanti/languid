// A small Discord client: the gateway (a WebSocket that delivers events) and the REST API. Just what
// the bots in bots.ts need, with no dependency: identify, heartbeat, resume, reconnect.

import { refuseInEval } from '../eval-guard.ts'
import { dropped } from '../dropped.ts'

const API = 'https://discord.com/api/v10'
const GATEWAY = 'wss://gateway.discord.gg/?v=10&encoding=json'

export const INTENTS = {
  GUILDS: 1 << 0,
  GUILD_MESSAGES: 1 << 9,
  DIRECT_MESSAGES: 1 << 12,
  /** Privileged: must be turned on for the bot in the developer portal. */
  MESSAGE_CONTENT: 1 << 15,
}

export class DiscordError extends Error {
  readonly status: number
  /** Seconds Discord asked to wait, on a 429 it gave up on. */
  readonly retryAfter?: number
  constructor(status: number, message: string, retryAfter?: number) {
    super(message)
    this.status = status
    if (retryAfter) this.retryAfter = retryAfter
  }
}

/** A response body as JSON, or undefined when it isn't (a proxy's HTML error page). */
const parseBody = (text: string): any => {
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/** One call to Discord's REST API as the bot, waiting out a rate limit once. */
/** Told when Discord's API makes the service wait or fails (src/health.ts). A route, never content. */
let restObserver: ((kind: 'retry' | 'failure', what: string) => void) | undefined
export function observeRest(fn: typeof restObserver) {
  restObserver = fn
}
const REST_TIMEOUT_MS = 20_000
/** A route without its ids: /channels/:id/messages. */
export const routeOf = (method: string, path: string) => `${method} ${path.replace(/\/\d{5,}/g, '/:id').replace(/\/interactions\/:id\/[^/]+/, '/interactions/:id/:token')}`

export async function rest(token: string, method: string, path: string, body?: unknown): Promise<any> {
  // An eval run sends nothing (src/eval-guard.ts): not even a read through the bot.
  refuseInEval(`Discord ${routeOf(method, path)}`)
  const multipart = body instanceof FormData
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(API + path, {
        method,
        headers: { authorization: `Bot ${token}`, ...(body === undefined || multipart ? {} : { 'content-type': 'application/json' }), 'user-agent': 'DiscordBot (https://languid.ai, 1)' },
        body: multipart ? body : body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REST_TIMEOUT_MS),
      })
    } catch (e: any) {
      restObserver?.('failure', `${routeOf(method, path)} ${e?.name === 'TimeoutError' ? `timed out after ${REST_TIMEOUT_MS / 1000}s` : 'failed to connect'}`)
      throw e
    }
    if (res.status === 429 && attempt < 3) {
      restObserver?.('retry', routeOf(method, path))
      const data: any = await res.json().catch(() => ({}))
      await new Promise((r) => setTimeout(r, Math.min(10_000, (Number(data.retry_after) || 1) * 1000)))
      continue
    }
    if (res.status >= 500) restObserver?.('failure', `${routeOf(method, path)} answered ${res.status}`)
    if (res.status === 204) return undefined
    const text = await res.text().catch(() => '')
    const data = parseBody(text)
    if (!res.ok) throw new DiscordError(res.status, `Discord ${method} ${path}: ${res.status} ${data?.message ?? text.slice(0, 200)}`, Number(data?.retry_after) || undefined)
    if (text && data === undefined) throw new DiscordError(res.status, `Discord ${method} ${path}: ${res.status} answered with something other than JSON`)
    return data
  }
}

/** Close codes after which reconnecting won't help. */
const FATAL: Record<number, string> = {
  4004: 'Discord didn\'t accept the bot token',
  4010: 'invalid shard',
  4011: 'sharding required',
  4012: 'invalid API version',
  4013: 'invalid intents',
  4014: 'disallowed intents',
}

export interface GatewayOptions {
  token: string
  intents: number
  onDispatch: (type: string, data: any) => void
  /** Connected (or not), with why when it stopped for good. */
  onStatus?: (s: { online: boolean; error?: string; fatalCode?: number }) => void
  log?: (line: string) => void
}

export class Gateway {
  private ws?: WebSocket
  private seq: number | null = null
  private sessionId?: string
  private resumeUrl?: string
  private heartbeat?: ReturnType<typeof setInterval>
  private firstBeat?: ReturnType<typeof setTimeout>
  private acked = true
  private closed = false
  private backoff = 1000
  private reconnectTimer?: ReturnType<typeof setTimeout>

  private readonly o: GatewayOptions
  constructor(o: GatewayOptions) {
    this.o = o
  }

  start() {
    this.closed = false
    this.connect(false)
  }

  stop() {
    this.closed = true
    clearTimeout(this.reconnectTimer)
    this.stopHeartbeat()
    try {
      this.ws?.close(1000)
    } catch (e) {
      dropped('closing a Discord gateway socket that was already closing', e)
    }
    this.ws = undefined
    this.o.onStatus?.({ online: false })
  }

  private log(line: string) {
    this.o.log?.(line)
  }

  private send(op: number, d: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, d }))
  }

  private stopHeartbeat() {
    clearTimeout(this.firstBeat)
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = undefined
  }

  private connect(resume: boolean) {
    if (this.closed) return
    const url = resume && this.resumeUrl ? `${this.resumeUrl}/?v=10&encoding=json` : GATEWAY
    if (!resume) {
      this.sessionId = undefined
      this.seq = null
    }
    const ws = new WebSocket(url)
    this.ws = ws
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      let msg: any
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      this.onMessage(msg, resume)
    })
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return
      this.stopHeartbeat()
      this.ws = undefined
      const fatal = FATAL[ev.code]
      if (fatal) {
        this.closed = true
        this.log(`gateway closed for good: ${ev.code} ${fatal}`)
        this.o.onStatus?.({ online: false, error: fatal, fatalCode: ev.code })
        return
      }
      this.o.onStatus?.({ online: false })
      if (this.closed) return
      // A session that can't resume (4007 bad sequence, 4009 timed out) starts over.
      const canResume = !!this.sessionId && ev.code !== 4007 && ev.code !== 4009
      const wait = this.backoff
      this.backoff = Math.min(60_000, this.backoff * 2)
      this.log(`gateway closed (${ev.code}); reconnecting in ${wait}ms`)
      this.reconnectTimer = setTimeout(() => this.connect(canResume), wait)
    })
    ws.addEventListener('error', (e) => dropped('a Discord gateway socket error: the close after it reconnects', e))
  }

  private onMessage(msg: { op: number; d: any; s: number | null; t: string | null }, resume: boolean) {
    if (msg.s !== null && msg.s !== undefined) this.seq = msg.s
    switch (msg.op) {
      case 10: {
        // Hello: heartbeat on the interval it names, starting at a random point within it.
        const every = msg.d.heartbeat_interval as number
        this.stopHeartbeat()
        this.acked = true
        const beat = () => {
          if (!this.acked) {
            this.log('no heartbeat ack; reconnecting')
            this.ws?.close(4000)
            return
          }
          this.acked = false
          this.send(1, this.seq)
        }
        this.firstBeat = setTimeout(() => {
          beat()
          this.heartbeat = setInterval(beat, every)
        }, Math.floor(every * Math.random()))
        if (resume && this.sessionId) this.send(6, { token: this.o.token, session_id: this.sessionId, seq: this.seq })
        else this.send(2, { token: this.o.token, intents: this.o.intents, properties: { os: process.platform, browser: 'languid', device: 'languid' } })
        return
      }
      case 11:
        this.acked = true
        return
      case 1:
        this.send(1, this.seq)
        return
      case 7:
        this.ws?.close(4000)
        return
      case 9:
        // Invalid session: resume if Discord says it can be, else identify afresh.
        if (!msg.d) this.sessionId = undefined
        setTimeout(() => this.ws?.close(4000), 1000 + Math.random() * 4000)
        return
      case 0:
        if (msg.t === 'READY') {
          this.sessionId = msg.d.session_id
          this.resumeUrl = msg.d.resume_gateway_url
          this.backoff = 1000
          this.o.onStatus?.({ online: true })
        } else if (msg.t === 'RESUMED') {
          this.backoff = 1000
          this.o.onStatus?.({ online: true })
        }
        try {
          this.o.onDispatch(msg.t!, msg.d)
        } catch (e: any) {
          this.log(`dispatch ${msg.t} failed: ${e?.stack ?? e}`)
        }
        return
    }
  }
}

/**
 * Split text into Discord messages (at most `max` characters), at line breaks where it can, closing
 * a code fence at the end of one message and opening it again at the start of the next.
 */
export function splitMessage(text: string, max = 1990): string[] {
  const out: string[] = []
  let cur = ''
  let fence: string | undefined
  const flush = () => {
    if (!cur.trim()) return (cur = fence ? fence + '\n' : '')
    out.push(fence ? cur + '\n```' : cur)
    cur = fence ? fence + '\n' : ''
  }
  for (const raw of text.split('\n')) {
    let line = raw
    // Room for the fence to be closed at the end of a message.
    const room = () => max - cur.length - (fence ? 4 : 0) - (cur ? 1 : 0)
    while (line.length > room()) {
      if (cur && cur !== (fence ? fence + '\n' : '')) {
        flush()
        continue
      }
      const n = Math.max(1, room())
      cur += (cur && !cur.endsWith('\n') ? '\n' : '') + line.slice(0, n)
      line = line.slice(n)
      flush()
    }
    cur += (cur && !cur.endsWith('\n') ? '\n' : '') + line
    const m = /^\s*(```\S*)/.exec(line)
    if (m) fence = fence ? undefined : m[1]
  }
  if (cur.trim() && cur !== (fence ? fence + '\n' : '')) out.push(fence ? cur + '\n```' : cur)
  return out
}
