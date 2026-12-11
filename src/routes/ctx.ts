// What page handlers outside server.ts get from createService: its state, sign-in and the helpers
// every page uses. Built once in createService; each route module takes it (and, explicitly, any
// feature state of its own) and returns the routes it serves.
import type http from 'node:http'
import type { LimitName } from '../limits.ts'
import type { Logins, Page } from '../oauth.ts'
import type { ServeOptions } from '../server.ts'
import type { StateReader } from '../state-access.ts'
import type { SessionEntry, State } from '../state.ts'

/** A browser's signed-in session: its state key and token, and the session itself. */
export type WebSession = SessionEntry & { key: string; token: string }

export interface PageCtx {
  opts: ServeOptions
  /** A fresh, private copy of the state, for read-modify-write paths only. */
  readState: () => State
  peekState: () => State
  /** Typed read-only accessors (src/state-access.ts): for every read that doesn't write back. */
  reads: StateReader
  log: (line: string) => void
  /** Web sign-in, when this service has an origin; read when a request comes in. */
  readonly logins: Logins | undefined
  signIn: { origin: string } | { reason: string }
  webSession: (cookieHeader: string | undefined) => WebSession | undefined
  /** The signed-in owner for a page after the page limit, or undefined once it has answered (429 or a 303 to /). */
  signedInPage: (req: http.IncomingMessage, res: http.ServerResponse, ip: string, withOrigin?: boolean) => WebSession | undefined
  limit: (name: LimitName, key: string) => number
  pageLimit: (ip: string, who: { did: string } | undefined) => number
  tooMany: (res: http.ServerResponse, retry: number, message?: string) => void
  readText: (req: http.IncomingMessage, max: number) => Promise<string>
  /** A JSON body ({} when empty); a 400 InvalidRequest when it isn't JSON. */
  readJson: (req: http.IncomingMessage, max: number) => Promise<Record<string, unknown>>
  /** Body size limits, as server.ts's MAX_BODY. */
  maxBody: { register: number; runner: number; owner: number; chat: number }
  writePage: (req: http.IncomingMessage, res: http.ServerResponse, p: Page) => void
  seeOther: (res: http.ServerResponse, location: string) => void
  sendJson: (res: http.ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  issueNotice: (did: string, path: string, kind: 'done' | 'error' | 'deleted', text: string) => void
  takeNotice: (did: string, path: string, kind: 'done' | 'error' | 'deleted', text: string | null | undefined, consume?: boolean) => string | undefined
  seeOtherWithNotice: (res: http.ServerResponse, did: string, path: string, notice: { text: string; error?: boolean }, suffix?: string) => void
  /** The owner's time zone for a page. */
  zoneOf: (req: http.IncomingMessage, sent?: string | null) => string
  /** An agent's handle, or its name when it has none. */
  handleOf: (agent: string) => string
}

/** Narrow an unknown thrown value to its `.message` or `String(e)`. */
export const errMsg = (e: unknown): string => {
  if (e instanceof Error) return e.message
  if (e && typeof e === 'object' && 'message' in e && (e as { message?: unknown }).message !== undefined) return String((e as { message?: unknown }).message)
  return String(e)
}

/** Narrow an unknown thrown value's `.stack ?? e` for server logs. */
export const errStack = (e: unknown): unknown => (e instanceof Error ? (e.stack ?? e.message) : (e && typeof e === 'object' && 'stack' in e ? (e as { stack?: unknown }).stack ?? e : e))

/** Read a numeric status/retry field from an unknown thrown object. */
export const errNum = (e: unknown, key: 'status' | 'retryAfter'): number | undefined => {
  const v = e && typeof e === 'object' ? (e as Record<string, unknown>)[key] : undefined
  return typeof v === 'number' ? v : undefined
}

/** Read a string code/error field from an unknown thrown object. */
export const errStr = (e: unknown, key: 'code' | 'error'): string | undefined => {
  const v = e && typeof e === 'object' ? (e as Record<string, unknown>)[key] : undefined
  return typeof v === 'string' ? v : undefined
}

/**
 * One route: the requests it serves, and its handler. The dispatcher tries these in order before its
 * if-chain; a request no route matches (a path, or a method on it, that isn't the route's) goes on to it.
 */
export interface Route {
  match: (url: URL, req: http.IncomingMessage) => boolean
  handle: (url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) => unknown
}
