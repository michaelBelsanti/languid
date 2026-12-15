// A failure the code means to drop, said in words: `catch (e) { dropped('a cached avatar that won't read', e) }`
// or `.catch((e) => dropped('…', e))`, in place of an empty or comment-only catch, which lint-ratchet's
// languid/silentCatch refuses in shipped code.
//
// Each reason is counted. On the service the ops log hears the first of each reason in an hour, at info
// level (kind dropped, with the count since), so a failure that was meant to be rare and harmless shows
// on /admin/logs when it stops being rare. Elsewhere (the CLI, a runner) it's only counted, and printed
// with LANGUID_DEBUG=1. Light on purpose: no imports, cheap enough for a loop.

import { getEnv } from './config.ts'

type Sink = (why: string, error: unknown, countSince: number) => void

const counts = new Map<string, number>()
const told = new Map<string, { at: number; count: number }>()
const HOUR = 60 * 60_000
let sink: Sink | undefined

export function dropped(why: string, error?: unknown): undefined {
  const n = (counts.get(why) ?? 0) + 1
  counts.set(why, n)
  if (getEnv('LANGUID_DEBUG') === '1') console.error(`dropped: ${why}${error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`}`)
  if (!sink) return undefined
  const last = told.get(why)
  const now = Date.now()
  if (last && now - last.at < HOUR) return undefined
  told.set(why, { at: now, count: n })
  try {
    sink(why, error, n - (last?.count ?? 0))
  } catch (e) {
    // A sink that throws must not turn a dropped failure into a thrown one.
    console.error(`dropped: the ops sink threw: ${e instanceof Error ? e.message : String(e)}`)
  }
  return undefined
}

/** Where the first of each reason in an hour goes: the service points it at its ops log. */
export function configureDropped(next: Sink | undefined) {
  sink = next
  told.clear()
}

/** How many times each reason dropped a failure since this process started. */
export function droppedCounts(): Record<string, number> {
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]))
}

/**
 * For a promise kept only to wait on (a write queue's tail, a lock's chain): `this.tail = next.catch(alreadyReported)`.
 * Whoever awaits `next` gets its failure; the stored copy only has to settle.
 */
export function alreadyReported(): undefined {
  return undefined
}
