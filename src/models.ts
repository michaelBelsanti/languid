// Model access for everything languid runs headlessly (the harness, CLI checks).
//
// Uses pi's ModelRuntime, the same Models collection the pi CLI uses:
//   - every built-in provider,
//   - credentials from pi's auth.json (~/.pi/agent/auth.json, or
//     $PI_CODING_AGENT_DIR/auth.json), so `pi /login` subscription logins
//     (xAI, Anthropic Pro/Max, ChatGPT, Copilot, ...) work here too,
//   - environment API keys when nothing is stored for a provider,
//   - OAuth refresh under pi's file lock, so a running pi and languid never
//     both refresh (and invalidate) the same rotating token.

//   - EXTRA_MODELS, models the bundled catalog doesn't list yet, added on top of pi's models.json.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Model, type Models } from '@earendil-works/pi-ai'
import { getAgentDir, ModelRuntime } from '@earendil-works/pi-coding-agent'
import { codexSpeeds } from './codex-speeds.ts'
import { SAIL_PROVIDER, sailProviderEntry } from './sail-models.ts'
import { canonicalModelRef, HOUSE_UPSTREAMS, houseModelId, INKLING, isBatchOnly, isInkling, unbatched } from './model-aliases.ts'
import { processEnv } from './config.ts'

/**
 * Models served by a built-in provider that pi's bundled catalog doesn't have yet, as models.json
 * entries. Prices are the provider's, per million tokens; budgets are metered with them, because
 * Together's responses carry no cost. Drop an entry once the catalog lists the model.
 */
export const EXTRA_MODELS: Record<string, Record<string, unknown>[]> = {
  together: [inklingEntry()],
}

/**
 * The house Inkling as a models.json entry. Served by our vLLM (Modal or our own GPUs), its reasoning
 * level goes out as `reasoning_effort`, Off as `none`: vLLM ignores Together's `reasoning.enabled`, which
 * pi sends for the together provider, so every level reasoned the same (measured 2026-12-03: none 4
 * reasoning tokens, low 70 and 263, high 108 and 285, `reasoning.enabled: false` 160).
 */
export function inklingEntry(env: NodeJS.ProcessEnv = processEnv()): Record<string, unknown> {
  const served = selfHostedInkling(env) ?? modalInkling(env)
  return {
    id: 'thinkingmachines/Inkling-2-Small',
    name: 'Inkling 2 Small',
    reasoning: true,
    input: ['text', 'image'],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    cost: { input: 0.3, output: 1, cacheRead: 0.03, cacheWrite: 0 },
    ...(served ? { ...served, compat: { thinkingFormat: 'openai', supportsReasoningEffort: true }, thinkingLevelMap: { off: 'none', minimal: null } } : {}),
  }
}

export { canonicalModelId, canonicalModelIds, canonicalModelRef, GLM, HOUSE_UPSTREAMS, houseModelId, INKLING, isBatchOnly, isInkling, MODEL_ALIASES, MODEL_ID, modelRefShape, unbatched, UPSTREAM_GLM, UPSTREAM_INKLING } from './model-aliases.ts'

/**
 * GLM 5.4 on Modal's pay-per-token shared Model API, as the models.json provider `modal` (UPSTREAM_GLM),
 * when LANGUID_MODAL_GLM_URL (the shared endpoint `languid-glm`, ending /v1) and MODAL_INFERENCE_API_KEY
 * (the Modal proxy token Inkling uses) are set. Priced at Modal's rate ($1.40 in, $4.40 out, $0.26
 * cached per million); owners pay it plus MANAGED_MARKUP. GLM 5.4 always reasons: Modal takes
 * `reasoning_effort` low, high or max, so those are its levels (no Off, Minimal or Medium; measured
 * 2026-12-10, `none` still reasoned). Z.ai's sampling: temperature 1, top_p 0.95. Text only: Modal lists
 * images, but a plain red square came back "Yellow" (2026-12-10).
 */
export function modalProvider(env: NodeJS.ProcessEnv = processEnv()): { name: string; provider: Record<string, unknown> } | undefined {
  const baseUrl = env.LANGUID_MODAL_GLM_URL?.trim()
  if (!baseUrl || !env.MODAL_INFERENCE_API_KEY?.trim()) return undefined
  return {
    name: 'modal',
    provider: {
      baseUrl,
      api: 'openai-completions',
      // Referenced by name, so the key is never written to the merged file.
      apiKey: '$MODAL_INFERENCE_API_KEY',
      models: [
        {
          id: 'zai-org/GLM-5.4',
          name: 'GLM 5.4',
          reasoning: true,
          input: ['text'],
          contextWindow: 1_048_576,
          maxTokens: 131_072,
          cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
          compat: { thinkingFormat: 'openai', supportsReasoningEffort: true },
          thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high', max: 'max' },
          samplingParams: { temperature: 1, top_p: 0.95 },
        },
      ],
    },
  }
}

