// An ATIF trajectory (an eval result's blob) as a chat conversation in OpenAI's shape, with native tool
// calls: the training data format of scripts/blip-ft/tinker_sft.py. Used by the blip-ft scripts and by
// training runs' rollouts (src/train-rollouts.ts).

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
  reasoning_content?: string
  /** 0: in the context, not trained on (an assistant message the data had to make up); trainers honour it (scripts/blip-ft/tinker_sft.py). */
  weight?: 0 | 1
}

export interface AtifStep { source: string; message?: string; reasoning_content?: string; model_name?: string; tool_calls?: { tool_call_id: string; function_name: string; arguments: unknown }[]; observation?: { results?: { source_call_id?: string; content?: unknown }[] }; extra?: Record<string, unknown> }
export interface Atif { agent: { tool_definitions?: unknown[] }; steps: AtifStep[] }

const contentText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : (p as { text?: string }).text ?? '')).join('\n') : c == null ? '' : JSON.stringify(c))

export interface Example {
  messages: ChatMessage[]
  tools: unknown[]
  prompt: string
  models: string[]
}

/** The trial as a conversation: system prompt, seeded history, the turn, every agent step with its tool calls and results. */
export function toChat(t: Atif): Example | undefined {
  const messages: ChatMessage[] = []
  const models = new Set<string>()
  let prompt = ''
  for (const s of t.steps) {
    if (s.source === 'system') {
      if (!messages.some((m) => m.role === 'system') && s.message) messages.push({ role: 'system', content: s.message })
      continue
    }
    if (s.source === 'user') {
      messages.push({ role: 'user', content: s.message ?? '' })
      if (!s.extra?.is_copied_context) prompt = s.message ?? ''
      continue
    }
    if (s.extra?.is_copied_context) {
      messages.push({ role: 'assistant', content: s.message ?? '' })
      continue
    }
    if (s.model_name) models.add(s.model_name)
    const calls = (s.tool_calls ?? []).map((c) => ({ id: c.tool_call_id, type: 'function' as const, function: { name: c.function_name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) } }))
    messages.push({ role: 'assistant', content: s.message || null, ...(s.reasoning_content ? { reasoning_content: s.reasoning_content } : {}), ...(calls.length ? { tool_calls: calls } : {}) })
    for (const r of s.observation?.results ?? []) messages.push({ role: 'tool', tool_call_id: r.source_call_id ?? '', content: contentText(r.content) })
  }
  const last = messages.at(-1)
  if (!messages[0] || messages[0].role !== 'system' || !last || last.role !== 'assistant' || !last.content || last.tool_calls?.length) return undefined
  return { messages, tools: t.agent.tool_definitions ?? [], prompt, models: [...models] }
}
