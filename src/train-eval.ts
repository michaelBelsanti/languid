// Scoring models for Training (src/training.ts): a checkpoint, or the agent's current model, on the agent's
// held-out evals and its held-out episodes (src/episodes.ts). The service decides from these scores
// whether a checkpoint may be used for its agent (training.ts gateFor).
//
// Episode sets are private: records in the agent's holdout space (the owner is its only member), each
// pointing at a blob with the set's JSON. `generated` holds the episodes cut from the agent's own threads;
// `import-<tid>` each hand-made file. Only held-out episodes are scored; the rest are for training.

import { scoreBatch, scoreReply, type StyleProfile } from './style-profile.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomicQuiet } from './durable.ts'
import { evalRun, outsideEvalRun, withEvalRun } from './eval-guard.ts'
import type { Actor } from './atproto/space.ts'
import { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { PRICE_PER_M_INPUT } from './auto-approve.ts'
import { managedPrice } from './owners.ts'
import { NSID } from './records.ts'
import { STYLE_KEY } from './style-store.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { ALWAYS_HELD, runEpisodes, tallyEpisodes, type CheckOptions, type EpContext, type EpMessage, type Episode, type EpisodeResult, type EpisodeSet, type StepFn } from './episodes.ts'
import type { RemoteJobs } from './remote-jobs.ts'
import type { ScorePayload } from './job-worker.ts'
import { EXACT_CHECKS, renamedCheck, type Criterion, type EpisodeJudge, type Validation } from './episode-checks.ts'
import { REMOTE_OK } from './remote-steps.ts'
import { RunTally, withRunTally } from './runs.ts'
import type { Scores, Tally } from './training.ts'

export const EPISODES_NSID = NSID.trainEpisodes

/** An agent's episodes by source, and how many are held out, from its sets' records (no blobs read). */
export async function episodeCounts(owner: Actor, space: string): Promise<{ sources: Record<string, number>; count: number; holdout: number }> {
  const records = (await new SpaceRepo(owner, space, owner.did).list<EpisodesRecord>(EPISODES_NSID).catch((e) => {
    if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
    throw e
  })).filter((r) => r.rkey !== STYLE_KEY)
  const sources: Record<string, number> = {}
  let count = 0
  let holdout = 0
  for (const r of records) {
    count += r.value.count
    holdout += r.value.holdout
    for (const [k, n] of Object.entries(r.value.sources ?? { [r.value.source === 'import' ? 'imported' : 'generated-wake']: r.value.count })) {
      const kind = k === 'standard-attribute' ? 'eval-attribute' : k // the source's name before Standards became Evals
      sources[kind] = (sources[kind] ?? 0) + n
    }
  }
  return { sources, count, holdout }
}

/** An episode set's record: counts for the page, the set itself in a blob. */
export interface EpisodesRecord {
  source: 'generated' | 'import' | 'feedback'
  /** Channels the set was cut from (generated), or the file's name (import). */
  label: string
  count: number
  holdout: number
  kinds: Record<string, number>
  /** Episodes by where they came from (episodes.ts EpisodeSource). */
  sources?: Record<string, number>
  blob: unknown
  createdAt: string
}

const blobCid = (b: unknown) => {
  const ref = (b as { ref?: { $link?: string } | string } | undefined)?.ref
  return typeof ref === 'string' ? ref : ref?.$link
}

/** Write a set into the holdout space (`space`, opened by the caller). Replaces a set with the same key. */
export async function saveEpisodes(owner: Actor, space: string, rkey: string, set: EpisodeSet, meta: { source: EpisodesRecord['source']; label: string }): Promise<EpisodesRecord> {
  const json = JSON.stringify(set)
  if (json.length > 9_000_000) throw new Error('that episode set is too big; use fewer threads or a channel')
  const blob = (await owner.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { body: set })).blob
  const kinds: Record<string, number> = {}
  const sources: Record<string, number> = {}
  for (const e of set.episodes) {
    kinds[e.kind] = (kinds[e.kind] ?? 0) + 1
    sources[e.source?.kind ?? meta.source] = (sources[e.source?.kind ?? meta.source] ?? 0) + 1
  }
  const rec: EpisodesRecord = { ...meta, count: set.episodes.length, holdout: set.episodes.filter((e) => e.holdout).length, kinds, sources, blob, createdAt: new Date().toISOString() }
  await new SpaceRepo(owner, space, owner.did).put(EPISODES_NSID, rkey, rec as unknown as Record<string, unknown>)
  return rec
}

export const importKey = () => `import-${tid()}`
/** The record holding the owner's imported known-good replies (one, merged on each import). */
export const GOOD_KEY = 'good-replies'
/** At most this many imported good replies are kept. */
export const GOOD_MAX = 3000

/**
 * Past replies the owner says were good, from JSONL (languid train import-good): each line `{ message, reply, at?,
 * channel? }`, or a chat example `{ messages: [...] }` (the last user message and the assistant's reply after it).
 * Deduped by message and reply. Throws a sentence naming the line on anything malformed.
 */
