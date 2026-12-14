// Model steps on remote workers (docs/work.md, "Remote steps"): the service hands a step's model
// call to a worker on Modal instead of making it in its own process. Everything around the call stays
// here: the transcript is compiled here, the provider's auth is resolved here (so an owner's keys and
// ChatGPT sign-in never leave this process except as the one request's credentials), every wrapper of
// the call (metering, strict tools) runs here, and the reply is written here. The worker only runs
// `advance()` (src/step.ts) on what it's handed and posts the message back.
//
// Workers pull: `claim` long-polls for a step and leases it (src/leases.ts), `complete` posts the
// reply. Nothing waits on a worker for long: a step not claimed within CLAIM_WAIT_MS, or whose worker
// lapsed, runs in-process as before. Running a model step twice costs time and never a wrong write,
// since nothing is written until the step completes. Tool calls never go to these workers.
//
// Off unless LANGUID_REMOTE_STEPS=modal and LANGUID_STEP_SECRET are set. Only calls marked with
// REMOTE_OK go remote: every agent step (chat turns, task threads, subagents, Machine runs, schedule
// wakeups) and compaction and titles. A `now` step (someone is watching) streams its text back in
// small batches, and goes remote only when a worker is already polling, so nobody waits out a cold
// start: otherwise it runs here and a worker starts for the steps after it. A `soon` step waits for a
// worker, up to CLAIM_WAIT_MS.

import crypto from 'node:crypto'
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Context, type Model, type Models, type ModelsSimpleStreamOptions } from '@earendil-works/pi-ai'
import { Leases } from './leases.ts'

/** The option a caller sets on a model call that may run on a remote worker: its latency. Stripped before the call. */
export const REMOTE_OK = 'languidRemoteOk'
export type RemoteLatency = 'now' | 'soon'
/** How long a step waits to be claimed before it runs in-process. Covers a cold start. */
export const CLAIM_WAIT_MS = 45_000
/** How long a worker holds a step. A step past it runs again (in-process). */
export const LEASE_MS = 10 * 60_000
/** The longest one claim waits for a step before answering empty. */
export const POLL_MS = 20_000
/** How long steps run in-process after a worker failed to start. */
export const PAUSE_MS = 5 * 60_000
/** How long a `now` step waits for the polling worker it was handed to (it only goes to one that's polling). */
export const NOW_CLAIM_WAIT_MS = 5_000
/** Steps one worker runs at once: they mostly wait on the provider. */
export const WORKER_SLOTS = 16

/** What a worker gets: everything `advance()` needs, with auth already resolved. Plain JSON. */
export interface StepJob {
  model: Model<Api>
  context: Context
  /** Provider options without callbacks or signals: apiKey, headers, env, maxTokens, reasoning, transport… */
  options: Record<string, unknown>
  /** Send the stream's events back as they come (`events`), not only the reply. */
  stream?: boolean
}

/** A streamed event as a worker sends it: `partial` left out, except on `start`. */
export type WireEvent = { type: string; [k: string]: unknown }

interface Pending {
  id: string
  job: StepJob
  queuedAt: number
  resolve: (message: AssistantMessage) => void
  /** Run it here instead: unclaimed too long, or its worker lapsed. */
  local: () => void
  timer?: NodeJS.Timeout
  lease?: string
  /** Where a streamed step's events go. */
  onEvent?: (e: WireEvent) => void
}

export interface RemoteStepsOptions {
  /** Start a worker (Modal Function spawn). Errors are logged and the step runs in-process. */
  spawn: () => Promise<void>
  log?: (msg: string) => void
  claimWaitMs?: number
  leaseMs?: number
  now?: () => number
}

/** Option values that can't cross to a worker: functions, signals, sockets. */
function plain(options: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(options)) {
    if (k === REMOTE_OK || k === 'signal' || k === 'fetch' || k === 'telemetry' || typeof v === 'function') continue
    if (v !== undefined) out[k] = v
  }
  return JSON.parse(JSON.stringify(out))
}

export class RemoteSteps {
  private queue: Pending[] = []
  private byLease = new Map<string, Pending>()
  private leases: Leases
  private waiters: Array<(p: Pending | undefined) => void> = []
  /** Workers seen recently, by id, with when they last polled. */
  private workers = new Map<string, { seenAt: number }>()
  private spawning?: Promise<void>
  /** After a failed spawn, steps run here until then. */
  private pausedUntil = 0
  private lastSpawn = 0
  private lastPoll = 0
  private opts: RemoteStepsOptions
  private now: () => number
  readonly stats = { remote: 0, local: 0, spawns: 0, spawnFailures: 0, restarted: 0 }

