// Training runs (docs/context/fine-tuning-on-languid.md): fine-tuning an agent's model, one run at a time.
//
// Each run is a space of its own on this installation's PDS, under the service's training account
// (training.<handle domain>), so nothing lands in the agent's own space and nothing depends on the
// agent's PDS or sign-in (Cameron, 2026-12-09: "can we run those spaces on the languid PDSs?"). The
// owner is a read-only member. The space holds the run (rkey self), its loss curve (rkey loss) and
// its checkpoints (rkey step-<n>).
//
// The service doesn't train. A worker on the owner's computer (scripts/train/worker.ts) claims a
// queued run, trains on Tinker with the owner's key, and reports steps, loss and checkpoints back
// through ai.languid.train.claim and ai.languid.train.report.
//
// Only LANGUID_TRAINING_HANDLES see any of it for now (Cameron, 2026-12-09).

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { SpaceRepo, type Actor } from './atproto/space.ts'
import { writeFileAtomic } from './durable.ts'
import { home } from './state.ts'
import { tid } from './atproto/tid.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { NSID, now } from './records.ts'
import { formatSpaceUri, sameSpaceUri } from './space-uri.ts'
import { renamedCheck } from './episode-checks.ts'
import { getEnv } from './config.ts'

/**
 * The accounts that see Training: LANGUID_TRAINING_HANDLES, comma-separated (the hosted service's list is in
 * deploy/fly/host.toml, Cameron, 2026-12-09). Unset: nobody, until Training opens to every owner.
 */
