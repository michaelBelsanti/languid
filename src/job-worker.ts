// A job worker (src/remote-jobs.ts): claims eval trials and episode replays from the service and runs them here,
// on Modal (infra/modal/jobs.py), so the service's shared CPU doesn't. It holds no keys and writes nothing: a
// trial runs the service's own Harness and runTrial against an in-memory copy of the agent (src/memory-space.ts);
// every model call, judge question and outside read goes back to the service under the job's lease token, and
// the result goes back in `complete`, for the service to write.
//
// Run: node src/job-worker.ts. It stops once it has had nothing to do for IDLE_MS, so the container scales to zero.
// Env: LANGUID_STEP_HOST (the service's origin), LANGUID_WORKER_TOKEN (this worker's own token, minted by the
// service when it spawned it; worker-token.ts). LANGUID_STEP_SECRET is read only when there is no token, from an
// older service.

import type { StyleProfile } from './style-profile.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAssistantMessageEventStream, createModels, type Api, type AssistantMessage, type Model, type Models } from '@earendil-works/pi-ai'
import type { MemoryRecord } from './memory-space.ts'
import type { Job, JobKind } from './remote-jobs.ts'
import type { AgentEntry } from './state.ts'
import type { EvalCase, TrialOutcome } from './evals.ts'
import type { Criterion, Validation } from './episode-checks.ts'
import type { EpContext, Episode, EpisodeResult } from './episodes.ts'
import { getEnv, setEnv } from './config.ts'

const IDLE_MS = Number(getEnv('LANGUID_JOB_IDLE_MS') ?? 60_000)
const MAX_LIFE_MS = 25 * 60_000
/** Mirrors JOB_WORKER_SLOTS and JOB_WORKER_LIGHT_SLOTS: trials, and replays and rewards, at once. */
const SLOTS = 3
const LIGHT_SLOTS = 16
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** A trial job: the forked agent, the case, and how to grade it. */
export interface TrialPayload {
  /** The agent as the trial sees it: no password, no tokens. Its space is the trial's, held in memory. */
  entry: AgentEntry
  pds: string
  records: MemoryRecord[]
  case: EvalCase
  /** The model the run forces, if any (provider, id). */
  model?: { provider: string; id: string }
  overrideModel?: boolean
  untrustedScripts?: boolean
  /** The judge: a model (called like any other) or a decision model (asked through the service). */
  judge?: { model: { provider: string; id: string } } | { decision: string }
  /** Models the service has beyond pi's catalog (its aliases, house models): looked up by provider and id. */
  models: Model<Api>[]
  /** The agent's style profile (src/style-profile.ts), for styleChecks. */
  style?: StyleProfile
  /** The service runs execChecks' code on the agent's computers: ask it with an `exec` call. */
  exec?: boolean
}

/** A score job: one replay of one episode on one model. */
export interface ScorePayload {
  episode: Episode
  context: EpContext
  model: string
  criteria?: Criterion[]
  validation?: Validation
  judge?: boolean
  models: Model<Api>[]
}

/** A fetch job: one web page, read as text (web-search.ts webFetch), for a tool call the service already allowed. */
export interface FetchPayload {
  url: string
  maxChars: number
}

/** A fetch's answer: the page, or why it can't be read (FetchError's message), or another failure. */
export type FetchResult = { page: unknown } | { refused: string } | { failed: string }

/** Fetch a page here, with the same guards as on the service (no private addresses, size and time limits). */
export async function runFetchJob(p: FetchPayload): Promise<FetchResult> {
  const { webFetch, FetchError } = await import('./web-search.ts')
  try {
    return { page: await webFetch(String(p.url ?? ''), Number(p.maxChars) || undefined) }
  } catch (e) {
    return e instanceof FetchError ? { refused: e.message } : { failed: errorText(e) }
  }
}

/** A reply job: a trainer's rollout (its model calls, given) replayed against one episode and scored. */
export interface ReplyPayload {
  episode: Episode
  context: EpContext
  /** One per model call of the rollout. */
  steps: { text: string; calls: { id: string; name: string; args: Record<string, unknown> }[] }[]
  criteria?: Criterion[]
  validation?: Validation
  judge?: boolean
}

export interface JobWorkerOptions {
  host: string
  secret: string
  id?: string
  idleMs?: number
  kinds?: JobKind[]
  /** Override the transport (tests): method and body to the answer. */
  post?: (method: string, body: unknown) => Promise<Answer>
  log?: (msg: string) => void
}

type Call = (op: string, args: unknown, signal?: AbortSignal) => Promise<unknown>

/** What the service answers a worker: a claim, a call's result (or that it's pending), or nothing. */
interface Answer {
  token?: string
  job?: Job
  result?: unknown
  error?: string
  pending?: string
  stop?: boolean
}

