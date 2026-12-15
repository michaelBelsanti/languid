// Eval trials and episode scoring on job workers (docs/work.md, "Remote jobs"; Cameron, 2026-12-10: "Phases 0 and 1,
// host signs"). A trial used to run in this process against a scratch space on the PDS: every record it wrote was a
// signed commit, every read a TLS round trip with gzip to inflate, and its scripts ran in QuickJS here. Void's
// three eval trials took 92% of the shared host CPU. Now a job worker (src/job-worker.ts, on Modal) runs the
// trial on an in-memory copy of the agent (src/memory-space.ts), and the service only:
//
// - hands over the job: the forked records, the case, the models it may call. No credentials, ever.
// - answers its calls under the job's lease: a model call (through this process's own Models, so auth, credit
//   checks, metering and remote steps all apply as before: an owner's key leaves only as one request's
//   credential, to a step worker), a judge's question, or a read the agent could make.
// - writes what comes back: the eval result, with its trajectory blob, in its own space. The worker writes nothing.
//
// Queue rows are pointers: an id, a kind and the payload the worker needs. Each claim returns a lease token, an HMAC
// over the job id, agent, space and expiry keyed by the worker secret. It dies with the lease: a finished, failed or
// lapsed job refuses it, and no token reaches another agent's job.
//
// Kinds: `trial` (one eval case, evals.ts runTrial), `score` (one episode replay, episodes.ts runEpisode) and `reply`
// (a trainer's rollout scored against one episode, ai.languid.train.scoreReply). Model
// steps keep their own queue (src/remote-steps.ts). Off unless LANGUID_REMOTE_STEPS=modal: then trials and scores
// wait for a worker, and run here (after cpuRoom) only when none takes them or one fails.

import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import type { Api, AssistantMessage, Context, Model, Models } from '@earendil-works/pi-ai'

export type JobKind = 'trial' | 'score' | 'reply' | 'fetch'
export const JOB_KINDS: readonly JobKind[] = ['trial', 'score', 'reply', 'fetch']
/** Kinds that mostly wait on the network (a replay, a trainer's reward): many share a worker. */
export const LIGHT_KINDS: ReadonlySet<JobKind> = new Set(['score', 'reply', 'fetch'])

/** How long a job waits to be claimed before it runs here. Covers a cold start of the job image. */
export const JOB_CLAIM_WAIT_MS = 3 * 60_000
/** How long a worker holds a job. A trial runs at most 300 seconds a step; a few steps, then it lapses. */
export const JOB_LEASE_MS = 30 * 60_000
/** The longest one claim or one call waits before answering. */
export const JOB_POLL_MS = 20_000
/** Trials one worker runs at once (0.5 CPU: trials mostly wait on model calls, but scripts and transcripts use CPU). */
export const JOB_WORKER_SLOTS = 3
/** Light jobs (LIGHT_KINDS) one worker runs at once, besides its trials. */
export const JOB_WORKER_LIGHT_SLOTS = 16
/** After a failed spawn, jobs run here for this long without waiting. */
export const JOB_PAUSE_MS = 5 * 60_000

/** What a job's worker may ask the service, under its lease. */
export interface JobHost {
  /** The agent whose job it is (for the token, and for reads). */
  agent: string
  /** The space the job stands for. Reads and writes elsewhere are refused. */
  space: string
  /** Models the job may call, by provider/id. The service's own object is called, never the worker's. */
  models?: Models
  /** Answers a judge's questions (a decision model, or a model asked for one answer each). */
  askAll?: (questions: string[], step: string) => Promise<string[]>
  /** A query the agent could make (a public record, a handle): answered as the agent. */
  read?: (nsid: string, params: Record<string, unknown>) => Promise<unknown>
  /** A model call on the worker is being retried (a rate limit slows the run's other trials down). */
  onRetry?: (error: string) => void
  /** Runs an execCheck's code on one of the agent's computers (src/exec-check.ts), never on the worker. */
  exec?: (req: import('./exec-check.ts').ExecRequest) => Promise<import('./exec-check.ts').ExecResult>
}

export interface Job {
  id: string
  kind: JobKind
  payload: unknown
  /** The service's commit: a worker built from another one refuses the job, which then runs here. */
  version?: string
}