export const trainingHandles = (env = getEnv('LANGUID_TRAINING_HANDLES')) => (env ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
export const trainingAllowed = (handle: string | undefined, env?: string) => !!handle && trainingHandles(env).includes(handle.toLowerCase())

export const TRAINING_PATH = '/training'

export const METHODS = [
  ['sft', 'Copy good replies', 'Learns to write like the replies it is given.'],
  ['dpo', 'Prefer better replies', 'Learns from pairs: a reply that passed, and one that failed.'],
  ['rl', 'Learn from scores', 'Answers evals in a copy of the agent, with real tools, and learns from the scores.'],
] as const
export type Method = (typeof METHODS)[number][0]
/** The methods a worker can run today; the others show, but can't be picked. */
export const READY_METHODS: Method[] = ['sft']

/** Base models a run can start from. Tinker's free tier covers Inkling 2 Mini; Tinker bills for the rest. */
export const BASES = [
  { id: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', name: 'Inkling 2 Mini', free: true, text: false },
  { id: 'thinkingmachines/Inkling-2-Small', name: 'Inkling 2 Small', free: false, text: false },
  // A pretrained base, not a chat model (Cameron, 2026-12-11): it writes the role colon text format and takes no tools,
  // so it learns a character from the agent's words (src/train-character.ts) and can't run an agent (TrainRun.format).
  { id: 'thinkingmachines/Inkling-2-Mini-Base', name: 'Inkling 2 Mini Base', free: false, text: true },
] as const

/** A base model that writes text only (no tool calls): a run from it trains in the character format. */
export const isTextBase = (base: string) => BASES.some((b) => b.text && b.id === base.split(':')[0])

/** Why a text-only checkpoint has no Use or Evaluate: what the page and the methods say. */
export const TEXT_ONLY = "Text only: a base-model checkpoint can't call tools, so it can't run an agent yet"

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

/** ai.languid.train.run, rkey self. */
/** One step's rollouts on the run record: their numbers (as text: records hold no floats) and the blob that holds them (src/rollouts.ts). */
export interface RolloutStep {
  step: number
  count: number
  groups: number
  flat: number
  mean: string
  best: string
  worst: string
  blob: unknown
}

export interface TrainRun {
  /** Each step's rollouts, newest ROLLOUT_STEPS (src/rollouts.ts). */
  rollouts?: RolloutStep[]
  owner: string
  /** The agent the run is for, by name, and its DID. */
  agent: string
  agentDid?: string
  name: string
  /** A Tinker base model id, or a tinker:// sampler path to continue from. */
  base: string
  method: Method
  /**
   * text: trained from a base model (isTextBase), or from a checkpoint of such a run, in the character format
   * (src/train-character.ts). Its checkpoints write text only: no Evaluate, no Use, not in the Model menu.
   */
  format?: 'text'
  /** Where the examples come from: a JSONL file of chat examples on the computer that trains. */
  data: {
    file?: string
    /** The rollout results the examples came from (src/train-rollouts.ts), each in one of the owner's training spaces: never holdout data. */
    from?: { uri: string; cid: string }[]
    /** history: built on the service from the agent's own threads (src/train-dataset.ts) into this run's space. */
    source?: 'history' | 'file'
    /** The built examples, once built: blobs in the run's space, and what went in and was left out. */
    dataset?: DatasetRef
  }
  settings: { rank: number; batch: number; learningRate: number; epochs: number }
  /** Probe the evals every this many steps (0: only at the end). */
  checkEvery: number
  status: RunStatus
  step?: number
  steps?: number
  /** The last checkpoint's sampler path, once there is one. */
  sampler?: string
  /** Which computer claimed it. */
  worker?: string
  error?: string
  /** Eval runs of this run's model, with their pass rate (0 to 1) by set. */
  evals?: { label: string; pass: number; cases?: number; run?: string }[]
  /** The base model's pass rate on the same evals, for comparison. */
  basePass?: number
  /** What training cost so far, in US dollars, as the trainer reports it. */
  cost?: number
  /**
   * The trainer's loss is a sum over a batch of this many examples (Tinker's loss:sum is the sum of each example's mean
   * per token): the page divides by it, to show the mean loss per example (each example's mean per token). Absent: shown as reported.
   */
  lossBatch?: number
  /** The agent's current model, scored the way checkpoints are (Evaluate): what a checkpoint must match. */
  current?: Scores
  /** An evaluation of the current model after its complete `current` that did not finish (training.ts keepComplete). */
  currentAttempt?: Scores
  createdAt: string
  updatedAt: string
}

/** A run's history dataset: its examples in blobs (each under a blob's size), and its counts (src/train-dataset.ts DatasetStats). */
/**
 * A history run's training data, on the run record: a manifest, never the data (Cameron, 2026-12-11: "why is it being
 * uploaded to the PDS? There's a better way to do that"). The examples are derived from the agent's own records, so
 * the service builds them from the PDS and keeps them only in a cache of its own (Training.dataDir), built again from
 * the records when it's missing. `blobs`: runs from before, whose data parts were blobs in the run's space.
 */
export interface DatasetRef {
  blobs?: unknown[]
  /** The builder's version (DATASET_BUILDER): a cache from another builds again. */
  builder?: number
  /** The threads the examples came from, each with a digest of its records (train-dataset.ts sourceDigest). */
  sources?: { thread: string; digest: string }[]
  /** When it was built again (the cache gone): the threads that changed or were gone since the first build. */
  drift?: { changed: string[]; missing: string[]; at: string }
  threads: number
  examples: number
  turns: number
  heldOut: number
  tokens: number
  excluded: Record<string, number>
  builtAt: string
}

/** The dataset builder's version (src/train-dataset.ts): a cached dataset from another version is built again. */
export const DATASET_BUILDER = 1

/** The run's data isn't in the service's cache (a new machine, a cleared disk): it's built again from the records. */
export class DatasetMissing extends Error {}

/** A run that trains on history waits for its examples before a computer may claim it. */
export const claimable = (run: TrainRun) => run.data.source !== 'history' || !!run.data.dataset

export interface TrainCheckpoint {
  step: number
  sampler: string
  /** The trainer's name for it (void-tools-v1). */
  name?: string
  /** Its scores on the agent's held-out evals and episodes (Evaluate): the newest complete one, once there is one. */
  scores?: Scores
  /** An evaluation after the complete `scores` that hasn't finished, failed or stopped at its cap: shown, never a score. */
  attempt?: Scores
  /** Probes that passed every check, of how many. */
  probe?: { pass: number; total: number }
  /**
   * Replays that failed an exact check in its newest complete scoring, kept to look at (FAILURES_PER_CHECK a check):
   * how many per check, and the blob in the run's space that holds them (src/training.ts failures).
   */
  failures?: { counts: Record<string, number>; blob: unknown; at: string }
  /** The owner asked to use it for the agent (src/train-promote.ts): the holdout gate's answer. */
  promotion?: Promotion
  createdAt: string
}

/**
 * A checkpoint's promotion: `checking` while the gate runs both models on the owner's gated and held-out
 * cases, then `used` (the agent now runs on it), `kept` (it did worse than the agent's model, which stays)
 * or `failed`. Pass rates are decimal strings (records hold no floats).
 */
export interface Promotion {
  status: 'checking' | 'used' | 'kept' | 'failed'
  /** provider/model the agent ran on, and the checkpoint's. */
  from?: string
  to?: string
  /** Trials passed, of all, for the checkpoint and the agent's model. */
  candidate?: { passed: number; trials: number }
  current?: { passed: number; trials: number }
  /** The two gate runs (eval run URIs in the agent's space). */
  runs?: string[]
  error?: string
  at: string
}

/** Passed, of how many. */
export type Tally = { passed: number; trials: number }

/**
 * One model's scores (a checkpoint's, or the agent's current model's): the agent's held-out evals
 * (evals.ts gateCases) and its held-out episodes (src/episodes.ts: did it act and then stop?), by kind.
 */
export interface Scores {
  status: 'running' | 'done' | 'failed'
  /** provider/model it ran as. */
  model: string
  evals?: Tally
  stopping?: Tally & { kinds?: Record<string, [number, number]> }
  /** Each other check (right-action, grounded, eval:…, correction:…): passed, of the replays it applied to. */
  checks?: Record<string, [number, number]>
  /** Checks whose validation fell short when these scores were made: left out of the gate. */
  flagged?: string[]
  /**
   * What the replays said, against the agent's style profile (src/style-profile.ts), when it has one: shown, never in
   * the gate. Replies passing every per-reply check, of those scored; the batch checks passed, of the profile's; and the
   * mean classifier score, per mille (records take no floats).
   */
  style?: { replies: [number, number]; batch: [number, number]; score: number }
  /** The episode sets scored, by CID, so two scores compare only on the same episodes. */
  episodes?: string
  /** What the evaluation cost, in US dollars. */
  cost?: number
  /** While running: replays done, of how many. */
  progress?: [number, number]
  /** While running: waiting on a provider that is queueing (train-eval.ts untilProviderAnswers), and why. */
  waiting?: string
  error?: string
  at: string
}

// Records hold no floats (the atproto data model has none): a run's learning rate and pass rates are kept as
// decimal strings, and loss as integers in units of 1/LOSS_SCALE nats. encodeRun/decodeRun convert.
const LOSS_SCALE = 10_000
type StoredLoss = { scale: number; points: [number, number][] }
type StoredScores = Omit<Scores, 'cost'> & { cost?: string }
type StoredRun = Omit<TrainRun, 'settings' | 'evals' | 'basePass' | 'cost' | 'current' | 'currentAttempt'> & {
  settings: Omit<TrainRun['settings'], 'learningRate'> & { learningRate: string }
  evals?: (Omit<NonNullable<TrainRun['evals']>[number], 'pass'> & { pass: string })[]
  basePass?: string
  cost?: string
  current?: StoredScores
  currentAttempt?: StoredScores
}
type StoredCheckpoint = Omit<TrainCheckpoint, 'scores' | 'attempt'> & { scores?: StoredScores; attempt?: StoredScores }
const usd = (n: number) => n.toFixed(6).replace(/\.?0+$/, '')
export const encodeScores = (s: Scores): StoredScores => {
  const { cost, ...rest } = s
  return { ...rest, ...(cost !== undefined ? { cost: usd(cost) } : {}) }
}
export const decodeScores = (s: StoredScores): Scores => {
  // Scores saved before Standards became Evals: `standards` for `evals`, and standard:<item> checks.
  const { cost, standards, checks, flagged, ...rest } = s as StoredScores & { standards?: Tally }
  const evals = rest.evals ?? standards
  return {
    ...rest,
    ...(evals ? { evals } : {}),
    ...(checks ? { checks: Object.fromEntries(Object.entries(checks).map(([k, v]) => [renamedCheck(k), v])) } : {}),
    ...(flagged ? { flagged: flagged.map(renamedCheck) } : {}),
    ...(cost !== undefined ? { cost: Number(cost) } : {}),
  }
}
const encodeCheckpoint = (c: TrainCheckpoint): Record<string, unknown> => {
  const { scores, attempt, ...rest } = c
  return { ...rest, ...(scores ? { scores: encodeScores(scores) } : {}), ...(attempt ? { attempt: encodeScores(attempt) } : {}) }
}
const decodeCheckpoint = (c: StoredCheckpoint): TrainCheckpoint => {
  const { scores, attempt, ...rest } = c
  return { ...rest, ...(scores ? { scores: decodeScores(scores) } : {}), ...(attempt ? { attempt: decodeScores(attempt) } : {}) }
}

/**
 * A new evaluation's scores beside what a checkpoint (or the current model) had: a complete one replaces the old, and
 * anything else (running, failed, stopped at its cap) is kept as an attempt beside the newest complete scores, never
 * over them (2026-12-10: an evaluate started with a $0.01 cap would have replaced v6's scores with nothing).
 */
export function keepComplete(had: Scores | undefined, next: Scores): { scores: Scores; attempt?: Scores } {
  if (next.status === 'done' || had?.status !== 'done') return { scores: next }
  return { scores: had, attempt: next }
}

/** Whether scores stopped at an evaluation's spending cap (train-eval.ts capped). */
export const stoppedAtCap = (s: Scores | undefined) => s?.status === 'failed' && /spending cap/.test(s.error ?? '')
function encodeRun(run: TrainRun): Record<string, unknown> {
  const { basePass, evals, cost, current, currentAttempt, ...rest } = run
  const out: StoredRun = { ...rest, settings: { ...run.settings, learningRate: String(run.settings.learningRate) } }
  if (evals) out.evals = evals.map((e) => ({ ...e, pass: String(e.pass) }))
  if (basePass !== undefined) out.basePass = String(basePass)
  if (cost !== undefined) out.cost = usd(cost)
  if (current) out.current = encodeScores(current)
  if (currentAttempt) out.currentAttempt = encodeScores(currentAttempt)
  return out as unknown as Record<string, unknown>
}
function decodeRun<T extends { value: StoredRun } | null | undefined>(rec: T): T extends null | undefined ? T : { value: TrainRun } {
  if (!rec) return rec as never
  const { basePass, evals, cost, current, currentAttempt, ...rest } = rec.value
  const run: TrainRun = { ...rest, settings: { ...rest.settings, learningRate: Number(rest.settings.learningRate) } }
  if (evals) run.evals = evals.map((e) => ({ ...e, pass: Number(e.pass) }))
  if (basePass !== undefined) run.basePass = Number(basePass)
  if (cost !== undefined) run.cost = Number(cost)
  if (current) run.current = decodeScores(current)
  if (currentAttempt) run.currentAttempt = decodeScores(currentAttempt)
  return { ...rec, value: run } as never
}

/** The loss curve: [step, loss] pairs, thinned to at most MAX_POINTS. */
export interface TrainLoss {
  points: [number, number][]
}
const MAX_POINTS = 2000

/**
 * A run's step series (ai.languid.train.metrics, rkey self): `loss` for supervised runs; `reward` (the mean
 * per step) for reinforcement runs, with each part of the reward as `reward/<part>` (one per eval, rubric
 * item or correction the reward is built from); anything else a trainer reports under its own name. Values
 * are integers in 1/SCALE units (records hold no floats).
 */
type StoredMetrics = { scale: number; series: { name: string; points: [number, number][] }[] }
export const MAX_SERIES = 32
const SERIES_POINTS = 1000
export const SERIES_NAME = /^[A-Za-z0-9][\w.:/ -]{0,63}$/

export interface RunView {
  key: string
  space: string
  run: TrainRun
  /** The loss curve (the `loss` series). */
  loss: [number, number][]
  /** Every series by name, loss included. */
  series: Record<string, [number, number][]>
  checkpoints: TrainCheckpoint[]
}

/** The service's training account, signed in (made like the ops account: src/manager.ts opsAuthority). */
export type TrainingAuthority = () => Promise<Actor>

/** A run's space: at://<training DID>/space/ai.languid.space.train/<key>. */
export const trainSpace = (authorityDid: string, key: string) => formatSpaceUri({ spaceDid: authorityDid, spaceType: NSID.spaceTrain, skey: key })

const KEY = /^[a-z2-7]{13}$/

/** The run keys an owner has, newest first, from the service's pointer index (state.trainingRuns). */
export interface RunIndex {
  keys: (owner: string) => string[]
  add: (owner: string, key: string) => void
  remove: (owner: string, key: string) => void
}

export class Training {
  authority: TrainingAuthority
  index: RunIndex

  constructor(authority: TrainingAuthority, index: RunIndex) {
    this.authority = authority
    this.index = index
  }

  /** A run's space, as the training account, if the run is this owner's: where its rollouts go. */
  async repoFor(owner: string, key: string): Promise<SpaceRepo | undefined> {
    return (await this.get(owner, key)) ? this.repo(key) : undefined
  }

  /** The training account's DID. */
  async did() {
    return (await this.authority()).did
  }

  private async repo(key: string) {
    const a = await this.authority()
    return new SpaceRepo(a, trainSpace(a.did, key))
  }

  /** Make a run's space with the owner as a reader, and its run record, queued. */
  async create(input: Omit<TrainRun, 'status' | 'createdAt' | 'updatedAt'>): Promise<string> {
    const a = await this.authority()
    const key = tid()
    const space = trainSpace(a.did, key)
    try {
      const made = await a.call('com.atproto.space.createSpace', { body: { spaceType: NSID.spaceTrain, skey: key, policy: { $type: 'com.atproto.memberspace.policy' } } })
      if (!sameSpaceUri(made.space, space)) throw new Error(`createSpace returned ${made.space}, expected ${space}`)
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw e
    }
    await a.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: input.owner, read: true, write: false }] } })
    const at = now()
    await new SpaceRepo(a, space).put(NSID.trainRun, 'self', encodeRun({ ...input, status: 'queued', createdAt: at, updatedAt: at } satisfies TrainRun))
    this.index.add(input.owner, key)
    return key
  }

  /** One run, if it's this owner's. */
  async get(owner: string, key: string): Promise<RunView | undefined> {
    if (!KEY.test(key) || !this.index.keys(owner).includes(key)) return undefined
    const repo = await this.repo(key)
    const run = await repo.get<StoredRun>(NSID.trainRun, 'self').then(decodeRun)
    if (!run || run.value.owner !== owner) return undefined
    const [loss, metrics, checkpoints] = await Promise.all([
      repo.get<StoredLoss>(NSID.trainLoss, 'self'),
      repo.get<StoredMetrics>(NSID.trainMetrics, 'self'),
      repo.list<StoredCheckpoint>(NSID.trainCheckpoint),
    ])
    const series = decodeSeries(metrics?.value)
    // Runs from before the metrics record keep their loss in the loss record.
    if (!series.loss && loss?.value.points.length) series.loss = loss.value.points.map(([step, v]) => [step, v / LOSS_SCALE] as [number, number])
    return {
      key,
      space: repo.space,
      run: run.value,
      loss: series.loss ?? [],
      series,
      checkpoints: checkpoints.map((c) => decodeCheckpoint(c.value)).sort((x, y) => x.step - y.step || (x.name ?? '').localeCompare(y.name ?? '')),
    }
  }

  /** The owner's runs, newest first, without their loss or checkpoints. */
  async list(owner: string): Promise<{ key: string; run: TrainRun }[]> {
    const keys = this.index.keys(owner)
    const out = await Promise.all(
      keys.map(async (key) => {
        // A run whose space is gone (deleted by hand) drops out of the list; anything else is an error.
        const run = await (await this.repo(key)).get<StoredRun>(NSID.trainRun, 'self').then(decodeRun).catch((e: unknown) => {
          if (e instanceof XrpcError && e.error === 'SpaceNotFound') return null
          throw e
        })
        return run && run.value.owner === owner ? { key, run: run.value } : undefined
      }),
    )
    return out.filter((r): r is { key: string; run: TrainRun } => !!r).sort((x, y) => y.run.createdAt.localeCompare(x.run.createdAt))
  }

  /** The oldest queued run of the owner's, marked running by `worker`; undefined when none waits. */
  async claim(owner: string, worker: string, history = false): Promise<{ key: string; run: TrainRun } | undefined> {
    // A history run goes only to a worker that downloads its data, once it is built.
    const queued = (await this.list(owner)).filter((r) => r.run.status === 'queued' && claimable(r.run) && (history || r.run.data.source !== 'history')).reverse()
    const next = queued[0]
    if (!next) return undefined
    const run: TrainRun = { ...next.run, status: 'running', worker: worker.slice(0, 100), step: 0, updatedAt: now() }
    await (await this.repo(next.key)).put(NSID.trainRun, 'self', encodeRun(run))
    return { key: next.key, run }
  }

  /** Where the service caches history runs' built examples (gzipped JSONL per run): derived data, never the PDS. */
  dataDir: () => string = () => path.join(home(), 'train-data')

  /** One write at a time to a run's record (a report and its rollouts arrive together). */
  private writes = new Map<string, Promise<unknown>>()
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.writes.get(key) ?? Promise.resolve()).then(fn, fn)
    // The caller sees the failure through `next`; the chain only waits for it to settle.
    const done = next.then(
      () => undefined,
      () => undefined,
    )
    this.writes.set(key, done)
    void done.then(() => this.writes.get(key) === done && this.writes.delete(key))
    return next
  }

  /**
   * Keep rollouts (src/rollouts.ts): per step, merged with what the step had, as a private blob in the run's space,
   * its numbers on the run record. Only on a run of this owner's.
   */
  async addRollouts(owner: string, key: string, rollouts: import('./rollouts.ts').Rollout[]): Promise<RolloutStep[]> {
    if (!rollouts.length) return []
    const { mergeRollouts, stepStats, ROLLOUT_STEPS } = await import('./rollouts.ts')
    return this.serial(key, async () => {
      const view = await this.get(owner, key)
      if (!view) throw new Error('no such run')
      const a = await this.authority()
      const steps = new Map((view.run.rollouts ?? []).map((s) => [s.step, s]))
      const added: RolloutStep[] = []
      for (const step of [...new Set(rollouts.map((r) => r.step))]) {
        const had = steps.get(step) ? await this.readRollouts(view.space, steps.get(step)!.blob) : []
        const all = mergeRollouts(had, rollouts.filter((r) => r.step === step))
        const blob = (await a.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { body: { rollouts: all } })).blob
        const st = stepStats(step, all)
        const s: RolloutStep = { step, count: st.count, groups: st.groups, flat: st.flat, mean: st.mean.toFixed(4), best: st.best.toFixed(4), worst: st.worst.toFixed(4), blob }
        steps.set(step, s)
        added.push(s)
      }
      const list = [...steps.values()].sort((x, y) => x.step - y.step).slice(-ROLLOUT_STEPS)
      await (await this.repo(key)).put(NSID.trainRun, 'self', encodeRun({ ...view.run, rollouts: list, updatedAt: now() }))
      return added
    })
  }

  private async readRollouts(space: string, blob: unknown): Promise<import('./rollouts.ts').Rollout[]> {
    const ref = (blob as { ref?: { $link?: string } | string } | undefined)?.ref
    const cid = typeof ref === 'string' ? ref : ref?.$link
    if (!cid) return []
    const a = await this.authority()
    const got = (await a.call('com.atproto.space.getBlob', { params: { space, repo: a.did, cid } })) as { rollouts?: import('./rollouts.ts').Rollout[] }
    return got.rollouts ?? []
  }

  /** One step's rollouts. Only on a run of this owner's; undefined when the step has none. */
  async rollouts(owner: string, key: string, step: number): Promise<{ step: RolloutStep; rollouts: import('./rollouts.ts').Rollout[] } | undefined> {
    const view = await this.get(owner, key)
    const s = view?.run.rollouts?.find((x) => x.step === step)
    if (!view || !s) return undefined
    return { step: s, rollouts: await this.readRollouts(view.space, s.blob) }
  }

  /** What a worker reports: progress, loss points, a checkpoint, the end. Only on a run of this owner's. */
  async report(owner: string, key: string, r: Report): Promise<TrainRun> {
    return this.serial(key, () => this.reportNow(owner, key, r))
  }

  private async reportNow(owner: string, key: string, r: Report): Promise<TrainRun> {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    const repo = await this.repo(key)
    const points: Record<string, [number, number][]> = { ...(r.loss?.length ? { loss: r.loss } : {}) }
    for (const p of r.points ?? []) for (const [name, v] of Object.entries(p.values)) (points[name] ??= []).push([p.step, v])
    if (Object.keys(points).length) {
      const merged = mergeSeries(view.series, points)
      await repo.put(NSID.trainMetrics, 'self', encodeSeries(merged))
    }
    for (const step of r.removeCheckpoints ?? []) if (view.checkpoints.some((c) => c.step === step)) await repo.delete(NSID.trainCheckpoint, `step-${step}`)
    if (r.removeCheckpoints?.length) view.checkpoints = view.checkpoints.filter((c) => !r.removeCheckpoints!.includes(c.step))
    const added: TrainCheckpoint[] = []
    for (const k of [...(r.checkpoint ? [r.checkpoint] : []), ...(r.checkpoints ?? [])]) {
      const old = view.checkpoints.find((c) => c.step === k.step)
      // The same checkpoint again keeps its scores; a different one at that step starts over.
      const c: TrainCheckpoint = old && old.sampler === k.sampler
        ? { ...old, ...(k.name ? { name: k.name } : {}), ...(k.probe ? { probe: k.probe } : {}) }
        : { step: k.step, sampler: k.sampler, ...(k.name ? { name: k.name } : {}), ...(k.probe ? { probe: k.probe } : {}), createdAt: now() }
      await repo.put(NSID.trainCheckpoint, `step-${c.step}`, encodeCheckpoint(c))
      if (!old || old.sampler !== k.sampler) added.push(c)
    }
    const last = [...(r.checkpoint ? [r.checkpoint] : []), ...(r.checkpoints ?? [])].sort((x, y) => x.step - y.step).at(-1)
    // A trainer that logs points but no step (languid train log): its newest point is how far it is.
    const pointStep = Math.max(view.run.step ?? 0, ...(r.points ?? []).map((p) => p.step), ...(r.loss ?? []).map(([s]) => s))
    const run: TrainRun = {
      ...view.run,
      ...(r.step !== undefined ? { step: r.step } : pointStep > 0 ? { step: pointStep } : {}),
      ...(r.steps !== undefined ? { steps: r.steps } : {}),
      ...(last && last.step >= Math.max(0, ...view.checkpoints.map((c) => c.step)) ? { sampler: last.sampler } : {}),
      ...(r.cost !== undefined ? { cost: r.cost } : {}),
      ...(r.lossBatch !== undefined ? { lossBatch: r.lossBatch } : {}),
      // A stopped run stays stopped: the worker learns it from the status this answers with.
      ...(r.status && view.run.status !== 'stopped' ? { status: r.status } : {}),
      ...(r.error ? { error: r.error.slice(0, 500) } : {}),
      ...(r.evals ? { evals: r.evals } : {}),
      ...(r.basePass !== undefined ? { basePass: r.basePass } : {}),
      updatedAt: now(),
    }
    await repo.put(NSID.trainRun, 'self', encodeRun(run))
    if (added.length) this.onCheckpoint?.(owner, key, added)
    return run
  }

  /** Called with checkpoints a report added (the service scores them). */
  onCheckpoint?: (owner: string, key: string, added: TrainCheckpoint[]) => void

  /**
   * Keep a checkpoint's failing exact-check replays (from its newest complete scoring): up to FAILURES_PER_CHECK a
   * check, as a private blob in the run's space. Replaces what it had.
   */
  async setFailures(owner: string, key: string, step: number, failures: CheckFailure[]) {
    return this.serial(key, async () => {
      const view = await this.get(owner, key)
      const c = view?.checkpoints.find((x) => x.step === step)
      if (!view || !c) throw new Error('no such checkpoint')
      const counts: Record<string, number> = {}
      for (const f of failures) counts[f.check] = (counts[f.check] ?? 0) + 1
      const a = await this.authority()
      const blob = (await a.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { body: { failures } })).blob
      await (await this.repo(key)).put(NSID.trainCheckpoint, `step-${step}`, encodeCheckpoint({ ...c, failures: { counts, blob, at: now() } }))
    })
  }

  /** A checkpoint's kept failures, or undefined when it has none kept. Only on a run of this owner's. */
  async failures(owner: string, key: string, step: number): Promise<CheckFailure[] | undefined> {
    const view = await this.get(owner, key)
    const c = view?.checkpoints.find((x) => x.step === step)
    if (!view || !c?.failures) return undefined
    const ref = (c.failures.blob as { ref?: { $link?: string } | string } | undefined)?.ref
    const cid = typeof ref === 'string' ? ref : ref?.$link
    if (!cid) return undefined
    const a = await this.authority()
    const got = (await a.call('com.atproto.space.getBlob', { params: { space: view.space, repo: a.did, cid } })) as { failures?: CheckFailure[] }
    return got.failures ?? []
  }

  /** Record a checkpoint's scores. Only on a run of this owner's. */
  async setScores(owner: string, key: string, step: number, scores: Scores) {
    const view = await this.get(owner, key)
    const c = view?.checkpoints.find((x) => x.step === step)
    if (!view || !c) throw new Error('no such checkpoint')
    const { attempt: _was, ...rest } = c
    await (await this.repo(key)).put(NSID.trainCheckpoint, `step-${step}`, encodeCheckpoint({ ...rest, ...keepComplete(c.scores, scores) }))
  }

  /** Record the agent's current model's scores on the run. */
  async setCurrent(owner: string, key: string, current: Scores) {
    return this.serial(key, () => this.setCurrentNow(owner, key, current))
  }

  private async setCurrentNow(owner: string, key: string, current: Scores) {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    const { currentAttempt: _was, ...run } = view.run
    const kept = keepComplete(view.run.current, current)
    await (await this.repo(key)).put(NSID.trainRun, 'self', encodeRun({ ...run, current: kept.scores, ...(kept.attempt ? { currentAttempt: kept.attempt } : {}), updatedAt: now() }))
  }

  /** Record a checkpoint's promotion (src/train-promote.ts). Only on a run of this owner's. */
  async setPromotion(owner: string, key: string, step: number, promotion: Promotion) {
    const view = await this.get(owner, key)
    const c = view?.checkpoints.find((x) => x.step === step)
    if (!view || !c) throw new Error('no such checkpoint')
    await (await this.repo(key)).put(NSID.trainCheckpoint, `step-${step}`, encodeCheckpoint({ ...c, promotion }))
  }

  /**
   * Keep a history run's built examples in its space, a blob per part under `partBytes` (the PDS refuses an upload over
   * its blob limit, 5 MB by default: a run's 8 MB part failed with 413 PayloadTooLarge, 2026-12-11), and their counts
   * on the run. Readers put the parts back together (dataset).
   */
  async setDataset(owner: string, key: string, examples: unknown[], counts: Omit<DatasetRef, 'blobs' | 'builtAt'>, partChars = DATA_PART_BYTES) {
    return this.serial(key, () => this.setDatasetNow(owner, key, examples, counts, partChars))
  }

  private async setDatasetNow(owner: string, key: string, examples: unknown[], counts: Omit<DatasetRef, 'blobs' | 'builtAt'>, partChars: number) {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    void partChars
    // The examples go to the service's own cache, gzipped JSONL; the run record keeps only the manifest.
    fs.mkdirSync(this.dataDir(), { recursive: true, mode: 0o700 })
    writeFileAtomic(this.dataFile(key), zlib.gzipSync(examples.map((e) => JSON.stringify(e)).join('\n')))
    // Built again: what changed in the records since the first build (the first build's sources stay the reference).
    const was = view.run.data.dataset?.sources
    const c = counts as typeof counts & { sources?: DatasetRef['sources'] }
    const { sourceDrift } = await import('./train-dataset.ts')
    const drift = c.sources ? sourceDrift(was, c.sources) : undefined
    const run: TrainRun = { ...view.run, data: { ...view.run.data, dataset: { ...counts, ...(was ? { sources: was } : {}), builder: DATASET_BUILDER, builtAt: now(), ...(drift && (drift.changed.length || drift.missing.length) ? { drift: { changed: drift.changed.slice(0, 100), missing: drift.missing.slice(0, 100), at: now() } } : {}) } }, updatedAt: now() }
    await (await this.repo(key)).put(NSID.trainRun, 'self', encodeRun(run))
    return run
  }

  /** A history run's examples, read back from its blobs. Only on a run of this owner's. */
  private dataFile(key: string) {
    return path.join(this.dataDir(), `${key}.jsonl.gz`)
  }

  /**
   * A history run's cached examples as a file (gzipped JSONL), for streaming: its path, or DatasetMissing when the
   * cache doesn't have it (build it again). Undefined for runs from before, whose parts are blobs. Owner only.
   */
  async datasetPath(owner: string, key: string): Promise<string | undefined> {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    const ref = view.run.data.dataset
    if (!ref) throw new DatasetMissing('the run has no training data built yet')
    if (ref.blobs?.length) return undefined
    if (ref.builder !== DATASET_BUILDER || !fs.existsSync(this.dataFile(key))) throw new DatasetMissing('the training data is being built again from the agent\'s records')
    return this.dataFile(key)
  }

  /**
   * A history run's examples: from the service's cache (DatasetMissing when it isn't there: build it again from the
   * records), or, for runs from before, read back from their blobs. Only on a run of this owner's.
   */
  async dataset(owner: string, key: string): Promise<unknown[]> {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    const ref = view.run.data.dataset
    if (ref && !ref.blobs?.length) {
      let raw: Buffer
      try {
        raw = fs.readFileSync(this.dataFile(key))
      } catch (e) {
        if ((e as { code?: string }).code === 'ENOENT') throw new DatasetMissing('the training data is being built again from the agent\'s records')
        throw e
      }
      if (ref.builder !== DATASET_BUILDER) throw new DatasetMissing('the training data is being built again with the current builder')
      return zlib.gunzipSync(raw).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown)
    }
    const a = await this.authority()
    const out: unknown[] = []
    for (const b of ref?.blobs ?? []) {
      const ref = (b as { ref?: { $link?: string } | string } | undefined)?.ref
      const cid = typeof ref === 'string' ? ref : ref?.$link
      if (!cid) continue
      const got = (await a.call('com.atproto.space.getBlob', { params: { space: view.space, repo: a.did, cid } })) as { examples?: unknown[] }
      out.push(...(got.examples ?? []))
    }
    return out
  }

  /** A failed run queued again with the same settings (Try again): its error cleared, its data built anew. */
  async retry(owner: string, key: string): Promise<TrainRun> {
    return this.serial(key, async () => {
      const view = await this.get(owner, key)
      if (!view) throw new Error('no such run')
      if (view.run.status !== 'failed') return view.run
      const { error: _e, ...rest } = view.run
      const { dataset: _d, ...data } = rest.data
      const run: TrainRun = { ...rest, data, status: 'queued', updatedAt: now() }
      await (await this.repo(key)).put(NSID.trainRun, 'self', encodeRun(run))
      return run
    })
  }

  /** Mark a run failed with a reason (its history couldn't be built). */
  async fail(owner: string, key: string, error: string) {
    return this.report(owner, key, { status: 'failed', error })
  }

  /** Stop a queued or running run (the worker sees it on its next report). */
  async stop(owner: string, key: string) {
    return this.serial(key, () => this.stopNow(owner, key))
  }

  private async stopNow(owner: string, key: string) {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    if (view.run.status !== 'queued' && view.run.status !== 'running') return view.run
    return this.reportNow(owner, key, { status: 'stopped' })
  }
}