export function goodRepliesFrom(jsonl: string, context: string): import('./episodes.ts').Episode[] {
  const out = new Map<string, import('./episodes.ts').Episode>()
  const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : typeof (p as { text?: unknown })?.text === 'string' ? (p as { text: string }).text : '')).join('') : '')
  jsonl.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line)
    } catch {
      throw new Error(`line ${i + 1}: not JSON`)
    }
    let message = text(o.message ?? o.prompt)
    let reply = text(o.reply ?? o.completion)
    if (Array.isArray(o.messages)) {
      const ms = o.messages as { role?: string; content?: unknown }[]
      const a = ms.map((m) => m?.role).lastIndexOf('assistant')
      const u = ms.slice(0, a < 0 ? 0 : a).map((m) => m?.role).lastIndexOf('user')
      if (a >= 0) reply = text(ms[a].content)
      if (u >= 0) message = text(ms[u].content)
    }
    if (!message.trim() || !reply.trim()) throw new Error(`line ${i + 1}: needs a message and a reply`)
    const atRaw = o.at ?? o.date ?? o.createdAt ?? o.timestamp
    const at = typeof atRaw === 'string' && Number.isFinite(Date.parse(atRaw)) ? new Date(Date.parse(atRaw)).toISOString() : undefined
    const channel = (['colibri', 'bluesky', 'discord', 'telegram', 'group'] as const).find((c) => c === o.channel) ?? 'other'
    const id = `good-${crypto.createHash('sha256').update(`${message}\n${reply}`).digest('hex').slice(0, 16)}`
    // A repeat keeps the first, unless only the repeat says when it was.
    if (out.has(id) && (out.get(id)!.at || !at)) return
    out.set(id, {
      id, kind: 'inbound', source: { kind: 'imported', ref: 'good' }, channel, context,
      messages: [{ role: 'user', text: message.slice(0, 12_000) }], maxSends: 1, maxSteps: 1,
      recordedReply: reply.slice(0, 4000), ...(at ? { at } : {}), holdout: true,
    })
  })
  if (!out.size) throw new Error('the file has no replies')
  return [...out.values()]
}

/**
 * An episode from a set written before 2026-12-10's labels: an unanswered wake labeled silent with no signal for it
 * (not its own message, not the owner's mark). Those taught that never acting passes; they're left out when loaded.
 */
export const silentByDefault = (e: import('./episodes.ts').Episode) =>
  e.kind === 'inbound' && e.expect === 'silent' && !e.source?.expect && (e.recorded?.length ?? 0) === 0 && e.source?.kind === 'generated-wake'

export const CHECKS_NSID = NSID.trainChecks

/** An agent's checks and how each did in validation, on one version of its episodes (records hold no floats: agreement in thousandths). */
export interface ChecksRecord {
  episodes: string
  judge?: string
  criteria: Criterion[]
  checks: Record<string, Omit<Validation[string], 'agreement'> & { agreement: number }>
  /** What the judge read for two good moments (private, like the episodes): to check its input. */
  samples?: { episode: string; step: string }[]
  /** Known-good moments a judge check failed, for the owner to answer (👍/👎 on the Training page). Private, like the episodes. */
  disputed?: import('./episode-checks.ts').Disputed[]
  at: string
}

export async function saveValidation(owner: Actor, space: string, rec: { episodes: string; judge?: string; criteria: Criterion[]; validation: Validation; samples?: { episode: string; step: string }[]; disputed?: import('./episode-checks.ts').Disputed[] }) {
  const checks: ChecksRecord['checks'] = {}
  for (const [k, v] of Object.entries(rec.validation)) checks[k] = { ...v, agreement: Math.round(v.agreement * 1000) }
  const value: ChecksRecord = { episodes: rec.episodes, ...(rec.judge ? { judge: rec.judge } : {}), criteria: rec.criteria, checks, ...(rec.samples?.length ? { samples: rec.samples } : {}), ...(rec.disputed?.length ? { disputed: rec.disputed } : {}), at: new Date().toISOString() }
  await new SpaceRepo(owner, space, owner.did).put(CHECKS_NSID, 'self', value as unknown as Record<string, unknown>)
}

/** The agent's corrections (src/corrections.ts), in its holdout space: none when the space isn't there yet. */
export async function loadCorrections(owner: Actor, space: string) {
  const { CORRECTION_NSID } = await import('./corrections.ts')
  return new SpaceRepo(owner, space, owner.did).list<import('./corrections.ts').Correction>(CORRECTION_NSID).catch((e: unknown) => {
    if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RecordNotFound')) return []
    throw e
  })
}

/** Moments the owner marked bad (languid train episodes mark-bad): episode ids or threads, in the holdout space. */
export interface Marks {
  /** bad (the default): a known-bad moment; silent: silence was right there (an unanswered wake is never silent otherwise). */
  marks: { ref: string; /** bad (default); silent: silence was right; good: the owner confirmed a reply a check had failed. */ kind?: 'bad' | 'silent' | 'good'; /** An eval's check (eval:<name>) the moment is known-bad for. */ eval?: string; note?: string; at: string }[]
}
export async function loadMarks(owner: Actor, space: string): Promise<Marks['marks']> {
  const r = await new SpaceRepo(owner, space, owner.did).get<Marks>(NSID.trainMarks, 'self').catch((e) => {
    if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RecordNotFound')) return null
    throw e
  })
  // Marks saved before Standards became Evals name their check in `standard` (standard:<name>); the next write saves them as `eval`.
  return (r?.value.marks ?? []).map(({ standard, ...m }: Marks['marks'][number] & { standard?: string }) => {
    const check = m.eval ?? standard
    return { ...m, ...(check ? { eval: renamedCheck(check) } : {}) }
  })
}
export async function addMark(owner: Actor, space: string, ref: string, note?: string, kind: 'bad' | 'silent' | 'good' = 'bad', check?: string) {
  const marks = (await loadMarks(owner, space)).filter((m) => m.ref !== ref || m.eval !== check)
  marks.push({ ref, ...(kind !== 'bad' ? { kind } : {}), ...(check ? { eval: check } : {}), ...(note ? { note: note.slice(0, 500) } : {}), at: new Date().toISOString() })
  await new SpaceRepo(owner, space, owner.did).put(NSID.trainMarks, 'self', { marks: marks.slice(-500) } as unknown as Record<string, unknown>)
  return marks.length
}

