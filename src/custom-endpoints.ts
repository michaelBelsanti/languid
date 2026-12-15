// Owner-scoped custom model servers that speak Anthropic's Messages API (a self-hosted model behind
// a gateway, LiteLLM, vLLM's Anthropic route, a company proxy) or OpenAI's Chat Completions API (Ollama,
// vLLM, LM Studio, llama.cpp, Together, Groq, co/core): the "Your own server" connection on
// the Model connections page. An owner gives a base URL, an API key, how the server wants the key
// sent, and the model ids; Languid lists those models in the owner's pickers, billed by whoever runs
// the server, with no Languid credit spent.
//
// The request work is pi-ai's anthropic-messages client (streaming, tool_use / tool_result,
// thinking blocks with signatures, cache_control), or its openai-completions client for a server whose
// format is `openai` (tool calls, reasoning / reasoning_content, usage with cached tokens), set to send
// nothing a plain OpenAI-compatible server might reject (no store, developer role, strict tools, cache
// keys or session headers; max_tokens). Around it, for every call to one of these servers:
//   - the key goes in the header the owner picked (x-api-key, or Authorization: Bearer; always Bearer
//     for the OpenAI format, and no header at all for a keyless OpenAI-format server), and only there,
//   - no anthropic-beta header and no Anthropic-only extras (eager tool streaming, threads, strict tools,
//     1h cache), which other servers reject,
//   - requests go through the SSRF-guarded fetch (mcp-net.ts): HTTPS only, every address the name
//     resolves to is public, checked as the socket connects; no redirects; capped response size,
//   - a server that answers stream: true with plain JSON is turned into the event stream pi expects,
//   - a request the server rejects over cache_control (Anthropic format) or stream_options (OpenAI
//     format) is sent once more without it,
//   - calls run on the host, never on remote step workers (which would skip all of the above).
//
// Modal (preset `modal`) is an OpenAI-format server the owner runs on their own Modal account (vLLM's
// OpenAI-compatible server behind @modal.web_server, at https://<workspace>--<app>.modal.run). It may also
// take a Modal proxy auth token, sent as Modal-Key / Modal-Secret on every request (withHeaders), and its
// first call can wait minutes for a cold start: the check before saving runs in the background (begin),
// with MODAL_WAIT_MS to answer.
//
// Keys are sealed with LANGUID_SECRET_KEY (secrets.ts) like the other model keys, and handed to the
// owner's runtime as a literal runtime key. Never pass a user's key as a provider config `apiKey` or
// header: pi resolves those as templates ($ENV reads the host's environment, !cmd runs a command).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Api, AssistantMessageEvent, Model, SimpleStreamOptions, TranscriptContext } from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { streamSimple as anthropicStreamSimple } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as openaiStreamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { checkMcpUrl, guardedMcpFetch, UnsafeUrl } from './mcp-net.ts'
import { failed, REMOTE_OK } from './remote-steps.ts'
import { canSeal, isSealed, seal, unseal } from './secrets.ts'
import { home } from './state.ts'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'
import { processEnv } from './config.ts'

/** Provider ids of owners' own servers start with this: `custom-3f9a1c/my-model`. */
export const CUSTOM_PREFIX = 'custom-'
export const isCustomProvider = (provider: string | undefined) => !!provider?.startsWith(CUSTOM_PREFIX)

export type AuthStyle = 'x-api-key' | 'bearer'
/** Which API the server speaks: Anthropic's Messages (`/v1/messages`) or OpenAI's Chat Completions (`/v1/chat/completions`). */
export type ApiFormat = 'anthropic' | 'openai'
/** A saved server's format: servers saved before formats existed speak Anthropic's. */
export const formatOf = (e: { format?: ApiFormat }): ApiFormat => e.format ?? 'anthropic'
/** The format a pasted address names by its path (`…/chat/completions`, `…/messages`), if it does. */
export function formatFromUrl(raw: unknown): ApiFormat | undefined {
  if (typeof raw !== 'string') return undefined
  let p: string
  try {
    p = new URL(raw.trim()).pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
  if (/\/chat\/completions$/i.test(p)) return 'openai'
  if (/\/v1\/messages$/i.test(p)) return 'anthropic'
  return undefined
}
/** The format the owner picked, if it's one. */
export const parseFormat = (raw: unknown): ApiFormat | undefined => (raw === 'openai' || raw === 'anthropic' ? raw : undefined)
export const ANTHROPIC_VERSION = '2023-06-01'
export const DEFAULT_CONTEXT = 128_000
export const DEFAULT_MAX_TOKENS = 8_192
const MAX_ENDPOINTS = 10
const MAX_MODELS = 50
/** Bytes one response may stream before the call fails: far above any real reply. */
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024

export interface EndpointModel {
  id: string
  name: string
  /** The model's window as the server lists it (context_length, max_model_len, a Tinker base id's size), when it does. */
  contextWindow?: number
}

/** A model's window from a /v1/models entry: the field vLLM, OpenRouter, LiteLLM or Tinker (its base_model id) fills. */
export function listedWindow(m: Record<string, unknown>): number | undefined {
  for (const k of ['context_length', 'max_model_len', 'context_window', 'max_input_tokens', 'max_context_length', 'input_token_limit']) {
    const v = m[k]
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1024) return v
  }
  if (typeof m.base_model === 'string') return idWindow(m.base_model)
  return undefined
}

interface Stored {
  /** Short random id; the provider is `custom-<id>`. */
  id: string
  name: string
  /** The server's root, with no /v1: requests go to `${baseUrl}/v1/messages` or `${baseUrl}/v1/chat/completions`. */
  baseUrl: string
  /** Unset on servers saved before formats existed: Anthropic's. */
  format?: ApiFormat
  auth: AuthStyle
  /** Sealed; empty for a keyless OpenAI-format server. */
  key: string
  hint: string
  models: EndpointModel[]
  contextWindow: number
  maxTokens: number
  reasoning: boolean
  images: boolean
  addedAt: string
  /** Set when the owner edits the server. */
  updatedAt?: string
  /** Added through Modal's own form. */
  preset?: 'modal'
  /** Modal proxy auth token id, sent as Modal-Key. */
  proxyKey?: string
  /** Sealed Modal proxy auth token secret, sent as Modal-Secret. */
  proxySecret?: string
}

/** What pages show about a server: never the key, only its last four characters. */
export type EndpointView = Omit<Stored, 'key' | 'proxySecret'> & { provider: string; proxy?: boolean }

/** A user-facing reason a server can't be saved; never contains the key. */
export class EndpointError extends Error {}

export interface EndpointInput {
  name?: string
  baseUrl?: string
  format?: string
  key?: string
  auth?: string
  models?: string
  contextWindow?: string | number
  maxTokens?: string | number
  reasoning?: boolean
  images?: boolean
  preset?: string
  /** Modal proxy auth token id and secret; an empty secret keeps the saved one. */
  proxyKey?: string
  proxySecret?: string
}

/** How long a Modal server may take to answer the check before saving: a cold start loads the model first. */
export const MODAL_WAIT_MS = 300_000

