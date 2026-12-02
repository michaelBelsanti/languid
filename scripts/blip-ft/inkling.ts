// Inkling 2 Small on Modal's per-token endpoint (the one the host uses), for the fine-tuning scripts.
// Needs LANGUID_MODAL_INFERENCE_URL (or the default below) and MODAL_INFERENCE_API_KEY: run under `just secrets run --`.

const URL_ = process.env.LANGUID_MODAL_INFERENCE_URL ?? 'https://cpfiffer--ep-languid-inkling-server.us-west.modal.direct/v1'
const PRICE = { input: 0.3, output: 1, cached: 0.03 } // per million tokens, as src/models.ts

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
  reasoning_content?: string
}

let spent = 0
export const inklingSpent = () => spent

/** One chat completion. Returns the reply message and its cost in dollars. */
export async function inkling(messages: ChatMessage[], opts: { tools?: unknown[]; maxTokens?: number; temperature?: number; model?: string } = {}) {
  const key = process.env.MODAL_INFERENCE_API_KEY
  if (!key) throw new Error('MODAL_INFERENCE_API_KEY is not set: run under just secrets run --')
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${URL_}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(300_000),
      body: JSON.stringify({ model: opts.model ?? 'thinkingmachines/Inkling-2-Small', messages, max_tokens: opts.maxTokens ?? 8000, ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}), ...(opts.tools ? { tools: opts.tools } : {}) }),
    })
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt))
      continue
    }
    if (!res.ok) throw new Error(`inkling ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const body = (await res.json()) as { choices: { message: ChatMessage & { reasoning?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } }
    const u = body.usage ?? {}
    const cached = u.prompt_tokens_details?.cached_tokens ?? 0
    const cost = (((u.prompt_tokens ?? 0) - cached) * PRICE.input + cached * PRICE.cached + (u.completion_tokens ?? 0) * PRICE.output) / 1e6
    spent += cost
    return { message: body.choices[0].message, cost }
  }
}
