// One step of agent work (docs/work.md): given a thread's context, make at most one model call and
// say what to write and what comes next. It holds nothing between steps and waits on nothing: tool
// calls, the owner's answers and slow inference are all later steps. The caller commits what it
// returns. Today the service runs it in-process for Machine runs; a worker elsewhere runs the same code.
//
// Inference goes through a lane: a source of model calls with a price. The dispatcher picks the
// cheapest lane that serves the model, and no lane may charge more than the price cap: the model's
// list price plus Languid's markup (Cameron, 2026-11-24: "Price cap is together +5%"). `direct` calls
// the model's own provider at that cap; `sail-flex` (src/flex-lane.ts) serves Slow steps (src/speed.ts), and
// answers later (a deferred step).
//
// No imports from the rest of the service, so workers outside it can load this.

import type { Latency } from './work.ts'

/** US dollars per million tokens. */
export interface Price {
  input: number
  cacheRead: number
  output: number
}

interface PricedModel {
  provider: string
  id: string
  cost?: { input: number; output: number; cacheRead?: number }
}

export interface StreamOptions {
  signal?: AbortSignal
  maxTokens?: number
  reasoning?: string
}

/** A source of inference. */
export interface Lane {
  id: string
  /** What the owner pays on this lane for the model, or undefined if the lane doesn't serve it. */
  price(model: PricedModel): Price | undefined
  /** Serves only steps that wait for spare compute (latency 'whenever': a Slow turn, src/speed.ts). */
  background?: boolean
  /** pi-ai's event stream: iterable for deltas, and result() for the finished message. */
  stream(model: any, context: any, options: StreamOptions, step?: { thread: string; latency: Latency }): { result(): Promise<any>; [Symbol.asyncIterator]?(): AsyncIterator<any> }
}

/** Set on a message by a lane that handed the step to another lane (a flexible step gone direct): the lane that answered. */
export const SERVED_BY = 'languidServedBy'

/** The most any lane may charge for a model: its list price plus `markup`. Undefined for a model with no price. */
export function priceCap(model: PricedModel, markup: number): Price | undefined {
  const c = model.cost
  if (!c || (!c.input && !c.output)) return undefined
  const k = 1 + markup
  return { input: c.input * k, cacheRead: (c.cacheRead ?? c.input) * k, output: c.output * k }
}

const within = (p: Price, cap: Price) => p.input <= cap.input + 1e-9 && p.cacheRead <= cap.cacheRead + 1e-9 && p.output <= cap.output + 1e-9
/** A rough per-call cost, for ranking lanes: a typical step reads far more than it writes. */
const weight = (p: Price) => p.input * 0.3 + p.cacheRead * 0.6 + p.output * 0.1

/**
 * The lane a step uses: the cheapest one that serves the model within the cap. A model with no price
 * (the owner's own key) goes to the first lane that serves it. A background lane serves only 'whenever' steps.
 * Throws if none does.
 */
export function pickLane(lanes: Lane[], model: PricedModel, markup: number, latency: Latency = 'now'): Lane {
  const cap = priceCap(model, markup)
  let best: { lane: Lane; w: number } | undefined
  for (const lane of lanes) {
    if (lane.background && latency !== 'whenever') continue
    const p = lane.price(model)
    if (!p) continue
    if (!cap) return lane
    if (!within(p, cap)) continue
    const w = weight(p)
    if (!best || w < best.w) best = { lane, w }
  }
  if (!best) throw new Error(`no lane serves ${model.provider}/${model.id} within its price cap`)
  return best.lane
}

/** The model's own provider, through pi, at the cap. The backstop: it serves every model. */
export function directLane(models: { streamSimple(model: any, context: any, options: any): { result(): Promise<any> } }, markup: number): Lane {
  return {
    id: 'direct',
    price: (model) => priceCap(model, markup) ?? { input: 0, cacheRead: 0, output: 0 },
    stream: (model, context, options) => models.streamSimple(model, context, options),
  }
}

/** The reply length asked for when a model's listed limit is missing or is really its whole context window. */
export const DEFAULT_OUTPUT_TOKENS = 32_768
/** The most output any step asks for unless its caller says otherwise. */
export const MAX_OUTPUT_TOKENS = 131_072
/** The fewest tokens worth retrying with after a provider says only that many are affordable. */
const MIN_AFFORDABLE = 1024

