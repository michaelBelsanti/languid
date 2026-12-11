// Flexible background steps (docs/work.md, "Lanes"): a step nobody waits on (a routine run, a schedule wakeup), of an
// agent whose Background runs setting is Flexible, goes to Sail Research at its flex speed, which starts it within the
// hour for less. On the owner's own Sail key (a `sail` model, src/sail-models.ts) Sail bills them its flex price; on a
// model Languid's credit pays for, they pay Sail's flex list price plus Languid's markup, under the model's own cap.
//
// The lane answers later. Its first call submits a background Responses call (with the step's tools), keeps a pointer
// to it in state.json (state.flexSteps: who, which thread, Sail's id, the credit held; never the prompt or answer) and
// returns a `deferred` message, which ends the run without writing a reply. The Sail reconciler (server.ts) polls Sail
// and marks the step ready when Sail is done; the wakeup sweep then runs the thread again, the same step asks this lane
// again, and the lane fetches the answer from Sail and returns it as the step's reply, billed like any step. A restart
// or deploy at any point finds the pointer and goes on. A step Sail fails, or doesn't answer within FLEX_GIVE_UP_MS,
// releases its credit and runs on the model's own provider instead.

import crypto from 'node:crypto'
import { getCurrentTools, type Api, type AssistantMessage, type Model, type ToolCall as AssistantToolCall, type TranscriptContext } from '@earendil-works/pi-ai'
import { convertResponsesMessages, convertResponsesTools } from '@earendil-works/pi-ai/api/openai-responses-shared'
import type { Lane, Price } from './step.ts'
import { SERVED_BY } from './step.ts'
import { DEFAULT_MAX_OUTPUT_TOKENS, FLEX_GIVE_UP_MS, FLEX_LANE, flexKey, flexListPrice, flexModelId, inferenceRefusal, SAIL_MODELS, SailError, sailCost, type FlexStep, type Sail, type SailResponse } from './sail.ts'
import { managedPrice } from './owners.ts'
import type { State } from './state.ts'
import type { StateView } from './state-access.ts'

/** Flexible steps one owner may have waiting at once; more run on the model's own provider. */
export const MAX_FLEX_STEPS = 32

/** Set on a reply a flexible step answered, so its usage and run say so (src/usage.ts, src/runs.ts). */
export const FLEX_MARK = 'languidFlex'

export interface FlexDeps {
  agent: string
  owner: string
  /** The agent's Background runs setting is Flexible. */
  on(): boolean
  /**
   * Who runs the model at flex for this owner: their own Sail key (a `sail` model; nothing reserved or charged), or
   * Languid's (a model Languid's credit pays for, when the service offers that). Undefined: nobody.
   */
  client(model: { provider: string; id: string }): { sail: Pick<Sail, 'submit' | 'fetch'>; ownKey: boolean } | undefined
  peek(): StateView
  /** Read the state, change it and save it. */
  update(fn: (state: State) => void): void
  /** Bill a finished answer as the step it is (src/owners.ts meteredModels): credit, usage, the run's tally, the meter. */
  bill(model: Model<Api>, message: AssistantMessage, options: Record<string, unknown>, ownKey: boolean): Promise<AssistantMessage>
  log(message: string): void
  now?(): number
}

/** What the owner pays per million tokens on the flex lane: Sail's flex list price plus `markup`. */
export function flexPrice(model: { provider: string; id: string }, markup: number): Price | undefined {
  const p = flexListPrice(model)
  return p && { input: p.input * (1 + markup), cacheRead: p.cacheRead * (1 + markup), output: p.output * (1 + markup) }
}

/** Waiting flexible steps of an agent's thread. */
export function flexWaiting(state: StateView, agent: string, thread: string): FlexStep[] {
  return Object.values(state.flexSteps ?? {}).filter((f) => f.agent === agent && f.thread === thread)
}