/**
 * Inkling 2 Small on our own GPUs (infra/modal): when LANGUID_INKLING_BASE_URL and
 * LANGUID_INKLING_API_KEY are set, the house Inkling (UPSTREAM_INKLING) is served from
 * that OpenAI-compatible URL instead of Together's, and calls to it cost nobody anything (flatRate).
 */
export function selfHostedInkling(env: NodeJS.ProcessEnv = processEnv()): { baseUrl: string; headers: Record<string, string>; contextWindow: number } | undefined {
  const baseUrl = env.LANGUID_INKLING_BASE_URL?.trim()
  const key = env.LANGUID_INKLING_API_KEY?.trim()
  if (!baseUrl || !key) return undefined
  // The server's --max-model-len (infra/modal/inkling.py), not the model's 1M.
  return { baseUrl, headers: { Authorization: `Bearer ${key}` }, contextWindow: 131_072 }
}

/**
 * Inkling 2 Small on Modal's pay-per-token shared Model API (Cameron, 2026-11-26: off Together, so
 * hosted credit isn't spent at Together). When LANGUID_MODAL_INFERENCE_URL and MODAL_INFERENCE_API_KEY
 * (a Modal proxy token, `wk-….ws-…`) are set, the house Inkling (UPSTREAM_INKLING) is served from Modal. Modal's price is Together's ($0.30 in, $1.00 out, $0.03 cached per million), so
 * the cost above and what owners pay stay the same. Unset either to go back to Together.
 */
export function modalInkling(env: NodeJS.ProcessEnv = processEnv()): { baseUrl: string; headers: Record<string, string> } | undefined {
  const baseUrl = env.LANGUID_MODAL_INFERENCE_URL?.trim()
  const key = env.MODAL_INFERENCE_API_KEY?.trim()
  if (!baseUrl || !key) return undefined
  return { baseUrl, headers: { Authorization: `Bearer ${key}` } }
}

/** Where the house Inkling is served from, for logs and diagnostics. */
export function inklingRoute(env: NodeJS.ProcessEnv = processEnv()): 'self-hosted' | 'modal' | 'together' {
  return selfHostedInkling(env) ? 'self-hosted' : modalInkling(env) ? 'modal' : 'together'
}

/** Whether calls to `model` are paid for at a flat rate (our own GPUs), so are free to whoever makes them. */
export function flatRate(model: { provider?: string; id?: string }, env: NodeJS.ProcessEnv = processEnv()): boolean {
  return isInkling(model) && !!selfHostedInkling(env)
}

/**
 * A self-hosted OpenAI-compatible endpoint (Ollama, vLLM, LM Studio, llama.cpp, a proxy), from the
 * environment, as a models.json provider: LANGUID_OPENAI_BASE_URL (such as http://ollama:11434/v1),
 * LANGUID_OPENAI_MODELS (comma-separated ids, required), LANGUID_OPENAI_API_KEY (optional) and
 * LANGUID_OPENAI_PROVIDER (the provider name, `local` by default). Its models are `local/<id>` and cost
 * nothing to meter. The key is referenced by name, so it's never written to the merged file.
 */