/** Whether a server is one of the owner's Modal endpoints: the preset, or a *.modal.run address. */
export const isModal = (e: { preset?: string; baseUrl: string }) => e.preset === 'modal' || /\.modal\.run$/i.test(hostOf(e.baseUrl))

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** Modal's proxy auth headers, when both halves of the token are set. */
export function proxyHeaders(id: string | undefined, secret: string | undefined): Record<string, string> {
  return id && secret ? { 'Modal-Key': id, 'Modal-Secret': secret } : {}
}

/** `f` with `extra` headers on every request: literal values, never through pi's provider config. */
export function withHeaders(f: FetchLike, extra: Record<string, string>): FetchLike {
  if (!Object.keys(extra).length) return f
  return (input, init) => {
    const h = new Headers(input instanceof Request ? input.headers : undefined)
    new Headers(init?.headers).forEach((v, k) => h.set(k, v))
    for (const [k, v] of Object.entries(extra)) h.set(k, v)
    return f(input, { ...init, headers: h })
  }
}

/** A Modal address's app, as a server name: https://ws--my-app-serve.modal.run → my-app-serve. */
export function modalName(url: string): string {
  const app = hostOf(url).replace(/\.modal\.run$/i, '').split('--')[1] ?? ''
  return app ? `Modal ${app}`.slice(0, 60) : 'Modal'
}

/** Whether this install lets owners add http:// and private-network servers (self-hosting only). */
let warnedLocalOnFly = false
/**
 * Whether owners' servers may be on local or private addresses (LANGUID_ALLOW_LOCAL_MODEL_URLS, for a
 * self-hosted Languid next to its model server). Never on Fly (FLY_APP_NAME set): that's the hosted
 * service, where it would let any owner reach the host's private network. There it's ignored, with a warning.
 */
export function allowLocalUrls(env: NodeJS.ProcessEnv = processEnv()): boolean {
  if (!/^(1|true|yes)$/i.test(env.LANGUID_ALLOW_LOCAL_MODEL_URLS ?? '')) return false
  if (!env.FLY_APP_NAME) return true
  if (!warnedLocalOnFly) {
    warnedLocalOnFly = true
    console.error('LANGUID_ALLOW_LOCAL_MODEL_URLS is ignored on Fly: owners\' model servers must be on public addresses there')
  }
  return false
}

/**
 * The server's root URL from what the owner pasted: with or without a trailing /v1, /v1/messages or /v1/chat/completions,
 * no query, fragment, user name or password. HTTPS and public names only unless `allowLocal`.
 */
export function normalizeBaseUrl(raw: unknown, o: { allowLocal?: boolean; selfOrigins?: string[] } = {}): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new EndpointError('Give the server’s URL.')
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new EndpointError('That isn’t a web address. It should look like https://models.example.com.')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new EndpointError('The address must start with https://.')
  if (u.username || u.password) throw new EndpointError('Leave the user name and password out of the address, and paste the key in API key.')
  if (u.search || u.hash) throw new EndpointError('Leave the ? and # parts out of the address.')
  let p = u.pathname.replace(/\/+$/, '')
  p = p.replace(/\/v1\/messages$/i, '').replace(/\/chat\/completions$/i, '').replace(/\/v1$/i, '')
  const root = `${u.origin}${p}`
  if (!o.allowLocal) {
    try {
      checkMcpUrl(root, { selfOrigins: o.selfOrigins })
    } catch (e) {
      if (e instanceof UnsafeUrl) throw new EndpointError(`Languid can’t reach that address: ${e.message}.`)
      throw e
    }
  }
  return root
}

/** The headers that carry the key, in the owner's chosen style. */
export function authHeaders(style: AuthStyle, key: string): Record<string, string> {
  return style === 'bearer' ? { authorization: `Bearer ${key}` } : { 'x-api-key': key }
}

/** Every request to the server: the key, the API version, JSON. No anthropic-beta. */
export function requestHeaders(style: AuthStyle, key: string): Record<string, string> {
  return { ...authHeaders(style, key), 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json', accept: 'application/json' }
}

/** Every request to an OpenAI-format server: the key as Bearer (none when there's no key), JSON. */
export function openaiHeaders(key: string): Record<string, string> {
  return { ...(key ? authHeaders('bearer', key) : {}), 'content-type': 'application/json', accept: 'application/json' }
}

/** The headers for a server's format. */
export const headersFor = (format: ApiFormat, style: AuthStyle, key: string) => (format === 'openai' ? openaiHeaders(key) : requestHeaders(style, key))

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** A response whose body fails once it passes `max` bytes. */
function capped(res: Response, max: number): Response {
  if (!res.body) return res
  let seen = 0
  const body = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        seen += chunk.byteLength
        if (seen > max) ctl.error(new Error(`the model server sent more than ${Math.round(max / 1024 / 1024)} MB`))
        else ctl.enqueue(chunk)
      },
    }),
  )
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

/** A Messages API reply, as far as this file reads one. */
export interface Reply {
  type?: string
  content?: { type?: string; text?: string; thinking?: string; signature?: string; id?: string; name?: string; input?: unknown }[]
  usage?: { output_tokens?: number }
  stop_reason?: string
  stop_sequence?: string | null
}

/** One SSE event, as Anthropic writes them. */
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/**
 * A complete Messages API reply as the event stream a stream: true request gets, for servers that
 * ignore `stream`. Text, thinking and tool_use blocks come through; unknown blocks are passed whole.
 */
export function messageToSse(message: Reply): string {
  const usage = message?.usage ?? {}
  let out = sse('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } })
  const blocks = Array.isArray(message?.content) ? message.content : []
  blocks.forEach((b, index) => {
    if (b?.type === 'text') {
      out += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      if (b.text) out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } })
    } else if (b?.type === 'thinking') {
      out += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } })
      if (b.thinking) out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } })
      if (b.signature) out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } })
    } else if (b?.type === 'tool_use') {
      out += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input ?? {}) } })
    } else {
      out += sse('content_block_start', { type: 'content_block_start', index, content_block: b })
    }
    out += sse('content_block_stop', { type: 'content_block_stop', index })
  })
  out += sse('message_delta', { type: 'message_delta', delta: { stop_reason: message?.stop_reason ?? 'end_turn', stop_sequence: message?.stop_sequence ?? null }, usage: { output_tokens: usage.output_tokens ?? 0 } })
  out += sse('message_stop', { type: 'message_stop' })
  return out
}

/** A Chat Completions reply, as far as this file reads one. */
export interface ChatReply {
  id?: string
  object?: string
  created?: number
  model?: string
  choices?: {
    index?: number
    finish_reason?: string | null
    message?: { role?: string; content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string } }[] }
  }[]
  usage?: Record<string, unknown>
  error?: unknown
}

/**
 * A complete Chat Completions reply as the chunk stream a stream: true request gets, for servers that
 * ignore `stream`: reasoning, text and tool calls (whole arguments in one delta), the finish reason, then usage.
 */