/** Options that can cross to the service as JSON: no functions, no signal. */
function wire(options: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(options ?? {})) if (k !== 'signal' && typeof v !== 'function' && v !== undefined) out[k] = v
  return JSON.parse(JSON.stringify(out))
}

/** pi's catalog plus the service's own models, with every call made by the service (op `model`). */
export function jobModels(extra: Model<Api>[], call: Call): Models {
  const base = createModels()
  const byKey = new Map(extra.map((m) => [`${m.provider}/${m.id}`, m]))
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'getModel') return (provider: string, id: string) => byKey.get(`${provider}/${id}`) ?? target.getModel(provider as never, id as never)
      if (prop === 'streamSimple') {
        return (model: Model<Api>, context: unknown, options?: Record<string, unknown>) => {
          const out = createAssistantMessageEventStream()
          const signal = options?.signal as AbortSignal | undefined
          void (async () => {
            try {
              const message = (await call('model', { model: { provider: model.provider, id: model.id }, context: JSON.parse(JSON.stringify(context)), options: wire(options) }, signal)) as AssistantMessage
              const reason = message?.stopReason
              if (reason === 'error' || reason === 'aborted') out.push({ type: 'error', reason, error: message })
              else out.push({ type: 'done', reason: reason as 'stop', message })
            } catch (e) {
              const error: AssistantMessage = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, stopReason: signal?.aborted ? 'aborted' : 'error', errorMessage: errorText(e), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() }
              out.push({ type: 'error', reason: error.stopReason as 'error', error })
            }
            out.end()
          })()
          return out
        }
      }
      return Reflect.get(target, prop, target)
    },
  }) as Models
}

/** Run one trial on an in-memory copy of the agent. */
export async function runTrialJob(p: TrialPayload, call: Call): Promise<TrialOutcome> {
  // The store saves bits of its agent's entry to state.json (handles, flags): a throwaway home of its own.
  if (!getEnv('LANGUID_HOME')) setEnv('LANGUID_HOME', fs.mkdtempSync(path.join(os.tmpdir(), 'languid-job-')))
  const [{ MemorySpace }, { Harness }, { runTrial }] = await Promise.all([import('./memory-space.ts'), import('./harness.ts'), import('./evals.ts')])
  const state = { pds: p.pds, agents: { [p.entry.name]: p.entry }, runners: {} } as never
  const space = new MemorySpace({ did: p.entry.agent.did, space: p.entry.space, records: p.records, read: (nsid, params) => call('read', { nsid, params }) })
  const models = jobModels(p.models ?? [], call)
  const h = new Harness(state, p.entry, space, models, { approve: async () => false, onRetry: (_n, error) => void call('retry', { error: errorText(error) }).catch((e) => console.error(`retry not reported: ${errorText(e)}`)) })
  await h.load()
  if (p.model) await h.setModel(p.model.provider, p.model.id)
  let judge: Model<Api> | { spec: string; askAll: (q: string[], step: string) => Promise<('yes' | 'no' | 'unclear')[]> } | undefined
  if (p.judge && 'decision' in p.judge) judge = { spec: p.judge.decision, askAll: async (questions, step) => (await call('judge', { questions, step })) as ('yes' | 'no' | 'unclear')[] }
  else if (p.judge) judge = models.getModel(p.judge.model.provider as never, p.judge.model.id as never)
  const exec = p.exec ? async (req: import('./exec-check.ts').ExecRequest) => (await call('exec', req)) as import('./exec-check.ts').ExecResult : undefined
  return runTrial(h, p.case, { ...(judge ? { judge } : {}), untrustedScripts: p.untrustedScripts === true, overrideModel: p.overrideModel === true, ...(p.style ? { style: p.style } : {}), ...(exec ? { exec } : {}) })
}

/** Run one replay of one episode. */
export async function runScoreJob(p: ScorePayload, call: Call): Promise<EpisodeResult> {
  const [{ runEpisode }, { stepOn }] = await Promise.all([import('./episodes.ts'), import('./train-eval.ts')])
  const models = jobModels(p.models ?? [], call)
  const judge = p.judge ? { askAll: async (questions: string[], step: string) => (await call('judge', { questions, step })) as ('yes' | 'no' | 'unclear')[] } : undefined
  return runEpisode(p.episode, p.context, stepOn(models as never, p.model), { ...(judge ? { judge } : {}), ...(p.criteria ? { criteria: p.criteria } : {}), ...(p.validation ? { validation: p.validation } : {}) })
}

/** Score one rollout: replay its steps through runEpisode, the judge's questions answered by the service. */
export async function runReplyJob(p: ReplyPayload, call: Call): Promise<EpisodeResult> {
  const { runEpisode } = await import('./episodes.ts')
  let i = 0
  const replay = async () => {
    if (i >= p.steps.length) throw new Error('the rollout ended before a reply without calls')
    return p.steps[i++]
  }
  const judge = p.judge ? { askAll: async (questions: string[], step: string) => (await call('judge', { questions, step })) as ('yes' | 'no' | 'unclear')[] } : undefined
  return runEpisode(p.episode, p.context, replay, { ...(judge ? { judge } : {}), ...(p.criteria ? { criteria: p.criteria } : {}), ...(p.validation ? { validation: p.validation } : {}) })
}

