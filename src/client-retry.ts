// Clients tell the service when they had trouble reaching it (docs/decisions.md, 2026-11-22).
//
// A request that fails without an answer (no connection, a timeout, or a 502/503/504 from the proxy)
// is counted. The next request that gets through carries:
//   Languid-Attempt: <n>                          this is the n-th try since the last answer
//   Languid-Retried: <attempts>;<wait ms>;<route>  attempts including this one, the wall time since the
//                                                  first failure, and the method that first failed
//   Languid-Client:  <kind>/<version> (<platform>)
// No arguments, bodies or content. The service logs an ops event (kind client-retry) for attempts > 1.
// The CLI keeps the count in a file, so a timeout that ended one command is reported by the next.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

export const ATTEMPT_HEADER = 'languid-attempt'
export const RETRIED_HEADER = 'languid-retried'
export const CLIENT_HEADER = 'languid-client'

/** Statuses that mean the service itself didn't answer (Fly's proxy did, or nothing did). */
export const UNANSWERED = new Set([502, 503, 504])

/** A report older than this is dropped: it no longer says anything about now. */
const STALE_MS = 24 * 3600_000
const MAX_ATTEMPTS = 10_000
const MAX_WAIT_MS = 7 * 24 * 3600_000

export interface Retried {
  attempts: number
  waitMs: number
  route?: string
}

interface Pending {
  failures: number
  firstAt: number
  route: string
}

const ROUTE = /^[A-Za-z0-9_.:/-]{1,120}$/

/** `Languid-Retried`, or undefined when it's malformed. */
export function parseRetried(header: unknown): Retried | undefined {
  if (typeof header !== 'string' || header.length > 200) return undefined
  const [a, w, route] = header.split(';').map((s) => s.trim())
  const attempts = Number(a)
  const waitMs = Number(w)
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > MAX_ATTEMPTS) return undefined
  if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > MAX_WAIT_MS) return undefined
  return { attempts, waitMs: Math.round(waitMs), ...(route && ROUTE.test(route) ? { route } : {}) }
}

/** `Languid-Client`: its kind, version and platform, each a short token, or undefined. */
export function parseClient(header: unknown): { kind: string; version?: string; platform?: string } | undefined {
  if (typeof header !== 'string' || header.length > 200) return undefined
  const m = /^([a-z][a-z0-9-]{0,19})(?:\/([A-Za-z0-9.+_-]{1,60}))?(?: \(([a-z0-9_-]{1,20})\))?$/.exec(header.trim())
  if (!m) return undefined
  return { kind: m[1], ...(m[2] ? { version: m[2] } : {}), ...(m[3] ? { platform: m[3] } : {}) }
}

export function clientLabel(kind: string, version?: string, platform: string = process.platform) {
  const v = version && /^[A-Za-z0-9.+_-]{1,60}$/.test(version) ? `/${version}` : ''
  return `${kind}${v} (${platform})`
}

/** One client's count of unanswered tries since the service last answered. */
export class RetryLedger {
  private pending?: Pending
  private file?: string
  private clock: () => number
  readonly client: string

  constructor(client: string, opts: { file?: string; clock?: () => number } = {}) {
    this.client = client
    this.file = opts.file
    this.clock = opts.clock ?? Date.now
    if (this.file) this.pending = this.read()
  }

  /** A try that got no answer. */
  failed(route: string) {
    const now = this.clock()
    if (!this.pending || now - this.pending.firstAt > STALE_MS) this.pending = { failures: 0, firstAt: now, route: ROUTE.test(route) ? route : 'other' }
    this.pending.failures++
    this.write()
  }

  /** The service answered a request that carried headers(): the run is over. */
  answered() {
    if (!this.pending) return
    this.pending = undefined
    this.write()
  }

  /** Headers for the next request. */
  headers(): Record<string, string> {
    const h: Record<string, string> = { [CLIENT_HEADER]: this.client }
    const p = this.pending
    if (!p) return h
    const attempts = p.failures + 1
    h[ATTEMPT_HEADER] = String(attempts)
    h[RETRIED_HEADER] = `${attempts};${Math.max(0, this.clock() - p.firstAt)};${p.route}`
    return h
  }

  /** Whether a failed fetch (or its HTTP status) means the service didn't answer. */
  static unanswered(error: unknown, status?: number): boolean {
    if (status !== undefined) return UNANSWERED.has(status)
    const name = (error as any)?.name
    if (name === 'AbortError') return false // the person stopped it
    return true // network errors, TimeoutError
  }

  private read(): Pending | undefined {
    try {
      const p = JSON.parse(fs.readFileSync(this.file!, 'utf8'))
      if (Number.isInteger(p?.failures) && p.failures > 0 && Number.isFinite(p?.firstAt) && typeof p?.route === 'string' && this.clock() - p.firstAt <= STALE_MS) return { failures: p.failures, firstAt: p.firstAt, route: p.route }
    } catch (e) {
      dropped("a client retry file that won't read: start with no retries pending", e)
    }
    return undefined
  }

  private write() {
    if (!this.file) return
    try {
      if (this.pending) {
        writeFileAtomic(this.file, JSON.stringify(this.pending), { mkdir: true })
      } else fs.rmSync(this.file, { force: true })
    } catch (e) {
      dropped("a client retry file that won't write: retries stay in memory", e)
    }
  }
}

/** Run one request to the service through `ledger`: headers in, outcome counted. */
export async function tracked<T>(ledger: RetryLedger | undefined, route: string, run: (headers: Record<string, string>) => Promise<T>, statusOf: (r: T) => number | undefined = () => undefined): Promise<T> {
  if (!ledger) return run({})
  let result: T
  try {
    result = await run(ledger.headers())
  } catch (e: any) {
    const status = typeof e?.status === 'number' ? e.status : undefined
    if (RetryLedger.unanswered(e, status)) ledger.failed(route)
    else if (status !== undefined) ledger.answered()
    throw e
  }
  const status = statusOf(result)
  if (status !== undefined && UNANSWERED.has(status)) ledger.failed(route)
  else ledger.answered()
  return result
}

let cli: RetryLedger | null | undefined
/**
 * The ledger LanguidClient uses, kept in `<home>/retries.json` across commands. Only a client process
 * has one: src/main.ts sets LANGUID_CLIENT_KIND (and the version) at startup, and `languid chat`
 * passes them on to pi. The service sets neither.
 */
export function cliLedger(): RetryLedger | undefined {
  if (cli !== undefined) return cli ?? undefined
  const kind = getEnv('LANGUID_CLIENT_KIND')
  if (!kind || !/^[a-z][a-z0-9-]{0,19}$/.test(kind)) {
    cli = null
    return undefined
  }
  const home = getEnv('LANGUID_HOME') ?? path.join(os.homedir(), '.languid')
  cli = new RetryLedger(clientLabel(kind, getEnv('LANGUID_CLIENT_VERSION')), { file: path.join(home, 'retries.json') })
  return cli
}