export function chatToSse(reply: ChatReply): string {
  const head = { id: reply?.id ?? 'chatcmpl-local', object: 'chat.completion.chunk', created: reply?.created ?? Math.floor(Date.now() / 1000), model: reply?.model ?? '' }
  const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) => `data: ${JSON.stringify({ ...head, choices, ...extra })}\n\n`
  let out = ''
  const choice = Array.isArray(reply?.choices) ? reply.choices[0] : undefined
  const m = choice?.message ?? {}
  out += chunk([{ index: 0, delta: { role: 'assistant' }, finish_reason: null }])
  const reasoning = m.reasoning_content ?? m.reasoning
  if (reasoning) out += chunk([{ index: 0, delta: { reasoning_content: reasoning }, finish_reason: null }])
  if (m.content) out += chunk([{ index: 0, delta: { content: m.content }, finish_reason: null }])
  const calls = Array.isArray(m.tool_calls) ? m.tool_calls : []
  calls.forEach((c, index) => {
    out += chunk([{ index: 0, delta: { tool_calls: [{ index, id: c?.id ?? `call_${index}`, type: 'function', function: { name: c?.function?.name ?? '', arguments: c?.function?.arguments ?? '' } }] }, finish_reason: null }])
  })
  out += chunk([{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? (calls.length ? 'tool_calls' : 'stop') }])
  if (reply?.usage) out += chunk([], { usage: reply.usage })
  return `${out}data: [DONE]\n\n`
}

/**
 * The fetch every request to owners' servers goes through: the SSRF guard (unless `allowLocal`),
 * capped responses, and plain JSON answers to streaming requests turned into an event stream.
 */