/** The agent's last validation: its questions and each check's verdict. */
export async function loadValidation(owner: Actor, space: string): Promise<{ episodes: string; judge?: string; criteria: Criterion[]; validation: Validation; disputed?: import('./episode-checks.ts').Disputed[]; at: string } | undefined> {
  const r = await new SpaceRepo(owner, space, owner.did).get<ChecksRecord>(CHECKS_NSID, 'self').catch((e) => {
    if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RecordNotFound')) return null
    throw e
  })
  if (!r) return undefined
  const validation: Validation = {}
  for (const [k, v] of Object.entries(r.value.checks)) validation[renamedCheck(k)] = { ...v, agreement: v.agreement / 1000 }
  const criteria = r.value.criteria.map((c) => ({ ...c, name: renamedCheck(c.name) }))
  return { episodes: r.value.episodes, ...(r.value.judge ? { judge: r.value.judge } : {}), criteria, validation, ...(r.value.disputed?.length ? { disputed: r.value.disputed } : {}), at: r.value.at }
}

/** Episode sets by blob CID, the newest 12. */
const blobCache = new Map<string, EpisodeSet>()

/** Every episode set of the agent's, merged, and a version naming exactly which sets (by CID). Undefined when there are none. */
export async function loadEpisodes(owner: Actor, space: string): Promise<{ set: EpisodeSet; version: string; records: { rkey: string; value: EpisodesRecord }[] } | undefined> {
  const repo = new SpaceRepo(owner, space, owner.did)
  // The style profile (src/style-store.ts) shares the collection: not an episode set.
  const records = (await repo.list<EpisodesRecord>(EPISODES_NSID).catch((e) => {
    if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
    throw e
  })).filter((r) => r.rkey !== STYLE_KEY)
  if (!records.length) return undefined
  const set: EpisodeSet = { contexts: {}, episodes: [] }
  for (const r of records) {
    const cid = blobCid(r.value.blob)
    if (!cid) continue
    // A blob never changes under its CID: read once, kept (a trainer scoring rollouts read Void's sets on every call).
    let got = blobCache.get(cid)
    if (!got) {
      got = (await owner.call('com.atproto.space.getBlob', { params: { space, repo: owner.did, cid } })) as EpisodeSet
      blobCache.set(cid, got)
      for (const old of [...blobCache.keys()].slice(0, Math.max(0, blobCache.size - 12))) blobCache.delete(old)
    }
    Object.assign(set.contexts, got.contexts ?? {})
    // A 👎's own set (src/feedback-cases.ts) holds its moment again: each episode once, the owner's rating winning
    // (a generated set read before the 👎 was saved has it as an ordinary wake, maybe one to train on).
    const at = new Map(set.episodes.map((e, i) => [e.id, i]))
    for (const e of got.episodes ?? []) {
      if (silentByDefault(e)) continue
      const i = at.get(e.id)
      if (i === undefined) (at.set(e.id, set.episodes.length), set.episodes.push(e))
      else if (ALWAYS_HELD.has(e.source?.kind)) set.episodes[i] = e
    }
    if (got.cases?.length) (set.cases ??= []).push(...got.cases)
    if (got.train?.length) (set.train ??= []).push(...got.train)
    if (got.pairs?.length) (set.pairs ??= []).push(...got.pairs)
    // Imported known-good replies: references for validation, never episodes.
    if (got.references?.length) (set.references ??= []).push(...got.references)
  }
  const version = records.map((r) => r.cid).sort().join(',')
  return { set, version: version.length > 200 ? (await import('node:crypto')).createHash('sha256').update(version).digest('hex').slice(0, 32) : version, records: records.map((r) => ({ rkey: r.rkey, value: r.value })) }
}

// Model calls for a replay, through the agent's own models (metered and billed like any eval).

type PiModel = { api: string; provider: string; id: string }
interface ModelsLike {
  getModel: (provider: never, id: string) => unknown
  streamSimple: (model: never, ctx: never, opts: never) => { result: () => Promise<PiResult> }
}
interface PiResult {
  content: { type: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> }[]
  stopReason: string
  errorMessage?: string
  usage?: { cost?: { total?: number } }
}

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }

/** Episode messages as the model library's messages. */
export function piMessages(messages: EpMessage[], model: PiModel): unknown[] {
  const now = Date.now()
  return messages.map((m) => {
    if (m.role === 'user') return { role: 'user', content: m.text || '(empty)', timestamp: now }
    if (m.role === 'tool') return { role: 'toolResult', toolCallId: m.id, toolName: m.name, content: [{ type: 'text', text: m.text }], isError: !!m.isError, timestamp: now }
    const calls = m.calls ?? []
    return {
      role: 'assistant',
      content: [...(m.text ? [{ type: 'text', text: m.text }] : []), ...calls.map((c) => ({ type: 'toolCall', id: c.id, name: c.name, arguments: c.args }))],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: ZERO,
      stopReason: calls.length ? 'toolUse' : 'stop',
      timestamp: now,
    }
  })
}