interface Pending {
  job: Job
  host: JobHost
  queuedAt: number
  /** Runs the service's side of a call in the async context the job was queued in (metering, the run's tally). */
  within: <R>(fn: () => R) => R
  resolve: (result: unknown) => void
  /** Run it here instead (unclaimed, lapsed, failed). */
  local: (why: string) => void
  timer?: NodeJS.Timeout
  token?: string
  worker?: string
  expiresAt?: number
  /** Calls in flight for this job, by id: a result once it's known. */
  calls: Map<string, { done: boolean; value?: unknown; error?: string; waiters: Array<() => void> }>
}

export interface RemoteJobsOptions {
  spawn: () => Promise<void>
  /** The worker secret: lease tokens are keyed by it. */
  secret: string
  log?: (msg: string) => void
  claimWaitMs?: number
  leaseMs?: number
  now?: () => number
  /** The service's commit, sent with each job (Job.version). */
  version?: string
}

/** Model options a worker may set. Credentials, endpoints and headers are the service's alone. */
const FORBIDDEN_OPTIONS = new Set(['apiKey', 'headers', 'env', 'baseUrl', 'transformHeaders', 'fetch', 'signal', 'telemetry', 'onPayload'])

/** A lease token: base64url(JSON { j, a, s, e }) . base64url(HMAC-SHA256). */
export function signLease(secret: string, claims: { j: string; a: string; s: string; e: number }): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const mac = crypto.createHmac('sha256', `languid-job-lease:${secret}`).update(body).digest('base64url')
  return `${body}.${mac}`
}

/** The token's claims if its signature holds and it hasn't expired, else undefined. */
export function readLease(secret: string, token: string, now = Date.now()): { j: string; a: string; s: string; e: number } | undefined {
  const [body, mac, extra] = String(token).split('.')
  if (!body || !mac || extra !== undefined) return undefined
  const want = crypto.createHmac('sha256', `languid-job-lease:${secret}`).update(body).digest()
  const got = Buffer.from(mac, 'base64url')
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return undefined
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof c?.j !== 'string' || typeof c?.a !== 'string' || typeof c?.s !== 'string' || typeof c?.e !== 'number') return undefined
    return c.e > now ? c : undefined
  } catch {
    return undefined
  }
}

export class JobRefused extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class RemoteJobs {
  private queue: Pending[] = []
  private byId = new Map<string, Pending>()
  private waiters: Array<{ kinds: Set<JobKind>; take: (p: Pending | undefined) => void }> = []
  private workers = new Map<string, number>()
  private spawning?: Promise<void>
  private pausedUntil = 0
  private lastSpawn = 0
  private lastPoll = 0
  private opts: RemoteJobsOptions
  private now: () => number
  readonly stats = { remote: 0, local: 0, spawns: 0, spawnFailures: 0, calls: 0 }