export function compatibleProvider(env: NodeJS.ProcessEnv = processEnv()): { name: string; provider: Record<string, unknown> } | undefined {
  const baseUrl = env.LANGUID_OPENAI_BASE_URL?.trim()
  const ids = (env.LANGUID_OPENAI_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!baseUrl || !ids.length) return undefined
  const name = env.LANGUID_OPENAI_PROVIDER?.trim() || 'local'
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`LANGUID_OPENAI_PROVIDER must be lowercase letters, digits and dashes: ${name}`)
  return {
    name,
    provider: {
      baseUrl,
      api: 'openai-completions',
      // pi needs a key to list a provider's models; a local server ignores the dummy one.
      apiKey: env.LANGUID_OPENAI_API_KEY?.trim() ? '$LANGUID_OPENAI_API_KEY' : 'none',
      models: ids.map((id) => ({ id, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
    },
  }
}

/**
 * pi's models.json (if there is one) with EXTRA_MODELS added, written to a private temp file; the
 * owner's own entries win. Undefined when the file can't be read as JSON: then pi's file is used as is.
 */
export function mergedModelsPath(extra = EXTRA_MODELS, source = path.join(getAgentDir(), 'models.json'), env: NodeJS.ProcessEnv = processEnv()): string | undefined {
  let config: { providers?: Record<string, { models?: { id: string }[] }> } = {}
  try {
    if (fs.existsSync(source)) config = JSON.parse(fs.readFileSync(source, 'utf8'))
  } catch {
    return undefined
  }
  const providers = (config.providers ??= {})
  for (const [provider, models] of Object.entries(extra)) {
    const entry = (providers[provider] ??= {})
    const have = new Set((entry.models ??= []).map((m) => m.id))
    for (const m of models) if (!have.has(m.id as string)) entry.models.push(m as { id: string })
  }
  // The environment's endpoint, unless models.json already defines a provider by that name.
  const compatible = compatibleProvider(env)
  if (compatible && !providers[compatible.name]) (providers as Record<string, unknown>)[compatible.name] = compatible.provider
  // Sail Research, unless models.json already defines `sail`: on owners' own Sail keys (their runtimes register it
  // again, src/sail.ts), and on Languid's (SAIL_API_KEY, referenced by name) for its Slow picks (owners.ts SLOW_HOUSE).
  if (!providers[SAIL_PROVIDER]) (providers as Record<string, unknown>)[SAIL_PROVIDER] = { ...sailProviderEntry(), ...(env.SAIL_API_KEY?.trim() ? { apiKey: '$SAIL_API_KEY' } : {}) }
  // The house GLM on Modal, unless models.json already defines `modal`.
  const modal = modalProvider(env)
  if (modal && !providers[modal.name]) (providers as Record<string, unknown>)[modal.name] = modal.provider
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-models-'))
  const file = path.join(dir, 'models.json')
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  return file
}

let runtime: Promise<ModelRuntime> | undefined

export function createModels(): Promise<ModelRuntime> {
  // The ChatGPT plan's Fast and Ultrafast speeds as models of their own (codex-speeds.ts).
  runtime ??= ModelRuntime.create({ modelsPath: mergedModelsPath() }).then(codexSpeeds).then(languidModels).then(withoutBatchModels)
  return runtime
}

/** The provider of Languid's own ids (`languid/…`). */
const LANGUID = 'languid'

/** The house model an upstream `provider/id` is served as (`languid/…`), or undefined. */
const UPSTREAM_TO_HOUSE: Record<string, string> = Object.fromEntries(Object.entries(HOUSE_UPSTREAMS).map(([h, up]) => [`${up.provider}/${up.id}`, h]))
const houseOfUpstream = (m: { provider?: string; id?: string } | undefined) => (m ? UPSTREAM_TO_HOUSE[`${m.provider}/${m.id}`] : undefined)

const split = (v: string) => ({ provider: v.slice(0, v.indexOf('/')), id: v.slice(v.indexOf('/') + 1) })

/** An upstream house model as Languid shows it: `languid/inkling-2-small`, `languid/glm-5.4`. */
function asHouse<M extends Model<Api>>(m: M): M {
  const h = houseOfUpstream(m)
  return h ? { ...m, ...split(h) } : m
}

/**
 * A model's name as people read it: OpenRouter's catalog puts the maker first ("Anthropic: Claude Haiku 4.5"),
 * which the menus already group and search by, so the name drops it ("Claude Haiku 4.5").
 */
export function friendlyName<M extends { provider: string; name: string }>(m: M): M {
  if (m.provider !== 'openrouter') return m
  const name = m.name.replace(/^[^:]{1,40}:\s+/, '')
  return name && name !== m.name ? { ...m, name } : m
}

function relabelList(list: readonly Model<Api>[], provider?: string): Model<Api>[] {
  return list.map((m) => friendlyName(asHouse(m))).filter((m) => !provider || m.provider === provider)
}

/** An assistant message from an upstream house model, labelled with its `languid/…` id (in place). */
function relabelMessage(m: AssistantMessage | undefined): void {
  const h = m && houseOfUpstream({ provider: m.provider, id: m.model })
  if (h) { const { provider, id } = split(h); Object.assign(m, { provider, model: id }) }
}

function relabelEvent(e: AssistantMessageEvent): AssistantMessageEvent {
  const x = e as AssistantMessageEvent & { partial?: AssistantMessage; message?: AssistantMessage; error?: AssistantMessage }
  relabelMessage(x.partial)
  relabelMessage(x.message)
  relabelMessage(x.error)
  return e
}

const STREAMS = new Set(['stream', 'streamSimple'])
const COMPLETES = new Set(['complete', 'completeSimple'])
const BY_PROVIDER = new Set(['hasConfiguredAuth', 'checkAuth', 'getAuth', 'isUsingOAuth', 'isUsingSubscription', 'getProviderAuthStatus', 'getProvider', 'getRegisteredProviderConfig'])

/**
 * `models` with the house models (HOUSE_UPSTREAMS) listed and found by their `languid/…` ids (and still
 * found by their upstream ids, such as `together/thinkingmachines/Inkling-2-Small`), and calls to them sent
 * as their upstream, with the answer labelled `languid/…` again. Pricing, routing and keys are the upstream's.
 * Asked by the bare provider name `languid` (a credentials check), it answers for Inkling's upstream.
 */
export function languidModels<T extends Models>(models: T): T {
  const inklingUpstream = HOUSE_UPSTREAMS[INKLING].provider
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v !== 'function') return v
      if (prop === 'getModel' || prop === 'getPhysicalModel') return (provider: string, id: string) => {
        const c = canonicalModelRef(provider, id)
        const up = HOUSE_UPSTREAMS[`${c.provider}/${c.id}`]
        if (!up) {
          const m = v.call(target, provider, id)
          return m ? friendlyName(m) : m
        }
        const m = v.call(target, up.provider, up.id)
        return m ? asHouse(m) : undefined
      }
      if (prop === 'getModels') return (provider?: string) => {
        if (provider === LANGUID) return relabelList(v.call(target), provider)
        return relabelList(v.call(target, provider), provider)
      }
      if (prop === 'getAvailable') return async (provider?: string, ...rest: unknown[]) => {
        if (provider === LANGUID) return relabelList(await v.call(target, undefined, ...rest), provider)
        return relabelList(await v.call(target, provider, ...rest), provider)
      }
      if (prop === 'getAvailableSnapshot') return () => relabelList(v.call(target))
      // Keys and sign-in for a house model are its upstream provider's.
      if (typeof prop === 'string' && BY_PROVIDER.has(prop)) return (provider: unknown, ...rest: unknown[]) => {
        if (provider === LANGUID) return v.call(target, inklingUpstream, ...rest)
        if (provider && typeof provider === 'object' && (provider as Model<Api>).provider === LANGUID) return v.call(target, upstream(provider as Model<Api>), ...rest)
        return v.call(target, provider, ...rest)
      }
      if (typeof prop === 'string' && STREAMS.has(prop)) return (model: Model<Api>, context: unknown, options?: unknown) => {
        const house = houseModelId(model)
        if (!house) return v.call(target, model, context, options)
        const inner = v.call(target, upstream(model), context, options) as AsyncIterable<AssistantMessageEvent>
        const out = createAssistantMessageEventStream()
        void (async () => {
          try {
            for await (const e of inner) out.push(relabelEvent(e))
          } catch (e) {
            const { provider, id } = split(house)
            out.push({ type: 'error', reason: 'error', error: { role: 'assistant', content: [], api: model.api, provider, model: id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'error', errorMessage: (e as Error)?.message ?? String(e), timestamp: Date.now() } as AssistantMessage })
          }
          out.end()
        })()
        return out
      }
      if (typeof prop === 'string' && COMPLETES.has(prop)) return async (model: Model<Api>, context: unknown, options?: unknown) => {
        if (!houseModelId(model)) return v.call(target, model, context, options)
        const m = (await v.call(target, upstream(model), context, options)) as AssistantMessage
        relabelMessage(m)
        return m
      }
      return v.bind(target)
    },
  })
}

