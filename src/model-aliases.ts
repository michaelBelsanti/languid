// Model ids Languid has renamed, and the helpers that read an old id as its new one.
//
// Stored model ids (agent configs, threads, Machines, usage rows, LANGUID_* settings) may still name a
// model by an old id. Everything that reads one goes through canonicalModelId / canonicalModelRef, and
// the model runtime (models.ts languidModels) finds a model by either id. No imports: store.ts uses it.

/**
 * The house Inkling 2 Small, as `provider/model`: Languid's own id for it (Cameron, 2026-11-30), shown
 * everywhere and saved on new agents. Calls go out as UPSTREAM_INKLING (models.ts languidModels).
 */
export const INKLING = 'languid/inkling-2-small'

/**
 * The model calls to INKLING are made as: the `together` entry in models.ts EXTRA_MODELS, served from Modal
 * (LANGUID_MODAL_INFERENCE_URL) or our own GPUs (LANGUID_INKLING_BASE_URL) when those are set, and from
 * Together otherwise. Going back to Together is the one-line change in deploy/fly/host.toml (drop
 * LANGUID_MODAL_INFERENCE_URL); the id stays `languid/inkling-2-small` either way.
 */
export const UPSTREAM_INKLING = { provider: 'together', id: 'thinkingmachines/Inkling-2-Small' } as const

/** Old ids still accepted wherever a saved model is read, mapped to the id they are now. */
export const MODEL_ALIASES: Record<string, string> = {
  [`${UPSTREAM_INKLING.provider}/${UPSTREAM_INKLING.id}`]: INKLING,
}

/** `provider/model` as it is now: an old id (MODEL_ALIASES) becomes its new one; anything else is unchanged. */
export function canonicalModelId(value: string): string
export function canonicalModelId(value: string | undefined): string | undefined
export function canonicalModelId(value: string | undefined): string | undefined {
  return value === undefined ? undefined : MODEL_ALIASES[value] ?? value
}

/** Saved `provider/model` values as they are now, each once, in order. */
export function canonicalModelIds(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((v) => canonicalModelId(v)))]
}

/** A provider and model id as they are now (canonicalModelId). */
export function canonicalModelRef(provider: string, id: string): { provider: string; id: string } {
  const c = MODEL_ALIASES[`${provider}/${id}`]
  if (!c) return { provider, id }
  const slash = c.indexOf('/')
  return { provider: c.slice(0, slash), id: c.slice(slash + 1) }
}

/** Whether `provider/id` names the house Inkling, by its id or an old one. */
export function isInkling(model: { provider?: string; id?: string } | undefined): boolean {
  return !!model && canonicalModelId(`${model.provider}/${model.id}`) === INKLING
}

/** A record's `provider` and `model` fields as they are now (canonicalModelRef). Same object when unchanged. */
export function withCanonicalModel<T extends { provider?: string; model?: string }>(v: T): T {
  if (typeof v?.provider !== 'string' || typeof v.model !== 'string') return v
  const c = canonicalModelRef(v.provider, v.model)
  return c.provider === v.provider && c.id === v.model ? v : { ...v, provider: c.provider, model: c.id }
}