/** Claim and run jobs until idle. Resolves with how many ran. */
export async function workJobs(o: JobWorkerOptions): Promise<number> {
  const id = o.id ?? `jobs-${crypto.randomUUID().slice(0, 8)}`
  const log = o.log ?? ((m: string) => console.log(`[job-worker ${id}] ${m}`))
  const post =
    o.post ??
    (async (method: string, body: unknown) => {
      const res = await fetch(`${o.host}/xrpc/ai.languid.job.${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.secret}` },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`${method}: ${res.status} ${(await res.text()).slice(0, 200)}`)
      return res.json() as Promise<Answer>
    })
  const started = Date.now()
  let lastWork = Date.now()
  let ran = 0
  let failures = 0
  const inflight = new Set<Promise<void>>()

  const run = async (token: string, job: Job) => {
    // A call under this job's lease: answered at once, or a pending id to wait on.
    const call: Call = async (op, args, signal) => {
      let r = await post('call', { token, op, args })
      while (r?.pending) {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted')
        r = await post('call', { token, wait: r.pending })
      }
      if (typeof r?.error === 'string') throw new Error(r.error)
      return r?.result
    }
    let result: unknown
    try {
      // The trial runs the service's code: a worker built from another commit would grade with other rules.
      const mine = getEnv('LANGUID_COMMIT')
      if (job.version && mine && job.version !== mine) throw new Error(`this worker is ${mine}, the service ${job.version}: deploy infra/modal/jobs.py again`)
      if (job.kind === 'trial') result = await runTrialJob(job.payload as TrialPayload, call)
      else if (job.kind === 'score') result = await runScoreJob(job.payload as ScorePayload, call)
      else if (job.kind === 'reply') result = await runReplyJob(job.payload as ReplyPayload, call)
      else if (job.kind === 'fetch') result = await runFetchJob(job.payload as FetchPayload)
      else throw new Error(`unknown job kind ${job.kind}`)
    } catch (e) {
      log(`${job.kind} failed: ${errorText(e)}`)
      await post('complete', { token, error: errorText(e) }).catch((err) => log(`failure not reported: ${errorText(err)}`))
      return
    }
    try {
      await post('complete', { token, result: JSON.parse(JSON.stringify(result ?? null)) })
      ran++
    } catch (e) {
      log(`complete refused: ${errorText(e)}`)
    }
  }

  const heavy = new Set<Promise<void>>()
  const light = new Set<Promise<void>>()
  const wanted = o.kinds ?? (['trial', 'score', 'reply', 'fetch'] as JobKind[])
  while (Date.now() - started < MAX_LIFE_MS) {
    // Trials and light jobs (replays, rewards) have their own room: a batch of rewards never waits behind trials.
    const kinds = wanted.filter((k) => (k === 'trial' ? heavy.size < SLOTS : light.size < LIGHT_SLOTS))
    if (!kinds.length) {
      await Promise.race(inflight)
      continue
    }
    let claimed: { token?: string; job?: Job; stop?: boolean }
    try {
      claimed = await post('claim', { worker: id, kinds, ...(getEnv('LANGUID_COMMIT') ? { version: getEnv('LANGUID_COMMIT') } : {}) })
      failures = 0
    } catch (e) {
      log(`claim failed: ${errorText(e)}`)
      if (++failures >= 5) break
      await new Promise((r) => setTimeout(r, 1000 * failures))
      continue
    }
    if (claimed?.stop) {
      log('the service runs another commit: stopping')
      break
    }
    if (claimed?.token && claimed.job) {
      lastWork = Date.now()
      const room = claimed.job.kind === 'trial' ? heavy : light
      const p = run(claimed.token, claimed.job).finally(() => {
        inflight.delete(p)
        room.delete(p)
        lastWork = Date.now()
      })
      inflight.add(p)
      room.add(p)
      continue
    }
    if (!inflight.size && Date.now() - lastWork >= (o.idleMs ?? IDLE_MS)) break
  }
  await Promise.all(inflight)
  log(`stopping after ${ran} job(s), ${Math.round((Date.now() - started) / 1000)}s`)
  return ran
}

if (import.meta.main) {
  const host = getEnv('LANGUID_STEP_HOST')
  const secret = getEnv('LANGUID_WORKER_TOKEN') ?? getEnv('LANGUID_STEP_SECRET')
  if (!host || !secret) {
    console.error('LANGUID_STEP_HOST and LANGUID_WORKER_TOKEN are required')
    process.exit(2)
  }
  await workJobs({ host: host.replace(/\/+$/, ''), secret })
}
