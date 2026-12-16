// The slow lanes of ai.languid.model.complete: balanced and flex (cheapest, starts within the hour)
// run on Sail Research, on Languid's key (SAIL_API_KEY), billed to the owner's credit at Sail's list
// price for the speed plus 5%. They run in the background, and the client polls
// ai.languid.model.getCompletion for the answer. asap runs on Together instead (server.ts).
// Prompts and answers are never stored on the host: Sail holds a background answer until it's read.

import crypto from 'node:crypto'
import type { State } from './state.ts'
import { addOwnerSpend, budgetLeft, managedPrice } from './owners.ts'
import { recordUsage, type UsageSource } from './usage.ts'
import { HOUSE_UPSTREAMS } from './model-aliases.ts'
import { checkKey, KeyConnections, type KeyCheck } from './model-keys.ts'
import { SAIL_PROVIDER, sailProviderEntry } from './sail-models.ts'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'
import { processEnv } from './config.ts'

export const SAIL_URL = 'https://api.sailresearch.com/v1'

export const SPEEDS = ['asap', 'balanced', 'flex'] as const
/** The speeds Sail runs; asap goes to Together. */
export type Speed = Exclude<(typeof SPEEDS)[number], 'asap'>

/** Input, cached input and output, in US dollars per million tokens. */
type Price = [input: number, cached: number, output: number]

/** Sail's models and list prices by speed (docs.sailresearch.com/pricing, 2026-11-20; GLM-5.3-Flash, Kimi-K3 and Inkling-2-Mini 2026-12-11). A model without a speed doesn't run at it. Sail's asap prices aren't listed: asap runs on Together. */
export const SAIL_MODELS: Record<string, Partial<Record<Speed, Price>>> = {
  'moonshotai/Kimi-K3.1-Pro': { balanced: [1.2, 0.15, 8], flex: [0.7, 0.1, 6] },
  'moonshotai/Kimi-K3': { balanced: [1.2, 0.15, 8], flex: [0.7, 0.1, 6] },
  'thinkingmachines/Inkling-2-Mini': { balanced: [0.07, 0.01, 0.24], flex: [0.04, 0.007, 0.15] },
  'zai-org/GLM-5.3': { balanced: [0.5, 0.12, 2.5], flex: [0.4, 0.08, 1.8] },
  'zai-org/GLM-5.3-Flash': { balanced: [0.08, 0.02, 0.5], flex: [0.07, 0.01, 0.5] },
  'deepseek-ai/DeepSeek-V4.1-Flash-1017': { balanced: [0.07, 0.005, 0.22], flex: [0.05, 0.004, 0.15] },
  'deepseek-ai/DeepSeek-V4-Pro-0813': { balanced: [0.74, 0.03, 2.22], flex: [0.46, 0.02, 1.39] },
  'deepseek-ai/DeepSeek-V4-Flash-0731': { balanced: [0.07, 0.02, 0.14], flex: [0.05, 0.01, 0.09] },
  'google/gemma-4-31B-it': { balanced: [0.12, 0.08, 0.6], flex: [0.06, 0.02, 0.3] },
  'nvidia/Gemma-4-31B-IT-NVFP4': { balanced: [0.11, 0.06, 0.32], flex: [0.07, 0.04, 0.2] },
  'google/gemma-4-12B-it': { balanced: [0.1, 0.07, 2], flex: [0.05, 0.02, 1] },
  'Qwen/Qwen3.6-35B-A3B': { flex: [0.05, 0.02, 0.4] },
}

/** How a background call goes: on the host, only who asked and where to find it at Sail, never its content. */
export interface Completion {
  owner: string
  agent: string
  model: string
  speed: Speed
  /** Sail's response id. */
  sail: string
  at: string
  /** Credit reserved against the owner's budget while this job is unsettled. */
  reservedUsd?: number
  /** Billed already (it finished, or expired without billing). */
  billed?: boolean
  settled?: 'billed' | 'expired'
}

/** Background calls are forgotten after this long once settled. */
export const COMPLETION_TTL_MS = 2 * 86_400_000
/** Default max output tokens for Sail jobs when the caller omits maxTokens, so credit reservation is bounded. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096
/** Maximum unsettled deferred completions per owner at once. */
export const MAX_PENDING_COMPLETIONS = 8

