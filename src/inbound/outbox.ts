// Posting a reply: formatted for the app, split after formatting so no part is over its limit, plain
// text when the app refuses the formatting or the length, and waiting out a rate limit.

import type { Outlet, Place } from './types.ts'

/** An app's refusal: its HTTP status, and how long it asked us to wait (seconds) on a 429. */
export interface StatusError {
  status?: number
  retryAfter?: number
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Run `fn`, waiting out up to `tries - 1` rate limits (at most `maxWaitMs` each). */
export async function withRetry<T>(fn: () => Promise<T>, o: { tries?: number; maxWaitMs?: number; wait?: (ms: number) => Promise<unknown> } = {}): Promise<T> {
  const tries = o.tries ?? 3
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      const s = e as StatusError
      if (s?.status !== 429 || attempt >= tries) throw e
      const ms = Math.min(o.maxWaitMs ?? 30_000, Math.max(1000, (s.retryAfter ?? 2 ** attempt) * 1000))
      await (o.wait ?? sleep)(ms)
    }
  }
}

/** A part as sent, and the plain text it came from. */
export interface Part {
  raw: string
  text: string
}

/**
 * `text` in parts the app takes: split, formatted, and split again smaller wherever formatting made a
 * part too long. Undefined when no split fits (the caller sends plain text).
 */
export function fitParts(text: string, l: Outlet['limits']): Part[] | undefined {
  const format = l.format
  if (!format) return l.split(text, l.maxLen).map((p) => ({ raw: p, text: p }))
  const out: Part[] = []
  // Give up below a tenth of the limit (at most 200): past that, plain text reads better.
  const floor = Math.min(200, Math.floor(l.maxLen / 10))
  const go = (t: string, max: number): boolean => {
    for (const raw of l.split(t, max)) {
      const f = format(raw)
      if (f.length <= l.maxLen) out.push({ raw, text: f })
      else if (max > floor) {
        if (!go(raw, Math.floor(max * 0.6))) return false
      } else return false
    }
    return true
  }
  return go(text, l.maxLen) ? out : undefined
}

/** A refusal that plain text may get past: anything 4xx but a rate limit. */
const refused = (e: unknown) => {
  const s = (e as StatusError)?.status
  return typeof s === 'number' && s >= 400 && s < 500 && s !== 429
}

/** Post `text` in `place`: the first part replies to `replyTo`. Returns the last part posted. */
export async function sendText(outlet: Outlet, place: Place, text: string, o: { replyTo?: string; wait?: (ms: number) => Promise<unknown> } = {}): Promise<{ id?: string } | undefined> {
  const formatted = !!outlet.limits.format
  const parts = fitParts(text, outlet.limits)
  const plain = (t: string) => outlet.limits.split(t, outlet.limits.maxLen)
  let last: { id?: string } | undefined
  let first = true
  const post = async (t: string, f: boolean) => {
    const replyTo = first ? o.replyTo : undefined
    last = await withRetry(() => outlet.post(place, t, { ...(replyTo ? { replyTo } : {}), formatted: f }), { wait: o.wait })
    first = false
  }
  if (!parts) {
    for (const p of plain(text)) await post(p, false)
    return last
  }
  for (const p of parts) {
    try {
      await post(p.text, formatted)
    } catch (e) {
      if (!formatted || !refused(e)) throw e
      for (const q of plain(p.raw)) await post(q, false)
    }
  }
  return last
}