  constructor(opts: RemoteStepsOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
    this.leases = new Leases(this.now)
  }

  /**
   * Wrap a Models (pi's runtime) so a streamSimple call marked REMOTE_OK runs on a worker. Every other
   * call, and every call when no worker claims in time, goes to `models` unchanged.
   */
  wrap<T extends Models>(models: T): T {
    return new Proxy(models, {
      get: (target, prop) => {
        const v = Reflect.get(target, prop, target)
        if (prop !== 'streamSimple' || typeof v !== 'function') return v
        return (model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions) => {
          if (!(options as Record<string, unknown> | undefined)?.[REMOTE_OK]) return v.call(target, model, context, options)
          // An owner's own server (custom-endpoints.ts) is only ever called from the host, through its
          // guarded fetch: a worker would call the owner's URL unchecked. The prefix is CUSTOM_PREFIX's.
          if (model?.provider?.startsWith('custom-')) {
            const { [REMOTE_OK]: _, ...rest } = options as Record<string, unknown>
            this.stats.local++
            return v.call(target, model, context, rest)
          }
          if (this.now() < this.pausedUntil) {
            const { [REMOTE_OK]: _, ...rest } = options as Record<string, unknown>
            this.stats.local++
            return v.call(target, model, context, rest)
          }
          const { [REMOTE_OK]: latency, ...rest } = options as Record<string, unknown>
          return this.stream(target, model, context, rest as ModelsSimpleStreamOptions, latency === 'now' ? 'now' : 'soon')
        }
      },
    })
  }

  /** A pi event stream whose message comes from a worker, or from `models` if none takes it. */
  private stream(models: Models, model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions, latency: RemoteLatency) {
    const out = createAssistantMessageEventStream()
    const signal = options.signal
    const local = () => {
      this.stats.local++
      pipe(models.streamSimple(model, context, options))
    }
    let start: AssistantMessage | undefined
    let forwarded = false
    const onEvent = (e: WireEvent) => {
      if (e.type === 'done' || e.type === 'error') return
      if (e.type === 'start') start = e.partial as AssistantMessage
      forwarded = true
      out.push({ ...e, partial: start ?? failed(model, '') } as AssistantMessageEvent)
    }
    const pipe = (s: AsyncIterable<AssistantMessageEvent>) => {
      void (async () => {
        try {
          for await (const e of s) out.push(e)
        } catch (e) {
          out.push({ type: 'error', reason: 'error', error: failed(model, e) })
        }
        out.end()
      })()
    }
    // Someone is watching: no waiting for a cold worker. Run here, and have one ready for the next step.
    if (latency === 'now' && !this.waiters.length) {
      local()
      this.ensureWorker()
      return out
    }
    void (async () => {
      let job: StepJob
      try {
        // Auth resolved here: the request's own credentials, as pi's runtime would use them.
        const auth = await models.getAuth(model, { apiKey: options.apiKey, env: options.env, signal })
        if (!auth) return local()
        const requestModel = auth.auth.baseUrl ? { ...model, baseUrl: auth.auth.baseUrl } : model
        let headers = { ...(auth.auth.headers ?? {}), ...(options.headers ?? {}) }
        if (typeof options.transformHeaders === 'function') headers = await options.transformHeaders(headers)
        const env = auth.env || options.env ? { ...(auth.env ?? {}), ...(options.env ?? {}) } : undefined
        job = {
          model: JSON.parse(JSON.stringify(requestModel)),
          context: JSON.parse(JSON.stringify(context)),
          options: plain({ ...options, apiKey: options.apiKey ?? auth.auth.apiKey, headers, ...(env ? { env } : {}) }),
          ...(latency === 'now' ? { stream: true } : {}),
        }
      } catch (e) {
        this.opts.log?.(`remote step: preparing failed, running here: ${errorText(e)}`)
        return local()
      }
      let message: AssistantMessage | undefined
      try {
        message = await this.submit(job, signal, latency === 'now' ? onEvent : undefined, latency === 'now' ? NOW_CLAIM_WAIT_MS : undefined)
      } catch (e) {
        out.push({ type: 'error', reason: 'aborted', error: { ...failed(model, e), stopReason: 'aborted' } })
        return out.end()
      }
      if (message === undefined && forwarded) {
        // The worker stopped partway (gone, or it couldn't reach the service): the step runs again here, from its
        // start. Its own `start` event tells a listener to drop the text streamed so far (harness onTextReset).
        this.stats.restarted++
        this.opts.log?.('remote step: the worker stopped partway through the reply, running it again here')
        return local()
      }
      if (message === undefined) return local()
      this.stats.remote++
      const reason = message.stopReason
      if (reason === 'error' || reason === 'aborted') out.push({ type: 'error', reason, error: message })
      else if (reason === 'pending') out.push({ type: 'error', reason: 'error', error: failed(model, new Error('the worker returned an unfinished reply')) })
      else out.push({ type: 'done', reason, message })
      out.end()
    })()
    return out
  }

