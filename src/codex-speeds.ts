// Faster ChatGPT plan models: OpenAI's Fast and Ultrafast speeds, offered as models of their own.
//
// On a ChatGPT plan (provider openai-codex), Codex picks a speed with the Responses request's
// `service_tier`: "priority" for Fast, "ultrafast" for Ultrafast (openai/codex,
// codex-rs/protocol/src/config_types.rs ServiceTier::request_value, and
// codex-rs/core/src/session/model_catalog_settings.rs). Both use more of the plan's limits than
// Standard; Ultrafast needs a Pro plan.
//
// Each speed a model supports is listed as its own model (`gpt-6.2-sol-ultrafast`, "GPT-6.2 Sol
// Ultrafast"), so it shows in every picker under the ChatGPT plan. A call to one goes out as the
// base model, with `service_tier` set on the request body through pi's onPayload hook (pi's
// streamSimple doesn't pass a service tier on). Calls stay owner-funded: the provider is still
// openai-codex.

import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { CODEX } from './chatgpt.ts'

export type CodexSpeed = 'fast' | 'ultrafast'

/** The `service_tier` each speed sends. */
export const SERVICE_TIER: Record<CodexSpeed, string> = { fast: 'priority', ultrafast: 'ultrafast' }

const LABEL: Record<CodexSpeed, string> = { fast: 'Fast', ultrafast: 'Ultrafast' }

/** The plan models each speed is offered for (OpenAI's Fast and Ultrafast mode guides). */
export const CODEX_SPEEDS: Record<string, CodexSpeed[]> = {
  'gpt-6.2-sol': ['fast', 'ultrafast'],
  'gpt-6.2-astra': ['fast', 'ultrafast'],
  // GPT-6.3 Astra supports Fast mode, not Ultrafast.
  'gpt-6.3-astra': ['fast'],
}

/** The base model and speed a speed model's id names, or undefined for any other id. */
export function parseSpeedId(provider: string, id: string): { base: string; speed: CodexSpeed } | undefined {
  if (provider !== CODEX) return undefined
  for (const [base, speeds] of Object.entries(CODEX_SPEEDS)) {
    for (const speed of speeds) if (id === `${base}-${speed}`) return { base, speed }
  }
  return undefined
}

function speedModel(base: Model<Api>, speed: CodexSpeed): Model<Api> {
  return { ...base, id: `${base.id}-${speed}`, name: `${base.name} ${LABEL[speed]}` }
}

function withSpeeds(list: readonly Model<Api>[]): Model<Api>[] {
  const have = new Set(list.map((m) => `${m.provider}/${m.id}`))
  const out: Model<Api>[] = []
  for (const m of list) {
    out.push(m)
    if (m.provider !== CODEX) continue
    for (const speed of CODEX_SPEEDS[m.id] ?? []) {
      const s = speedModel(m, speed)
      if (!have.has(`${s.provider}/${s.id}`)) out.push(s)
    }
  }
  return out
}

type CallOptions = { onPayload?: (body: unknown, model: unknown) => unknown } & Record<string, unknown>

const CALLS = new Set(['streamSimple', 'completeSimple', 'stream', 'complete'])

/** `models` with the speed models listed, and calls to them sent as their base model at that speed. */
export function codexSpeeds<T extends Models>(models: T): T {
  /** The base model for a speed model, or undefined when `model` isn't one. */
  const resolve = (model: unknown) => {
    const m = model as Model<Api> | undefined
    const parsed = m && typeof m === 'object' ? parseSpeedId(m.provider, m.id) : undefined
    return parsed && { model: { ...m!, id: parsed.base, name: models.getModel(CODEX, parsed.base)?.name ?? m!.name }, tier: SERVICE_TIER[parsed.speed] }
  }
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v !== 'function') return v
      if (prop === 'getModel') return (provider: string, id: string) => {
        const found = v.call(target, provider, id)
        if (found) return found
        const parsed = parseSpeedId(provider, id)
        const base = parsed && v.call(target, provider, parsed.base)
        return base ? speedModel(base, parsed.speed) : undefined
      }
      if (prop === 'getModels') return (provider?: string) => withSpeeds(v.call(target, provider))
      if (prop === 'getAvailable') return async (...args: unknown[]) => withSpeeds(await v.apply(target, args))
      if (typeof prop === 'string' && CALLS.has(prop)) return (model: unknown, context: unknown, options?: CallOptions) => {
        const r = resolve(model)
        if (!r) return v.call(target, model, context, options)
        const caller = options?.onPayload
        // Set before the caller's own hook sees the body, and again on any body it returns instead.
        const tier = (body: unknown) => {
          if (body && typeof body === 'object') (body as Record<string, unknown>).service_tier = r.tier
          return body
        }
        const onPayload = async (body: unknown, m: unknown) => {
          const next = caller ? await caller(tier(body), m) : undefined
          return tier(next !== undefined ? next : body)
        }
        return v.call(target, r.model, context, { ...options, onPayload })
      }
      return v.bind(target)
    },
  })
}
