// Strict tool calls: tools are sent so the provider constrains the model to each tool's schema,
// where the provider can, so required arguments (call_intention above all) can't be left out.
//
// pi-ai does the provider work. A tool marked `constrainedSampling: { type: 'json_schema', strict:
// 'prefer' }` is sent with `strict: true` and a strict copy of its schema (every property
// required, the optional ones as `anyOf [..., null]`, no additional properties) when the model's
// compat says strict tools work (OpenAI's Responses API; Claude; the Languid models below), and
// as before otherwise: Together's other models, OpenRouter, and anything whose schema the provider
// can't take strictly. If Claude rejects a request's strict tools for its limits, pi-ai sends them again
// without strict.
//
// Here, around every model call (strictModels):
//   - the tools are marked; for Claude, only as many as fit its strict limits, most used first,
//   - Languid's own models are told they take strict tools (STRICT_MODELS, and the house Inkling
//     on our own GPUs); if the provider refuses a strict request, it's sent again as before,
//   - the nulls a strict schema makes the model write for arguments it leaves out are dropped
//     from its tool calls, so tools, validation and records see the arguments as they always have.
// The check that a call states its intention (tools.ts intentionProblem) stays as the backstop.

import type { Api, AssistantMessageEvent, Context, Model, Models, Tool, ToolCall } from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { selfHostedInkling, INKLING } from './models.ts'
import { diagnosticFetch } from './provider-diagnostics.ts'

type Schema = Record<string, any>

export const STRICT = { type: 'json_schema', strict: 'prefer' } as const

/**
 * Claude's limits on one request's strict tools (pi-ai strict-tool-limits.ts): at most 20 strict
 * tools, and at most 16 optional or union-typed parameters across them all.
 */
export const CLAUDE_STRICT_LIMITS = { tools: 20, unions: 16 }

/** Which tools get strict first when not all of them can: the ones called most. */
const PRIORITY = ['bash', 'read', 'edit', 'write', 'xrpc', 'ls', 'grep', 'find', 'memory', 'block_read', 'block_replace', 'block_append', 'send_message']

/** APIs that send Claude's strict tools, with its limits. */
const CLAUDE_APIS = new Set(['anthropic-messages', 'bedrock-converse-stream'])