export function endpointFetch(o: { allowLocal?: boolean; selfOrigins?: string[]; fetch?: FetchLike; maxBytes?: number } = {}): FetchLike {
  const guarded = guardedMcpFetch({ selfOrigins: o.selfOrigins })
  const base: FetchLike =
    o.fetch ??
    (o.allowLocal
      ? (input, init) => fetch(input, { ...init, redirect: 'manual' })
      : (input, init) => {
          const headers: Record<string, string> = {}
          new Headers(init?.headers).forEach((v, k) => {
            headers[k] = v
          })
          const body = init?.body
          if (body !== undefined && body !== null && typeof body !== 'string') return Promise.reject(new Error('model server requests must have a text body'))
          return guarded(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, { method: init?.method ?? 'GET', headers, body: body ?? undefined, signal: init?.signal ?? undefined })
        })
  const max = o.maxBytes ?? MAX_RESPONSE_BYTES
  return async (input, init) => {
    const res = capped(await base(input, init), max)
    let streaming = false
    if (typeof init?.body === 'string') {
      try {
        streaming = JSON.parse(init.body)?.stream === true
      } catch {
        streaming = false
      }
    }
    if (!streaming || !res.ok || !/application\/json/i.test(res.headers.get('content-type') ?? '')) return res
    const text = await res.text()
    let message: Reply & ChatReply
    try {
      message = JSON.parse(text)
    } catch {
      return new Response(text, { status: 502, headers: { 'content-type': 'text/plain' } })
    }
    if (message?.type === 'error' || (message?.error && !message?.choices)) return new Response(text, { status: 502, headers: { 'content-type': 'application/json' } })
    if (Array.isArray(message?.choices)) return new Response(chatToSse(message), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    return new Response(messageToSse(message), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
}

/** The error text a server sent, short, without the key. */
export function errorText(status: number, body: string, key: string): string {
  let msg = ''
  try {
    const j = JSON.parse(body)
    msg = j?.error?.message ?? j?.message ?? (typeof j?.error === 'string' ? j.error : '') ?? ''
  } catch {
    msg = body
  }
  msg = String(msg).replace(/\s+/g, ' ').trim()
  if (key) msg = msg.split(key).join('…')
  if (msg.length > 300) msg = `${msg.slice(0, 300)}…`
  return msg ? `${status}: ${msg}` : `${status}`
}

/** The response body as text, refusing it as soon as it passes `max` bytes rather than after buffering it all. */
async function readCapped(res: Response, max = 1_000_000): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch((e) => console.warn(`custom endpoint reader cancel failed: ${e instanceof Error ? e.message : e}`))
      throw new Error('the server sent too much')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The models a server lists at GET /v1/models (Anthropic's shape: data[].id and display_name), or
 * undefined when it lists none or the call fails.
 */
export async function discoverModels(root: string, style: AuthStyle, key: string, f: FetchLike, format: ApiFormat = 'anthropic', timeoutMs = 10_000): Promise<EndpointModel[] | undefined> {
  try {
    const res = await f(`${root}/v1/models${format === 'anthropic' ? `?limit=${MAX_MODELS}` : ''}`, { method: 'GET', headers: headersFor(format, style, key), signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) {
      await res.body?.cancel().catch((e) => console.warn(`custom endpoint body cancel failed: ${e instanceof Error ? e.message : e}`))
      return undefined
    }
    const json = JSON.parse(await readCapped(res))
    const data: unknown[] = Array.isArray(json?.data) ? json.data : []
    const models = data
      .filter((m): m is { id: string; display_name?: unknown } => typeof (m as { id?: unknown } | null)?.id === 'string' && validModelId((m as { id: string }).id))
      .slice(0, MAX_MODELS)
      .map((m) => {
        const w = listedWindow(m as Record<string, unknown>)
        return { id: m.id, name: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim().slice(0, 100) : m.id, ...(w ? { contextWindow: w } : {}) }
      })
    return models.length ? models : undefined
  } catch {
    return undefined
  }
}

/** The models a server lists; Tinker lists its own (with each checkpoint's base model) on its OpenAI path only. */
export async function listModels(root: string, style: AuthStyle, key: string, f: FetchLike, format: ApiFormat = 'anthropic', timeoutMs?: number): Promise<EndpointModel[] | undefined> {
  const tinker = /\/anthropic\/api$/.test(root) ? await discoverModels(root.replace(/\/anthropic\/api$/, '/oai/api'), 'bearer', key, f) : undefined
  return tinker ?? (await discoverModels(root, style, key, f, format, timeoutMs))
}

/** How long the test message may take: a fine-tuned checkpoint (Tinker's tinker://… sampler paths) loads on its first call, which takes longer than 30 seconds. */
export const TEST_TIMEOUT_MS = 120_000

/** The one tool the OpenAI-format test message offers, so a server or model that refuses tools fails here, not on an agent's first turn. */
const TEST_TOOL = { type: 'function', function: { name: 'ping', description: 'Does nothing.', parameters: { type: 'object', properties: {} } } }
/** A refusal over tools, as Ollama ("does not support tools"), vLLM ("auto" tool choice requires --enable-auto-tool-choice) and others word it. */
const TOOLS_REFUSED = /tool/i

/** One tiny request to check the key and model: undefined when it works, else what went wrong. */
export async function testCall(root: string, style: AuthStyle, key: string, model: string, f: FetchLike, format: ApiFormat = 'anthropic', timeoutMs = TEST_TIMEOUT_MS): Promise<string | undefined> {
  const openai = format === 'openai'
  let res: Response
  try {
    res = await f(openai ? `${root}/v1/chat/completions` : `${root}/v1/messages`, {
      method: 'POST',
      headers: headersFor(format, style, key),
      body: JSON.stringify(
        openai
          ? { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }], tools: [TEST_TOOL], tool_choice: 'auto' }
          : { model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] },
      ),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (caught) {
    const e = caught as { name?: string; code?: string; message?: string; cause?: { name?: string; code?: string } } | undefined
    // The guarded fetch wraps the abort: its cause is the TimeoutError (a DOMException whose code is the number 23).
    const timedOut = e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError'
    const why = caught instanceof UnsafeUrl ? caught.message : timedOut ? `no answer in ${timeoutMs > TEST_TIMEOUT_MS ? `${timeoutMs / 60_000} minutes` : `${timeoutMs / 1000} seconds`}` : (e?.cause?.code ?? e?.code ?? e?.message ?? 'no connection')
    return `couldn’t reach the server (${String(why).slice(0, 200)})`
  }
  let body = ''
  try {
    body = await readCapped(res)
  } catch {
    return 'the server sent too much'
  }
  if (!res.ok) {
    const why = errorText(res.status, body, key)
    return openai && res.status >= 400 && res.status < 500 && TOOLS_REFUSED.test(why) ? `the model doesn’t take tools, and agents need them (${why})` : why
  }
  if (openai) {
    try {
      const j = JSON.parse(body)
      if (j?.error) return errorText(res.status, body, key)
      if (!Array.isArray(j?.choices)) return 'the server’s answer isn’t a Chat Completions reply'
    } catch {
      if (!/^data:/m.test(body)) return 'the server’s answer isn’t a Chat Completions reply'
    }
    return undefined
  }
  try {
    const j = JSON.parse(body)
    if (j?.type === 'error') return errorText(res.status, body, key)
    if (j?.type !== 'message' && !Array.isArray(j?.content)) return 'the server’s answer isn’t a Messages API reply'
  } catch {
    // A server that streams anyway: the call went through.
    if (!/^event:|^data:/m.test(body)) return 'the server’s answer isn’t a Messages API reply'
  }
  return undefined
}

const validModelId = (id: string) => /^[\x21-\x7e]{1,200}$/.test(id)

/** Model ids from what the owner typed: commas, spaces or new lines between them. */
export function parseModelIds(raw: string | undefined): string[] {
  const ids = [...new Set((raw ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))]
  const bad = ids.find((id) => !validModelId(id))
  if (bad) throw new EndpointError(`“${bad.slice(0, 60)}” isn’t a model id. Ids have no spaces.`)
  if (ids.length > MAX_MODELS) throw new EndpointError(`List at most ${MAX_MODELS} models.`)
  return ids
}

function positiveInt(raw: string | number | undefined, fallback: number, label: string, max: number): number {
  if (raw === undefined || raw === '') return fallback
  const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[_,\s]/g, ''))
  if (!Number.isInteger(n) || n < 1 || n > max) throw new EndpointError(`${label} must be a whole number from 1 to ${max.toLocaleString('en-US')}.`)
  return n
}

/** A Tinker checkpoint: a model fine-tuned for one agent (src/training.ts). */
export const isTuned = (id: string) => id.startsWith('tinker://')

/** The window a Tinker base id names (`thinkingmachines/Inkling-2-Mini:peft:65536:free` → 65536). */
export function idWindow(id: string): number | undefined {
  const named = /^thinkingmachines\/[^:]+:(?:[^:]*:)*?(\d{4,8})(?::|$)/.exec(id)
  return named ? Number(named[1]) : undefined
}

/**
 * A model's context window, best source first: what the server lists for it (a Tinker checkpoint's base model and
 * tier: 64K free, more on paid ones), what its id names, else the server's setting. Never more than the setting, so an
 * owner can always shrink it. (2026-12-10: under the 200K default, a tuned Mini never compacted before Tinker refused
 * a 79K prompt.) A refusal that names a smaller window still wins at run time (src/model-windows.ts).
 */
export function modelWindow(m: EndpointModel, server: number): number {
  const own = m.contextWindow ?? idWindow(m.id)
  return own ? Math.min(own, server) : server
}

/**
 * A readable name for a model id the server didn't name: a Tinker checkpoint by its run and step
 * (`tinker://…/sampler_weights/void-neutral-v0-step150` → `void-neutral-v0 · step 150`), a Tinker base
 * model by its name (`thinkingmachines/Inkling-2-Mini:peft:65536:free` → `Inkling 2 Mini (free)`).
 */
export function modelName(id: string): string {
  if (isTuned(id)) {
    const n = id.slice(id.lastIndexOf('/') + 1)
    const step = /^(.+?)[-_]step[-_]?(\d+)$/.exec(n)
    return step ? `${step[1]} · step ${step[2]}` : n
  }
  const base = /^thinkingmachines\/([^:]+)(?::(.*))?$/.exec(id)
  if (base) return `${base[1].replace(/-/g, ' ')}${base[2]?.split(':').includes('free') ? ' (free)' : ''}`
  return id
}

/** What the Model menu's map of checkpoints says for a text-only one (a base model's, src/training.ts TrainRun.format): no agent's name, so none is offered it. */
export const TEXT_ONLY_AGENT = ' text only'

/**
 * The agent a checkpoint was trained for: the one a training run of it names (`runs`, sampler path →
 * agent), else the agent whose name starts the checkpoint's name (`void-neutral-v0-step150` → void).
 * Undefined when nothing says.
 */
export function tunedFor(id: string, agents: string[], runs: ReadonlyMap<string, string> = new Map()): string | undefined {
  if (!isTuned(id)) return undefined
  const named = runs.get(id)
  if (named) return named
  const n = id.slice(id.lastIndexOf('/') + 1).toLowerCase()
  return agents.filter((a) => n === a.toLowerCase() || n.startsWith(`${a.toLowerCase()}-`)).sort((a, b) => b.length - a.length)[0]
}

/** Where pi's OpenAI client sends a server's requests: it adds /chat/completions. */
export const openaiBase = (root: string) => `${root}/v1`

/**
 * What pi's openai-completions client sends to an owner's server: only what plain OpenAI-compatible servers take.
 * System role (chat templates reject developer), max_tokens (Together, Groq, vLLM, Ollama, llama.cpp all take it),
 * no store, strict tools, cache keys or session headers, and a missing finish_reason read from the reply.
 * Thinking, when the owner turns it on, goes as reasoning_effort; replies' reasoning / reasoning_content are read.
 */
export const OPENAI_COMPAT = {
  supportsStore: false,
  supportsDeveloperRole: false,
  maxTokensField: 'max_tokens',
  supportsStrictMode: false,
  sendSessionAffinityHeaders: false,
  supportsLongCacheRetention: false,
  promptCacheKeyMode: 'disabled',
  supportsFinishReason: false,
  supportsUsageInStreaming: true,
  thinkingFormat: 'openai',
} as const

export function modelConfig(e: Stored, m: EndpointModel) {
  const openai = formatOf(e) === 'openai'
  return {
    id: m.id,
    name: m.name === m.id ? modelName(m.id) : m.name,
    api: (openai ? 'openai-completions' : 'anthropic-messages') as Api,
    baseUrl: openai ? openaiBase(e.baseUrl) : e.baseUrl,
    reasoning: e.reasoning,
    input: (e.images ? ['text', 'image'] : ['text']) as ('text' | 'image')[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: modelWindow(m, e.contextWindow),
    maxTokens: e.maxTokens,
    // Anthropic-only extras off: other servers reject eager tool streaming, threads, strict tools and the 1h cache.
    compat: openai
      ? (OPENAI_COMPAT as unknown as Model<'anthropic-messages'>['compat'])
      : ({
          supportsEagerToolInputStreaming: false,
          supportsLongCacheRetention: false,
          supportsStrictTools: false,
          supportsMessageThreads: false,
          sendSessionAffinityHeaders: false,
        } as Model<'anthropic-messages'>['compat']),
  }
}

const CACHE_REJECTED = /cache_control|cache control/i
/** A server that refuses stream_options (asking for usage in the stream): older OpenAI-compatible servers. */
const STREAM_OPTIONS_REJECTED = /stream_options/i

const THINK_OPEN = /^\s*<think>/
const THINK_CLOSE = '</think>'

/**
 * A reply whose thinking came back inside its text (a server with no reasoning parser: MLX servers such as co/core's,
 * llama.cpp without --reasoning-format) with the thinking moved into a thinking block: text in `<think>…</think>`, or
 * everything before a lone `</think>` (Qwen 3.5's template opens the tag in the prompt). Only text blocks that hold a
 * `</think>` or start with `<think>` change. The text streamed as it came; this fixes the reply that is kept.
 */
export function splitThinkTags<T extends { content: unknown[] }>(message: T): T {
  if (!Array.isArray(message?.content)) return message
  let changed = false
  const content: unknown[] = []
  for (const block of message.content as { type?: string; text?: string }[]) {
    const text = block?.type === 'text' && typeof block.text === 'string' ? block.text : undefined
    const close = text === undefined ? -1 : text.indexOf(THINK_CLOSE)
    if (text === undefined || (close < 0 && !THINK_OPEN.test(text))) {
      content.push(block)
      continue
    }
    changed = true
    const thinking = (close < 0 ? text : text.slice(0, close)).replace(THINK_OPEN, '').trim()
    const rest = close < 0 ? '' : text.slice(close + THINK_CLOSE.length).trim()
    if (thinking) content.push({ type: 'thinking', thinking })
    if (rest) content.push({ ...block, text: rest })
  }
  return changed ? { ...message, content } : message
}

/**
 * pi-ai's OpenAI client for one server: the key as Bearer only (no auth header with no key), requests
 * through `f`, and one more try without stream_options if the server rejects it.
 */
function openaiCall(key: () => string, f: FetchLike) {
  return (model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined, plain: boolean) => {
    const headers: Record<string, string | null> = {}
    for (const [k, v] of Object.entries(options?.headers ?? {})) if (!/^(authorization|x-api-key|anthropic-.*)$/i.test(k)) headers[k] = v
    const k = key()
    // null drops the header: a keyless server gets no Authorization at all.
    headers.authorization = k ? `Bearer ${k}` : null
    const target = plain ? ({ ...model, compat: { ...(model.compat as object), supportsUsageInStreaming: false } } as Model<Api>) : model
    const opts = { ...options, apiKey: k || 'none', headers: headers as Record<string, string>, fetch: f as typeof fetch }
    return openaiStreamSimple(target as Model<'openai-completions'>, context as Parameters<typeof openaiStreamSimple>[1], opts as unknown as SimpleStreamOptions)
  }
}

/**
 * pi-ai's Anthropic client for one server: the key in the chosen header only, no anthropic-beta,
 * requests through `f`, and one more try without cache_control if the server rejects it.
 * For an OpenAI-format server (the model's api is openai-completions), pi-ai's OpenAI client (openaiCall).
 */
export function endpointStream(style: AuthStyle, key: () => string, f: FetchLike) {
  const openai = openaiCall(key, f)
  return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
    const isOpenai = model.api === 'openai-completions'
    const rejected = isOpenai ? STREAM_OPTIONS_REJECTED : CACHE_REJECTED
    const call = (noCache: boolean) => {
      if (isOpenai) return openai(model, context, options, noCache)
      const headers: Record<string, string | null> = {}
      for (const [k, v] of Object.entries(options?.headers ?? {})) if (!/^(authorization|x-api-key|anthropic-beta)$/i.test(k)) headers[k] = v
      // null drops the header from the request, and tells pi-ai to send no betas.
      headers['anthropic-beta'] = null
      if (style === 'bearer') headers.authorization = `Bearer ${key()}`
      const opts = {
        ...options,
        apiKey: style === 'x-api-key' ? key() : undefined,
        headers: headers as Record<string, string>,
        fetch: f as typeof fetch,
        ...(noCache ? { cacheRetention: 'none' as const } : {}),
      }
      return anthropicStreamSimple(model as Model<'anthropic-messages'>, context as Parameters<typeof anthropicStreamSimple>[1], opts as unknown as SimpleStreamOptions)
    }
    const out = createAssistantMessageEventStream()
    void (async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const held: AssistantMessageEvent[] = []
          let passing = false
          let retry = false
          for await (const raw of call(attempt > 0)) {
            const e = isOpenai && raw.type === 'done' ? { ...raw, message: splitThinkTags(raw.message) } : raw
            if (passing) {
              out.push(e)
              continue
            }
            if (e.type === 'start') {
              held.push(e)
              continue
            }
            if (e.type === 'error' && attempt === 0 && e.reason === 'error' && rejected.test(e.error.errorMessage ?? '')) {
              retry = true
              break
            }
            passing = true
            for (const h of held) out.push(h)
            out.push(e)
          }
          if (!retry) {
            if (!passing) for (const h of held) out.push(h)
            break
          }
        }
      } catch (e) {
        out.push({ type: 'error', reason: 'error', error: failed(model, e) })
      }
      out.end()
    })()
    return out
  }
}

