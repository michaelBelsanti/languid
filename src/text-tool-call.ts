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
 *
 * Models behind OpenAI-compatible servers (llama.cpp, Ollama, vLLM without a tool parser) also write
 * their chat template's own call markup inline, with prose around it (Andy's self-host trial,
 * 2026-12-03: a Qwen model's `<tool_call>` block was shown as the reply and no routine was made).
 * inlineToolCalls takes each block of the common formats: Hermes and Qwen `<tool_call>{json}</tool_call>`,
 * Qwen3-Coder `<function=name><parameter=key>value</parameter></function>`, and Mistral `[TOOL_CALLS]`
 * (a JSON array, or `name[ARGS]{json}`). Markup inside code (fences or backticks) is text. Markup that
 * doesn't parse fails the reply with an error, so the owner sees a failed run, never the raw markup.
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

/** Where a call's markup starts: Hermes/Qwen tags, Qwen3-Coder functions, Mistral's marker. */
const MARKUP = /<tool_call>|<function=[^>\s]*>|\[TOOL_CALLS\]/g

/** The text with code (``` fences and `inline` spans) blanked to spaces, so positions still line up. */
function maskCode(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (m) => ' '.repeat(m.length))
}

type Call = { name: string; arguments: Record<string, unknown> }

const NAME = /^[a-z][a-z0-9_.-]{0,63}$/i

/** `{"name":…,"arguments":…}` and its variants (parseTextToolCall's rules), or undefined. */
const jsonCall = (s: string, tools: readonly string[]) => parseTextToolCall(s, tools)

/** A Qwen3-Coder `<function=name>` block's parameters; values that are JSON are taken as JSON. */
function functionCall(name: string, body: string): Call | undefined {
  if (!NAME.test(name)) return undefined
  const args: Record<string, unknown> = {}
  const rest = body.replace(/<parameter=([^>\s]+)>\n?([\s\S]*?)\n?<\/parameter>/g, (_m, key: string, value: string) => {
    try {
      args[key] = JSON.parse(value)
    } catch {
      args[key] = value
    }
    return ''
  })
  return rest.trim() ? undefined : { name: name.replace(/^functions\./, ''), arguments: args }
}

/** Mistral's calls after `[TOOL_CALLS]`: a JSON array of calls, or `name[ARGS]{json}` (with an optional `[CALL_ID]id`). */
function mistralCalls(body: string, tools: readonly string[]): Call[] | undefined {
  const s = body.trim()
  if (s.startsWith('[')) {
    let v: unknown
    try {
      v = JSON.parse(s)
    } catch {
      return undefined
    }
    if (!Array.isArray(v) || !v.length) return undefined
    const calls = v.map((c) => jsonCall(JSON.stringify(c), tools))
    return calls.every((c) => c) ? (calls as Call[]) : undefined
  }
  const m = /^([a-z][a-z0-9_.-]{0,63})(?:\[CALL_ID\][^[]*)?\[ARGS\]([\s\S]*)$/i.exec(s)
  if (!m) return undefined
  let args: unknown
  try {
    args = JSON.parse(m[2]!)
  } catch {
    return undefined
  }
  return args && typeof args === 'object' && !Array.isArray(args) ? [{ name: m[1]!, arguments: args as Record<string, unknown> }] : undefined
}

/**
 * The tool-call markup in a reply's text: undefined when there is none (outside code), else the text
 * around it and the calls it spells out, or `error` when some of it doesn't parse.
 */
export function inlineToolCalls(text: string, tools: readonly string[]): { text: string; calls: Call[] } | { error: string } | undefined {
  const masked = maskCode(text)
  const starts = [...masked.matchAll(MARKUP)].map((m) => m.index!)
  if (!starts.length) return undefined
  const calls: Call[] = []
  const prose: string[] = [text.slice(0, starts[0])]
  let at = starts[0]!
  const bad = (what: string) => ({ error: `The model wrote a tool call as text that Languid couldn't read (${what}), so nothing ran. Its server may need a tool-call parser for this model.` })
  while (at < text.length) {
    const rest = text.slice(at)
    let m: RegExpExecArray | null
    if ((m = /^<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/.exec(rest))) {
      const inner = m[1]!
      const fn = /^<function=([^>\s]+)>([\s\S]*?)<\/function>$/.exec(inner)
      const call = fn ? functionCall(fn[1]!, fn[2]!) : jsonCall(inner, tools)
      if (!call) return bad('a <tool_call> block')
      calls.push(call)
    } else if ((m = /^<function=([^>\s]+)>([\s\S]*?)(?:<\/function>|$)/.exec(rest))) {
      const call = functionCall(m[1]!, m[2]!)
      if (!call) return bad(`a <function=${m[1]!.slice(0, 64)}> block`)
      calls.push(call)
    } else if ((m = /^\[TOOL_CALLS\]([\s\S]*?)(?=\[TOOL_CALLS\]|$)/.exec(rest))) {
      const found = mistralCalls(m[1]!, tools)
      if (!found) return bad('a [TOOL_CALLS] block')
      calls.push(...found)
    } else return bad('unclosed markup')
    at += m[0].length
    const next = starts.find((s) => s >= at)
    prose.push(text.slice(at, next ?? text.length))
    at = next ?? text.length
  }
  if (!calls.length) return bad('no call in it')
  for (const c of calls) if (!tools.includes(c.name) && !NAME.test(c.name)) return bad(`a call named ${JSON.stringify(c.name.slice(0, 64))}`)
  return { text: prose.join('').trim(), calls }
}

const callId = () => `text_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`

/**
 * The reply with its text turned into the tool calls it spells out, or the reply as it was. Only a
 * finished reply (stopReason stop) with no calls of its own is changed. Call markup that doesn't
 * parse turns the reply into a failed one (stopReason error) whose message says so.
 */
export function withTextToolCall(message: AssistantMessage, tools: readonly string[]): AssistantMessage {
  if (message.stopReason !== 'stop' || message.content.some((c) => c.type === 'toolCall')) return message
  const texts = message.content.filter((c) => c.type === 'text')
  const text = texts.map((c) => (c as { text: string }).text).join('')
  if (!text.trim()) return message
  const others = message.content.filter((c) => c.type !== 'text')
  const inline = inlineToolCalls(text, tools)
  if (inline && 'error' in inline) return { ...message, content: [...others, { type: 'text', text: '' }], stopReason: 'error', errorMessage: inline.error }
  if (inline) {
    const calls: ToolCall[] = inline.calls.map((c) => ({ type: 'toolCall', id: callId(), name: c.name, arguments: c.arguments as ToolCall['arguments'] }))
    return { ...message, content: [...others, ...(inline.text ? [{ type: 'text' as const, text: inline.text }] : []), ...calls], stopReason: 'toolUse' }
  }
  const parsed = parseTextToolCall(text, tools)
  if (!parsed) return message
  const call: ToolCall = { type: 'toolCall', id: callId(), name: parsed.name, arguments: parsed.arguments as ToolCall['arguments'] }
  return { ...message, content: [...others, call], stopReason: 'toolUse' }
}
