// A remote step worker (src/remote-steps.ts): claims model steps from the service, runs each through
// `advance()` (src/step.ts) and posts the reply back. It holds no keys of its own: each step comes with
// its request's credentials, resolved by the service, and they live only as long as the call.
//
// Runs on Modal (infra/modal/steps.py) as `node src/step-worker.ts`, started by the service when steps
// are waiting. It stops once it has had nothing to do for IDLE_MS, so the container scales to zero.
// Imports only step.ts and pi, so the Modal image needs nothing else from the repo.
//
// Env: LANGUID_STEP_HOST (the service's origin), LANGUID_WORKER_TOKEN (this worker's own token, minted by the
// service when it spawned it; worker-token.ts). LANGUID_STEP_SECRET is read only when there is no token, from an
// older service.

import crypto from 'node:crypto'
import { streamSimple } from '@earendil-works/pi-ai/compat'
import { advance, directLane, StepError } from './step.ts'
import type { StepJob } from './remote-steps.ts'
import { getEnv } from './config.ts'

/** Idle time before the worker stops: long enough to carry a chat from one turn to the next. */
const IDLE_MS = Number(getEnv('LANGUID_STEP_IDLE_MS') ?? 120_000)
/** How often a streamed step's events go back to the service. */
const FLUSH_MS = 100
/** Stop taking steps after this long, so one container never runs for hours. */
const MAX_LIFE_MS = 25 * 60_000
/** Mirrors WORKER_SLOTS and LEASE_MS in remote-steps.ts. */
const SLOTS = 16
const STEP_TIMEOUT_MS = 9 * 60_000
/**
 * How long a streamed step keeps trying to send its events, and a finished one its reply, while the service doesn't
 * answer (a dropped socket, a restart): past it, the step is given up and the service's lease runs it again. Only a
 * LeaseGone answer stops it at once. On 2026-12-14 one failed events POST (UND_ERR_SOCKET) stopped a task's step,
 * which then waited out the 10-minute lease and failed "stopped partway through the reply".
 */
const SEND_PATIENCE_MS = Number(getEnv('LANGUID_STEP_SEND_PATIENCE_MS') ?? 60_000)
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** The service said the lease is gone: the step runs elsewhere, so stop. Anything else may pass. */
const leaseGone = (e: unknown) => (e as { status?: number })?.status === 409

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
    if (!res.ok) throw Object.assign(new Error(`${method}: ${res.status} ${(await res.text()).slice(0, 200)}`), { status: res.status })
    return res.json() as Promise<{ lease?: string; job?: StepJob }>
  }
  /** `call`, tried again with backoff while the service is unreachable or failing, up to SEND_PATIENCE_MS; never past a LeaseGone. */
  const patient = async (method: string, body: unknown, stop?: AbortSignal) => {
    const until = Date.now() + SEND_PATIENCE_MS
    for (let i = 0; ; i++) {
      try {
        return await call(method, body)
      } catch (e) {
        if (leaseGone(e) || stop?.aborted || Date.now() >= until) throw e
        log(`${method} failed, trying again: ${errorText(e)}`)
        await new Promise((r) => setTimeout(r, Math.min(5_000, 250 * 2 ** i)))
      }
    }
  }
  const lanes = [directLane({ streamSimple: o.stream ?? streamSimple }, 0)]
  const started = Date.now()
  let lastWork = Date.now()
  let ran = 0
  let failures = 0
  const inflight = new Set<Promise<void>>()

  const run = async (lease: string, job: StepJob) => {
    const { maxTokens, reasoning, ...options } = job.options ?? {}
    // The service drops a streamed step it no longer wants (the owner pressed stop): stop the call too.
    const stop = new AbortController()
    let pending: Record<string, unknown>[] = []
    let flushing: Promise<void> | undefined
    const flush = () => {
      if (flushing || !pending.length || stop.signal.aborted) return
      const batch = pending
      pending = []
      flushing = patient('events', { lease, events: batch }, stop.signal)
        .then(() => undefined, (e) => {
          log(`events ${leaseGone(e) ? 'refused' : 'not delivered'}, stopping the step: ${errorText(e)}`)
          stop.abort()
        })
        .finally(() => {
          flushing = undefined
        })
    }
    const ticker = job.stream ? setInterval(flush, FLUSH_MS) : undefined
    const onEvent = job.stream
      ? (e: Record<string, unknown>) => {
          if (e.type === 'done' || e.type === 'error') return
          // Each event carries the whole message so far; the service needs only the change.
          const { partial, ...rest } = e
          pending.push(e.type === 'start' ? { ...rest, partial } : rest)
        }
      : undefined
    let message: unknown
    try {
      const step = await advance(
        {
          thread: '',
          latency: 'soon',
          model: job.model,
          context: job.context,
          maxTokens: typeof maxTokens === 'number' ? maxTokens : undefined,
          reasoning: typeof reasoning === 'string' ? reasoning : undefined,
          options,
          signal: AbortSignal.any([AbortSignal.timeout(STEP_TIMEOUT_MS), stop.signal]),
          ...(onEvent ? { onEvent } : {}),
        },
        lanes,
        0,
      )
      message = step.message
    } catch (e) {
      clearInterval(ticker)
      if (stop.signal.aborted) return
      if (e instanceof StepError) message = e.output
      else {
        log(`step failed: ${errorText(e)}`)
        await patient('complete', { lease, error: errorText(e) }).catch((err) => log(`failure not reported: ${errorText(err)}`))
        return
      }
    }
    clearInterval(ticker)
    await flushing
    if (stop.signal.aborted) return
    try {
      await patient('complete', { lease, message, ...(pending.length ? { events: pending } : {}) })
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
  const host = getEnv('LANGUID_STEP_HOST')
  const secret = getEnv('LANGUID_WORKER_TOKEN') ?? getEnv('LANGUID_STEP_SECRET')
  if (!host || !secret) {
    console.error('LANGUID_STEP_HOST and LANGUID_WORKER_TOKEN are required')
    process.exit(2)
  }
  await work({ host: host.replace(/\/+$/, ''), secret })
}
