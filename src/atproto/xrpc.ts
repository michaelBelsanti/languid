import { createHmac, randomBytes } from 'node:crypto'
// Minimal fetch-based XRPC client. No generated lexicon types: the Spaces
// alpha endpoints are not in a published @atproto/api yet.

import { tracked, type RetryLedger } from '../client-retry.ts'
import { timedPds } from '../request-timing.ts'
import { spaceArgsInForm } from '../space-uri.ts'
import { guardXrpc } from '../eval-guard.ts'
import { guardReplyTargets } from '../reply-guard.ts'
import { dropped } from '../dropped.ts'
import { retryRead } from './read-retry.ts'

export class XrpcError extends Error {
  status: number
  error?: string
  /** The method called, and the service's own message, if it sent one. */
  nsid: string
  detail?: string
  /** How long the server asked to wait before trying again (Retry-After or RateLimit-Reset), when it said. */
  retryAfterMs?: number
  /** The host that answered (a PDS's), when known. */
  host?: string
  constructor(nsid: string, status: number, error?: string, message?: string) {
    super(`${nsid}: ${status} ${error ?? ''} ${message ?? ''}`.trim())
    this.status = status
    this.error = error
    this.nsid = nsid
    this.detail = message
  }
}

/**
 * What a person reads when a PDS read answered 429: the host is rate-limiting, not that the service broke (a run of
 * deploys on 2026-12-14 re-read cameron.stream's space on Bluesky's PDS until it refused, and the chat said "Something
 * broke on the service"). Undefined for any other error.
 */
export function rateLimitMessage(e: unknown): string | undefined {
  if (!(e instanceof XrpcError) || e.status !== 429) return undefined
  return `${e.host ?? 'Your account’s host'} is rate-limiting requests. Try again in a minute.`
}

/**
 * The wait a 429 or 503 asked for: Retry-After (seconds or a date), else RateLimit-Reset (the PDS's: epoch seconds,
 * or seconds from now when small). At most an hour; undefined when neither says.
 */
export function retryAfterOf(headers: globalThis.Headers, now = Date.now()): number | undefined {
  const ra = headers.get('retry-after')?.trim()
  let ms: number | undefined
  if (ra) ms = /^\d+$/.test(ra) ? Number(ra) * 1000 : Number.isFinite(Date.parse(ra)) ? Date.parse(ra) - now : undefined
  const reset = headers.get('ratelimit-reset')?.trim()
  if (ms === undefined && reset && /^\d+$/.test(reset)) {
    const n = Number(reset)
    ms = n > 1e9 ? n * 1000 - now : n * 1000
  }
  return ms === undefined ? undefined : Math.min(3600_000, Math.max(0, ms))
}

/** `e` with the wait its response asked for, and the host that answered when `url` is given. */
export function withRetryAfter(e: XrpcError, headers: globalThis.Headers, url?: string): XrpcError {
  const ms = retryAfterOf(headers)
  if (ms !== undefined) e.retryAfterMs = ms
  if (url) {
    try {
      e.host = new URL(url).host
    } catch (e) {
      dropped('A relative or empty url: no host to name', e)
    }
  }
  return e
}

export type Headers = Record<string, string>

/** An XRPC call made as one account on its PDS (a password session, or an owner's OAuth session). Fails with XrpcError. */
export type PdsCall = <T = any>(nsid: string, opts?: { params?: Record<string, unknown>; body?: unknown }) => Promise<T>

export async function xrpc<T = any>(
  service: string,
  nsid: string,
  opts: { params?: Record<string, unknown>; body?: unknown; headers?: Headers; method?: 'GET' | 'POST'; ledger?: RetryLedger; signal?: AbortSignal } = {},
): Promise<T> {
  // An eval run never writes outside Languid's own private spaces (src/eval-guard.ts).
  guardXrpc(nsid, opts)
  // A reply goes only to a post that exists (src/reply-guard.ts).
  await guardReplyTargets(nsid, opts.body, service)
  opts = spaceArgsInForm(nsid, opts)
  const url = new URL(`/xrpc/${nsid}`, service)
  for (const [k, v] of Object.entries(opts.params ?? {})) {
    if (Array.isArray(v)) {
      for (const item of v) if (item !== undefined && item !== null) url.searchParams.append(k, String(item))
    } else if (v !== undefined && v !== null) {
      url.searchParams.set(k, String(v))
    }
  }
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  // Calls to the languid service count the tries it didn't answer (src/client-retry.ts); PDS calls pass no ledger.
  const res = await timedPds(() => tracked(
    opts.ledger,
    nsid,
    (retry) => {
      const headers: Headers = { ...opts.headers, ...retry }
      if (opts.body !== undefined) headers['content-type'] = 'application/json'
      // A query whose connection dropped before any answer is tried again (src/atproto/read-retry.ts); never a POST.
      return retryRead(method, () => fetch(url, { method, headers, signal: opts.signal, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined }), { signal: opts.signal })
    },
    (r) => r.status,
  ))
  const text = await res.text()
  let data: any = {}
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: plainMessage(text) }
    }
  }
  if (!res.ok) throw withRetryAfter(new XrpcError(nsid, res.status, data.error, data.message), res.headers, res.url)
  return data as T
}

