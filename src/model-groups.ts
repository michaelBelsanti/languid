// How the model pickers sort models: by the connection that pays for a call (the owner's ChatGPT
// plan, one of their own API keys, or Languid), with Languid's picks and recent choices first.

/** Who pays for a call to this model, for this owner. */
export type Connection = 'chatgpt' | 'grok' | 'anthropic-key' | 'google-key' | 'google-vertex-key' | 'openrouter-key' | 'sail-key' | 'custom' | 'tuned' | 'languid'

/** The groups, in the order the pickers show them. */
export const CONNECTIONS: { id: Connection; label: string }[] = [
  { id: 'chatgpt', label: 'ChatGPT plan' },
  { id: 'grok', label: 'Grok plan' },
  { id: 'anthropic-key', label: 'Your Claude key' },
  { id: 'google-key', label: 'Your Gemini key' },
  { id: 'google-vertex-key', label: 'Your Vertex AI key' },
  { id: 'openrouter-key', label: 'Your OpenRouter key' },
  { id: 'sail-key', label: 'Your Sail key' },
  { id: 'custom', label: 'Your own servers' },
  /** Checkpoints fine-tuned for this agent, on the owner's own Tinker server (custom-endpoints.ts tunedFor). */
  { id: 'tuned', label: 'Tuned models' },
  { id: 'languid', label: 'Languid' },
]

/** The group of models Languid picks (LANGUID_HOUSE_MODELS), shown first. */
export const HOUSE_LABEL = 'Picked by Languid'

/** How many recent choices the pickers remember, and show. */
export const RECENT_KEPT = 8
export const RECENT_SHOWN = 4
/** How many of a connected account's models the chat picker lists before "Show all". */
export const CONNECTION_SHOWN = 5

const MAKERS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'openai-codex': 'OpenAI',
  google: 'Google',
  'google-gemini-cli': 'Google',
  'google-vertex': 'Google',
  deepseek: 'DeepSeek',
  'meta-llama': 'Meta',
  mistral: 'Mistral',
  mistralai: 'Mistral',
  'x-ai': 'xAI',
  xai: 'xAI',
  qwen: 'Qwen',
  moonshotai: 'Moonshot',
  'z-ai': 'Z.ai',
  zai: 'Z.ai',
  minimax: 'MiniMax',
  nvidia: 'NVIDIA',
  cohere: 'Cohere',
  amazon: 'Amazon',
  microsoft: 'Microsoft',
}

/** Who made the model: OpenRouter's ids lead with it (`deepseek/deepseek-v4-flash`), others are the provider. */
export function makerOf(m: { provider: string; id: string }): string {
  // An owner's own server (custom-endpoints.ts): its provider id is random, so say whose it is.
  if (m.provider.startsWith('custom-')) return 'Your server'
  // OpenRouter's "~maker/…" ids are aliases for a maker's latest model: the same maker.
  const key = (m.provider === 'openrouter' && m.id.includes('/') ? m.id.slice(0, m.id.indexOf('/')) : m.provider).replace(/^~/, '')
  return MAKERS[key] ?? key.charAt(0).toUpperCase() + key.slice(1)
}

/** The owner's recent models, newest first, with `value` (provider/id) moved to the front. */
export function pushRecent(recent: string[] | undefined, value: string): string[] {
  return [value, ...(recent ?? []).filter((v) => v !== value)].slice(0, RECENT_KEPT)
}

/**
 * A model's version from its id, for "newest": the short numbers in it (`grok-4.7` → [4, 7],
 * `claude-opus-4-5-20251101` → [4, 5]; a date isn't a version), and OpenRouter's `~maker/…-latest`
 * aliases above every number. Catalogs list a provider's models oldest first, so without this the
 * first one connected was the oldest (Cameron, 2026-12-08: a new account on a Grok plan got Grok 4.3, not 4.7).
 */
export function modelVersion(id: string): number[] {
  const name = id.slice(id.lastIndexOf('/') + 1)
  if (/-latest$/.test(name)) return [Infinity]
  return name.split(/[-.]/).filter((t) => /^\d{1,3}$/.test(t)).map(Number)
}

function compareVersions(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** A provider's small, cheap tier, which is never the one picked as its newest. */
const SMALL_TIER = /(^|[-.])(haiku|luna|mini|nano|flash|lite|small|tiny)([-.]|$)/

const NATURAL = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * Models in reverse natural order of their ids, so the newest version comes first (Grok 4.10 above 4.9,
 * OpenRouter's `~…-latest` aliases above all), each provider kept together where it first appears
 * (Cameron, 2026-12-08: "reverse natural sort order for models").
 */
export function naturalDesc<T extends { provider: string; id: string }>(models: T[]): T[] {
  const at = new Map<string, number>()
  for (const m of models) if (!at.has(m.provider)) at.set(m.provider, at.size)
  const alias = (m: { id: string }) => Number(m.id.startsWith('~'))
  return [...models].sort((a, b) => at.get(a.provider)! - at.get(b.provider)! || alias(b) - alias(a) || NATURAL.compare(b.id, a.id))
}

/**
 * The model an owner gets on a connection they just made: the newest version from the maker its catalog
 * lists first (OpenRouter's lists Anthropic first), and of the models of that version, not a small tier,
 * then the cheapest, so a plan's limits last: Grok 4.7, GPT-6.2 Sol, Claude Sonnet 5.5, OpenRouter's
 * latest Sonnet. Undefined for no models.
 */
export function newestModel<T extends { provider: string; id: string; cost?: { input: number } }>(models: T[]): T | undefined {
  if (!models.length) return undefined
  const maker = makerOf(models[0])
  const same = models.filter((m) => makerOf(m) === maker)
  const top = same.reduce((v, m) => (compareVersions(modelVersion(m.id), v) > 0 ? modelVersion(m.id) : v), modelVersion(same[0].id))
  const newest = same.filter((m) => compareVersions(modelVersion(m.id), top) === 0)
  const full = newest.filter((m) => !SMALL_TIER.test(m.id.slice(m.id.lastIndexOf('/') + 1)))
  const pool = full.length ? full : newest
  return pool.reduce((best, m) => ((m.cost?.input ?? Infinity) < (best.cost?.input ?? Infinity) ? m : best))
}