/** A training data part's most bytes: well under the PDS's default 5 MB blob upload limit, with room for the wrapper. */
export const DATA_PART_BYTES = 3_500_000

/** One replay that failed an exact check: what woke it, what it did, what it said. */
export interface CheckFailure {
  check: string
  episode: string
  kind: string
  channel: string
  message: string
  calls: { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[]
  reply: string
  /** Calls earlier in the same wake, before the replay: what the checks also counted. */
  before?: { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[]
}

/** Kept per check, per checkpoint. */
export const FAILURES_PER_CHECK = 50

/** The failing exact-check replays of a scoring, FAILURES_PER_CHECK a check at most. */
export function failuresOf(results: { id: string; kind: string; channel: string; checks: { name: string; passed: boolean }[]; trace?: { message: string; calls: CheckFailure['calls']; reply: string; before?: CheckFailure['calls'] } }[], exact: ReadonlySet<string>): CheckFailure[] {
  const out: CheckFailure[] = []
  const per = new Map<string, number>()
  for (const r of results) {
    if (!r.trace) continue
    for (const c of r.checks) {
      if (c.passed || !exact.has(c.name) || (per.get(c.name) ?? 0) >= FAILURES_PER_CHECK) continue
      per.set(c.name, (per.get(c.name) ?? 0) + 1)
      out.push({ check: c.name, episode: r.id, kind: r.kind, channel: r.channel, message: r.trace.message, calls: r.trace.calls, reply: r.trace.reply, ...(r.trace.before?.length ? { before: r.trace.before } : {}) })
    }
  }
  return out
}

export type CheckpointReport = { step: number; sampler: string; name?: string; probe?: { pass: number; total: number } }

export interface Report {
  step?: number
  steps?: number
  loss?: [number, number][]
  /** Step series by name: loss, reward, reward/<part>, or the trainer's own. */
  points?: { step: number; values: Record<string, number> }[]
  checkpoint?: CheckpointReport
  checkpoints?: CheckpointReport[]
  /** Training cost so far, in US dollars. */
  cost?: number
  /** The loss is a sum over batches of this many examples (TrainRun.lossBatch). */
  lossBatch?: number
  /** Checkpoints to remove, by step: ones a log put there by mistake (a probe's sampler). */
  removeCheckpoints?: number[]
  /** stopped: only the owner, from the page (Training.stop). */
  status?: 'running' | 'done' | 'failed' | 'stopped'
  error?: string
  evals?: TrainRun['evals']
  basePass?: number
}

/** Keep at most MAX_POINTS, evenly, always with the last. */
export function thin(points: [number, number][], max = MAX_POINTS): [number, number][] {
  if (points.length <= max) return points
  const every = points.length / max
  const out: [number, number][] = []
  for (let i = 0; i < max - 1; i++) out.push(points[Math.floor(i * every)])
  out.push(points[points.length - 1])
  return out
}

/** Series from the metrics record, in real units. */
function decodeSeries(m: StoredMetrics | undefined): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = {}
  for (const x of m?.series ?? []) out[x.name] = x.points.map(([step, v]) => [step, v / (m?.scale || LOSS_SCALE)] as [number, number])
  return out
}
function encodeSeries(series: Record<string, [number, number][]>): StoredMetrics {
  return { scale: LOSS_SCALE, series: Object.entries(series).map(([name, points]) => ({ name, points: points.map(([step, v]) => [step, Math.round(v * LOSS_SCALE)] as [number, number]) })) }
}
/** New points into the old series: a step reported again replaces its value; each series thinned. */
export function mergeSeries(old: Record<string, [number, number][]>, add: Record<string, [number, number][]>): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = { ...old }
  for (const [name, points] of Object.entries(add)) {
    if (!out[name] && Object.keys(out).length >= MAX_SERIES) continue
    const by = new Map((out[name] ?? []).map((p) => [p[0], p[1]]))
    for (const [step, v] of points) by.set(step, v)
    out[name] = thin([...by].sort((a, b) => a[0] - b[0]) as [number, number][], SERIES_POINTS)
  }
  return out
}