/**
 * A body that isn't JSON, as one short line: an HTML error page (a proxy's 502) becomes its title, or its text with the
 * tags taken out, so the page itself never ends up in an error message or a tool result.
 */
export function plainMessage(text: string): string {
  if (!/^\s*</.test(text)) return text
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]
  const plain = (title ?? text.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim()
  return plain.length > 160 ? `${plain.slice(0, 159)}…` : plain
}

/**
 * Whether a PDS refused a password session on a space method because its Spaces take only OAuth: vlpds answers
 * 403 InsufficientScope (its Spaces docs: "Password session (createSession): 403 InsufficientScope"), and a
 * PDS with an OAuth-only account switch 401 OAuthRequired.
 */
export function refusesPasswordSessions(e: unknown): boolean {
  return e instanceof XrpcError && ((e.status === 403 && e.error === 'InsufficientScope') || (e.status === 401 && e.error === 'OAuthRequired'))
}

/**
 * How the service acts as an agent on its PDS: a password session (an agent account this installation
 * made), or the OAuth session of an account that runs itself as an agent (src/oauth.ts). The store,
 * harness and telemetry take either.
 */
export interface AgentSession {
  readonly did: string
  // biome-ignore lint/suspicious/noExplicitAny: as Session.call: callers read PDS answers loosely
  call<T = any>(nsid: string, opts?: { params?: Record<string, unknown>; body?: unknown; method?: 'GET' | 'POST'; headers?: Headers; signal?: AbortSignal }): Promise<T>
  /** Upload raw bytes (com.atproto.repo.uploadBlob): the body is the bytes, not JSON. */
  // biome-ignore lint/suspicious/noExplicitAny: as Session.upload
  upload<T = any>(nsid: string, data: Uint8Array, contentType: string): Promise<T>
  /** A query that answers with bytes (com.atproto.space.getBlob), and their content type. */
  download(nsid: string, params: Record<string, string>): Promise<{ data: Buffer; contentType: string }>
}

export interface SessionData {
  did: string
  handle: string
  accessJwt: string
  refreshJwt: string
}

/**
 * How long a password login is reused by a later Session.reuse for the same account: the PDS
 * checks a password with scrypt, about a third of a second of its CPU, and a store load, a migration or a test
 * signed the same account in again and again (28 times in one test file, 10 of its 16 seconds, 2026-12-15).
 *
 * Only for accounts whose password only Languid holds and changes (agents, the ops and training accounts, an
 * owner made on this PDS), through Session.reuse in src/manager.ts. Session.login, which every sign-in and every
 * check of a credential uses, never reuses: a password changed or an app password revoked elsewhere must fail there. Per process and bounded. Keyed by an HMAC of service, identifier and password under a secret made at start, so
 * no password is kept; a different password is a different key, and two accounts never share an entry. An entry
 * goes when its account's password is set (setAccountPassword calls forgetLogins), when a session from it fails
 * to refresh, and after LOGIN_REUSE_MS.
 */
const LOGIN_REUSE_MS = 5 * 60_000
const LOGIN_MAX = 256
const loginSecret = randomBytes(32)
const logins = new Map<string, { at: number; did?: string; data: Promise<SessionData> }>()

/** Forget reusable logins for an account: its password changed, or its sign-ins were ended. */
export function forgetLogins(did: string) {
  for (const [k, v] of logins) if (v.did === did) logins.delete(k)
}

/** A password session against a PDS, with transparent token refresh. */
export class Session implements AgentSession {
  service: string
  data: SessionData