function isObject(v: unknown): v is Schema {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function allowsNull(s: unknown): boolean {
  if (!isObject(s)) return false
  if (s.type === 'null' || (Array.isArray(s.type) && s.type.includes('null'))) return true
  if (s.const === null || (Array.isArray(s.enum) && s.enum.includes(null))) return true
  return Array.isArray(s.anyOf) && s.anyOf.some(allowsNull)
}

/** How many optional or union-typed parameters the strict copy of `schema` has (Claude counts them). */
export function strictUnions(schema: unknown): number {
  if (!isObject(schema)) return 0
  let n = 0
  if (Array.isArray(schema.anyOf)) {
    n += 1
    for (const v of schema.anyOf) n += strictUnions(v)
  }
  if (Array.isArray(schema.type) && schema.type.length > 1) n += 1
  if (isObject(schema.items)) n += strictUnions(schema.items)
  if (isObject(schema.properties)) {
    const required = new Set<string>(Array.isArray(schema.required) ? schema.required : [])
    for (const [k, p] of Object.entries(schema.properties)) {
      // An optional parameter becomes `anyOf [p, null]` unless it already takes null.
      if (!required.has(k) && !allowsNull(p)) n += 1
      n += strictUnions(p)
    }
  }
  return n
}

/** Whether `model` is called with Claude's strict-tool limits. */
function claudeLimited(model: Model<Api>): boolean {
  return CLAUDE_APIS.has(model.api)
}

/**
 * The tools marked for strict sampling. For Claude, only those that fit its limits, by PRIORITY and
 * then in order; the rest go as before. Tools with constrainedSampling of their own are left alone.
 */
export function markStrict(model: Model<Api>, tools: Tool[]): Tool[] {
  if (!claudeLimited(model)) return tools.map((t) => (t.constrainedSampling === undefined ? { ...t, constrainedSampling: STRICT } : t))
  const rank = (t: Tool) => {
    const i = PRIORITY.indexOf(t.name)
    return i < 0 ? PRIORITY.length : i
  }
  const order = tools.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
  const chosen = new Set<Tool>()
  let count = 0
  let unions = 0
  for (const { t } of order) {
    if (t.constrainedSampling !== undefined) continue
    const u = strictUnions(t.parameters)
    if (count + 1 > CLAUDE_STRICT_LIMITS.tools || unions + u > CLAUDE_STRICT_LIMITS.unions) continue
    chosen.add(t)
    count += 1
    unions += u
  }
  return tools.map((t) => (chosen.has(t) ? { ...t, constrainedSampling: STRICT } : t))
}

/**
 * Models that take strict tools though pi-ai's catalog says their provider doesn't. Each was tried
 * with the strict bash schema and answered with call_intention (Together, Nov 18 2026).
 */
export const STRICT_MODELS = new Set([INKLING, 'together/deepseek-ai/DeepSeek-V4.1-Flash'])

/** The model as called: Languid's models (STRICT_MODELS, and the house Inkling on our own GPUs) take strict tools. */
export function strictModel<M extends Model<Api>>(model: M, env: NodeJS.ProcessEnv = process.env): M {
  const key = `${model.provider}/${model.id}`
  if (!STRICT_MODELS.has(key) && !(key === INKLING && selfHostedInkling(env))) return model
  if ((model as any).compat?.supportsStrictMode === true) return model
  return { ...model, compat: { ...(model as any).compat, supportsStrictMode: true } }
}

/** Whether a failed request reads as the provider refusing its strict tools, not a failure in passing. */
export function refusedStrict(message: string | undefined): boolean {
  return /strict|schema|\b400\b|invalid.*(tool|function|param)/i.test(message ?? '')
}

/** The context with its tools (Context.tools, or a system message's toolsAdded) marked for strict sampling. */
export function strictContext(model: Model<Api>, context: Context): Context {
  const messages = context.messages.map((m: any) => (m?.role === 'system' && Array.isArray(m.toolsAdded) && m.toolsAdded.length ? { ...m, toolsAdded: markStrict(model, m.toolsAdded) } : m))
  return { ...context, ...(context.tools?.length ? { tools: markStrict(model, context.tools) } : {}), messages }
}

/** The tools a context offers, by name. */
function toolsOf(context: Context): Map<string, Tool> {
  const out = new Map<string, Tool>()
  for (const m of context.messages as any[]) {
    if (m?.role !== 'system') continue
    for (const r of m.toolsRemoved ?? []) out.delete(r.name)
    for (const t of m.toolsAdded ?? []) out.set(t.name, t)
  }
  for (const t of context.tools ?? []) out.set(t.name, t)
  return out
}

/**
 * `args` without the nulls a strict schema had the model write for parameters it left out: an
 * optional parameter whose own schema takes no null. Nested objects too. Changes `args` in place.
 */
export function dropStrictNulls(schema: unknown, args: unknown): unknown {
  if (!isObject(schema)) return args
  if (Array.isArray(args)) {
    if (isObject(schema.items)) for (const a of args) dropStrictNulls(schema.items, a)
    return args
  }
  if (!isObject(args) || !isObject(schema.properties)) return args
  const required = new Set<string>(Array.isArray(schema.required) ? schema.required : [])
  for (const [k, p] of Object.entries(schema.properties)) {
    if (!(k in args)) continue
    if (args[k] === null && !required.has(k) && !allowsNull(p)) delete args[k]
    else dropStrictNulls(p, args[k])
  }
  return args
}

function cleanCall(tools: Map<string, Tool>, call: ToolCall | undefined) {
  const tool = call && tools.get(call.name)
  if (tool && isObject(call.arguments)) dropStrictNulls(tool.parameters, call.arguments)
}

function cleanEvent(tools: Map<string, Tool>, e: AssistantMessageEvent) {
  if (e.type === 'toolcall_end') cleanCall(tools, e.toolCall)
  const message = e.type === 'done' ? e.message : e.type === 'error' ? e.error : undefined
  for (const c of message?.content ?? []) if (c.type === 'toolCall') cleanCall(tools, c)
}

/** `models` with every call's tools sent strictly where they can be (see the top of this file). */
export function strictModels<T extends Models>(models: T, env: NodeJS.ProcessEnv = process.env): T {
  const streamSimple: Models['streamSimple'] = (model, context, options) => {
    // Opt-in, Inkling/OpenAI SSE only. The summary has counts and tool indexes, never content.
    // Keep the caller's transport, and do not install a process-global fetch hook.
    if (env.LANGUID_PROVIDER_DIAGNOSTICS === '1' && `${model.provider}/${model.id}` === INKLING && model.api === 'openai-completions') {
      options = { ...options, fetch: diagnosticFetch(options?.fetch ?? globalThis.fetch, (summary) => console.error(JSON.stringify(summary))) }
    }
    const strict = strictContext(model, context)
    const called = strictModel(model, env)
    const inner = models.streamSimple(called, strict, options)
    const tools = toolsOf(strict)
    if (!tools.size) return inner
    // Strict only by our say-so: if the provider refuses it before answering, ask again as before.
    const mayRefuse = called !== model
    const out = createAssistantMessageEventStream()
    ;(async () => {
      try {
        let stream = inner
        let held: AssistantMessageEvent[] | undefined = mayRefuse ? [] : undefined
        for await (const e of stream) {
          if (held && e.type === 'start') {
            held.push(e)
            continue
          }
          if (held && e.type === 'error' && e.reason === 'error' && refusedStrict(e.error.errorMessage)) {
            held = undefined
            stream = models.streamSimple(model, strict, options)
            break
          }
          if (held) for (const h of held.splice(0)) out.push(h)
          held = undefined
          cleanEvent(tools, e)
          out.push(e)
        }
        if (stream !== inner) {
          for await (const e of stream) {
            cleanEvent(tools, e)
            out.push(e)
          }
        } else if (held) for (const h of held) out.push(h)
      } finally {
        out.end()
      }
    })()
    return out
  }
  return new Proxy(models, {
    get(target, prop) {
      if (prop === 'streamSimple') return streamSimple
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}
