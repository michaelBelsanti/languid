/**
 * A tool call the model wrote as its reply's text instead of calling the tool: Inkling 2 Small
 * sometimes answers with `{"name":"feedback","args":{...}}` as plain content, which vLLM's tool
 * parser passes through. Left alone, that JSON is shown to the owner as the reply and nothing runs.
 *
 * textToolCall turns such a reply into a real tool call, so the turn loop runs it (or, when the name
 * isn't one of the agent's tools or the arguments don't fit, writes the usual error result and the
 * model tries again). Only a reply that is nothing but one call is taken: the whole text, optionally
 * in a ```json fence or <tool_call> tags, one JSON object whose keys are `name` and one of `args`,
 * `arguments` or `parameters` (an object, or a JSON string of one). Anything else stays a reply.
 */
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'

const ARG_KEYS = ['args', 'arguments', 'parameters'] as const

/** The call the text is, or undefined when it's anything else. `tools` are the names on offer. */
export function parseTextToolCall(text: string, tools: readonly string[]): { name: string; arguments: Record<string, unknown> } | undefined {
  let s = text.trim()
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(s)
  if (fence) s = fence[1]!.trim()
  const tagged = /^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>$/i.exec(s)
  if (tagged) s = tagged[1]!.trim()
  if (!s.startsWith('{') || !s.endsWith('}')) return undefined
  let v: unknown
  try {
    v = JSON.parse(s)
  } catch {
    return undefined
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  // {"type":"function","function":{"name":…,"arguments":…}}, the OpenAI shape.
  const o = v as Record<string, unknown>
  const inner = o.type === 'function' && o.function && typeof o.function === 'object' && Object.keys(o).length === 2 ? (o.function as Record<string, unknown>) : o
  const keys = Object.keys(inner)
  const argKey = ARG_KEYS.find((k) => k in inner)
  if (typeof inner.name !== 'string' || !argKey || keys.length !== 2) return undefined
  const name = inner.name.replace(/^functions\./, '')
  let args = inner[argKey]
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args)
    } catch {
      return undefined
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  // A name that's no tool is still a call (its result says the tool doesn't exist, and the model
  // tries again), but only when it looks like one: a tool-ish identifier.
  if (!tools.includes(name) && !/^[a-z][a-z0-9_.-]{0,63}$/i.test(name)) return undefined
  return { name, arguments: args as Record<string, unknown> }
}

/**
 * The reply with its text turned into the tool call it spells out, or the reply as it was. Only a
 * finished reply (stopReason stop) with no calls of its own and no other text is changed.
 */
export function withTextToolCall(message: AssistantMessage, tools: readonly string[]): AssistantMessage {
  if (message.stopReason !== 'stop' || message.content.some((c) => c.type === 'toolCall')) return message
  const texts = message.content.filter((c) => c.type === 'text')
  const text = texts.map((c) => (c as { text: string }).text).join('')
  if (!text.trim()) return message
  const parsed = parseTextToolCall(text, tools)
  if (!parsed) return message
  const call: ToolCall = { type: 'toolCall', id: `text_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`, name: parsed.name, arguments: parsed.arguments as ToolCall['arguments'] }
  return { ...message, content: [...message.content.filter((c) => c.type !== 'text'), call], stopReason: 'toolUse' }
}