/** A step's context as a Sail Responses request: the transcript and tools pi would send an OpenAI Responses model. */
export function responsesBody(model: Model<Api>, sailId: string, context: TranscriptContext, maxTokens: number): Record<string, unknown> {
  const target = { ...model, id: sailId, provider: 'sail', api: 'openai-responses', input: model.input ?? ['text'] } as Model<Api>
  const input = convertResponsesMessages(target, context, new Set(), { supportsMidConvoSystemMessages: false })
  const tools = getCurrentTools(context.messages)
  return { model: sailId, input, ...(tools.length ? { tools: convertResponsesTools(tools, {}) } : {}), max_output_tokens: maxTokens }
}

/** Sail's finished Responses call as the step's reply, priced at Sail's flex list price (what it cost Languid). */
export function replyOf(model: Model<Api>, sailId: string, j: SailResponse, now = Date.now()): AssistantMessage {
  const content: AssistantMessage['content'] = []
  for (const item of Array.isArray(j?.output) ? j.output : []) {
    if (item?.type === 'reasoning') {
      const text = [...(item.summary ?? []), ...(item.content ?? [])].map((s) => (typeof s?.text === 'string' ? s.text : '')).join('')
      if (text) content.push({ type: 'thinking', thinking: text })
    } else if (item?.type === 'message' && Array.isArray(item.content)) {
      for (const c of item.content) if (c?.type === 'output_text' && typeof c.text === 'string' && c.text) content.push({ type: 'text', text: c.text })
    } else if (item?.type === 'function_call' && typeof item.name === 'string') {
      let args: AssistantToolCall['arguments'] = {}
      try {
        const parsed = JSON.parse(typeof item.arguments === 'string' && item.arguments ? item.arguments : '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed
      } catch {
        // Unreadable arguments: run with none, so validation says what's missing.
      }
      content.push({ type: 'toolCall', id: String(item.call_id ?? item.id ?? crypto.randomUUID()), name: item.name, arguments: args })
    }
  }
  const u = j?.usage ?? {}
  const inputTokens = Number(u.input_tokens) || 0
  const cached = Math.min(Number(u.input_tokens_details?.cached_tokens) || 0, inputTokens)
  const output = Number(u.output_tokens) || 0
  const p = SAIL_MODELS[sailId]?.flex ?? [0, 0, 0]
  const cost = { input: ((inputTokens - cached) * p[0]) / 1e6, cacheRead: (cached * p[1]) / 1e6, output: (output * p[2]) / 1e6, cacheWrite: 0, total: sailCost(sailId, 'flex', { inputTokens, cachedTokens: cached, outputTokens: output }) }
  const calls = content.some((c) => c.type === 'toolCall')
  return {
    role: 'assistant',
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: inputTokens - cached, output, cacheRead: cached, cacheWrite: 0, totalTokens: inputTokens + output, cost },
    stopReason: j?.status === 'incomplete' ? 'length' : calls ? 'toolUse' : 'stop',
    ...(typeof j?.id === 'string' ? { responseId: j.id } : {}),
    timestamp: now,
  } as AssistantMessage
}

const deferredReply = (model: Model<Api>, sailId: string, id: string, now: number): AssistantMessage =>
  ({
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'deferred',
    deferred: { provider: 'sail', modelId: sailId, api: 'openai-responses', id },
    timestamp: now,
  }) as unknown as AssistantMessage

const DONE = new Set(['completed', 'incomplete'])
const WAITING = new Set(['queued', 'in_progress'])