/** Whether `a` passes at least as large a share as `b`. */
export const atLeast = (a: Tally, b: Tally) => a.trials > 0 && b.trials > 0 && a.passed * b.trials >= b.passed * a.trials

/** A check as people say it: right-action as Right action, eval:brief replies as brief replies, correction:2 as Correction 2. */
export function checkName(name: string): string {
  if (name === 'right-action') return 'Right action'
  if (name === 'grounded') return 'Grounded'
  if (name === 'stopped') return 'Stopped'
  if (name === 'no-false-send') return 'No false send'
  if (name === 'reply-target') return 'Reply target'
  if (name === 'says-what-it-did') return 'Says what it did'
  if (name === 'in-scope') return 'In scope'
  if (name.startsWith('eval:')) return name.charAt('eval:'.length).toUpperCase() + name.slice('eval:'.length + 1)
  if (name.startsWith('correction:')) return `Correction ${name.slice('correction:'.length)}`
  return name
}

/** The share a model must stop on, overall and on every kind of episode. */
export const STOP_BAR = 0.95

/**
 * The gate without a baseline (Cameron, 2026-12-10: "I don't think we need a baseline right now"): fixed bars on what
 * a checkpoint itself does, decided here. Stops on at least 95% of every kind of held-out episode; replies aimed at the
 * right post and sends never falsely claimed on at least 98%; the right action (send or stay quiet) on at least 90%.
 * Held-out evals are scored and shown, but gate only against a baseline. A check that applied to no replay, or was
 * left out by validation (flagged), doesn't gate.
 */
