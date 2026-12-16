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

/**
 * The house GLM 5.4 (Cameron, 2026-12-09: a big model next to Inkling), served by Modal's pay-per-token
 * shared Model API. Calls go out as UPSTREAM_GLM, the `modal` provider models.ts adds when
 * LANGUID_MODAL_GLM_URL and MODAL_INFERENCE_API_KEY are set.
 */
export const GLM = 'languid/glm-5.4'
export const UPSTREAM_GLM = { provider: 'modal', id: 'zai-org/GLM-5.4' } as const

/** Languid's ids for the models it hosts, each with the upstream model its calls go out as (models.ts languidModels). */
export const HOUSE_UPSTREAMS: Record<string, { readonly provider: string; readonly id: string }> = {
  [INKLING]: UPSTREAM_INKLING,
  [GLM]: UPSTREAM_GLM,
}

/**
 * What a model id may hold, wherever one is taken from outside (setModel, a grader's judge). `~` is OpenRouter's
 * "latest" aliases (`~deepseek/deepseek-v4-flash-latest`), which model.list offers.
 */
export const MODEL_ID = /^[A-Za-z0-9._:/@~-]+$/

/** Whether `provider` and `model` have the shape ai.languid.agent.setModel takes (it then checks the model is offered). */
export function modelRefShape(provider: string, model: string): boolean {
  return !!provider && !!model && provider.length <= 64 && model.length <= 160 && /^[A-Za-z0-9._-]+$/.test(provider) && MODEL_ID.test(model)
}

/** Old ids still accepted wherever a saved model is read, mapped to the id they are now. */
export const MODEL_ALIASES: Record<string, string> = Object.fromEntries(Object.entries(HOUSE_UPSTREAMS).map(([languid, up]) => [`${up.provider}/${up.id}`, languid]))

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

/** The house model `provider/id` names (by its id or its upstream's), as `languid/…`, or undefined. */
export function houseModelId(model: { provider?: string; id?: string } | undefined): string | undefined {
  if (!model) return undefined
  const c = canonicalModelId(`${model.provider}/${model.id}`)
  return HOUSE_UPSTREAMS[c] ? c : undefined
}

/**
 * OpenRouter's (and Vercel AI Gateway's) batch-only ids, `…:batch`: their chat endpoint refuses them
 * ("cannot be used with the chat/completions endpoint"), so Languid never lists or runs one (models.ts withoutBatchModels).
 */
export const isBatchOnly = (id: string | undefined): boolean => typeof id === 'string' && id.endsWith(':batch')

/** A batch-only id as the chat model it batches (`x-ai/grok-4.6:batch` is `x-ai/grok-4.6`); any other id unchanged. */
export const unbatched = (id: string): string => (isBatchOnly(id) ? id.slice(0, -':batch'.length) : id)

/**
 * A record's `provider` and `model` fields as they are now (canonicalModelRef), with a batch-only id saved
 * before Languid hid them read as its chat model. Same object when unchanged.
 */
export function withCanonicalModel<T extends { provider?: string; model?: string }>(v: T): T {
  if (typeof v?.provider !== 'string' || typeof v.model !== 'string') return v
  const c = canonicalModelRef(v.provider, unbatched(v.model))
  return c.provider === v.provider && c.id === v.model ? v : { ...v, provider: c.provider, model: c.id }
}
