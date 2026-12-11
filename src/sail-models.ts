// Sail Research's models as pi's provider `sail`, for owners who connect their own Sail key (Model connections). Chat
// runs at Sail's default speed (asap) through pi's OpenAI Responses client; routine runs of an agent set to Flexible
// run at flex on the same key (src/flex-lane.ts). Read from GET /v1/models on 2026-12-11. No imports, so models.ts and
// sail.ts can both load it.

export const SAIL_PROVIDER = 'sail'
export const SAIL_BASE_URL = 'https://api.sailresearch.com/v1'

/** pi's thinking levels, lowest first. */
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

interface SailModel {
  id: string
  name: string
  image?: boolean
  contextWindow: number
  maxTokens: number
  /** Sail's default (asap) price per million tokens: input, cached input, output. */
  asap: [number, number, number]
  /** The reasoning efforts Sail takes for it; `none` is pi's off. */
  efforts: string[]
}

export const SAIL_CATALOG: SailModel[] = [
  { id: 'moonshotai/Kimi-K3.1-Pro', name: 'Kimi K3.1 Pro', image: true, contextWindow: 1_048_576, maxTokens: 131_072, asap: [1.5, 0.2, 10], efforts: ['max', 'high', 'low', 'none'] },
  { id: 'moonshotai/Kimi-K3', name: 'Kimi K3', image: true, contextWindow: 1_048_576, maxTokens: 131_072, asap: [1.5, 0.2, 10], efforts: ['max', 'high', 'low', 'none'] },
  { id: 'zai-org/GLM-5.3', name: 'GLM 5.3', contextWindow: 1_048_576, maxTokens: 131_072, asap: [0.98, 0.18, 3.08], efforts: ['max', 'high', 'low'] },
  { id: 'zai-org/GLM-5.3-Flash', name: 'GLM 5.3 Flash', image: true, contextWindow: 1_048_576, maxTokens: 131_072, asap: [0.11, 0.02, 0.5], efforts: ['max', 'high', 'low'] },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash', image: true, contextWindow: 1_048_576, maxTokens: 131_072, asap: [0.09, 0.006, 0.3], efforts: ['xhigh', 'high', 'low', 'none'] },
  { id: 'deepseek-ai/DeepSeek-V4-Flash-0731', name: 'DeepSeek V4 Flash', contextWindow: 1_048_576, maxTokens: 131_072, asap: [0.09, 0.02, 0.18], efforts: ['xhigh', 'high', 'low', 'none'] },
  { id: 'google/gemma-4-31B-it', name: 'Gemma 4 31B', image: true, contextWindow: 256_000, maxTokens: 16_384, asap: [0.4, 0.2, 0.6], efforts: ['xhigh', 'none'] },
  { id: 'nvidia/Gemma-4-31B-IT-NVFP4', name: 'Gemma 4 31B NVFP4', image: true, contextWindow: 262_144, maxTokens: 16_384, asap: [0.14, 0.07, 0.4], efforts: ['xhigh', 'none'] },
  { id: 'thinkingmachines/Inkling-2-Mini', name: 'Inkling 2 Mini', image: true, contextWindow: 1_048_576, maxTokens: 65_536, asap: [0.08, 0.01, 0.3], efforts: ['xhigh', 'high', 'medium', 'low', 'minimal'] },
]

/**
 * The `sail` provider as a models.json entry. No key here: each owner's own key is set on their runtime
 * (model-keys.ts). Levels Sail doesn't take for a model map to null, so pi picks a neighbour; off is `none` where
 * the model can skip reasoning, else unavailable.
 */
export function sailProviderEntry(): Record<string, unknown> {
  return {
    baseUrl: SAIL_BASE_URL,
    api: 'openai-responses',
    models: SAIL_CATALOG.map((m) => ({
      id: m.id,
      name: m.name,
      reasoning: true,
      input: m.image ? ['text', 'image'] : ['text'],
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      cost: { input: m.asap[0], cacheRead: m.asap[1], output: m.asap[2], cacheWrite: 0 },
      thinkingLevelMap: Object.fromEntries(LEVELS.map((l) => [l, m.efforts.includes(l === 'off' ? 'none' : l) ? (l === 'off' ? 'none' : l) : null])),
    })),
  }
}