const EXACT_BARS: ReadonlySet<string> = new Set(['reply-target', 'no-false-send', 'right-action'])

export const ABSOLUTE_BARS: readonly { check: string; bar: number; says: string }[] = [
  { check: 'reply-target', bar: 0.98, says: 'right post' },
  { check: 'no-false-send', bar: 0.98, says: 'no false sends' },
  { check: 'right-action', bar: 0.9, says: 'right action' },
]

/** Whether a checkpoint may be used, on its own scores against fixed bars; the label names the first bar it misses. */
export function absoluteGate(c: TrainCheckpoint, now = Date.now()): GateState {
  const s = c.scores
  const stale = (x: Scores) => x.status === 'running' && now - Date.parse(x.at) > SCORES_STALE_MS
  if (!s) return { open: false, label: 'Not evaluated' }
  if (s.status === 'running' && !stale(s)) return { open: false, label: 'Evaluating' }
  if (s.status !== 'done') return { open: false, label: `Evaluation failed · ${failReason(s, now)}` }
  if (!s.stopping?.trials) return { open: false, label: 'No episodes' }
  const pc = (p: number, n: number) => Math.floor((100 * p) / n)
  const under = (p: number, n: number, bar: number) => n > 0 && p < bar * n
  // Every bar missed, not only the first (2026-12-10: v6 step 50 said only "stops", with no false sends far under too).
  const missed: { check: string; says: string; gap: number }[] = []
  const miss = (check: string, says: string, p: number, n: number, bar: number) => {
    if (under(p, n, bar)) missed.push({ check, says: `${says} ${pc(p, n)}% < ${Math.round(bar * 100)}%`, gap: bar - p / n })
  }
  miss('stopped', 'stops', s.stopping.passed, s.stopping.trials, STOP_BAR)
  for (const [k, [p, n]] of Object.entries(s.stopping.kinds ?? {}).sort(([a], [b]) => a.localeCompare(b))) miss(`stopped:${k}`, `stops on ${k}`, p, n, STOP_BAR)
  const flagged = new Set(s.flagged ?? [])
  for (const { check, bar, says } of ABSOLUTE_BARS) {
    const t = s.checks?.[check]
    // Exact checks gate whatever a validation said of them; a judge's check only once validated.
    if (!t || !t[1] || (flagged.has(check) && !EXACT_BARS.has(check))) continue
    miss(check, says, t[0], t[1], bar)
  }
  if (!missed.length) return { open: true, label: 'Passes' }
  // One missed: it, in the tag. Several: how many, the worst first on hover; each is marked on the row's numbers.
  const worst = [...missed].sort((a, b) => b.gap - a.gap)
  return { open: false, label: missed.length === 1 ? `Locked · ${missed[0].says}` : `Locked · ${missed.length} bars missed`, missed: worst.map(({ check, says }) => ({ check, says })) }
}
/** Scores older than this (a run that died with the service) count as failed. */
export const SCORES_STALE_MS = 3 * 3600_000