  constructor(opts: RemoteJobsOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  /** Whether a worker built from `version` runs another commit than the service: it gets no jobs, and stops. */
  stale(version: unknown): boolean {
    return !!this.opts.version && version !== this.opts.version
  }

  /** Whether jobs go to workers now (not paused after a failed start). */
  available(): boolean {
    return this.now() >= this.pausedUntil
  }

  /**
   * Queue a job. Resolves with the worker's result, or undefined when it should run here instead (no worker took
   * it in time, its worker lapsed or failed). Rejects only when `signal` aborts.
   */
  submit(kind: JobKind, payload: unknown, host: JobHost, signal?: AbortSignal, o: { claimWaitMs?: number; warmOnly?: boolean } = {}): Promise<unknown | undefined> {
    if (!this.available()) {
      this.stats.local++
      return Promise.resolve(undefined)
    }
    // Someone is waiting on it (a tool call in a chat): only to a worker already polling for it, never through a cold
    // start. Otherwise it runs here, and a worker starts for the next one.
    if (o.warmOnly && !this.waiters.some((w) => w.kinds.has(kind))) {
      this.stats.local++
      this.ensureWorker()
      return Promise.resolve(undefined)
    }
    const within = AsyncLocalStorage.snapshot()
    return new Promise((resolve, reject) => {
      const p: Pending = {
        job: { id: crypto.randomUUID(), kind, payload, ...(this.opts.version ? { version: this.opts.version } : {}) },
        host,
        queuedAt: this.now(),
        within,
        calls: new Map(),
        resolve: (r) => {
          this.forget(p)
          this.stats.remote++
          resolve(r)
        },
        local: (why) => {
          this.opts.log?.(`remote ${kind}: running here: ${why}`)
          this.forget(p)
          this.stats.local++
          resolve(undefined)
        },
      }
      if (signal?.aborted) return reject(signal.reason)
      signal?.addEventListener('abort', () => {
        this.forget(p)
        reject(signal.reason)
      }, { once: true })
      const wait = o.claimWaitMs ?? this.opts.claimWaitMs ?? JOB_CLAIM_WAIT_MS
      p.timer = setTimeout(() => {
        const silent = this.lastSpawn && this.lastPoll < this.lastSpawn
        if (silent) this.pausedUntil = this.now() + JOB_PAUSE_MS
        p.local(`not claimed in ${Math.round(wait / 1000)}s${silent ? `; no worker has polled since the last start, pausing for ${JOB_PAUSE_MS / 60_000} minutes` : ''}`)
      }, wait)
      p.timer.unref?.()
      this.byId.set(p.job.id, p)
      const w = this.waiters.find((x) => x.kinds.has(kind))
      if (w) {
        this.waiters = this.waiters.filter((x) => x !== w)
        return w.take(p)
      }
      this.queue.push(p)
      this.ensureWorker()
    })
  }

  private forget(p: Pending) {
    clearTimeout(p.timer)
    this.queue = this.queue.filter((q) => q !== p)
    this.byId.delete(p.job.id)
    p.token = undefined
    for (const c of p.calls.values()) for (const w of c.waiters) w()
    p.resolve = noop
    p.local = noop
  }

  private ensureWorker() {
    const t = this.now()
    for (const [id, seen] of this.workers) if (t - seen > JOB_POLL_MS + 10_000) this.workers.delete(id)
    const all = [...this.byId.values()]
    const light = all.filter((p) => LIGHT_KINDS.has(p.job.kind)).length
    const busy = all.length
    // A worker's room: JOB_WORKER_SLOTS trials and JOB_WORKER_LIGHT_SLOTS light jobs.
    const load = (busy - light) / JOB_WORKER_SLOTS + light / JOB_WORKER_LIGHT_SLOTS
    if (this.workers.size && load <= this.workers.size) return
    if (this.spawning || t - this.lastSpawn < 5_000) return
    this.lastSpawn = t
    this.stats.spawns++
    this.opts.log?.(`remote jobs: starting a worker (${busy} waiting or running)`)
    this.spawning = this.opts
      .spawn()
      .catch((e) => {
        this.stats.spawnFailures++
        this.pausedUntil = this.now() + JOB_PAUSE_MS
        this.opts.log?.(`remote jobs: starting a worker failed, running jobs here for ${JOB_PAUSE_MS / 60_000} minutes: ${errorText(e)}`)
        if (!this.workers.size) for (const p of [...this.queue]) p.local('the worker did not start')
      })
      .finally(() => {
        this.spawning = undefined
      })
  }

  /** A worker asks for a job of `kinds`: the oldest queued, leased to it with a token. Waits up to `waitMs`. */
  async claim(worker: string, kinds: JobKind[] = [...JOB_KINDS], waitMs = JOB_POLL_MS, signal?: AbortSignal): Promise<{ token: string; job: Job } | undefined> {
    const want = new Set(kinds.filter((k) => JOB_KINDS.includes(k)))
    this.workers.set(worker, this.now())
    this.lastPoll = this.now()
    const take = (p: Pending) => {
      const leaseMs = this.opts.leaseMs ?? JOB_LEASE_MS
      p.worker = worker
      p.expiresAt = this.now() + leaseMs
      p.token = signLease(this.opts.secret, { j: p.job.id, a: p.host.agent, s: p.host.space, e: p.expiresAt })
      clearTimeout(p.timer)
      p.timer = setTimeout(() => p.local(`worker ${worker} lapsed`), leaseMs)
      p.timer.unref?.()
      return { token: p.token, job: p.job }
    }
    const i = this.queue.findIndex((p) => want.has(p.job.kind))
    if (i >= 0) return take(this.queue.splice(i, 1)[0])
    if (waitMs <= 0 || signal?.aborted || !want.size) return undefined
    return new Promise((resolve) => {
      const w = {
        kinds: want,
        take: (p: Pending | undefined) => {
          clearTimeout(timer)
          this.waiters = this.waiters.filter((x) => x !== w)
          this.workers.set(worker, this.now())
          resolve(p ? take(p) : undefined)
        },
      }
      const timer = setTimeout(() => w.take(undefined), waitMs)
      signal?.addEventListener('abort', () => {
        if (this.waiters.includes(w)) w.take(undefined)
      }, { once: true })
      this.waiters.push(w)
    })
  }

  /** The leased job a token names, or a refusal: a bad or expired token, or a job no longer leased with it. */
  private leased(token: unknown): Pending {
    const claims = typeof token === 'string' ? readLease(this.opts.secret, token, this.now()) : undefined
    if (!claims) throw new JobRefused(401, 'the lease token is invalid or expired')
    const p = this.byId.get(claims.j)
    if (!p || p.token !== token || p.host.agent !== claims.a || p.host.space !== claims.s) throw new JobRefused(409, 'the lease lapsed or is unknown; the job runs elsewhere')
    return p
  }

  /**
   * A worker's call under its lease: `model` (one model call, the reply), `judge` (answers), or `read` (a query as
   * the agent). Answers within `waitMs` or with `{ pending: id }`; ask again with `wait: id` for the result.
   */
  async call(token: unknown, req: { op?: unknown; args?: unknown; wait?: unknown }, waitMs = JOB_POLL_MS): Promise<{ result?: unknown; error?: string; pending?: string }> {
    const p = this.leased(token)
    let id: string
    if (typeof req.wait === 'string') {
      id = req.wait
      if (!p.calls.has(id)) throw new JobRefused(404, 'no such call')
    } else {
      id = crypto.randomUUID()
      const entry = { done: false, value: undefined as unknown, error: undefined as string | undefined, waiters: [] as Array<() => void> }
      p.calls.set(id, entry)
      this.stats.calls++
      const work = p.within(() => this.serve(p, String(req.op ?? ''), req.args))
      work.then(
        (v) => Object.assign(entry, { done: true, value: v }),
        (e) => Object.assign(entry, { done: true, error: errorText(e) }),
      ).finally(() => {
        for (const w of entry.waiters.splice(0)) w()
      })
    }
    const entry = p.calls.get(id)!
    if (!entry.done) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, waitMs)
        entry.waiters.push(() => {
          clearTimeout(t)
          resolve()
        })
      })
    }
    if (!entry.done) return { pending: id }
    p.calls.delete(id)
    return entry.error !== undefined ? { error: entry.error } : { result: entry.value }
  }

  private serve(p: Pending, op: string, args: unknown): Promise<unknown> {
    return serveJobCall(p.host, op, args)
  }

  /** The worker's result. False if the lease is gone (the job ran or will run elsewhere). */
  complete(token: unknown, result: unknown): boolean {
    let p: Pending
    try {
      p = this.leased(token)
    } catch {
      return false
    }
    this.opts.log?.(`remote ${p.job.kind}: done by ${p.worker} after ${((this.now() - p.queuedAt) / 1000).toFixed(1)}s`)
    p.resolve(result)
    return true
  }

  /** The worker couldn't run the job: run it here. */
  fail(token: unknown, reason: string): boolean {
    let p: Pending
    try {
      p = this.leased(token)
    } catch {
      return false
    }
    p.local(`the worker failed: ${reason.slice(0, 300)}`)
    return true
  }

  status() {
    return { queued: this.queue.length, leased: [...this.byId.values()].filter((p) => p.token).length, workers: this.workers.size, ...this.stats }
  }
}