export interface Usage {
  inputTokens: number
  cachedTokens: number
  outputTokens: number
}

export interface SailResult {
  status: 'queued' | 'in_progress' | 'completed' | 'incomplete' | 'failed' | 'cancelled'
  text: string
  usage?: Usage
  error?: string
}

export class SailError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export const canInfer = (env: NodeJS.ProcessEnv = processEnv()) => !!env.SAIL_API_KEY?.trim()

/** What the call cost Languid, in US dollars. Sail counts cached tokens inside input tokens. */
export function sailCost(model: string, speed: Speed, u: Usage): number {
  const p = SAIL_MODELS[model]?.[speed]
  if (!p) return 0
  const cached = Math.min(u.cachedTokens, u.inputTokens)
  return ((u.inputTokens - cached) * p[0] + cached * p[1] + u.outputTokens * p[2]) / 1_000_000
}

/** Unsettled Sail completions belonging to `did`. */
export function pendingCompletions(state: StateView, did: string): [string, Completion][] {
  const all = hostStore()?.allKv<Completion>('completions') ?? state.completions ?? {}
  return Object.entries(all).filter(([, c]) => c.owner === did && !c.billed)
}

/** Conservative worst-case charge (with Languid markup) for a deferred Sail job before submission. */
export function estimateReservationUsd(model: string, speed: Speed, req: { system?: string; messages: { content: string }[]; maxTokens: number }): number {
  const chars = (req.system?.length ?? 0) + req.messages.reduce((n, m) => n + m.content.length, 0)
  const inputTokens = Math.ceil(chars / 2) + req.messages.length * 16 + 256
  return managedPrice(sailCost(model, speed, { inputTokens, cachedTokens: 0, outputTokens: req.maxTokens }))
}

/** Why `did` may not start a call now, or undefined if they may. */
export function inferenceRefusal(state: StateView, did: string, additionalUsd = 0): string | undefined {
  const left = budgetLeft(state, did)
  return left !== undefined && (left <= 0 || left < additionalUsd) ? "you've used your credit on this service; for chat, connect your own Sail key on Model connections (/settings/models/sail)" : undefined
}

/** Charge `did` for a finished call and add it to their usage under `agent`. Returns what they were charged. */
export function chargeInference(state: State, did: string, agent: string, model: string, speed: Speed, u: Usage, now = new Date(), source: UsageSource = 'api'): number {
  const cost = sailCost(model, speed, u)
  const o = state.owners?.[did]
  const charged = o ? managedPrice(cost, o) : 0
  if (o) addOwnerSpend(did, charged, cost, (fn) => fn(state))
  recordUsage(state, did, { at: now.toISOString(), agent, model: `sail/${model}`, input: u.inputTokens, output: u.outputTokens, cached: u.cachedTokens, cost, charged, source, ...(source === 'api' ? {} : { flex: true as const }) })
  return charged
}

export const newCompletionId = () => crypto.randomBytes(12).toString('base64url')

/** Drop settled background calls past COMPLETION_TTL_MS; unsettled jobs stay until reconciled. */
export function pruneCompletions(state: State, now = Date.now()): number {
  const hs = hostStore()
  if (hs) {
    let removed = 0
    for (const [id, c] of Object.entries(hs.allKv<Completion>('completions'))) {
      if (c.billed && now - Date.parse(c.at) > COMPLETION_TTL_MS) {
        hs.deleteKv('completions', id)
        removed++
      }
    }
    return removed
  }
  let removed = 0
  for (const [id, c] of Object.entries(state.completions ?? {})) {
    if (c.billed && now - Date.parse(c.at) > COMPLETION_TTL_MS) {
      delete state.completions![id]
      removed++
    }
  }
  return removed
}