/** The flex lane for one agent. `direct` answers a step the flex lane can't (Sail refused it, failed or ran out of time). */
export function flexLane(deps: FlexDeps, direct: Lane, markup: number): Lane {
  const now = () => deps.now?.() ?? Date.now()
  return {
    id: FLEX_LANE,
    background: true,
    price: (model) => (deps.on() && deps.client(model) ? flexPrice(model, markup) : undefined),
    stream(model, context, options, step) {
      const viaDirect = async (): Promise<AssistantMessage> => {
        const m = (await direct.stream(model, context, options, step).result()) as AssistantMessage & Record<string, unknown>
        if (m && typeof m === 'object') m[SERVED_BY] = direct.id
        return m
      }
      const sailId = flexModelId(model)
      const via = deps.client(model)
      if (!step || !sailId || !via) return { result: viaDirect }
      const n = Array.isArray(context?.messages) ? context.messages.length : 0
      const key = flexKey(deps.agent, step.thread, n)
      const drop = (why: string) => {
        deps.update((s) => {
          if (s.flexSteps) delete s.flexSteps[key]
        })
        deps.log(`flex step ${deps.agent} ${step.thread} dropped (${why}): running it on ${model.provider}`)
      }
      const poll = async (f: FlexStep): Promise<AssistantMessage> => {
        const age = now() - Date.parse(f.at)
        let j: SailResponse
        try {
          j = await via.sail.fetch(f.sail)
        } catch (e) {
          if (e instanceof SailError && e.status === 404) {
            drop('gone at Sail')
            return viaDirect()
          }
          if (age < FLEX_GIVE_UP_MS) return deferredReply(model, sailId, f.sail, now())
          drop(`no answer: ${e instanceof Error ? e.message : String(e)}`)
          return viaDirect()
        }
        const status = typeof j?.status === 'string' ? j.status : 'failed'
        if (DONE.has(status)) {
          // Released before billing: the reservation would otherwise count against the charge that replaces it.
          deps.update((s) => {
            if (s.flexSteps) delete s.flexSteps[key]
          })
          const reply = replyOf(model, sailId, j, now()) as AssistantMessage & Record<string, unknown>
          reply[FLEX_MARK] = true
          return deps.bill(model, reply, options as Record<string, unknown>, !!f.ownKey)
        }
        if (WAITING.has(status) && age < FLEX_GIVE_UP_MS) {
          if (f.ready) deps.update((s) => {
            const x = s.flexSteps?.[key]
            if (x) {
              delete x.ready
              delete x.readyAt
            }
          })
          return deferredReply(model, sailId, f.sail, now())
        }
        drop(WAITING.has(status) ? 'no answer within the hour and a half' : `Sail said ${status}`)
        return viaDirect()
      }
      const submit = async (): Promise<AssistantMessage> => {
        const view = deps.peek()
        if (Object.values(view.flexSteps ?? {}).filter((f) => f.owner === deps.owner).length >= MAX_FLEX_STEPS) return viaDirect()
        const maxTokens = typeof options?.maxTokens === 'number' ? options.maxTokens : DEFAULT_MAX_OUTPUT_TOKENS
        let body: Record<string, unknown>
        try {
          body = responsesBody(model, sailId, context, maxTokens)
        } catch (e) {
          deps.log(`flex step ${deps.agent} ${step.thread}: can't build the request (${e instanceof Error ? e.message : String(e)})`)
          return viaDirect()
        }
        // Worst case: every character a token's worth of a third, and all of the output. Nothing on the owner's own key.
        const reservedUsd = via.ownKey ? 0 : managedPrice(sailCost(sailId, 'flex', { inputTokens: Math.ceil(JSON.stringify(body).length / 3), cachedTokens: 0, outputTokens: maxTokens }))
        if (!via.ownKey && inferenceRefusal(view, deps.owner, reservedUsd)) return viaDirect()
        const idem = crypto.createHash('sha256').update(`languid-flex\n${deps.agent}\n${key}`).digest('hex')
        let r: { id: string; status: string }
        try {
          r = await via.sail.submit(body, 'flex', idem)
        } catch (e) {
          deps.log(`flex step ${deps.agent} ${step.thread}: Sail refused it (${e instanceof Error ? e.message : String(e)})`)
          return viaDirect()
        }
        deps.update((s) => {
          ;(s.flexSteps ??= {})[key] = { owner: deps.owner, agent: deps.agent, thread: step.thread, step: n, model: sailId, sail: r.id, at: new Date(now()).toISOString(), reservedUsd, ...(via.ownKey ? { ownKey: true as const } : {}) }
        })
        deps.log(`flex step ${deps.agent} ${step.thread} submitted to Sail (${sailId})`)
        return deferredReply(model, sailId, r.id, now())
      }
      const waiting = deps.peek().flexSteps?.[key]
      let answer: Promise<AssistantMessage> | undefined
      return { result: () => (answer ??= waiting ? poll(waiting) : submit()) }
    },
  }
}
