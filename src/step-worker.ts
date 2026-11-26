// A remote step worker (src/remote-steps.ts): claims model steps from the service, runs each through
// `advance()` (src/step.ts) and posts the reply back. It holds no keys of its own: each step comes with
// its request's credentials, resolved by the service, and they live only as long as the call.
//
// Runs on Modal (infra/modal/steps.py) as `node src/step-worker.ts`, started by the service when steps
// are waiting. It stops once it has had nothing to do for IDLE_MS, so the container scales to zero.
// Imports only step.ts and pi, so the Modal image needs nothing else from the repo.
//
// Env: LANGUID_STEP_HOST (the service's origin), LANGUID_STEP_SECRET (the shared worker secret).

import crypto from 'node:crypto'
import { streamSimple } from '@earendil-works/pi-ai/compat'
import { advance, directLane, StepError } from './step.ts'
import type { StepJob } from './remote-steps.ts'

const IDLE_MS = Number(process.env.LANGUID_STEP_IDLE_MS ?? 30_000)
/** Stop taking steps after this long, so one container never runs for hours. */
const MAX_LIFE_MS = 25 * 60_000
/** Mirrors WORKER_SLOTS and LEASE_MS in remote-steps.ts. */
const SLOTS = 16
const STEP_TIMEOUT_MS = 9 * 60_000
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export interface WorkerOptions {
  host: string
  secret: string
  id?: string
  idleMs?: number
  /** Override the model call (tests). */
  stream?: typeof streamSimple
  log?: (msg: string) => void
}

/** Claim and run steps until idle. Resolves with how many steps it ran. */
export async function work(o: WorkerOptions): Promise<number> {
  const id = o.id ?? `modal-${crypto.randomUUID().slice(0, 8)}`
  const log = o.log ?? ((m: string) => console.log(`[step-worker ${id}] ${m}`))
  const call = async (method: string, body: unknown) => {
    const res = await fetch(`${o.host}/xrpc/ai.languid.step.${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${o.secret}` },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`${method}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    return res.json() as Promise<{ lease?: string; job?: StepJob }>
  }
  const lanes = [directLane({ streamSimple: o.stream ?? streamSimple }, 0)]
  const started = Date.now()
  let lastWork = Date.now()
  let ran = 0
  let failures = 0
  const inflight = new Set<Promise<void>>()

  const run = async (lease: string, job: StepJob) => {
    const { maxTokens, reasoning, ...options } = job.options ?? {}
    let message: unknown
    try {
      const step = await advance(
        { thread: '', latency: 'soon', model: job.model, context: job.context, maxTokens: typeof maxTokens === 'number' ? maxTokens : undefined, reasoning: typeof reasoning === 'string' ? reasoning : undefined, options, signal: AbortSignal.timeout(STEP_TIMEOUT_MS) },
        lanes,
        0,
      )
      message = step.message
    } catch (e) {
      if (e instanceof StepError) message = e.output
      else {
        log(`step failed: ${errorText(e)}`)
        await call('complete', { lease, error: errorText(e) }).catch((err) => log(`failure not reported: ${errorText(err)}`))
        return
      }
    }
    try {
      await call('complete', { lease, message })
      ran++
    } catch (e) {
      log(`complete refused: ${errorText(e)}`)
    }
  }

  while (Date.now() - started < MAX_LIFE_MS) {
    if (inflight.size >= SLOTS) {
      await Promise.race(inflight)
      continue
    }
    let claimed: { lease?: string; job?: StepJob }
    try {
      claimed = await call('claim', { worker: id })
      failures = 0
    } catch (e) {
      log(`claim failed: ${errorText(e)}`)
      if (++failures >= 5) break
      await new Promise((r) => setTimeout(r, 1000 * failures))
      continue
    }
    if (claimed.lease && claimed.job) {
      lastWork = Date.now()
      const p = run(claimed.lease, claimed.job).finally(() => {
        inflight.delete(p)
        lastWork = Date.now()
      })
      inflight.add(p)
      continue
    }
    if (!inflight.size && Date.now() - lastWork >= (o.idleMs ?? IDLE_MS)) break
  }
  await Promise.all(inflight)
  log(`stopping after ${ran} step(s), ${Math.round((Date.now() - started) / 1000)}s`)
  return ran
}

if (import.meta.main) {
  const host = process.env.LANGUID_STEP_HOST
  const secret = process.env.LANGUID_STEP_SECRET
  if (!host || !secret) {
    console.error('LANGUID_STEP_HOST and LANGUID_STEP_SECRET are required')
    process.exit(2)
  }
  await work({ host: host.replace(/\/+$/, ''), secret })
}