/** Sail's response as status, text and usage. */
export function parseResponse(j: any): SailResult {
  const status = typeof j?.status === 'string' ? j.status : 'failed'
  let text = typeof j?.output_text === 'string' ? j.output_text : ''
  if (!text && Array.isArray(j?.output)) {
    text = j.output
      .filter((o: any) => o?.type === 'message' && Array.isArray(o.content))
      .flatMap((o: any) => o.content)
      .filter((c: any) => c?.type === 'output_text' && typeof c.text === 'string')
      .map((c: any) => c.text)
      .join('')
  }
  const u = j?.usage
  const usage = u ? { inputTokens: Number(u.input_tokens) || 0, cachedTokens: Number(u.input_tokens_details?.cached_tokens) || 0, outputTokens: Number(u.output_tokens) || 0 } : undefined
  const error = j?.error?.message ?? j?.incomplete_details?.reason
  return { status, text, ...(usage ? { usage } : {}), ...(error ? { error: String(error) } : {}) }
}

export interface Request {
  model: string
  speed: Speed
  system?: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  maxTokens?: number
}

export class Sail {
  private env: NodeJS.ProcessEnv
  private fetchImpl: typeof fetch
  constructor(env: NodeJS.ProcessEnv = processEnv(), fetchImpl: typeof fetch = fetch) {
    this.env = env
    this.fetchImpl = fetchImpl
  }

