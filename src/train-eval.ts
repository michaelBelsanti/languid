// Scoring models for Training (src/training.ts): a checkpoint, or the agent's current model, on the agent's
// held-out Standards and its held-out episodes (src/episodes.ts). The service decides from these scores
// whether a checkpoint may be used for its agent (training.ts gateFor).
//
// Episode sets are private: records in the agent's holdout space (the owner is its only member), each
// pointing at a blob with the set's JSON. `generated` holds the episodes cut from the agent's own threads;
// `import-<tid>` each hand-made file. Only held-out episodes are scored; the rest are for training.

import type { Actor } from './atproto/space.ts'
import { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { runEpisodes, tallyEpisodes, type EpContext, type EpMessage, type EpisodeResult, type EpisodeSet, type StepFn } from './episodes.ts'
import { RunTally, withRunTally } from './runs.ts'
import type { Scores, Tally } from './training.ts'

export const EPISODES_NSID = 'ai.languid.train.episodes'

/** An agent's episodes by source, and how many are held out, from its sets' records (no blobs read). */
export async function episodeCounts(owner: Actor, space: string): Promise<{ sources: Record<string, number>; count: number; holdout: number }> {
  const records = await new SpaceRepo(owner, space, owner.did).list<EpisodesRecord>(EPISODES_NSID).catch((e) => {
    if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
    throw e
  })
  const sources: Record<string, number> = {}
  let count = 0
  let holdout = 0
  for (const r of records) {
    count += r.value.count
    holdout += r.value.holdout
    for (const [k, n] of Object.entries(r.value.sources ?? { [r.value.source === 'import' ? 'imported' : 'generated-wake']: r.value.count })) sources[k] = (sources[k] ?? 0) + n
  }
  return { sources, count, holdout }
}

/** An episode set's record: counts for the page, the set itself in a blob. */
export interface EpisodesRecord {
  source: 'generated' | 'import'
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

/** Every episode set of the agent's, merged, and a version naming exactly which sets (by CID). Undefined when there are none. */
export async function loadEpisodes(owner: Actor, space: string): Promise<{ set: EpisodeSet; version: string; records: { rkey: string; value: EpisodesRecord }[] } | undefined> {
  const repo = new SpaceRepo(owner, space, owner.did)
  const records = await repo.list<EpisodesRecord>(EPISODES_NSID).catch((e) => {
    if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
    throw e
  })
  if (!records.length) return undefined
  const set: EpisodeSet = { contexts: {}, episodes: [] }
  for (const r of records) {
    const cid = blobCid(r.value.blob)
    if (!cid) continue
    const got = (await owner.call('com.atproto.space.getBlob', { params: { space, repo: owner.did, cid } })) as EpisodeSet
    Object.assign(set.contexts, got.contexts ?? {})
    set.episodes.push(...(got.episodes ?? []))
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

/** One step of a replay on `spec` (provider/model). Throws when the service can't call it. */
export function stepOn(models: ModelsLike, spec: string, signal?: AbortSignal): StepFn {
  const i = spec.indexOf('/')
  const model = models.getModel(spec.slice(0, i) as never, spec.slice(i + 1)) as PiModel | undefined
  if (!model) throw new Error(`unknown model ${spec}`)
  return async (ctx: EpContext, messages: EpMessage[]) => {
    const res = await models
      .streamSimple(model as never, { systemPrompt: ctx.system, messages: piMessages(messages, model), tools: ctx.tools } as never, { maxTokens: 4096, ...(signal ? { signal } : {}) } as never)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(res.errorMessage ?? res.stopReason)
    const text = res.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
    const calls = res.content.filter((c) => c.type === 'toolCall').map((c, n) => ({ id: c.id || `call_${n}`, name: c.name ?? '', args: c.arguments ?? {} }))
    return { text, calls, costUsd: res.usage?.cost?.total ?? 0 }
  }
}

export interface ScoreDeps {
  /** The agent's held-out Standards on a model: its gate cases run once (evals.ts evalAgent with gate). Undefined when the agent has none. */
  standards: (model: string) => Promise<Tally | undefined>
  /** The agent's held-out episodes, and their version. Undefined when it has none. */
  episodes: () => Promise<{ set: EpisodeSet; version: string } | undefined>
  step: (model: string) => StepFn
  record: (s: Scores) => Promise<void>
  trials: number
  now?: () => string
}

/**
 * Score one model: held-out Standards, then held-out episodes `trials` times each. Records `running`
 * first, then the scores (or `failed` with the reason). The cost is what its model calls cost.
 */
export async function scoreModel(model: string, deps: ScoreDeps): Promise<{ scores: Scores; results: EpisodeResult[] }> {
  const at = deps.now ?? (() => new Date().toISOString())
  await deps.record({ status: 'running', model, at: at() })
  const tally = new RunTally()
  let results: EpisodeResult[] = []
  let scores: Scores
  try {
    const { standards, eps } = await withRunTally(tally, async () => {
      const standards = await deps.standards(model)
      const eps = await deps.episodes()
      if (eps) results = await runEpisodes(eps.set, deps.step(model), { trials: deps.trials, holdoutOnly: true })
      return { standards, eps }
    })
    const t = tallyEpisodes(results)
    scores = {
      status: 'done',
      model,
      ...(standards ? { standards } : {}),
      ...(eps && t.trials ? { stopping: { passed: t.passed, trials: t.trials, kinds: t.kinds }, episodes: eps.version } : {}),
      cost: tally.cost,
      at: at(),
    }
    // Every replay failing to call the model is a failed evaluation, not a model that never stops.
    if (t.trials && t.errors === t.trials) scores = { status: 'failed', model, error: (results[0]?.error ?? 'the model calls failed').slice(0, 300), cost: tally.cost, at: at() }
  } catch (e) {
    scores = { status: 'failed', model, error: (e instanceof Error ? e.message : String(e)).slice(0, 300), cost: tally.cost, at: at() }
  }
  await deps.record(scores)
  return { scores, results }
}