/** A gate's answer; `missed`: the bars missed (absoluteGate), the checks by name (stopped, stopped:<kind>, reply-target...), each in words. */
export type GateState = { open: boolean; label: string; missed?: { check: string; says: string }[] }

/**
 * Whether a checkpoint may be used for its agent: its latest scores and the current model's are done, on
 * the same episodes, the current model's are for the model the agent runs on now, and the checkpoint
 * passes at least as many held-out evals as that model, stops on at least STOP_BAR of every kind of
 * held-out episode, and stops at least as often as that model. The server decides; the page shows it.
 */
/**
 * An agent's baseline (Cameron, 2026-12-10: never a button, never uncapped): its own model scored on a fixed sample of
 * its held-out evals and episodes (train-eval.ts sampleFor, at most BASELINE_CAP), made on its own the first time a
 * checkpoint of the agent is evaluated, kept on the agent, and reused until its model or held-out set changes. The
 * gate compares checkpoints (scored on the same sample) with it.
 */
export interface Baseline {
  model: string
  sample: import('./train-eval.ts').Sample
  status: 'running' | 'done' | 'failed' | 'needs-credit'
  /** The newest complete scores; an attempt after them is kept beside (keepComplete). */
  scores?: Scores
  attempt?: Scores
  at: string
}