/** How long one replay step may take: a stalled provider (Tinker, 2026-12-10) fails the step with the reason, never hangs. */
export const STEP_TIMEOUT_MS = 180_000

/** One step of a replay on `spec` (provider/model). Throws when the service can't call it. */
export function stepOn(models: ModelsLike, spec: string, signal?: AbortSignal, patience?: { free: boolean; onWait?: (reason: string) => void }): StepFn {
  const i = spec.indexOf('/')
  const model = models.getModel(spec.slice(0, i) as never, spec.slice(i + 1)) as PiModel | undefined
  if (!model) throw new Error(`unknown model ${spec}`)
  const once = async (ctx: EpContext, messages: EpMessage[]) => {
    const res = await models
      .streamSimple(model as never, { systemPrompt: ctx.system, messages: piMessages(messages, model), tools: ctx.tools } as never, { maxTokens: 4096, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(STEP_TIMEOUT_MS)]) : AbortSignal.timeout(STEP_TIMEOUT_MS), [REMOTE_OK]: 'soon' } as never)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(res.stopReason === 'aborted' && !signal?.aborted ? `no answer from ${spec} in ${STEP_TIMEOUT_MS / 1000} s` : (res.errorMessage ?? res.stopReason))
    const text = res.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
    const calls = res.content.filter((c) => c.type === 'toolCall').map((c, n) => ({ id: c.id || `call_${n}`, name: c.name ?? '', args: c.arguments ?? {} }))
    return { text, calls, costUsd: res.usage?.cost?.total ?? 0 }
  }
  // In an evaluation every call waits out a provider that queues (2026-12-10: v6 step 100 failed on one call with no
  // answer in 180 s): the same backoff and window as the first probe (untilProviderAnswers), never a failed replay.
  if (!patience) return once
  return (ctx, messages) => untilProviderAnswers(() => once(ctx, messages), { free: patience.free, onWait: async (r) => patience.onWait?.(r) })
}

/** How long a probe waits for a checkpoint's first answer: a fine-tuned sampler loads on its first call. */
export const PROBE_TIMEOUT_MS = 120_000

/** One short message to `spec`, to see that it answers before an evaluation spends anything (untilProviderAnswers). */
export async function probeModel(models: ModelsLike, spec: string): Promise<void> {
  const i = spec.indexOf('/')
  const model = models.getModel(spec.slice(0, i) as never, spec.slice(i + 1)) as PiModel | undefined
  if (!model) throw new Error(`unknown model ${spec}`)
  const res = await models
    .streamSimple(model as never, { systemPrompt: '', messages: [{ role: 'user', content: 'Reply with OK.', timestamp: Date.now() }] } as never, { maxTokens: 16, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), [REMOTE_OK]: 'soon' } as never)
    .result()
  if (res.stopReason === 'aborted') throw new Error(`no answer in ${PROBE_TIMEOUT_MS / 1000} seconds`)
  if (res.stopReason === 'error') throw new Error(res.errorMessage ?? 'the probe failed')
}

export interface ScoreDeps {
  /** The agent's held-out evals on a model: its gate cases run once (evals.ts evalAgent with gate). Undefined when the agent has none. */
  evals: (model: string) => Promise<Tally | undefined>
  /** The agent's held-out episodes, and their version. Undefined when it has none. */
  episodes: () => Promise<{ set: EpisodeSet; version: string } | undefined>
  step: (model: string) => StepFn
  record: (s: Scores) => Promise<void>
  trials: number
  /** The judge, its questions and the checks' validation (src/episode-checks.ts). */
  checks?: CheckOptions
  /** What this evaluation may still spend, shared by every model it scores: no new replay starts once it is spent. */
  spend?: Spend
  /** The agent's style profile: what the replays said is measured against it, shown and not gated. */
  style?: StyleProfile
  /** Replays of `model` on a job worker (remoteEpisodes), when the service has them. */
  remote?: (model: string) => ((e: Episode, ctx: EpContext) => Promise<EpisodeResult | undefined>) | undefined
  now?: () => string
  /** What an earlier run of this same scoring finished before a restart (eval-jobs.ts): not run or paid for again. */
  resume?: ScoreProgress
  /** Keep progress as it goes (after the evals, then every few replays), so a restart resumes from it. */
  save?: (p: ScoreProgress) => Promise<void>
  /**
   * Whether the service is stopping (a deploy, a restart). A scoring that fails then was cut off, not failed: it keeps
   * its progress and throws ScoringInterrupted without recording anything, so its job resumes it on the next boot.
   */
  interrupted?: () => boolean
}

/** A scoring cut off by the service stopping: its progress is kept and nothing is recorded; its job resumes it. */
export class ScoringInterrupted extends Error {
  constructor(cause: unknown) {
    super(`interrupted by the service stopping (${cause instanceof Error ? cause.message : String(cause)})`.slice(0, 300))
    this.name = 'ScoringInterrupted'
  }
}

