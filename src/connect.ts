// Model connections from a terminal: `languid connect` and pi's /connect. The same connections as
// Model connections (/settings/models) on the website, kept on the service, which is what an agent's
// model calls use. pi's own /login signs in pi on this computer only, which a Languid agent never sees.

export const CONNECTION_IDS = ['chatgpt', 'grok', 'claude', 'openrouter', 'gemini', 'vertex', 'sail'] as const
export type ConnectionId = (typeof CONNECTION_IDS)[number]

/** One connection as the service reports it. Never a credential: a key's last characters at most. */
export interface ProviderConnection {
  id: ConnectionId
  name: string
  /** device: sign in on the provider's page with a code; key: paste an API key. */
  kind: 'device' | 'key'
  status: 'disconnected' | 'pending' | 'connected' | 'expired' | 'error'
  /** While a device sign-in is pending: the code to enter, and where. */
  code?: string
  url?: string
  /** A saved key's last characters. */
  hint?: string
}

/** One of the owner's own Anthropic- or OpenAI-compatible model servers, as the service reports it. Never the key. */
export interface OwnServer {
  id: string
  name: string
  baseUrl: string
  /** Missing from services older than formats: Anthropic's. */
  format?: 'anthropic' | 'openai'
  auth: 'x-api-key' | 'bearer'
  hint: string
  /** `value` is what a model setting takes: `custom-<id>/<model id>`. */
  models: { id: string; name: string; value: string }[]
  contextWindow: number
  maxTokens: number
  reasoning: boolean
  images: boolean
}

/** "Home GPU (your server): https://… · key ending x7Qe · 2 models" */
export function serverLine(s: OwnServer): string {
  return `${s.name} (your server): ${s.baseUrl}${s.format === 'openai' ? ' · OpenAI format' : ''} · ${s.hint ? `key ending ${s.hint}` : 'no key'} · ${s.models.length === 1 ? s.models[0].value : `${s.models.length} models`}`
}

/** What a terminal needs from the service, as LanguidClient does it. */
export interface ConnectionsApi {
  listConnections(): Promise<ProviderConnection[]>
  startConnection(id: ConnectionId): Promise<ProviderConnection>
  setConnectionKey(id: ConnectionId, key: string): Promise<ProviderConnection>
  removeConnection(id: ConnectionId): Promise<ProviderConnection>
}

/** Where to make an API key, for the key providers. */
export const KEY_PAGES: Partial<Record<ConnectionId, string>> = {
  claude: 'https://console.anthropic.com/settings/keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  gemini: 'https://aistudio.google.com/apikey',
  vertex: 'https://console.cloud.google.com/apis/credentials',
  sail: 'https://sailresearch.com',
}

/** The provider a name means: chatgpt, grok, claude, openrouter, gemini, vertex or sail, and a few other names for them. */
export function connectionId(name: string): ConnectionId | undefined {
  const n = name.trim().toLowerCase()
  if (['chatgpt', 'openai', 'codex', 'openai-codex', 'gpt'].includes(n)) return 'chatgpt'
  if (['grok', 'xai', 'x', 'supergrok'].includes(n)) return 'grok'
  if (['claude', 'anthropic'].includes(n)) return 'claude'
  if (['openrouter', 'or'].includes(n)) return 'openrouter'
  if (['gemini', 'google', 'aistudio', 'ai-studio'].includes(n)) return 'gemini'
  if (['vertex', 'vertex-ai', 'vertexai', 'google-vertex'].includes(n)) return 'vertex'
  if (['sail', 'sail-research', 'sailresearch'].includes(n)) return 'sail'
  return undefined
}

const STATUS_TEXT: Record<ProviderConnection['status'], string> = {
  disconnected: 'not connected',
  pending: 'signing in',
  connected: 'connected',
  expired: 'sign-in expired; connect again',
  error: 'sign-in failed',
}

/** "ChatGPT: connected", with a key's hint. */
export function connectionLine(c: ProviderConnection): string {
  return `${c.name}: ${STATUS_TEXT[c.status]}${c.status === 'connected' && c.hint ? ` (key ending ${c.hint})` : ''}`
}

/** How long a device sign-in waits for approval: the provider's code lasts 15 minutes. */
export const DEVICE_WAIT_MS = 15 * 60_000

/**
 * Sign in to ChatGPT or Grok with the provider's device code: `show` gets the code and page as soon
 * as the service has them, then this waits for the owner to approve there. Resolves with the final
 * state: connected, error, or disconnected when cancelled or timed out.
 */
export async function connectDevice(
  api: ConnectionsApi,
  id: ConnectionId,
  show: (code: string, url: string) => void,
  opts: { signal?: AbortSignal; pollMs?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ProviderConnection> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const until = Date.now() + (opts.waitMs ?? DEVICE_WAIT_MS)
  let c = await api.startConnection(id)
  let shown = false
  for (;;) {
    if (!shown && c.status === 'pending' && c.code && c.url) {
      show(c.code, c.url)
      shown = true
    }
    if (c.status !== 'pending') return c
    if (opts.signal?.aborted || Date.now() > until) {
      await api.removeConnection(id).catch((e) => console.warn(`connect: removeConnection(${id}) failed: ${e instanceof Error ? e.message : e}`))
      return { ...c, status: 'disconnected', code: undefined, url: undefined }
    }
    await sleep(opts.pollMs ?? 2000)
    c = (await api.listConnections()).find((x) => x.id === id) ?? { ...c, status: 'error' }
  }
}

/** A model error that a ChatGPT or Grok sign-in would fix, and the command that fixes it. */
export function connectHint(message: string, provider?: string): string | undefined {
  if (/ChatGPT sign-in has expired|connect ChatGPT again/i.test(message)) return '/connect chatgpt'
  if (/authentication token|token (?:has )?expired|token_expired/i.test(message) && provider === 'openai-codex') return '/connect chatgpt'
  if (/no credentials for openai-codex|No API key for provider: openai-codex/i.test(message)) return '/connect chatgpt'
  if (/no credentials for xai|No API key for provider: xai/i.test(message)) return '/connect grok'
  return undefined
}
