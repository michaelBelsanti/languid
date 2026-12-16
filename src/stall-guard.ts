// A model stream that goes quiet is stopped, not waited on forever. On 2026-12-15 a gpt-6.3-astra call
// for pi began a tool call and then sent nothing for 32 minutes: no provider timeout fired, the service
// kept the stream open, and pi sat on "working" until Cameron pressed Esc. Every model call through
// ownerModels goes through this guard: once the reply has begun (text or a tool call), more than
// `outputMs` without an event stops the call with an error; before that (a long think), `thinkMs`.

import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Models, type Model } from '@earendil-works/pi-ai'

/** Quiet allowed once the reply is streaming text or a tool call: tokens come steadily then. */
export const STALL_OUTPUT_MS = 2 * 60_000
/** Quiet allowed before that: a model thinking at a high level may say nothing for minutes. */
export const STALL_THINK_MS = 10 * 60_000

const OUTPUT = new Set(['text_start', 'text_delta', 'toolcall_start', 'toolcall_delta'])
const STREAMS = new Set(['stream', 'streamSimple'])

const minutes = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minute${ms === 60_000 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`)

/** The error a stalled call ends with; it names no internals, and sending again retries. */
export const stallMessage = (ms: number) => `The model stopped sending anything for ${minutes(ms)}, so Languid stopped waiting. Send again to retry.`

/** One stream, guarded. `inner` gets a signal that aborts when the caller's does or the stream stalls. */
export function guardStream(model: Model<Api>, inner: (signal: AbortSignal) => AsyncIterable<AssistantMessageEvent>, given: AbortSignal | undefined, limits: { outputMs: number; thinkMs: number } = { outputMs: STALL_OUTPUT_MS, thinkMs: STALL_THINK_MS }) {
  const out = createAssistantMessageEventStream()
  const stop = new AbortController()
  const signal = given ? AbortSignal.any([given, stop.signal]) : stop.signal
  let finished = false
  let producing = false
  let partial: AssistantMessage | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (e?: AssistantMessageEvent) => {
    if (finished) return
    finished = true
    if (timer) clearTimeout(timer)
    if (e) out.push(e)
    out.end()
  }
  const arm = () => {
    if (timer) clearTimeout(timer)
    const ms = producing ? limits.outputMs : limits.thinkMs
    timer = setTimeout(() => {
      if (finished) return
      const error: AssistantMessage = {
        ...(partial ?? { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }),
        // A half-written tool call can't run: the reply keeps its text only.
        content: (partial?.content ?? []).filter((c) => c.type !== 'toolCall'),
        stopReason: 'error',
        errorMessage: stallMessage(ms),
        timestamp: Date.now(),
      } as AssistantMessage
      finish({ type: 'error', reason: 'error', error })
      stop.abort(new Error('model stream stalled'))
    }, ms)
    // A watchdog, not work: a stream that is really going holds the process up by its own socket. Without this, a
    // stream that never ends kept a stopping process (and every test file with one) alive for the whole 10 minutes.
    timer.unref?.()
  }
  const ended = (message: string) => {
    if (finished) return
    const reason = given?.aborted ? 'aborted' : 'error'
    const error = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: reason, errorMessage: message, timestamp: Date.now() } as AssistantMessage
    finish({ type: 'error', reason, error })
  }
  // Called now, so a refusal the call throws (a budget, say) reaches the caller as it would unguarded.
  const events = inner(signal)
  arm()
  void (async () => {
    try {
      for await (const e of events) {
        if (finished) break
        if (OUTPUT.has(e.type)) producing = true
        const p = (e as { partial?: AssistantMessage }).partial
        if (p) partial = p
        if (e.type === 'done' || e.type === 'error') return finish(e)
        out.push(e)
        arm()
      }
      // Ended without a done or an error: say so, so the caller's result() settles.
      ended(given?.aborted ? 'aborted' : 'the model stream ended early')
    } catch (err) {
      ended((err as Error)?.message ?? String(err))
    }
  })()
  return out
}

/** `models` with every stream guarded against going quiet (guardStream). */
export function stallGuard<T extends Models>(models: T, limits?: { outputMs: number; thinkMs: number }): T {
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v !== 'function' || typeof prop !== 'string' || !STREAMS.has(prop)) return v
      return (model: Model<Api>, context: unknown, options?: { signal?: AbortSignal }) =>
        guardStream(model, (signal) => v.call(target, model, context, { ...options, signal }) as AsyncIterable<AssistantMessageEvent>, options?.signal, limits)
    },
  })
}
