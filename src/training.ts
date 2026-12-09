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
// Only TRAINING_HANDLES see any of it for now (Cameron, 2026-12-09).

import { SpaceRepo, type Actor } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { NSID, now } from './records.ts'
import { formatSpaceUri, sameSpaceUri } from './space-uri.ts'

/** The accounts that see Training (Cameron, 2026-12-09: "gate it to just void.comind.network, cameron.stream, cameron.languid.ai"). */
export const TRAINING_HANDLES = ['void.comind.network', 'cameron.stream', 'cameron.languid.ai']
export const trainingAllowed = (handle: string | undefined) => !!handle && TRAINING_HANDLES.includes(handle.toLowerCase())

export const TRAINING_PATH = '/training'

export const METHODS = [
  ['sft', 'Copy good replies', 'Learns to write like the replies it is given.'],
  ['dpo', 'Prefer better replies', 'Learns from pairs: a reply that passed, and one that failed.'],
  ['rl', 'Learn from scores', 'Answers Standards in a copy of the agent, with real tools, and learns from the scores.'],
] as const
export type Method = (typeof METHODS)[number][0]
/** The methods a worker can run today; the others show, but can't be picked. */
export const READY_METHODS: Method[] = ['sft']

/** Base models a run can start from. Tinker's free tier covers Inkling 2 Mini; Tinker bills for the rest. */
export const BASES = [
  { id: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', name: 'Inkling 2 Mini', free: true },
  { id: 'thinkingmachines/Inkling-2-Small', name: 'Inkling 2 Small', free: false },
] as const

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

/** ai.languid.train.run, rkey self. */
export interface TrainRun {
  owner: string
  /** The agent the run is for, by name, and its DID. */
  agent: string
  agentDid?: string
  name: string
  /** A Tinker base model id, or a tinker:// sampler path to continue from. */
  base: string
  method: Method
  /** Where the examples come from: a JSONL file of chat examples on the computer that trains. */
  data: {
    file?: string
    /** The rollout results the examples came from (src/train-rollouts.ts), each in one of the owner's training spaces: never holdout data. */
    from?: { uri: string; cid: string }[]
  }
  settings: { rank: number; batch: number; learningRate: number; epochs: number }
  /** Probe the Standards every this many steps (0: only at the end). */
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
  /** The base model's pass rate on the same Standards, for comparison. */
  basePass?: number
  createdAt: string
  updatedAt: string
}

export interface TrainCheckpoint {
  step: number
  sampler: string
  /** Probes that passed every check, of how many. */
  probe?: { pass: number; total: number }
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

// Records hold no floats (the atproto data model has none): a run's learning rate and pass rates are kept as
// decimal strings, and loss as integers in units of 1/LOSS_SCALE nats. encodeRun/decodeRun convert.
const LOSS_SCALE = 10_000
type StoredLoss = { scale: number; points: [number, number][] }
type StoredRun = Omit<TrainRun, 'settings' | 'evals' | 'basePass'> & {
  settings: Omit<TrainRun['settings'], 'learningRate'> & { learningRate: string }
  evals?: (Omit<NonNullable<TrainRun['evals']>[number], 'pass'> & { pass: string })[]
  basePass?: string
}
function encodeRun(run: TrainRun): Record<string, unknown> {
  const { basePass, evals, ...rest } = run
  const out: StoredRun = { ...rest, settings: { ...run.settings, learningRate: String(run.settings.learningRate) } }
  if (evals) out.evals = evals.map((e) => ({ ...e, pass: String(e.pass) }))
  if (basePass !== undefined) out.basePass = String(basePass)
  return out as unknown as Record<string, unknown>
}
function decodeRun<T extends { value: StoredRun } | null | undefined>(rec: T): T extends null | undefined ? T : { value: TrainRun } {
  if (!rec) return rec as never
  const { basePass, evals, ...rest } = rec.value
  const run: TrainRun = { ...rest, settings: { ...rest.settings, learningRate: Number(rest.settings.learningRate) } }
  if (evals) run.evals = evals.map((e) => ({ ...e, pass: Number(e.pass) }))
  if (basePass !== undefined) run.basePass = Number(basePass)
  return { ...rec, value: run } as never
}

/** The loss curve: [step, loss] pairs, thinned to at most MAX_POINTS. */
export interface TrainLoss {
  points: [number, number][]
}
const MAX_POINTS = 2000

export interface RunView {
  key: string
  space: string
  run: TrainRun
  loss: [number, number][]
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
    const [loss, checkpoints] = await Promise.all([
      repo.get<StoredLoss>(NSID.trainLoss, 'self'),
      repo.list<TrainCheckpoint>(NSID.trainCheckpoint),
    ])
    return {
      key,
      space: repo.space,
      run: run.value,
      loss: (loss?.value.points ?? []).map(([step, v]) => [step, v / LOSS_SCALE] as [number, number]),
      checkpoints: checkpoints.map((c) => c.value).sort((x, y) => x.step - y.step),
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
  async claim(owner: string, worker: string): Promise<{ key: string; run: TrainRun } | undefined> {
    const queued = (await this.list(owner)).filter((r) => r.run.status === 'queued').reverse()
    const next = queued[0]
    if (!next) return undefined
    const run: TrainRun = { ...next.run, status: 'running', worker: worker.slice(0, 100), step: 0, updatedAt: now() }
    await (await this.repo(next.key)).put(NSID.trainRun, 'self', encodeRun(run))
    return { key: next.key, run }
  }

  /** What a worker reports: progress, loss points, a checkpoint, the end. Only on a run of this owner's. */
  async report(owner: string, key: string, r: Report): Promise<TrainRun> {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    const repo = await this.repo(key)
    if (r.loss?.length) {
      const points = thin([...view.loss, ...r.loss].sort((x, y) => x[0] - y[0]))
      await repo.put(NSID.trainLoss, 'self', { scale: LOSS_SCALE, points: points.map(([step, v]) => [step, Math.round(v * LOSS_SCALE)]) } satisfies StoredLoss)
    }
    if (r.checkpoint) {
      const c: TrainCheckpoint = { step: r.checkpoint.step, sampler: r.checkpoint.sampler, ...(r.checkpoint.probe ? { probe: r.checkpoint.probe } : {}), createdAt: now() }
      await repo.put(NSID.trainCheckpoint, `step-${c.step}`, c as unknown as Record<string, unknown>)
    }
    const run: TrainRun = {
      ...view.run,
      ...(r.step !== undefined ? { step: r.step } : {}),
      ...(r.steps !== undefined ? { steps: r.steps } : {}),
      ...(r.checkpoint ? { sampler: r.checkpoint.sampler } : {}),
      // A stopped run stays stopped: the worker learns it from the status this answers with.
      ...(r.status && view.run.status !== 'stopped' ? { status: r.status } : {}),
      ...(r.error ? { error: r.error.slice(0, 500) } : {}),
      ...(r.evals ? { evals: r.evals } : {}),
      ...(r.basePass !== undefined ? { basePass: r.basePass } : {}),
      updatedAt: now(),
    }
    await repo.put(NSID.trainRun, 'self', encodeRun(run))
    return run
  }

  /** Record a checkpoint's promotion (src/train-promote.ts). Only on a run of this owner's. */
  async setPromotion(owner: string, key: string, step: number, promotion: Promotion) {
    const view = await this.get(owner, key)
    const c = view?.checkpoints.find((x) => x.step === step)
    if (!view || !c) throw new Error('no such checkpoint')
    await (await this.repo(key)).put(NSID.trainCheckpoint, `step-${step}`, { ...c, promotion } as unknown as Record<string, unknown>)
  }

  /** Stop a queued or running run (the worker sees it on its next report). */
  async stop(owner: string, key: string) {
    const view = await this.get(owner, key)
    if (!view) throw new Error('no such run')
    if (view.run.status !== 'queued' && view.run.status !== 'running') return view.run
    return this.report(owner, key, { status: 'stopped' })
  }
}

export interface Report {
  step?: number
  steps?: number
  loss?: [number, number][]
  checkpoint?: { step: number; sampler: string; probe?: { pass: number; total: number } }
  /** stopped: only the owner, from the page (Training.stop). */
  status?: 'running' | 'done' | 'failed' | 'stopped'
  error?: string
  evals?: TrainRun['evals']
  basePass?: number
}

/** Keep at most MAX_POINTS, evenly, always with the last. */
export function thin(points: [number, number][]): [number, number][] {
  if (points.length <= MAX_POINTS) return points
  const every = points.length / MAX_POINTS
  const out: [number, number][] = []
  for (let i = 0; i < MAX_POINTS - 1; i++) out.push(points[Math.floor(i * every)])
  out.push(points[points.length - 1])
  return out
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
  const c = o.checkpoint ? obj(o.checkpoint) : undefined
  if (c) {
    const cs = int(c.step, 0, 10_000_000)
    if (cs === undefined || typeof c.sampler !== 'string' || !/^tinker:\/\/\S{1,300}$/.test(c.sampler)) throw new Error('a checkpoint needs a step and a tinker:// sampler path')
    const pass = int(obj(c.probe).pass, 0, 100_000)
    const total = int(obj(c.probe).total, 1, 100_000)
    r.checkpoint = { step: cs, sampler: c.sampler, ...(pass !== undefined && total !== undefined && pass <= total ? { probe: { pass, total } } : {}) }
  }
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

/** A new run from the page's form, checked. Throws a sentence for the owner when something is off. */
export function runFromForm(form: URLSearchParams, agents: { name: string; did?: string; handle?: string }[], owner: string): Omit<TrainRun, 'status' | 'createdAt' | 'updatedAt'> {
  const agent = agents.find((a) => a.name === form.get('agent'))
  if (!agent) throw new Error('Pick an agent.')
  const base = form.get('base') ?? ''
  if (!BASES.some((b) => b.id === base) && !/^tinker:\/\/\S{1,300}$/.test(base)) throw new Error('Pick a model to start from.')
  const method = form.get('method') as Method
  if (!READY_METHODS.includes(method)) throw new Error('Only Copy good replies can run for now.')
  const file = (form.get('file') ?? '').trim()
  if (!file || file.length > 500 || /[\r\n]/.test(file)) throw new Error('Give the path of a training file on the computer that trains.')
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
  return { owner, agent: agent.name, ...(agent.did ? { agentDid: agent.did } : {}), name, base, method, data: { file }, settings, checkEvery }
}