/** The model a call to a house model goes out as: the same settings, under the upstream provider and id. */
function upstream<M extends Model<Api>>(model: M): M {
  const h = houseModelId(model)
  const up = h && HOUSE_UPSTREAMS[h]
  return up ? { ...model, provider: up.provider, id: up.id } : model
}

const unbatchedList = (list: readonly Model<Api>[]) => list.filter((m) => !isBatchOnly(m.id))
const FINDS = new Set(['getModel', 'getPhysicalModel'])

/**
 * `models` without the batch-only chat models (isBatchOnly): pi's OpenRouter catalog lists `…:batch` ids that
 * the chat endpoint refuses, so no list or picker offers one, and a batch id saved earlier finds the chat model it batches.
 */
export function withoutBatchModels<T extends Models>(models: T): T {
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v !== 'function') return v
      if (prop === 'getModels' || prop === 'getAvailableSnapshot') return (...args: unknown[]) => unbatchedList(v.apply(target, args))
      if (prop === 'getAvailable') return async (...args: unknown[]) => unbatchedList(await v.apply(target, args))
      if (typeof prop === 'string' && FINDS.has(prop)) return (provider: string, id: string, ...rest: unknown[]) => v.call(target, provider, typeof id === 'string' ? unbatched(id) : id, ...rest)
      return v.bind(target)
    },
  })
}