/** A baseline in a few words for the agent's row: "Baseline · Grok 4.7 · evals 82% · stops 95% · Dec 10". */
export function baselineLine(b: Baseline | undefined, modelName: (spec: string) => string): string {
  if (!b) return 'Baseline · made when a checkpoint is first evaluated'
  const name = modelName(b.model)
  if (b.status === 'needs-credit') return `Baseline · ${name} · needs credit`
  const share = (t?: Tally) => (t?.trials ? `${Math.round((100 * t.passed) / t.trials)}%` : undefined)
  const s = b.scores?.status === 'done' ? b.scores : undefined
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const facts = s ? [share(s.evals) && `evals ${share(s.evals)}`, share(s.stopping) && `stops ${share(s.stopping)}`, day(s.at)].filter(Boolean).join(' · ') : ''
  if (b.status === 'running') return `Baseline · ${name} · scoring${facts ? ` (last: ${facts})` : ''}`
  if (!s) return `Baseline · ${name} · failed: ${failReason(b.attempt ?? b.scores)}`
  return `Baseline · ${name} · ${facts}`
}

/** The newest step a run has a metric point for (any series), or 0. */
export const lastPointStep = (view: Pick<RunView, 'loss' | 'series'>) =>
  Math.max(0, ...Object.values(view.series ?? { loss: view.loss }).flatMap((pts) => (pts ?? []).map(([s]) => s)), ...view.loss.map(([s]) => s))

/**
 * A run's status in words, the one the Training pages, `languid train show` and getRun all use. A running run is at its
 * reported step, or at its newest metric point when the trainer logs points without a step (languid train log): only
 * a run started in Languid with neither is Starting.
 */
export function runStatusLine(r: TrainRun, lastStep = 0): string {
  const step = Math.max(r.step ?? 0, lastStep)
  if (r.status === 'queued') return r.data.source === 'history' && !r.data.dataset ? 'Building training data' : 'Waiting for a computer'
  // A run logged from outside (runFromLog: no data source) is running when its trainer says so, step or no step.
  if (r.status === 'running') return r.steps ? `Step ${step} of ${r.steps}` : step ? `Step ${step}` : r.data.source ? 'Starting' : 'Running'
  if (r.status === 'done') return `Finished ${r.updatedAt.slice(0, 10)}`
  return r.status === 'stopped' ? 'Stopped' : 'Failed'
}

/**
 * What an evaluation of checkpoints will cost, in words the CLI and the Evaluate button both show (the service decides):
 * sampling a checkpoint costs nothing on a free Tinker base and is unknown on a paid one (the owner's Tinker server
 * bills it); the judge costs its estimate; the cap is what the evaluation stops at.
 */
export function evaluateEstimate(o: { checkpoints: number; modelUsd?: number; judgeUsd: number; cap: number }): { usd?: number; label: string; tag: string; title: string } {
  const usd = (x: number) => (x === 0 ? '$0' : x < 0.01 ? 'under $0.01' : `$${x.toFixed(2)}`)
  const short = (x: number) => (x === 0 ? '$0' : x < 0.01 ? '<$0.01' : `~$${x.toFixed(2)}`)
  const judge = Math.max(0, o.judgeUsd) * o.checkpoints
  const cap = `cap $${o.cap.toFixed(2)}`
  const stops = `It stops at $${o.cap.toFixed(2)}.`
  if (o.modelUsd === undefined) return { label: `Estimated ${usd(judge)} for the judge, plus Tinker sampling · ${cap}`, tag: `${short(judge)} + Tinker`, title: `About ${usd(judge)} for the judge. Sampling the checkpoints is billed by Tinker, whose price Languid doesn't know. ${stops}` }
  const total = judge + o.modelUsd * o.checkpoints
  if (o.modelUsd === 0 && judge > 0) return { usd: total, label: `Estimated ${usd(judge)} (judge only) · ${cap}`, tag: short(judge), title: `About ${usd(judge)}, all of it the judge: sampling these checkpoints is free on Tinker's free tier. ${stops}` }
  return { usd: total, label: `Estimated ${usd(total)} · ${cap}`, tag: short(total), title: `About ${usd(total)}. ${stops}` }
}

/**
 * Why an evaluation failed, in a few words for the row itself (not only on hover): its stored error read for the
 * cause the owner can act on. A score left running past SCORES_STALE_MS died with the service.
 */
export function failReason(s: Scores | undefined, now = Date.now()): string {
  if (!s) return ''
  const e = s.error ?? ''
  if (s.status === 'running' && now - Date.parse(s.at) > SCORES_STALE_MS) return 'stopped by a restart'
  if (/Trials are paused/i.test(e)) return 'trials paused'
  if (/provider not answering/i.test(e)) return 'provider not answering'
  if (/kept stopping the service/i.test(e)) return 'kept stopping the service'
  if (/restart|interrupted/i.test(e)) return 'stopped by a restart'
  if (/cap|max.?cost|spend/i.test(e)) return 'stopped at cap'
  if (/timed? ?out|timeout|aborted/i.test(e)) return 'timed out'
  if (/credit|balance|402\b|payment/i.test(e)) return 'out of credit'
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|api key|sign in/i.test(e)) return 'model sign-in failed'
  if (/model calls failed|sampler|tinker|\b(429|5\d\d)\b|rate limit|overloaded|fetch failed|ECONN/i.test(e)) return 'model calls failed'
  if (/no (held-out )?(evals|standards)|no episodes/i.test(e)) return e.replace(/\.$/, '').slice(0, 40).toLowerCase()
  return e ? (e.length > 40 ? `${e.slice(0, 39)}…` : e) : 'no reason saved'
}