const noop = () => undefined
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The Modal app and function that run job workers (infra/modal/jobs.py). */
export const MODAL_JOBS_APP = 'languid-jobs'
export const MODAL_JOBS_FUNCTION = 'work'

/** Spawns one job worker on Modal per call. Needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET. */
export function spawnModalJobWorker(token: () => string): () => Promise<void> {
  let fn: Promise<{ spawn(args?: unknown[]): Promise<unknown> }> | undefined
  return async () => {
    fn ??= import('modal').then(({ ModalClient }) => new ModalClient().functions.fromName(MODAL_JOBS_APP, MODAL_JOBS_FUNCTION))
    try {
      // work(host, token): an empty host keeps the worker's LANGUID_STEP_HOST.
      await (await fn).spawn(['', token()])
    } catch (e) {
      fn = undefined
      throw e
    }
  }
}

/** The service's job queue, once the server set it up (evals.ts and the scorer look here). */
let current: RemoteJobs | undefined
export const remoteJobs = () => current
export function setRemoteJobs(jobs: RemoteJobs | undefined) {
  current = jobs
}

/**
 * Reads a trial may make outside its own space: queries by name (get, list, search, describe, resolve), never a
 * space, the server, an admin method or the service's own. Anything else is refused, whatever the agent's policy says
 * (Cameron, 2026-12-10: "evals are JUST EVALS"); the service sends them as GETs, which no procedure answers.
 */