/** A scoring's progress: the held-out evals (once run) and the replays done, and what they cost. */
export interface ScoreProgress {
  evalsDone: boolean
  evals?: Tally
  results: EpisodeResult[]
  cost: number
}
/** Progress is saved after this many new replays (and at the end). */
const SAVE_EVERY = 5

/**
 * Score one model: held-out evals, then held-out episodes `trials` times each. Records `running`
 * first, then the scores (or `failed` with the reason). The cost is what its model calls cost.
 */
export async function scoreModel(model: string, deps: ScoreDeps): Promise<{ scores: Scores; results: EpisodeResult[] }> {
  if (!evalRun()) return withEvalRun({ kind: 'checkpoint' }, () => scoreModel(model, deps))
  const at = deps.now ?? (() => new Date().toISOString())
  // Recording scores and keeping progress is the host's bookkeeping, not the eval: it runs outside the eval run, so a
  // training session that signs in again (every 30 minutes) isn't refused as an eval's createSession (2026-12-11: ~73
  // refusals during a long checkpoint scoring, and its scores never written).
  const record = (s: Scores) => outsideEvalRun(() => deps.record(s))
  await record({ status: 'running', model, at: at() })
  const tally = new RunTally()
  let results: EpisodeResult[] = []
  let scores: Scores
  const spend = deps.spend
  // A resumed scoring has paid for what it did before the restart: counted once, never run again.
  const before = deps.resume?.cost ?? 0
  const over = () => !!spend && spend.spent + before + tally.cost >= spend.max
  let expected = 0
  let evalsDone = deps.resume?.evalsDone ?? false
  let evalsTally = deps.resume?.evals
  const done: EpisodeResult[] = [...(deps.resume?.results ?? [])]
  const keep = () => outsideEvalRun(() => deps.save?.({ evalsDone, ...(evalsTally ? { evals: evalsTally } : {}), results: [...done], cost: before + tally.cost }))?.catch((e: unknown) => console.error(`training: progress for ${model} not kept: ${e instanceof Error ? e.message : e}`))
  try {
    const { evals, eps } = await withRunTally(tally, async () => {
      if (over()) throw new Error(capped(spend!))
      if (!evalsDone) {
        evalsTally = await deps.evals(model)
        evalsDone = true
        await keep()
      }
      const evals = evalsTally
      const eps = await deps.episodes()
      expected = eps ? eps.set.episodes.filter((e) => e.holdout).length * deps.trials : 0
      // Progress on the record every 10 replays, so the page can say how far it is without waiting on anything; kept
      // for a resume every few.
      let fresh = 0
      const onResult = (n: number, of: number, r: EpisodeResult) => {
        done.push(r)
        if (++fresh % SAVE_EVERY === 0) void keep()
        if (n % 10 === 0 && n < of) record({ status: 'running', model, progress: [n, of], at: at() }).catch((e: unknown) => console.error(`training: progress for ${model} not saved: ${e instanceof Error ? e.message : e}`))
      }
      if (eps && !over()) results = await runEpisodes(eps.set, deps.step(model), { trials: deps.trials, holdoutOnly: true, ...deps.checks, stop: over, onResult, remote: deps.remote?.(model), done: deps.resume?.results })
      if (fresh % SAVE_EVERY) await keep()
      return { evals, eps }
    })
    // Replays that failed while the service was stopping were cut off by it, not by the model.
    if (deps.interrupted?.() && results.some((r) => r.error)) throw new Error('replays cut off by the service stopping')
    // Stopped at the cap: what ran isn't a score to compare.
    if (results.length < expected) throw new Error(capped(spend!))
    const t = tallyEpisodes(results)
    scores = {
      status: 'done',
      model,
      ...(evals ? { evals } : {}),
      ...(eps && t.trials ? { stopping: { passed: t.passed, trials: t.trials, kinds: t.kinds }, episodes: eps.version } : {}),
      ...(Object.keys(t.checks).length ? { checks: t.checks } : {}),
      ...styleScores(deps.style, results),
      ...(deps.checks?.validation ? { flagged: Object.entries(deps.checks.validation).filter(([k, v]) => v.flagged && !EXACT_CHECKS.has(k)).map(([k]) => k) } : {}),
      cost: before + tally.cost,
      at: at(),
    }
    // Every replay failing to call the model is a failed evaluation, not a model that never stops.
    if (t.trials && t.errors === t.trials) scores = { status: 'failed', model, error: (results[0]?.error ?? 'the model calls failed').slice(0, 300), cost: before + tally.cost, at: at() }
  } catch (e) {
    // Cut off by a deploy or restart (Cameron, 2026-12-11: void-topup-v2's evaluation ended "stopped by a restart"):
    // what it did so far, and what that cost, are kept for the resume; the row stays running.
    if (deps.interrupted?.()) {
      // Replays whose model calls the stop cut off are run again, not kept as failures.
      for (let i = done.length - 1; i >= 0; i--) if (done[i].error) done.splice(i, 1)
      await keep()
      throw new ScoringInterrupted(e)
    }
    scores = { status: 'failed', model, error: (e instanceof Error ? e.message : String(e)).slice(0, 300), cost: before + tally.cost, at: at() }
  }
  if (spend) spend.spent += before + tally.cost
  await record(scores)
  return { scores, results }
}

