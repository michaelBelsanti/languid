// How long a request took and how many PDS calls it made, for its Server-Timing header. One counter per
// request, carried through awaits by AsyncLocalStorage; outside a request nothing is counted.

import { AsyncLocalStorage } from 'node:async_hooks'

export interface RequestTiming {
  start: number
  /** Outbound XRPC calls (to a PDS or anything else through xrpc()/Session/OAuth sessions). */
  pds: number
  /** Their summed wall time in ms; parallel calls overlap, so this can exceed the request's. */
  pdsMs: number
  /** Answers worked out once per request (requestMemo); only for requests that change nothing. */
  memo?: Map<string, Promise<unknown>>
}

const current = new AsyncLocalStorage<RequestTiming>()
/** How long into a request requestMemo reuses answers: a page renders well within it. */
const MEMO_MS = 10_000

/** Run `fn` as one request, counting its PDS calls. `readOnly` (a GET or HEAD) lets it reuse answers with requestMemo. */
export function timeRequest<T>(fn: () => T, readOnly = false): T {
  return current.run({ start: performance.now(), pds: 0, pdsMs: 0, ...(readOnly ? { memo: new Map() } : {}) }, fn)
}

/**
 * `fn()` once per read-only request for `key`, so a page that asks the same thing several times works it
 * out once. Anywhere else (a POST, which may change the answer midway, or outside a request) it just runs.
 * A failure isn't kept.
 */
export function requestMemo<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const t = current.getStore()
  const memo = t?.memo
  // Work a request started (a store loading, a timer) keeps its context after the page is sent: answer fresh then.
  if (!memo || performance.now() - t.start > MEMO_MS) return fn()
  const hit = memo.get(key)
  if (hit) return hit as Promise<T>
  const p = fn()
  memo.set(key, p)
  p.catch(() => memo.delete(key))
  return p
}

/** Count one outbound call that took since `start` (a performance.now() value). */
export function countPds(start: number) {
  const t = current.getStore()
  if (!t) return
  t.pds++
  t.pdsMs += performance.now() - start
}

/** Time an outbound call into the current request's counter. */
export async function timedPds<T>(fn: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try {
    return await fn()
  } finally {
    countPds(start)
  }
}

/** The Server-Timing value for the current request so far, or undefined outside one. */
export function serverTiming(): string | undefined {
  const t = current.getStore()
  if (!t) return undefined
  const app = (performance.now() - t.start).toFixed(1)
  return `app;dur=${app}, pds;desc="${t.pds} calls";dur=${t.pdsMs.toFixed(1)}`
}