  constructor(service: string, data: SessionData) {
    this.service = service
    this.data = data
  }

  get did() {
    return this.data.did
  }

  /** A fresh password sign-in, always asked of the PDS: the only way to find out whether a credential is valid. */
  static async login(service: string, identifier: string, password: string) {
    return new Session(service, await xrpc<SessionData>(service, 'com.atproto.server.createSession', { body: { identifier, password } }))
  }

  /**
   * A session for an account whose password only Languid holds and changes, to act as it: a login made in the last
   * few minutes with the same password is reused (LOGIN_REUSE_MS). Never for checking a credential; that's login().
   * test/session-login-cache.test.ts keeps its callers to src/manager.ts.
   */
  static async reuse(service: string, identifier: string, password: string) {
    const key = createHmac('sha256', loginSecret).update(`${service}\n${identifier}\n${password}`).digest('base64url')
    const now = Date.now()
    for (const [k, v] of logins) if (now - v.at >= LOGIN_REUSE_MS) logins.delete(k)
    let hit = logins.get(key)
    if (!hit) {
      while (logins.size >= LOGIN_MAX) logins.delete(logins.keys().next().value as string)
      const entry: { at: number; did?: string; data: Promise<SessionData> } = {
        at: now,
        data: xrpc<SessionData>(service, 'com.atproto.server.createSession', { body: { identifier, password } }),
      }
      hit = entry
      logins.set(key, entry)
    }
    const entry = hit
    const data = await entry.data.then(
      (d) => {
        entry.did = d.did
        return d
      },
      (e: unknown) => {
        // A failed login isn't reused: the next call asks the PDS again.
        if (logins.get(key) === entry) logins.delete(key)
        throw e
      },
    )
    return new Session(service, { ...data })
  }

  private async refresh() {
    try {
      this.data = await xrpc<SessionData>(this.service, 'com.atproto.server.refreshSession', {
        method: 'POST',
        headers: { authorization: `Bearer ${this.data.refreshJwt}` },
      })
    } catch (e) {
      // Its sign-in ended (a password set, a revoked token): no later login reuses it.
      forgetLogins(this.data.did)
      throw e
    }
  }

  /** A call with an access token, refreshed once if it has expired. */
  private async authed<T>(run: (token: string) => Promise<T>): Promise<T> {
    try {
      return await run(this.data.accessJwt)
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'ExpiredToken' || e.status === 401) && this.data.refreshJwt) {
        await this.refresh()
        return run(this.data.accessJwt)
      }
      throw e
    }
  }

  /** Upload raw bytes (com.atproto.repo.uploadBlob): the body is the bytes, not JSON. */
  async upload<T = any>(nsid: string, data: Uint8Array, contentType: string): Promise<T> {
    return this.authed(async (token) => {
      const res = await timedPds(() => fetch(new URL(`/xrpc/${nsid}`, this.service), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
        body: data as BodyInit,
      }))
      const out: any = await res.json().catch(() => ({}))
      if (!res.ok) throw withRetryAfter(new XrpcError(nsid, res.status, out.error, out.message), res.headers, res.url)
      return out as T
    })
  }

  /** A query that answers with bytes (com.atproto.space.getBlob), and their content type. */
  async download(nsid: string, params: Record<string, string>): Promise<{ data: Buffer; contentType: string }> {
    params = spaceArgsInForm(nsid, { params }).params
    return this.authed(async (token) => {
      const res = await timedPds(() => retryRead('GET', () => fetch(`${new URL(`/xrpc/${nsid}`, this.service)}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } })))
      if (!res.ok) {
        const err: any = await res.json().catch(() => ({}))
        throw new XrpcError(nsid, res.status, err.error, err.message)
      }
      return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
    })
  }

  async call<T = any>(nsid: string, opts: { params?: Record<string, unknown>; body?: unknown; method?: 'GET' | 'POST'; headers?: Headers; signal?: AbortSignal } = {}): Promise<T> {
    const run = () =>
      xrpc<T>(this.service, nsid, { ...opts, headers: { ...opts.headers, authorization: `Bearer ${this.data.accessJwt}` } })
    try {
      return await run()
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'ExpiredToken' || e.status === 401) && this.data.refreshJwt) {
        await this.refresh()
        return run()
      }
      throw e
    }
  }
}
