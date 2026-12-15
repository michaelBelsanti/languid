// Background work waits here while the host is short of CPU (2026-12-10). The hosted service runs on a
// shared Fly CPU: once its average use passes the 6.25% baseline, the burst credit runs out and Fly
// takes most of the core back (steal), so every page waits behind whatever is running. A training
// evaluation of Void (three eval trials at once, in this process) did that: 92% steal, health
// checks failing and pages taking seconds. Evals and episode scoring call cpuRoom() before each trial
// and wait, a few seconds at a time, until the host is neither stolen from nor busy, so requests go first.
//
// Only on the hosted service (FLY_APP_NAME set): a laptop or a self-host has its own CPU, and tests
// never wait.

import fs from 'node:fs'
import { cpuShare, parseProcStat } from './health.ts'
import { processEnv } from './config.ts'

/** Wait while more of the CPU than this was stolen over the last sample. */
export const STEAL_PCT = 25
/** Wait while the process's own use (user + system) was above this. */
export const BUSY_PCT = 50
const SAMPLE_MS = 2_000
const RETRY_MS = 10_000
/** Never hold one piece of background work back longer than this: a stuck host shouldn't hang it forever. */
const MAX_WAIT_MS = 30 * 60_000

const read = () => {
  try {
    return parseProcStat(fs.readFileSync('/proc/stat', 'utf8'))
  } catch {
    return undefined
  }
}

/** Busy and steal over the next `ms`, or undefined where there's no /proc/stat. */
async function sample(ms: number) {
  const a = read()
  if (!a) return undefined
  await new Promise((r) => setTimeout(r, ms))
  const b = read()
  return b ? cpuShare(a, b) : undefined
}

/** Whether a sample leaves room for background work. */
export const roomIn = (s: { userSysPct: number; stealPct: number } | undefined) => !s || (s.stealPct <= STEAL_PCT && s.userSysPct <= BUSY_PCT)

let waiting: Promise<void> | undefined

/**
 * Resolves once the host has CPU to spare. Callers waiting at once share one wait. A no-op off the
 * hosted service.
 */
export function cpuRoom(env: NodeJS.ProcessEnv = processEnv()): Promise<void> {
  if (!env.FLY_APP_NAME) return Promise.resolve()
  waiting ??= (async () => {
    const start = Date.now()
    let said = false
    try {
      while (Date.now() - start < MAX_WAIT_MS) {
        const s = await sample(SAMPLE_MS)
        if (roomIn(s)) return
        if (!said) {
          said = true
          console.log(`background work waits for CPU: steal ${Math.round(s!.stealPct)}%, busy ${Math.round(s!.userSysPct)}%`)
        }
        await new Promise((r) => setTimeout(r, RETRY_MS))
      }
      console.log('background work goes ahead after waiting 30 minutes for CPU')
    } finally {
      waiting = undefined
    }
  })()
  return waiting
}