/**
 * `models` with calls to owners' own servers kept off remote step workers: those workers call the
 * provider directly, without the guard, headers and fallbacks above.
 */
export function localCustomCalls<T extends object>(models: T): T {
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (prop !== 'streamSimple' || typeof v !== 'function') return v
      return (model: Model<Api>, context: unknown, options?: Record<string, unknown>) => {
        if (!isCustomProvider(model?.provider) || !options || !(REMOTE_OK in options)) return v.call(target, model, context, options)
        const { [REMOTE_OK]: _, ...rest } = options
        return v.call(target, model, context, rest)
      }
    },
  })
}

/** A save running in the background (CustomEndpoints.begin), or how it ended. What the owner typed comes back on a failure, without the secrets. */
export type EndpointCheck =
  | { state: 'checking'; started: number; id?: string }
  | { state: 'done'; server: EndpointView; finished: number }
  | { state: 'failed'; error: string; id?: string; input: Omit<EndpointInput, 'key' | 'proxySecret'>; finished: number }

/** How long a finished background save is shown before it's forgotten. */
const CHECK_KEPT_MS = 10 * 60_000
/** A check that comes back this many times from an unclean stop (a crash) is ended; deploys aren't counted. */
export const MAX_CHECK_RESUMES = 3

/**
 * One owner's background save as kept on the volume (async-first: a restart resumes it). The key and proxy secret
 * stay sealed in it; `newId` is the id a new server gets, so a save run twice (resumed after it had already
 * written) changes the same server instead of adding another.
 */
interface CheckFile {
  did: string
  state: 'checking' | 'done' | 'failed'
  started: number
  input: Omit<EndpointInput, 'key' | 'proxySecret'> & { key?: string; proxySecret?: string }
  id?: string
  newId: string
  server?: EndpointView
  error?: string
  finished?: number
  /** Resumes after unclean stops: what MAX_CHECK_RESUMES caps. */
  resumed?: number
  /** It was going when the service stopped cleanly (a deploy): its next resume isn't counted. */
  cleanStop?: boolean
}