/** What a checkpoint's replays said, against the agent's style profile: integers for the record. */
export function styleScores(p: StyleProfile | undefined, results: EpisodeResult[]): Pick<Scores, 'style'> {
  const texts = results.flatMap((r) => r.said ?? [])
  if (!p || !texts.length) return {}
  const b = scoreBatch(p, texts)
  const passed = texts.filter((t) => t.trim() && scoreReply(p, t).passed).length
  return { style: { replies: [passed, b.replies], batch: b.passed, score: Math.round(b.meanScore * 1000) } }
}

/**
 * Provider queues (2026-12-10: every v6 checkpoint failed in ten minutes while Tinker's free tier queued requests for
 * 20 minutes). Before an evaluation spends anything, its model is probed once; a probe that times out or finds the
 * provider busy is tried again after 2, 5, 10 and 20 minutes (then every 20), up to 45 minutes on a free tier and 15 on
 * a paid one, and the evaluation shows it is waiting meanwhile. Only then does it fail: "provider not answering".
 */
export const PROVIDER_RETRY_MS = [2, 5, 10, 20].map((m) => m * 60_000)
export const providerPatienceMs = (free: boolean) => (free ? 45 : 15) * 60_000

/** Whether an error is a provider that is queueing or overloaded, not one that refused (a bad key, no such model). */
export const providerBusy = (e: unknown) =>
  /no answer in \d+ seconds|no answer from .+ in \d+ ?s|timed? ?out|timeout|\b(429|502|503|504)\b|overloaded|queue|rate.?limit|ECONNRESET|socket hang up/i.test(e instanceof Error ? e.message : String(e))

/** An evaluation that waited the whole window: its error, the reason failReason (training.ts) shows. */
export const PROVIDER_NOT_ANSWERING = 'provider not answering'

/**
 * Run `probe` until it answers: on a busy provider, `onWait` is told why and when the next try is, then it sleeps and
 * tries again, until the window for a free or paid tier is spent. Any other error is thrown at once.
 */