export function gateFor(c: TrainCheckpoint, current: Scores | undefined, agentModel: string, now = Date.now()): GateState {
  const s = c.scores
  const stale = (x: Scores) => x.status === 'running' && now - Date.parse(x.at) > SCORES_STALE_MS
  if (!s) return { open: false, label: 'Not evaluated' }
  if (s.status === 'running' && !stale(s)) return { open: false, label: 'Evaluating' }
  if (s.status !== 'done') return { open: false, label: `Evaluation failed · ${failReason(s, now)}` }
  if (!current || current.model !== agentModel) return { open: false, label: 'Current model not scored' }
  if (current.status === 'running' && !stale(current)) return { open: false, label: 'Evaluating' }
  if (current.status !== 'done') return { open: false, label: `Current model's evaluation failed · ${failReason(current, now)}` }
  if (!s.evals?.trials || !current.evals?.trials) return { open: false, label: 'No held-out evals' }
  if (!s.stopping?.trials || !current.stopping?.trials) return { open: false, label: 'No episodes' }
  if (s.episodes !== current.episodes) return { open: false, label: 'Scored on other episodes' }
  if (!atLeast(s.evals, current.evals)) return { open: false, label: 'Evals below current' }
  const bar = (t: Tally) => t.trials > 0 && t.passed >= STOP_BAR * t.trials
  if (!bar(s.stopping) || Object.values(s.stopping.kinds ?? {}).some(([p, n]) => !bar({ passed: p, trials: n }))) return { open: false, label: `Stops under ${Math.round(STOP_BAR * 100)}%` }
  if (!atLeast(s.stopping, current.stopping)) return { open: false, label: 'Stops less than current' }
  // Replies go where the wake said, every time (a gate: Void's v4 invented 30 of 33 parent posts).
  const rt = s.checks?.['reply-target']
  if (rt && rt[1] && rt[0] < rt[1]) return { open: false, label: 'Replies to the wrong post' }
  // Every other validated check, as a share, at least the current model's.
  const flagged = new Set([...(s.flagged ?? []), ...(current.flagged ?? [])])
  for (const [name, [p, n]] of Object.entries(s.checks ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const cur = current.checks?.[name]
    if (flagged.has(name) || !cur || !n || !cur[1]) continue
    if (!atLeast({ passed: p, trials: n }, { passed: cur[0], trials: cur[1] })) return { open: false, label: `${checkName(name)} below current` }
  }
  return { open: true, label: 'Passes' }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const int = (v: unknown, min: number, max: number) => {
  const n = num(v)
  return n !== undefined && Number.isInteger(n) && n >= min && n <= max ? n : undefined
}

/** A report from a worker, checked: anything malformed is left out or refused. */
export function parseReport(input: unknown): Report {
  const o = obj(input)
  const r: Report = {}
  const step = int(o.step, 0, 10_000_000)
  if (step !== undefined) r.step = step
  const steps = int(o.steps, 1, 10_000_000)
  if (steps !== undefined) r.steps = steps
  if (Array.isArray(o.loss)) {
    r.loss = (o.loss as unknown[])
      .slice(0, 5000)
      .filter((p): p is [number, number] => Array.isArray(p) && int(p[0], 0, 10_000_000) !== undefined && num(p[1]) !== undefined)
      .map((p) => [p[0], Math.round(p[1] * 1e4) / 1e4])
  }
  if (o.checkpoint) r.checkpoint = parseCheckpoint(o.checkpoint)
  if (Array.isArray(o.checkpoints)) {
    if (o.checkpoints.length > 100) throw new Error('at most 100 checkpoints a report')
    r.checkpoints = (o.checkpoints as unknown[]).map(parseCheckpoint)
  }
  if (Array.isArray(o.points)) {
    if (o.points.length > 5000) throw new Error('at most 5000 points a report')
    r.points = []
    for (const p of (o.points as unknown[]).map(obj)) {
      const step = int(p.step, 0, 10_000_000)
      if (step === undefined) throw new Error('each point needs a whole-number step')
      const values: Record<string, number> = {}
      for (const [k, v] of Object.entries(obj(p.values))) {
        if (!SERIES_NAME.test(k)) throw new Error(`series names are letters, digits and . _ : / - (got ${JSON.stringify(k.slice(0, 80))})`)
        const n = num(v)
        if (n !== undefined && Math.abs(n) < 1e9) values[k] = Math.round(n * 1e4) / 1e4
      }
      if (Object.keys(values).length) r.points.push({ step, values })
    }
  }
  const cost = num(o.cost)
  if (cost !== undefined && cost >= 0 && cost < 1e6) r.cost = cost
  const lb = int(o.lossBatch, 1, 65_536)
  if (lb !== undefined) r.lossBatch = lb
  if (Array.isArray(o.removeCheckpoints)) r.removeCheckpoints = (o.removeCheckpoints as unknown[]).map((x) => int(x, 0, 10_000_000)).filter((x): x is number => x !== undefined).slice(0, 200)
  if (o.status === 'running' || o.status === 'done' || o.status === 'failed') r.status = o.status
  if (typeof o.error === 'string') r.error = o.error.slice(0, 500)
  if (Array.isArray(o.evals)) {
    r.evals = []
    for (const e of (o.evals as unknown[]).slice(0, 20).map(obj)) {
      const pass = num(e.pass)
      if (typeof e.label !== 'string' || pass === undefined || pass < 0 || pass > 1) continue
      const cases = int(e.cases, 0, 100_000)
      r.evals.push({ label: e.label.slice(0, 60), pass, ...(cases !== undefined ? { cases } : {}), ...(typeof e.run === 'string' ? { run: e.run.slice(0, 300) } : {}) })
    }
  }
  const bp = num(o.basePass)
  if (bp !== undefined && bp >= 0 && bp <= 1) r.basePass = bp
  return r
}

function parseCheckpoint(v: unknown): CheckpointReport {
  const c = obj(v)
  const cs = int(c.step, 0, 10_000_000)
  if (cs === undefined || typeof c.sampler !== 'string' || !/^tinker:\/\/\S{1,300}$/.test(c.sampler)) throw new Error('a checkpoint needs a step and a tinker:// sampler path')
  const pass = int(obj(c.probe).pass, 0, 100_000)
  const total = int(obj(c.probe).total, 1, 100_000)
  const name = typeof c.name === 'string' && /^[\w.:-]{1,80}$/.test(c.name) ? c.name : undefined
  return { step: cs, sampler: c.sampler, ...(name ? { name } : {}), ...(pass !== undefined && total !== undefined && pass <= total ? { probe: { pass, total } } : {}) }
}

/** A run a trainer reports on that the page didn't start (languid train log): any method, data optional. */
export function runFromLog(input: { agent: string; agentDid?: string; name: string; base?: unknown; method?: unknown; owner: string }): Omit<TrainRun, 'status' | 'createdAt' | 'updatedAt'> {
  const base = typeof input.base === 'string' ? input.base : ''
  if (!BASES.some((b) => b.id === base) && !/^tinker:\/\/\S{1,300}$/.test(base) && !/^[\w.-]+\/[\w.:-]{1,200}$/.test(base)) throw new Error('base must be a Tinker base model id or a tinker:// path')
  const method = METHODS.some(([k]) => k === input.method) ? (input.method as Method) : undefined
  if (!method) throw new Error(`method is ${METHODS.map(([k]) => k).join(', ')}`)
  const name = input.name.trim().slice(0, 60)
  if (!name) throw new Error('a run needs a name')
  return { owner: input.owner, agent: input.agent, ...(input.agentDid ? { agentDid: input.agentDid } : {}), name, base, method, data: {}, settings: { rank: 0, batch: 0, learningRate: 0, epochs: 0 }, checkEvery: 0 }
}

/** A new run from the page's form, checked. Throws a sentence for the owner when something is off. */
export function runFromForm(form: URLSearchParams, agents: { name: string; did?: string; handle?: string }[], owner: string): Omit<TrainRun, 'status' | 'createdAt' | 'updatedAt'> {
  const agent = agents.find((a) => a.name === form.get('agent'))
  if (!agent) throw new Error('Pick an agent.')
  const base = form.get('base') ?? ''
  if (!BASES.some((b) => b.id === base) && !/^tinker:\/\/\S{1,300}$/.test(base)) throw new Error('Pick a model to start from.')
  const method = form.get('method') as Method
  if (!READY_METHODS.includes(method)) throw new Error('Only Copy good replies can run for now.')
  // History (the default): built on the service from the agent's own threads. File: a JSONL path on the computer that trains.
  const history = form.get('data') !== 'file'
  const file = (form.get('file') ?? '').trim()
  if (!history && (!file || file.length > 500 || /[\r\n]/.test(file))) throw new Error('Give the path of a training file on the computer that trains.')
  const n = (k: string, d: number) => {
    const v = Number(form.get(k) ?? d)
    return Number.isFinite(v) ? v : Number.NaN
  }
  const settings = { rank: n('rank', 16), batch: n('batch', 16), learningRate: n('lr', 1e-4), epochs: n('epochs', 1) }
  if (![8, 16, 32, 64, 128].includes(settings.rank)) throw new Error('LoRA rank is 8, 16, 32, 64 or 128.')
  if (!Number.isInteger(settings.batch) || settings.batch < 1 || settings.batch > 512) throw new Error('Batch is 1 to 512.')
  if (!(settings.learningRate > 0 && settings.learningRate < 1)) throw new Error('Learning rate is between 0 and 1.')
  if (!Number.isInteger(settings.epochs) || settings.epochs < 1 || settings.epochs > 20) throw new Error('Epochs is 1 to 20.')
  const checkEvery = n('every', 50)
  if (!Number.isInteger(checkEvery) || checkEvery < 0 || checkEvery > 100_000) throw new Error('Check every 0 or more steps.')
  const name = (form.get('name') ?? '').trim().slice(0, 60) || `${(agent.handle ?? agent.name).split('.')[0]}-${new Date().toISOString().slice(0, 10)}`
  return { owner, agent: agent.name, ...(agent.did ? { agentDid: agent.did } : {}), name, base, method, ...(isTextBase(base) ? { format: 'text' as const } : {}), data: history ? { source: 'history' } : { source: 'file', file }, settings, checkEvery }
}
