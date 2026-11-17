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
      input: ['text'],
      contextWindow: 1_048_576,
      maxTokens: 65_536,
      cost: { input: 0.3, output: 1, cacheRead: 0.03, cacheWrite: 0 },
    },
  ],
}

/**
 * pi's models.json (if there is one) with EXTRA_MODELS added, written to a private temp file; the
 * owner's own entries win. Undefined when the file can't be read as JSON: then pi's file is used as is.
 */
export function mergedModelsPath(extra = EXTRA_MODELS, source = path.join(getAgentDir(), 'models.json')): string | undefined {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-models-'))
  const file = path.join(dir, 'models.json')
  fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  return file
}

let runtime: Promise<ModelRuntime> | undefined

export function createModels(): Promise<ModelRuntime> {
  runtime ??= ModelRuntime.create({ modelsPath: mergedModelsPath() })
  return runtime
}
