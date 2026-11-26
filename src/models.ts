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
import { getAgentDir, ModelRuntime } from '@earendil-works/pi-coding-agent'
import { codexSpeeds } from './codex-speeds.ts'

/**
 * Models served by a built-in provider that pi's bundled catalog doesn't have yet, as models.json
 * entries. Prices are the provider's, per million tokens; budgets are metered with them, because
 * Together's responses carry no cost. Drop an entry once the catalog lists the model.
 */
export const EXTRA_MODELS: Record<string, Record<string, unknown>[]> = {
  together: [
    {
      id: 'thinkingmachines/Inkling-2-Small',
      name: 'Inkling 2 Small',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 1_048_576,
      maxTokens: 65_536,
      cost: { input: 0.3, output: 1, cacheRead: 0.03, cacheWrite: 0 },
      ...(selfHostedInkling() ?? modalInkling()),
    },
  ],
}

/** The house Inkling 2 Small, as `provider/model`. */
export const INKLING = 'together/thinkingmachines/Inkling-2-Small'

/**
 * Inkling 2 Small on our own GPUs (infra/modal): when LANGUID_INKLING_BASE_URL and
 * LANGUID_INKLING_API_KEY are set, the house Inkling keeps its provider and id but is served from
 * that OpenAI-compatible URL instead of Together's, and calls to it cost nobody anything (flatRate).
 */
export function selfHostedInkling(env: NodeJS.ProcessEnv = process.env): { baseUrl: string; headers: Record<string, string>; contextWindow: number } | undefined {
  const baseUrl = env.LANGUID_INKLING_BASE_URL?.trim()
  const key = env.LANGUID_INKLING_API_KEY?.trim()
  if (!baseUrl || !key) return undefined
  // The server's --max-model-len (infra/modal/inkling.py), not the model's 1M.
  return { baseUrl, headers: { Authorization: `Bearer ${key}` }, contextWindow: 131_072 }
}

/**
 * Inkling 2 Small on Modal's pay-per-token shared Model API (Cameron, 2026-11-26: off Together, so
 * hosted credit isn't spent at Together). When LANGUID_MODAL_INFERENCE_URL and MODAL_INFERENCE_API_KEY
 * (a Modal proxy token, `wk-….ws-…`) are set, the house Inkling keeps its provider and id but is
 * served from Modal. Modal's price is Together's ($0.30 in, $1.00 out, $0.03 cached per million), so
 * the cost above and what owners pay stay the same. Unset either to go back to Together.
 */
export function modalInkling(env: NodeJS.ProcessEnv = process.env): { baseUrl: string; headers: Record<string, string> } | undefined {
  const baseUrl = env.LANGUID_MODAL_INFERENCE_URL?.trim()
  const key = env.MODAL_INFERENCE_API_KEY?.trim()
  if (!baseUrl || !key) return undefined
  return { baseUrl, headers: { Authorization: `Bearer ${key}` } }
}

/** Where the house Inkling is served from, for logs and diagnostics. */
export function inklingRoute(env: NodeJS.ProcessEnv = process.env): 'self-hosted' | 'modal' | 'together' {
  return selfHostedInkling(env) ? 'self-hosted' : modalInkling(env) ? 'modal' : 'together'
}

/** Whether calls to `model` are paid for at a flat rate (our own GPUs), so are free to whoever makes them. */
export function flatRate(model: { provider?: string; id?: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  return `${model.provider}/${model.id}` === INKLING && !!selfHostedInkling(env)
}

/**
 * A self-hosted OpenAI-compatible endpoint (Ollama, vLLM, LM Studio, llama.cpp, a proxy), from the
 * environment, as a models.json provider: LANGUID_OPENAI_BASE_URL (such as http://ollama:11434/v1),
 * LANGUID_OPENAI_MODELS (comma-separated ids, required), LANGUID_OPENAI_API_KEY (optional) and
 * LANGUID_OPENAI_PROVIDER (the provider name, `local` by default). Its models are `local/<id>` and cost
 * nothing to meter. The key is referenced by name, so it's never written to the merged file.
 */
export function compatibleProvider(env: NodeJS.ProcessEnv = process.env): { name: string; provider: Record<string, unknown> } | undefined {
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
export function mergedModelsPath(extra = EXTRA_MODELS, source = path.join(getAgentDir(), 'models.json'), env: NodeJS.ProcessEnv = process.env): string | undefined {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-models-'))
  const file = path.join(dir, 'models.json')
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  return file
}

let runtime: Promise<ModelRuntime> | undefined

export function createModels(): Promise<ModelRuntime> {
  // The ChatGPT plan's Fast and Ultrafast speeds as models of their own (codex-speeds.ts).
  runtime ??= ModelRuntime.create({ modelsPath: mergedModelsPath() }).then(codexSpeeds)
  return runtime
}