  private async call(path: string, init: RequestInit & { timeoutMs?: number }): Promise<any> {
    const key = this.env.SAIL_API_KEY?.trim()
    if (!key) throw new SailError('inference is not set up on this service', 501)
    const r = await this.fetchImpl(`${SAIL_URL}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(init.headers as Record<string, string>) },
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    })
    const j: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new SailError(`Sail answered ${r.status}${j?.error?.message ? `: ${j.error.message}` : ''}`, r.status)
    return j
  }

  /** Start a background call; it returns at once with the call queued. */
  async create(req: Request): Promise<SailResult & { id: string }> {
    const j = await this.call('/responses', {
      method: 'POST',
      headers: { 'x-sail-completion-window': req.speed },
      body: JSON.stringify({
        model: req.model,
        input: req.messages.map((m) => ({ role: m.role, content: m.content })),
        ...(req.system ? { instructions: req.system } : {}),
        ...(req.maxTokens ? { max_output_tokens: req.maxTokens } : {}),
        metadata: { completion_window: req.speed },
        background: true,
        stream: false,
      }),
    })
    if (typeof j?.id !== 'string') throw new SailError('Sail answered without a response id', 502)
    return { id: j.id, ...parseResponse(j) }
  }

  async get(id: string): Promise<SailResult> {
    return parseResponse(await this.call(`/responses/${encodeURIComponent(id)}`, { method: 'GET' }))
  }

  /**
   * Start a background Responses call from a request body already built (src/flex-lane.ts: an agent's step, with its
   * tools). The same `idempotencyKey` again returns the same call, so a retry after a restart doesn't start a second.
   */
  async submit(body: Record<string, unknown>, speed: Speed, idempotencyKey: string): Promise<{ id: string; status: string }> {
    const j = await this.call('/responses', {
      method: 'POST',
      headers: { 'x-sail-completion-window': speed, 'idempotency-key': idempotencyKey },
      body: JSON.stringify({ ...body, metadata: { completion_window: speed }, background: true, stream: false, store: true }),
    })
    if (typeof j?.id !== 'string') throw new SailError('Sail answered without a response id', 502)
    return { id: j.id, status: typeof j.status === 'string' ? j.status : 'queued' }
  }

  /** A background call as Sail answers it: status, output items and usage. */
  async fetch(id: string): Promise<SailResponse> {
    return this.call(`/responses/${encodeURIComponent(id)}`, { method: 'GET' })
  }
}

/** A Responses call as Sail answers it, as far as Languid reads it. */
export interface SailResponse {
  id?: string
  status?: string
  output?: { type?: string; name?: string; arguments?: string; call_id?: string; id?: string; summary?: { text?: string }[]; content?: { type?: string; text?: string }[] }[]
  usage?: { input_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens?: number }
}

/** The lane id of flexible background steps (src/flex-lane.ts). */
export const FLEX_LANE = 'sail-flex'

/**
 * Sail's id for a model an agent runs at flex, or undefined when Sail doesn't run it at flex. A house model
 * (`languid/…`) goes by the open weights it serves (model-aliases.ts HOUSE_UPSTREAMS); a Together model by its own id,
 * since Sail serves the same weights under the same ids (checked 2026-12-11: GLM-5.3, GLM-5.3-Flash, Kimi-K3.1-Pro and
 * DeepSeek-V4-Pro-0813 are in both catalogs).
 */
export function flexModelId(model: { provider: string; id: string }): string | undefined {
  const up = HOUSE_UPSTREAMS[`${model.provider}/${model.id}`]
  const id = up ? up.id : model.provider === 'together' || model.provider === SAIL_PROVIDER ? model.id : undefined
  return id && SAIL_MODELS[id]?.flex ? id : undefined
}

/** Sail's flex list price for a model, per million tokens, or undefined. */
export function flexListPrice(model: { provider: string; id: string }): { input: number; cacheRead: number; output: number } | undefined {
  const id = flexModelId(model)
  const p = id ? SAIL_MODELS[id].flex : undefined
  return p ? { input: p[0], cacheRead: p[1], output: p[2] } : undefined
}

/**
 * A flexible step waiting at Sail (src/flex-lane.ts), kept in state.json so a restart or deploy finds it: who it's
 * for, which thread, and where to find it at Sail. Never its prompt or answer.
 */
export interface FlexStep {
  owner: string
  agent: string
  thread: string
  /** How many messages the step's context had: the same step asks again with the same count. */
  step: number
  model: string
  sail: string
  at: string
  /** Credit held against the owner's budget until the answer is billed or dropped. */
  reservedUsd: number
  /** It runs on the owner's own Sail key: nothing held or charged here, and Sail is asked with their key. */
  ownKey?: true
  /** Which try this is (FLEX_TRIES): absent, the first. */
  attempt?: number
  /** Sail has finished it (or given up): the wakeup sweep may run its thread again. */
  ready?: boolean
  readyAt?: string
}

/** The key of a flexible step in `state.flexSteps`: its agent, thread and how many messages its context had. */
export const flexKey = (agent: string, thread: string, step: number) => `${agent}|${thread}|${step}`

/** How many times a Slow step goes to Sail when Sail fails, cancels or loses it, before the reply fails. */
export const FLEX_TRIES = 3
/** A finished flexible step no run picked up in this long (the agent went back to Now, or was deleted) is billed and dropped. */
export const FLEX_ORPHAN_MS = 30 * 60_000

/** Ask Sail whether a key works: list its models, which costs nothing. */
export const checkSailKey = (key: string, fetcher: typeof fetch = fetch) => checkKey(`${SAIL_URL}/models`, { authorization: `Bearer ${key}` }, fetcher)

/**
 * Owners' own Sail keys: a key serves every `sail` model for them (src/sail-models.ts), billed to their Sail account.
 * An owner's runtime has only pi's built-in providers (chatgpt.ts makes it without models.json), so `sail` is
 * registered on it before its key is set: without that the key saved and no Sail model was listed (2026-12-11).
 */
export class SailConnections extends KeyConnections {
  private registered = new WeakSet<object>()
  constructor(opts: { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck>; fetcher?: typeof fetch } = {}) {
    super({ provider: SAIL_PROVIDER, vendor: 'Sail', prefix: 'sk_', pattern: /^sk_[A-Za-z0-9_-]{10,250}$/, check: (k) => checkSailKey(k, opts.fetcher) }, opts)
  }

  /** Sail's models on the owner's runtime, once. */
  private register(runtime: ModelRuntime) {
    if (this.registered.has(runtime)) return
    if (!runtime.getProvider?.(SAIL_PROVIDER)) runtime.registerProvider(SAIL_PROVIDER, { name: 'Sail', ...(sailProviderEntry() as Parameters<ModelRuntime['registerProvider']>[1]) })
    this.registered.add(runtime)
  }

  override async apply(did: string, runtime: ModelRuntime) {
    if (this.has(did)) this.register(runtime)
    return super.apply(did, runtime)
  }

  override async save(did: string, pasted: string, runtime: ModelRuntime) {
    this.register(runtime)
    return super.save(did, pasted, runtime)
  }
}