export interface CustomEndpointsOptions {
  dir?: (did: string) => string
  /** Where background saves are kept (one file per owner); defaults to model-checks under the service's home. */
  checksDir?: string
  /** The fetch for calls and checks; defaults to endpointFetch with the guard. */
  fetch?: FetchLike
  allowLocal?: boolean
  /** Languid's own origins: never called. */
  selfOrigins?: () => string[]
}

/** Each owner's own Anthropic- or OpenAI-compatible servers. */
export class CustomEndpoints {
  private cache = new Map<string, Stored[]>()
  /** What each runtime was last given, so a changed list is registered again. */
  private applied = new WeakMap<object, string>()
  /** When each server last had its model windows read (refreshWindows). */
  private refreshed = new Map<string, number>()
  private dir: (did: string) => string
  /** Whether http:// and private-network servers may be added (self-hosting only). */
  readonly allowLocal: boolean
  private selfOrigins: () => string[]
  private fetcher?: FetchLike
  /** Where each owner's background save is kept (begin), so a restart resumes it. */
  private checksDir: () => string
  /** Owners whose background save runs in this process. */
  private running = new Set<string>()
  /** Set when the service is stopping: a check failing then is an interruption, kept to resume, never a result. */
  private stopping = false
  constructor(o: CustomEndpointsOptions = {}) {
    this.dir = o.dir ?? ((did) => path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex')))
    this.checksDir = () => o.checksDir ?? path.join(home(), 'model-checks')
    this.allowLocal = o.allowLocal ?? allowLocalUrls()
    this.selfOrigins = o.selfOrigins ?? (() => [])
    this.fetcher = o.fetch
  }

  /** Made on first use, so the service's own origins are known by then. */
  private get f(): FetchLike {
    return (this.fetcher ??= endpointFetch({ allowLocal: this.allowLocal, selfOrigins: this.selfOrigins() }))
  }

  private file(did: string) {
    return path.join(this.dir(did), 'custom-endpoints.json')
  }

  private read(did: string): Stored[] {
    const hit = this.cache.get(did)
    if (hit) return hit
    let list: Stored[] = []
    try {
      list = JSON.parse(fs.readFileSync(this.file(did), 'utf8'))
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') throw e
    }
    this.cache.set(did, list)
    return list
  }

  private write(did: string, list: Stored[]) {
    fs.mkdirSync(this.dir(did), { recursive: true, mode: 0o700 })
    const target = this.file(did)
    writeFileAtomic(target, JSON.stringify(list))
    this.cache.set(did, list)
  }

  /**
   * Whether a provider of the owner's can continue a reply from a prefix (corrections, src/corrections.ts): a Tinker
   * server, whose OpenAI-compatible path takes `continue_final_message`. Closed providers can't.
   */
  canContinue(did: string, provider: string): boolean {
    const e = this.read(did).find((x) => CUSTOM_PREFIX + x.id === provider)
    return !!e && /\/anthropic\/api$/.test(e.baseUrl) && new URL(e.baseUrl).hostname === 'tinker.thinkingmachines.dev'
  }

  /**
   * Continue an assistant message the owner started: the conversation, ending with the assistant's partial reply, sent
   * to the server's OpenAI-compatible chat path with the chat template's continuation (vLLM's `continue_final_message`,
   * no new generation prompt). Returns what the model wrote after the prefix. The key stays here.
   */
  async continueChat(did: string, provider: string, model: string, messages: { role: string; content: string | null }[], maxTokens = 800): Promise<string> {
    const e = this.read(did).find((x) => CUSTOM_PREFIX + x.id === provider)
    if (!e || !this.canContinue(did, provider)) throw new EndpointError('Continuing a reply works on a Tinker server for now.')
    const root = e.baseUrl.replace(/\/anthropic\/api$/, '/oai/api')
    const res = await this.f(`${root}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${unseal(e.key)}` },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens, continue_final_message: true, add_generation_prompt: false }),
      signal: AbortSignal.timeout(180_000),
    })
    const body = await readCapped(res)
    if (!res.ok) throw new EndpointError(`${e.name} answered ${res.status}: ${body.slice(0, 200)}`)
    let out: { choices?: { message?: { content?: string } }[] }
    try {
      out = JSON.parse(body)
    } catch {
      throw new EndpointError(`${e.name} didn't answer with JSON`)
    }
    return out.choices?.[0]?.message?.content ?? ''
  }

  /** The owner's servers, for pages: no keys. */
  list(did: string): EndpointView[] {
    return this.read(did).map(({ key: _, proxySecret, ...e }) => ({ ...e, provider: CUSTOM_PREFIX + e.id, ...(proxySecret ? { proxy: true } : {}) }))
  }

  /** The fetch for one server: the guarded fetch, with Modal's proxy auth headers when it has a token. */
  private fFor(e: Pick<Stored, 'proxyKey' | 'proxySecret'>): FetchLike {
    return withHeaders(this.f, proxyHeaders(e.proxyKey, e.proxySecret ? unseal(e.proxySecret) : ''))
  }

  /** pi provider ids of the owner's servers: their calls go on the owner's own key. */
  providers(did: string): string[] {
    return this.read(did).map((e) => CUSTOM_PREFIX + e.id)
  }

  /** The server's name for a provider id, for pickers. */
  nameOf(did: string, provider: string): string | undefined {
    return this.read(did).find((e) => CUSTOM_PREFIX + e.id === provider)?.name
  }

  private register(runtime: ModelRuntime, e: Stored) {
    const provider = CUSTOM_PREFIX + e.id
    const key = unseal(e.key)
    const openai = formatOf(e) === 'openai'
    runtime.registerProvider(provider, {
      name: e.name,
      baseUrl: openai ? openaiBase(e.baseUrl) : e.baseUrl,
      api: (openai ? 'openai-completions' : 'anthropic-messages') as Api,
      models: e.models.map((m) => modelConfig(e, m)),
      streamSimple: endpointStream(e.auth, () => key, this.fFor(e)),
    })
  }

  /** Give an owner's runtime their servers and keys. Call before routing their calls to it. */
  async apply(did: string, runtime: ModelRuntime) {
    const list = this.read(did)
    const version = JSON.stringify(list.map((e) => [e.id, e.updatedAt ?? e.addedAt]))
    const had = this.applied.get(runtime)
    if (had === version) return
    const now = new Set(list.map((e) => CUSTOM_PREFIX + e.id))
    for (const [id] of had ? (JSON.parse(had) as [string, string][]) : []) {
      if (!now.has(CUSTOM_PREFIX + id)) await this.forget(runtime, CUSTOM_PREFIX + id)
    }
    for (const e of list) {
      this.register(runtime, e)
      // A keyless server still needs a runtime key for pi to list and call its models; it's never sent (openaiCall).
      await runtime.setRuntimeApiKey(CUSTOM_PREFIX + e.id, unseal(e.key) || 'none')
      if (e.models.some((m) => !m.contextWindow && !idWindow(m.id))) void this.refreshWindows(did, e.id)
    }
    this.applied.set(runtime, version)
  }

  /**
   * Fill in the windows a server lists for its models, for a server saved before Languid read them (or a checkpoint
   * trained since). Once a day at most per server; a change is saved and picked up by the next apply.
   */
  private async refreshWindows(did: string, id: string) {
    const k = `${did}/${id}`
    const last = this.refreshed.get(k)
    if (last && Date.now() - last < 86_400_000) return
    this.refreshed.set(k, Date.now())
    try {
      const e = this.read(did).find((x) => x.id === id)
      if (!e) return
      const found = await listModels(e.baseUrl, e.auth, unseal(e.key), this.fFor(e), formatOf(e))
      if (!found) return
      let changed = false
      const models = e.models.map((m) => {
        const w = found.find((x) => x.id === m.id)?.contextWindow
        if (!w || w === m.contextWindow) return m
        changed = true
        return { ...m, contextWindow: w }
      })
      if (!changed) return
      const list = this.read(did)
      this.write(did, list.map((x) => (x.id === id ? { ...x, models, updatedAt: new Date().toISOString() } : x)))
    } catch (err) {
      console.warn(`custom endpoint ${id}: reading model windows failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async forget(runtime: ModelRuntime, provider: string) {
    await runtime.removeRuntimeApiKey(provider).catch((e) => console.warn(`custom endpoint ${provider}: removeRuntimeApiKey failed: ${e instanceof Error ? e.message : e}`))
    try {
      runtime.unregisterProvider(provider)
    } catch (e) {
      dropped('Already gone from this runtime', e)
    }
  }

  /** The owner's server with this id, or else with this name (any case). */
  find(did: string, ref: string): EndpointView | undefined {
    const r = ref.trim().toLowerCase()
    const list = this.list(did)
    return list.find((e) => e.id === r || e.provider === r) ?? list.find((e) => e.name.toLowerCase() === r)
  }

  /**
   * Check the server with the owner's key, then store it sealed and add its models to the owner's
   * runtime. With `id`, change that server instead: an empty key keeps the saved one, and the
   * provider id stays the same, so threads on its models keep working.
   */
  async save(did: string, input: EndpointInput, runtime: ModelRuntime, id?: string, o: { newId?: string } = {}): Promise<EndpointView> {
    const list = this.read(did)
    // A background save run again after a restart finds the server its first run added, and changes it.
    const existing = id === undefined ? (o.newId ? list.find((e) => e.id === o.newId) : undefined) : list.find((e) => e.id === id)
    if (id !== undefined && !existing) throw new EndpointError('That server isn’t saved any more. Add it again.')
    if (!existing && list.length >= MAX_ENDPOINTS) throw new EndpointError(`You can add up to ${MAX_ENDPOINTS} servers. Remove one first.`)
    const modal = input.preset === 'modal' || existing?.preset === 'modal'
    const baseUrl = normalizeBaseUrl(input.baseUrl, { allowLocal: this.allowLocal, selfOrigins: this.selfOrigins() })
    // A Modal endpoint's name is its app's unless the owner gave one.
    const name = (input.name ?? '').replace(/\s+/g, ' ').trim() || (modal ? (existing?.name ?? modalName(baseUrl)) : '')
    if (!name) throw new EndpointError('Give the server a name, such as Home GPU.')
    if (name.length > 60) throw new EndpointError('Keep the name under 60 characters.')
    // The owner's pick, else what the pasted address names (…/chat/completions), else the saved one, else Anthropic's. Modal serves OpenAI's.
    const format: ApiFormat = modal ? 'openai' : (parseFormat(input.format) ?? formatFromUrl(input.baseUrl) ?? (existing ? formatOf(existing) : 'anthropic'))
    const typedKey = (input.key ?? '').trim()
    const savedKey = existing ? unseal(existing.key) : ''
    // The saved key goes only to the address it was saved for: a new address needs the key typed again.
    if (existing && savedKey && !typedKey && new URL(baseUrl).origin !== new URL(existing.baseUrl).origin) throw new EndpointError('Paste the key again when you change the server’s address.')
    const key = typedKey || savedKey
    // Modal's proxy auth token: both halves, or neither. An empty secret keeps the saved one, for the same address only.
    const proxyKey = (input.proxyKey ?? existing?.proxyKey ?? '').trim()
    const typedSecret = (input.proxySecret ?? '').trim()
    const savedSecret = existing?.proxySecret ? unseal(existing.proxySecret) : ''
    if (existing && savedSecret && !typedSecret && proxyKey && new URL(baseUrl).origin !== new URL(existing.baseUrl).origin) throw new EndpointError('Paste the Modal-Secret again when you change the address.')
    const proxySecret = proxyKey ? typedSecret || savedSecret : ''
    if (proxyKey && !proxySecret) throw new EndpointError('Paste the token secret too, or leave both token fields empty.')
    if (!proxyKey && typedSecret) throw new EndpointError('Paste the token id too, or leave both token fields empty.')
    for (const v of [proxyKey, proxySecret]) if (v.length > 200 || /[\s\x00-\x1f\x7f]/.test(v)) throw new EndpointError('That token has spaces or line breaks in it. Paste only the token.')
    const f = withHeaders(this.f, proxyHeaders(proxyKey, proxySecret))
    const wait = modal || isModal({ baseUrl }) ? MODAL_WAIT_MS : undefined
    // An OpenAI-format server may have no key (Ollama, LM Studio); Anthropic's format always sends one.
    if (!key && format === 'anthropic') throw new EndpointError('Paste the server’s API key.')
    if (key.length > 2000 || /[\s\x00-\x1f\x7f]/.test(key)) throw new EndpointError('That key has spaces or line breaks in it. Paste only the key.')
    // OpenAI's format always sends the key as Bearer.
    const auth: AuthStyle = format === 'openai' || input.auth === 'bearer' ? 'bearer' : 'x-api-key'
    const typed = parseModelIds(input.models)
    const contextWindow = positiveInt(input.contextWindow, DEFAULT_CONTEXT, 'Context window', 10_000_000)
    const maxTokens = positiveInt(input.maxTokens, DEFAULT_MAX_TOKENS, 'Max output tokens', 1_000_000)
    if (!canSeal()) throw new EndpointError('This Languid server has no encryption key set, so it won’t store API keys.')
    const found = await listModels(baseUrl, auth, key, f, format, wait)
    const models: EndpointModel[] = typed.length
      ? typed.map((id) => {
          const f = found?.find((m) => m.id === id)
          return { id, name: f?.name ?? id, ...(f?.contextWindow ? { contextWindow: f.contextWindow } : {}) }
        })
      : (found ?? [])
    if (!models.length) {
      // A refused listing (a wrong key or Modal token) says so, rather than asking for model ids.
      let refused: string | undefined
      try {
        const res = await f(`${baseUrl}/v1/models`, { method: 'GET', headers: headersFor(format, auth, key), signal: AbortSignal.timeout(wait ?? 10_000) })
        if (res.status === 401 || res.status === 403) refused = errorText(res.status, await readCapped(res), key)
        else await res.body?.cancel()
      } catch (e) {
        console.warn(`custom endpoint: listing models again failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (refused) throw new EndpointError(`The server refused the key: ${refused.split(proxySecret || '\0').join('…')}`)
      throw new EndpointError('The server doesn’t list its models at /v1/models. Type the model ids in Models.')
    }
    const problem = await testCall(baseUrl, auth, key, models[0].id, f, format, wait)
    if (problem) throw new EndpointError(`A test message to ${models[0].id} failed: ${problem}`)
    const stored: Stored = {
      id: existing?.id ?? o.newId ?? crypto.randomBytes(3).toString('hex'),
      name,
      baseUrl,
      format,
      auth,
      key: key ? seal(key) : '',
      hint: key.slice(-4),
      models,
      contextWindow,
      maxTokens,
      reasoning: !!input.reasoning,
      images: !!input.images,
      addedAt: existing?.addedAt ?? new Date().toISOString(),
      ...(existing ? { updatedAt: new Date().toISOString() } : {}),
      ...(modal ? { preset: 'modal' as const } : {}),
      ...(proxyKey ? { proxyKey, proxySecret: seal(proxySecret) } : {}),
    }
    if ((key && !isSealed(stored.key)) || (stored.proxySecret && !isSealed(stored.proxySecret))) throw new EndpointError('This Languid server has no encryption key set, so it won’t store API keys.')
    this.write(did, existing ? list.map((e) => (e.id === existing.id ? stored : e)) : [...list, stored])
    await this.apply(did, runtime)
    return this.list(did).find((e) => e.id === stored.id)!
  }

  private checkFile(did: string) {
    return path.join(this.checksDir(), `${crypto.createHash('sha256').update(did).digest('hex')}.json`)
  }

  private readCheck(did: string): CheckFile | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.checkFile(did), 'utf8')) as CheckFile
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') console.error(`custom endpoint check for ${did} unreadable: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    }
  }

  private writeCheck(c: CheckFile) {
    fs.mkdirSync(this.checksDir(), { recursive: true, mode: 0o700 })
    writeFileAtomic(this.checkFile(c.did), JSON.stringify(c))
  }

  private dropCheck(did: string) {
    try {
      fs.rmSync(this.checkFile(did), { force: true })
    } catch (e) {
      console.error(`custom endpoint check for ${did} not removed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * Save in the background, for a server whose check may outlast a web request (a Modal cold start; Cloudflare
   * ends a request at 100 seconds): the page polls check(). Kept on the volume with the key and secret sealed, so a
   * restart resumes it (resumeChecks). False when one is already running for this owner.
   */
  begin(did: string, input: EndpointInput, runtime: ModelRuntime, id?: string): boolean {
    if (this.readCheck(did)?.state === 'checking') return false
    const { key, proxySecret, ...kept } = input
    const sealedOk = canSeal()
    const c: CheckFile = {
      did,
      state: 'checking',
      started: Date.now(),
      input: { ...kept, ...(sealedOk && key ? { key: seal(key) } : {}), ...(sealedOk && proxySecret ? { proxySecret: seal(proxySecret) } : {}) },
      ...(id ? { id } : {}),
      newId: crypto.randomBytes(3).toString('hex'),
    }
    if (!sealedOk) {
      this.writeCheck({ ...c, state: 'failed', error: 'This Languid server has no encryption key set, so it won’t store API keys.', finished: Date.now() })
      return true
    }
    this.writeCheck(c)
    this.run(c, runtime)
    return true
  }

  /** Run a kept check: its result replaces it on disk, unless the service is stopping (then it stays, to resume). */
  private run(c: CheckFile, runtime: ModelRuntime) {
    if (this.running.has(c.did)) return
    this.running.add(c.did)
    const { key, proxySecret, ...kept } = c.input
    const input: EndpointInput = { ...kept, ...(key ? { key: unseal(key) } : {}), ...(proxySecret ? { proxySecret: unseal(proxySecret) } : {}) }
    void this.save(c.did, input, runtime, c.id, { newId: c.newId })
      .then(
        (server) => {
          if (!this.stopping) this.writeCheck({ ...c, input: kept, state: 'done', server, finished: Date.now() })
        },
        (e: unknown) => {
          if (this.stopping) return
          if (!(e instanceof EndpointError)) console.error(`custom endpoint check for ${c.did} failed: ${e instanceof Error ? e.message : String(e)}`)
          this.writeCheck({ ...c, input: kept, state: 'failed', error: e instanceof EndpointError ? e.message : 'Something went wrong saving that. Try again.', finished: Date.now() })
        },
      )
      .catch((e: unknown) => console.error(`custom endpoint check for ${c.did} not kept: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => this.running.delete(c.did))
  }

  /**
   * After a restart: every check still checking runs again, with its sealed key. A deploy (a clean stop) isn't counted;
   * a check that keeps coming back from crashes ends after MAX_CHECK_RESUMES, as failed.
   */
  async resumeChecks(runtimeOf: (did: string) => Promise<ModelRuntime>): Promise<number> {
    let names: string[]
    try {
      names = fs.readdirSync(this.checksDir()).filter((n) => n.endsWith('.json'))
    } catch {
      return 0
    }
    let resumed = 0
    for (const n of names) {
      let c: CheckFile
      try {
        c = JSON.parse(fs.readFileSync(path.join(this.checksDir(), n), 'utf8'))
      } catch (e) {
        console.error(`custom endpoint check ${n} unreadable: ${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      if (c?.state !== 'checking' || typeof c.did !== 'string' || this.running.has(c.did)) continue
      if (!c.cleanStop) c.resumed = (c.resumed ?? 0) + 1
      delete c.cleanStop
      const { key: _k, proxySecret: _s, ...kept } = c.input
      if ((c.resumed ?? 0) >= MAX_CHECK_RESUMES) {
        this.writeCheck({ ...c, input: kept, state: 'failed', error: 'The check kept stopping the service. Try again.', finished: Date.now() })
        continue
      }
      this.writeCheck(c)
      try {
        this.run(c, await runtimeOf(c.did))
        resumed++
      } catch (e) {
        console.error(`custom endpoint check for ${c.did} not resumed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return resumed
  }

  /** The service is stopping cleanly (a deploy): checks going now resume after it, uncounted. */
  markCleanStop() {
    this.stopping = true
    for (const did of this.running) {
      const c = this.readCheck(did)
      if (c?.state === 'checking') this.writeCheck({ ...c, cleanStop: true })
    }
  }

  /** The owner's background save, if any: never its key or secret. */
  check(did: string): EndpointCheck | undefined {
    const c = this.readCheck(did)
    if (!c) return undefined
    if (c.state !== 'checking' && Date.now() - (c.finished ?? 0) > CHECK_KEPT_MS) {
      this.dropCheck(did)
      return undefined
    }
    const { key: _k, proxySecret: _s, ...input } = c.input
    if (c.state === 'checking') return { state: 'checking', started: c.started, ...(c.id ? { id: c.id } : {}) }
    if (c.state === 'done' && c.server) return { state: 'done', server: c.server, finished: c.finished ?? 0 }
    return { state: 'failed', error: c.error ?? 'Something went wrong saving that. Try again.', ...(c.id ? { id: c.id } : {}), input, finished: c.finished ?? 0 }
  }

  /** Forget a finished background save, once its page has shown how it ended. */
  clearCheck(did: string) {
    if (this.readCheck(did)?.state !== 'checking') this.dropCheck(did)
  }

  /** Forget one server: off disk, and out of the owner's runtime. */
  async remove(did: string, id: string, runtime: ModelRuntime): Promise<boolean> {
    const list = this.read(did)
    const next = list.filter((e) => e.id !== id)
    if (next.length === list.length) return false
    this.write(did, next)
    await this.apply(did, runtime)
    return true
  }
}