  /**
   * Queue a job for a worker. Resolves with the reply, or undefined when it should run here instead
   * (unclaimed in time, or its worker lapsed). Rejects only when `signal` aborts.
   */
  submit(job: StepJob, signal?: AbortSignal, onEvent?: (e: WireEvent) => void, claimWaitMs = this.opts.claimWaitMs ?? CLAIM_WAIT_MS): Promise<AssistantMessage | undefined> {
    return new Promise((resolve, reject) => {
      const p: Pending = {
        id: crypto.randomUUID(),
        job,
        onEvent,
        queuedAt: this.now(),
        resolve: (m) => {
          this.forget(p)
          resolve(m)
        },
        local: () => {
          this.forget(p)
          resolve(undefined)
        },
      }
      if (signal?.aborted) return reject(signal.reason)
      signal?.addEventListener('abort', () => {
        this.forget(p)
        reject(signal.reason)
      }, { once: true })
      p.timer = setTimeout(() => {
        if (!p.lease) {
          // A worker was started and never asked for work (it crashed on start): stop sending steps
          // its way for a while, so each one doesn't wait out the timeout.
          const silent = this.lastSpawn && this.lastPoll < this.lastSpawn
          this.opts.log?.(`remote step: not claimed in ${Math.round(claimWaitMs / 1000)}s, running here${silent ? `; no worker has polled since the last start, pausing remote steps for ${PAUSE_MS / 60_000} minutes` : ''}`)
          if (silent) this.pausedUntil = this.now() + PAUSE_MS
        }
        p.local()
      }, claimWaitMs)
      p.timer.unref?.()
      const waiter = this.waiters.shift()
      if (waiter) return waiter(p)
      this.queue.push(p)
      this.ensureWorker()
    })
  }

  private forget(p: Pending) {
    clearTimeout(p.timer)
    this.queue = this.queue.filter((q) => q !== p)
    if (p.lease) {
      this.leases.release(p.lease)
      this.byLease.delete(p.lease)
    }
    p.resolve = noop
    p.local = noop
  }

  /** Start a worker unless one polled lately with room to spare. At most one spawn every 5 seconds. */
  private ensureWorker() {
    const t = this.now()
    for (const [id, w] of this.workers) if (t - w.seenAt > POLL_MS + 10_000) this.workers.delete(id)
    const live = this.workers.size
    const busy = this.byLease.size + this.queue.length
    if (live && busy <= live * WORKER_SLOTS) return
    if (this.spawning || t - this.lastSpawn < 5_000) return
    this.lastSpawn = t
    this.stats.spawns++
    this.opts.log?.(`remote step: starting a worker (${busy} waiting or running)`)
    this.spawning = this.opts.spawn()
      .catch((e) => {
        this.stats.spawnFailures++
        this.opts.log?.(`remote step: starting a worker failed, running steps here for ${PAUSE_MS / 60_000} minutes: ${errorText(e)}`)
        // Don't make steps wait out the claim timeout for a worker that isn't coming.
        this.pausedUntil = this.now() + PAUSE_MS
        if (!this.workers.size) for (const p of [...this.queue]) p.local()
      })
      .finally(() => {
        this.spawning = undefined
      })
  }