export function trialReadAllowed(nsid: string): boolean {
  if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+\.[a-zA-Z]+$/.test(nsid)) return false
  if (/^(com\.atproto\.(space|server|admin|temp)|ai\.languid|tools\.ozone|chat\.bsky)\./.test(nsid)) return false
  return /^(get|list|search|describe|resolve|query)[A-Z]/.test(nsid.slice(nsid.lastIndexOf('.') + 1))
}

/** One call of a job's (a worker's, or an in-memory trial's here): a model call, a judge's answers, a read, a retry. */
export async function serveJobCall(host: JobHost, op: string, args: unknown): Promise<unknown> {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  if (op === 'model') {
    if (!host.models) throw new Error('this job makes no model calls')
    const m = a.model as Partial<Model<Api>> | undefined
    const model = m?.provider && m.id ? host.models.getModel(m.provider as never, m.id as never) : undefined
    if (!model) throw new Error(`unknown model ${m?.provider}/${m?.id}`)
    const options: Record<string, unknown> = {}
    for (const [k, v] of Object.entries((a.options ?? {}) as Record<string, unknown>)) if (!FORBIDDEN_OPTIONS.has(k)) options[k] = v
    const message: AssistantMessage = await host.models.streamSimple(model as Model<Api>, a.context as Context, options as never).result()
    return message
  }
  if (op === 'judge') {
    if (!host.askAll) throw new Error('this job has no judge')
    const questions = Array.isArray(a.questions) ? a.questions.map(String).slice(0, 200) : []
    return host.askAll(questions, String(a.step ?? ''))
  }
  if (op === 'retry') {
    host.onRetry?.(String(a.error ?? '').slice(0, 2000))
    return {}
  }
  if (op === 'exec') {
    if (!host.exec) throw new Error('this job runs no code')
    const req = (await import('./exec-check.ts')).checkRequest(a)
    if (typeof req === 'string') throw new Error(req)
    return host.exec(req)
  }
  if (op === 'read') {
    if (!host.read) throw new Error('this job reads nothing')
    const nsid = String(a.nsid ?? '')
    if (!trialReadAllowed(nsid)) throw new Error(`a trial can't read ${nsid}`)
    return host.read(nsid, (a.params ?? {}) as Record<string, unknown>)
  }
  throw new Error(`unknown call ${op}`)
}

export const JOB_METHODS = ['claim', 'call', 'complete'] as const

/**
 * One worker request, as server.ts serves it at /xrpc/ai.languid.job.<method> (after checking the worker secret):
 * [status, body]. `signal` aborts a waiting claim when the worker hangs up.
 */
export async function jobRequest(jobs: RemoteJobs, method: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<[number, unknown]> {
  try {
    if (method === 'claim') {
      // A worker from before the last deploy would only refuse what it took (2026-12-10: two warm ones did, for minutes,
      // and every trial and reward fell back onto the host). It's told to stop instead, and a current one starts.
      if (jobs.stale(input.version)) return [200, { stop: true }]
      const worker = typeof input.worker === 'string' ? input.worker.slice(0, 100) : 'worker'
      const kinds = Array.isArray(input.kinds) ? (input.kinds.filter((k) => JOB_KINDS.includes(k as JobKind)) as JobKind[]) : [...JOB_KINDS]
      return [200, (await jobs.claim(worker, kinds, JOB_POLL_MS, signal)) ?? {}]
    }
    if (method === 'call') return [200, await jobs.call(input.token, { op: input.op, args: input.args, wait: input.wait })]
    if (method === 'complete') {
      const ok = typeof input.error === 'string' ? jobs.fail(input.token, input.error) : jobs.complete(input.token, input.result)
      return ok ? [200, {}] : [409, { error: 'LeaseGone', message: 'the lease lapsed or is unknown; the job runs elsewhere' }]
    }
    return [404, { error: 'MethodNotImplemented', message: `no job method ${method}` }]
  } catch (e) {
    if (e instanceof JobRefused) return [e.status, { error: e.status === 401 ? 'InvalidToken' : 'LeaseGone', message: e.message }]
    throw e
  }
}