/**
 * The max_tokens a step asks for when its caller gives none: the model's listed output limit, but never its
 * context window. Model catalogs (OpenRouter's especially) fill a missing output limit with the window, and
 * OpenRouter reserves credit for max_tokens up front: on 2026-12-11 a chat on ~z-ai/glm-latest asked for
 * 933,710 tokens and was refused with a 402 though the balance covered 70K.
 */
export function outputCap(model: { maxTokens?: number; contextWindow?: number; [k: string]: unknown }): number {
  const listed = model.maxTokens
  if (!listed || listed <= 0) return DEFAULT_OUTPUT_TOKENS
  if (model.contextWindow && listed > DEFAULT_OUTPUT_TOKENS && listed >= model.contextWindow / 2) return DEFAULT_OUTPUT_TOKENS
  return Math.min(listed, MAX_OUTPUT_TOKENS)
}

/** From a provider's 402 ("… but can only afford 69992"): how many tokens it would take, if enough to be worth a retry. */
export function affordableTokens(errorMessage: unknown): number | undefined {
  if (typeof errorMessage !== 'string' || !/\b402\b/.test(errorMessage)) return undefined
  const n = Number(/can only afford (\d+)/i.exec(errorMessage)?.[1])
  return Number.isSafeInteger(n) && n >= MIN_AFFORDABLE ? n : undefined
}

export interface StepInput {
  thread: string
  latency: Latency
  model: PricedModel & Record<string, any>
  /** The compiled request: what the model sees. */
  context: any
  /** Omitted: outputCap(model). */
  maxTokens?: number
  reasoning?: string
  signal?: AbortSignal
  /** More options for the lane's stream call (request identity, transport). */
  options?: Record<string, unknown>
  /** Each streamed event (text and thinking deltas), as it arrives. */
  onEvent?: (event: any) => void
}

export type StepNext = 'done' | 'continue' | { deferred: unknown }

export interface StepOutput {
  /** The assistant message to write. Its tool calls (if any) are written with it, and run as later work. */
  message: any
  /** done: the reply called nothing. continue: it called tools. deferred: the lane will answer later. */
  next: StepNext
  /** The lane that answered, for billing. */
  lane: string
}

/** A failed or aborted model call. `output` is the message the lane returned, for a caller that records failures. */
export class StepError extends Error {
  output: any
  constructor(output: any) {
    super(output.errorMessage ?? output.stopReason)
    this.output = output
  }
}

/**
 * One step. Throws on a failed or aborted model call (a StepError when the lane answered with one):
 * nothing is written and the work stays pending.
 */
export async function advance(input: StepInput, lanes: Lane[], markup: number): Promise<StepOutput> {
  const lane = pickLane(lanes, input.model, markup, input.latency)
  input.signal?.throwIfAborted()
  const call = async (maxTokens: number) => {
    const stream = lane.stream(input.model, input.context, {
      ...input.options,
      ...(input.signal ? { signal: input.signal } : {}),
      maxTokens,
      ...(input.reasoning && input.reasoning !== 'off' ? { reasoning: input.reasoning } : {}),
    }, { thread: input.thread, latency: input.latency })
    if (input.onEvent && stream[Symbol.asyncIterator]) for await (const event of stream as AsyncIterable<any>) input.onEvent(event)
    return stream.result()
  }
  const maxTokens = input.maxTokens ?? outputCap(input.model)
  let message = await call(maxTokens)
  // OpenRouter refuses a request whose max_tokens the balance can't cover, and says how many it can: ask once for that many.
  const afford = message.stopReason === 'error' ? affordableTokens(message.errorMessage) : undefined
  if (afford !== undefined && afford < maxTokens) {
    input.signal?.throwIfAborted()
    message = await call(afford)
  }
  if (message.stopReason === 'error' || message.stopReason === 'aborted') throw new StepError(message)
  input.signal?.throwIfAborted()
  const served = typeof message[SERVED_BY] === 'string' ? message[SERVED_BY] : lane.id
  if (message.stopReason === 'deferred') return { message, next: { deferred: message.deferred }, lane: served }
  const calls = (message.content ?? []).some((p: any) => p.type === 'toolCall')
  return { message, next: calls ? 'continue' : 'done', lane: served }
}