  /** A worker asks for a step: the oldest queued, leased to it. Waits up to `waitMs` for one. */
  async claim(worker: string, waitMs = POLL_MS, signal?: AbortSignal): Promise<{ lease: string; job: StepJob } | undefined> {
    this.workers.set(worker, { seenAt: this.now() })
    this.lastPoll = this.now()
    const take = (p: Pending) => {
      const lease = this.leases.claim(p.id, worker, p.id, this.opts.leaseMs ?? LEASE_MS)!
      p.lease = lease.id
      this.byLease.set(lease.id, p)
      // The worker has it now: past the lease, it runs here.
      clearTimeout(p.timer)
      p.timer = setTimeout(() => {
        this.opts.log?.(`remote step: worker ${worker} lapsed, running here`)
        p.local()
      }, this.opts.leaseMs ?? LEASE_MS)
      p.timer.unref?.()
      return { lease: lease.id, job: p.job }
    }
    const next = this.queue.shift()
    if (next) return take(next)
    if (waitMs <= 0 || signal?.aborted) return undefined
    return new Promise((resolve) => {
      const done = (p: Pending | undefined) => {
        clearTimeout(timer)
        this.waiters = this.waiters.filter((w) => w !== done)
        this.workers.set(worker, { seenAt: this.now() })
        resolve(p ? take(p) : undefined)
      }
      const timer = setTimeout(() => done(undefined), waitMs)
      signal?.addEventListener('abort', () => {
        // A worker gone mid-poll: hand nothing to it.
        if (this.waiters.includes(done)) done(undefined)
      }, { once: true })
      this.waiters.push(done)
    })
  }

  /**
   * A streamed step's events so far, in order. False if the lease is gone (aborted, lapsed): the
   * worker stops the call.
   */
  events(lease: string, events: unknown): boolean {
    const p = this.byLease.get(lease)
    if (!p) return false
    if (Array.isArray(events) && p.onEvent) for (const e of events) if (e && typeof e === 'object' && typeof (e as WireEvent).type === 'string') p.onEvent(e as WireEvent)
    return true
  }

  /** A worker's reply. False if the lease is unknown or lapsed (the step ran or will run elsewhere). */
  complete(lease: string, message: unknown, events?: unknown): boolean {
    const p = this.byLease.get(lease)
    if (!p) return false
    if (events !== undefined) this.events(lease, events)
    if (!isReply(message)) {
      this.opts.log?.('remote step: worker sent something other than a reply, running here')
      p.local()
      return false
    }
    const r = this.leases.complete(lease, p.id)
    if (typeof r === 'string') return false
    p.lease = undefined
    this.byLease.delete(lease)
    this.opts.log?.(`remote step: ${message.stopReason} from ${r.worker} after ${((this.now() - p.queuedAt) / 1000).toFixed(1)}s`)
    p.resolve(message)
    return true
  }

  /** A worker couldn't run the step (not a model error, which comes back as a message): run it here. */
  fail(lease: string, reason: string): boolean {
    const p = this.byLease.get(lease)
    if (!p) return false
    this.opts.log?.(`remote step: worker failed, running here: ${reason.slice(0, 300)}`)
    p.local()
    return true
  }

  /** Queued and leased steps, and live workers, for ops. */
  status() {
    return { queued: this.queue.length, leased: this.byLease.size, workers: this.workers.size, ...this.stats }
  }
}

const noop = () => undefined
/** An assistant message, as far as the service relies on its shape. */
function isReply(m: unknown): m is AssistantMessage {
  const r = m as Partial<AssistantMessage> | null
  return !!r && typeof r === 'object' && r.role === 'assistant' && Array.isArray(r.content) && typeof r.stopReason === 'string'
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function failed(model: Model<Api>, e: unknown): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason: 'error',
    errorMessage: errorText(e),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  }
}

/** The Modal app and function that run step workers (infra/modal/steps.py). */
export const MODAL_STEPS_APP = 'languid-steps'
export const MODAL_STEPS_FUNCTION = 'work'

/** Spawns one step worker on Modal per call. Needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET. */
export function spawnModalStepWorker(): () => Promise<void> {
  let fn: Promise<{ spawn(args?: unknown[]): Promise<unknown> }> | undefined
  return async () => {
    fn ??= import('modal').then(({ ModalClient }) => new ModalClient().functions.fromName(MODAL_STEPS_APP, MODAL_STEPS_FUNCTION))
    try {
      await (await fn).spawn([])
    } catch (e) {
      fn = undefined
      throw e
    }
  }
}

/** The bearer secret workers present, compared in constant time. */
export function workerAuthorized(header: string | undefined, secret: string | undefined): boolean {
  if (!secret) return false
  const token = (header ?? '').replace(/^Bearer /, '')
  const a = Buffer.from(token)
  const b = Buffer.from(secret)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