export async function untilProviderAnswers<T>(
  probe: () => Promise<T>,
  o: { free: boolean; onWait: (reason: string, retryAt: Date) => Promise<void>; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<T> {
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  const patience = providerPatienceMs(o.free)
  for (let i = 0; ; i++) {
    try {
      return await probe()
    } catch (e) {
      if (!providerBusy(e)) throw e
      const why = (e instanceof Error ? e.message : String(e)).slice(0, 200)
      const delay = PROVIDER_RETRY_MS[Math.min(i, PROVIDER_RETRY_MS.length - 1)]
      const waited = now() - start
      if (waited + delay > patience) throw new Error(`${PROVIDER_NOT_ANSWERING}: no answer for ${Math.round(waited / 60_000)} minutes (${why})`)
      const at = new Date(now() + delay)
      await o.onWait(`${o.free ? 'the free tier is' : 'the provider is'} queueing (${why}); trying again at ${at.toISOString().slice(11, 16)} UTC, ${Math.round(waited / 60_000)} of ${patience / 60_000} minutes waited`, at)
      await sleep(delay)
    }
  }
}

/** A spending cap for one evaluation, in US dollars: what it may spend, and what it has. */
export interface Spend {
  max: number
  spent: number
}
const capped = (s: Spend) => `stopped at the $${s.max.toFixed(2)} spending cap`

/** The default cap on what one evaluation may spend (Cameron, 2026-12-10: a paid run never by default). */
export const DEFAULT_MAX_COST = 2
/** Assumed per replay and per eval trial, for estimates: model calls, and output tokens per call. */
const CALLS_PER_REPLAY = 2
const CALLS_PER_CASE = 3
const OUTPUT_TOKENS = 400

/** Roughly how many tokens a prompt is: characters over 4. */
const tokens = (chars: number) => Math.ceil(chars / 4)

/** What a baseline may cost at most (Cameron, 2026-12-10: never offered uncapped; a run's page once said $115). */
export const BASELINE_CAP = 2
/**
 * Trials per held-out episode for a baseline (and for what a sample is sized by): one, so a $2 cap covers more moments
 * on a dear model. Checkpoints, free on Tinker's free tier, run their request's trials on the same moments.
 */
export const SAMPLE_TRIALS = 1

/** A fixed sample of an agent's held-out episodes and evals: what its baseline and its checkpoints are scored on. */
export interface Sample {
  episodes: string[]
  cases: string[]
  /** Its identity: equal samples score comparably (Scores.episodes holds it). */
  version: string
  /** What scoring the agent's model on it should cost. */
  usd: number
  /** How many held-out episodes and evals there were to pick from. */
  of: { episodes: number; cases: number }
}

/**
 * A stratified sample that fits `cap` at `price` (the agent's model, the dearest model it is scored on): episodes by
 * kind and evals taken in turn, each kind in a fixed order (a hash of its id), until the next would pass 85% of the
 * cap. The same inputs give the same sample, so every checkpoint and the baseline are scored on the same moments.
 */
export function sampleFor(set: EpisodeSet | undefined, cases: { uri: string; cid?: string }[], o: { price?: { input: number; output: number }; cap: number; trials?: number }): Sample {
  const price = o.price ?? { input: 0, output: 0 }
  const trials = o.trials ?? SAMPLE_TRIALS
  const call = (promptTok: number) => (promptTok * price.input + OUTPUT_TOKENS * price.output) / 1e6
  const hash = (x: string) => crypto.createHash('sha256').update(x).digest('hex')
  const held = (set?.episodes ?? []).filter((e) => e.holdout)
  const promptOf = (e: Episode) => {
    const ctx = set!.contexts[e.context]
    return tokens((ctx?.system.length ?? 0) + JSON.stringify(ctx?.tools ?? []).length + e.messages.reduce((n, m) => n + m.text.length, 0))
  }
  const biggest = Math.max(0, ...held.map(promptOf))
  const strata = new Map<string, { id: string; usd: number }[]>()
  for (const e of held) {
    const list = strata.get(`episode:${e.kind}`) ?? []
    list.push({ id: e.id, usd: trials * CALLS_PER_REPLAY * call(promptOf(e)) })
    strata.set(`episode:${e.kind}`, list)
  }
  if (cases.length) strata.set('cases', cases.map((c) => ({ id: c.uri, usd: CALLS_PER_CASE * call(biggest || 20_000) })))
  for (const list of strata.values()) list.sort((a, b) => hash(a.id).localeCompare(hash(b.id)))
  const budget = o.cap * 0.85
  const picked = new Map<string, string[]>([...strata.keys()].map((k) => [k, []]))
  let usd = 0
  for (let round = 0, more = true; more; round++) {
    more = false
    for (const [k, list] of [...strata].sort(([a], [b]) => a.localeCompare(b))) {
      const next = list[round]
      if (!next) continue
      if (usd + next.usd > budget) continue
      usd += next.usd
      picked.get(k)!.push(next.id)
      more = true
    }
  }
  const episodes = [...picked].filter(([k]) => k.startsWith('episode:')).flatMap(([, ids]) => ids).sort()
  const chosen = (picked.get('cases') ?? []).sort()
  const caseCid = new Map(cases.map((c) => [c.uri, c.cid ?? '']))
  const version = `sample-${hash(JSON.stringify([trials, episodes, chosen.map((u) => `${u}@${caseCid.get(u)}`)])).slice(0, 24)}`
  return { episodes, cases: chosen, version, usd, of: { episodes: held.length, cases: cases.length } }
}

/** An episode set cut to a sample's episodes (its contexts kept only where used). */
export function sampledSet(set: EpisodeSet, sample: Sample): EpisodeSet {
  const ids = new Set(sample.episodes)
  const episodes = set.episodes.filter((e) => ids.has(e.id))
  const used = new Set(episodes.map((e) => e.context))
  return { contexts: Object.fromEntries(Object.entries(set.contexts).filter(([k]) => used.has(k))), episodes }
}

/**
 * What scoring one model should cost, before it runs: each held-out episode's prompt (its system prompt, tools and
 * messages) sent about twice per replay, `trials` times, and each held-out eval run once with about three calls on
 * the agent's prompt, at the model's price per million tokens. Free models (Tinker's free tier) cost 0.
 */
export function estimateCost(set: EpisodeSet | undefined, o: { trials: number; evals: number; price?: { input: number; output: number } }): { usd: number; replays: number; promptTokens: number } {
  const price = o.price ?? { input: 0, output: 0 }
  const call = (promptTok: number) => (promptTok * price.input + OUTPUT_TOKENS * price.output) / 1e6
  let usd = 0
  let replays = 0
  let promptTokens = 0
  let biggest = 0
  for (const e of set?.episodes ?? []) {
    if (!e.holdout) continue
    const ctx = set!.contexts[e.context]
    const p = tokens((ctx?.system.length ?? 0) + JSON.stringify(ctx?.tools ?? []).length + e.messages.reduce((n, m) => n + m.text.length, 0))
    biggest = Math.max(biggest, p)
    promptTokens += p
    replays += o.trials
    usd += o.trials * CALLS_PER_REPLAY * call(p)
  }
  // Evals run the agent itself: its prompt is about the size of the biggest episode's (or 20,000 tokens without episodes).
  usd += o.evals * CALLS_PER_CASE * call(biggest || 20_000)
  return { usd, replays, promptTokens }
}

/**
 * What the judge costs scoring one model: one request per replay (the step, cut to the decision model's window, and
 * every question), and one per held-out eval. A decision model bills input only (auto-approve.ts); a language model
 * judge bills at its price, with a short answer.
 */
export function judgeCost(set: EpisodeSet | undefined, o: { trials: number; evals: number; questions: number; judge?: { decision: true } | { decision: false; price: { input: number; output: number } } }): number {
  if (!o.judge) return 0
  const holdout = (set?.episodes ?? []).filter((e) => e.holdout).length
  const requests = holdout * o.trials + o.evals
  if (!requests) return 0
  // A judged step is at most MAX_STEP_CHARS (decision-judge.ts), about 1,500 tokens, and each question about 40.
  const input = 1_500 + 40 * Math.max(1, o.questions)
  const one = o.judge.decision ? managedPrice((input * PRICE_PER_M_INPUT) / 1e6) : (input * o.judge.price.input + 600 * o.judge.price.output) / 1e6
  return requests * one
}

/** A judge for episode checks: a decision model as it is, or a language model asked for one answer per question. */
/**
 * A judge that remembers its answers (validation and scoring ask the same moment the same questions again): by the
 * judge, the question and what it read, in a file that outlives a restart. Only yes and no are kept; an unclear
 * answer is asked again. At most CACHE_MAX answers, the oldest dropped first.
 */
export function cachedJudge(judge: EpisodeJudge, file: string, judgeKey: string): EpisodeJudge & { hits: () => number } {
  const CACHE_MAX = 20_000
  let cache: Map<string, 'yes' | 'no'> | undefined
  let hits = 0
  const load = () => {
    if (cache) return cache
    cache = new Map()
    try {
      const o = JSON.parse(fs.readFileSync(file, 'utf8')) as [string, 'yes' | 'no'][]
      if (Array.isArray(o)) for (const [k, v] of o) if (typeof k === 'string' && (v === 'yes' || v === 'no')) cache.set(k, v)
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') console.error(`judge cache ${file}: ${e instanceof Error ? e.message : e}`)
    }
    return cache
  }
  const keyOf = (q: string, step: string) => crypto.createHash('sha256').update(`${judgeKey}\n${q}\n${step}`).digest('hex').slice(0, 32)
  return {
    hits: () => hits,
    askAll: async (questions, step) => {
      const c = load()
      const keys = questions.map((q) => keyOf(q, step))
      const missing = questions.map((q, i) => (c.has(keys[i]) ? -1 : i)).filter((i) => i >= 0)
      hits += questions.length - missing.length
      if (missing.length) {
        const got = await judge.askAll(missing.map((i) => questions[i]), step)
        const answers = new Map(missing.map((i, j) => [i, got[j]] as const))
        let changed = false
        for (const [i, a] of answers) if (a === 'yes' || a === 'no') (c.set(keys[i], a), (changed = true))
        if (changed) {
          while (c.size > CACHE_MAX) c.delete(c.keys().next().value as string)
          fs.mkdirSync(path.dirname(file), { recursive: true })
          writeFileAtomicQuiet(file, JSON.stringify([...c]))
        }
        return questions.map((_, i) => c.get(keys[i]) ?? answers.get(i) ?? 'unclear')
      }
      return questions.map((_, i) => c.get(keys[i])!)
    },
  }
}

export function episodeJudge(models: ModelsLike, judge: { askAll: EpisodeJudge['askAll'] } | PiModel): EpisodeJudge {
  if ('askAll' in judge) return judge
  return {
    askAll: async (questions, step) => {
      const prompt = `${step}\n\nAnswer each question about the reply above with yes, no or unclear (unclear: it doesn't apply). Reply with only a JSON array of the answers, in order.\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`
      const res = await models
        .streamSimple(judge as never, { systemPrompt: 'You check an AI agent’s replies against questions. Be strict and literal.', messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as never, { maxTokens: 600, [REMOTE_OK]: 'soon' } as never)
        .result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(res.errorMessage ?? res.stopReason)
      const text = res.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
      let list: unknown
      try {
        list = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] ?? '[]')
      } catch {
        list = []
      }
      const arr = Array.isArray(list) ? list : []
      return questions.map((_, i) => {
        const a = String(arr[i] ?? '').toLowerCase()
        return a === 'yes' || a === 'no' ? a : 'unclear'
      })
    },
  }
}

/**
 * Episode replays of `spec` on job workers (src/remote-jobs.ts): the episode, its context, the model and the checks
 * go to the worker; its model calls and the judge's questions come back here, under the job's lease, so credit,
 * metering and the run's spending cap work as before. Undefined without a queue; a replay no worker takes is
 * undefined too, and runs here.
 */
export function remoteEpisodes(jobs: RemoteJobs | undefined, o: { agent: string; space: string; models: ModelsLike; spec: string; checks?: CheckOptions }) {
  if (!jobs) return undefined
  const i = o.spec.indexOf('/')
  const m = o.models.getModel(o.spec.slice(0, i) as never, o.spec.slice(i + 1)) as PiModel | undefined
  const models = m ? [JSON.parse(JSON.stringify(m))] : []
  const judge = o.checks?.judge
  return async (e: Episode, ctx: EpContext): Promise<EpisodeResult | undefined> => {
    if (!jobs.available()) return undefined
    const payload: ScorePayload = {
      episode: e,
      context: ctx,
      model: o.spec,
      ...(o.checks?.criteria ? { criteria: o.checks.criteria } : {}),
      ...(o.checks?.validation ? { validation: o.checks.validation } : {}),
      ...(judge ? { judge: true } : {}),
      models,
    }
    const r = await jobs.submit('score', payload, {
      agent: o.agent,
      space: o.space,
      models: o.models as never,
      ...(judge ? { askAll: (q: string[], step: string) => judge.askAll(q, step) } : {}),
    })
    return r === undefined ? undefined : episodeResultOf(r, e)
  }
}

/** A worker's replay result, checked for what the tally relies on; anything else is an error replay. */
export function episodeResultOf(v: unknown, e: Episode): EpisodeResult {
  const r = v as Partial<EpisodeResult> | null
  const ends = new Set(['ended', 'steps', 'sends', 'error'])
  if (r && typeof r === 'object' && typeof r.passed === 'boolean' && Array.isArray(r.checks) && ends.has(String(r.end)) && typeof r.reward === 'number') return { ...(r as EpisodeResult), id: e.id, kind: e.kind, channel: e.channel }
  return { id: e.id, kind: e.kind, channel: e.channel, steps: 0, sends: 0, end: 'error', checks: [], passed: false, reward: 0, costUsd: 0, calls: [], error: 'the job worker returned something other than a replay result' }
}
