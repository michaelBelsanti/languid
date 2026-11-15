// Harness: runs an agent headlessly on pi-agent-core, over an AgentStore.
//
// pi-agent-core owns the loop (one model call per turn, tool execution,
// steering, abort). The store owns the state:
//   - prepareRequest rebuilds the whole transcript from records before every
//     model call, compacting the thread first when it nears the model's
//     context window (see src/compaction.ts).
//   - message_end listeners persist each user turn, assistant turn (plus one
//     tool.call record per call) and tool result. Agent listeners are awaited,
//     so a call's record exists before the call runs.
// pi-agent-core's in-memory transcript is only scratch.

import { Agent, type AgentEvent, type AgentTool } from '@earendil-works/pi-agent-core'
import { createInitialSystemMessage, type AssistantMessage, type Model, type Models } from '@earendil-works/pi-ai'
import type { Session } from './atproto/xrpc.ts'
import {
  chunkBudget,
  compactionSettings,
  estimateContext,
  findCut,
  serializeChunks,
  SUMMARY_SYSTEM_PROMPT,
  SUMMARY_TOKENS,
  summaryMaxTokens,
  summaryPrompt,
  type CompactionSettings,
} from './compaction.ts'
import { NSID, now, type Summary } from './records.ts'
import type { AgentEntry, State } from './state.ts'
import { AgentStore, type SessionOptions, type StoreHooks } from './store.ts'
import { takesLock, TOOL_SPECS } from './tools.ts'

export type HarnessHooks = StoreHooks & {
  onTextDelta?: (delta: string) => void
  onThinkingDelta?: (delta: string) => void
}

const MAX_TURNS_PER_RUN = 40

export interface CompactOptions {
  /** Compact even below the threshold (manual), keeping only the latest turn. */
  force?: boolean
  trigger?: Summary['trigger']
  /** Extra focus for the summary. */
  instructions?: string
  signal?: AbortSignal
  /** The window of the model the client runs turns on, when that isn't the agent's (local inference). */
  contextWindow?: number
}

export interface CompactResult {
  compacted: boolean
  /** Why nothing was compacted. */
  reason?: string
  summary?: string
  tokensBefore: number
  tokensAfter: number
}

export class Harness extends AgentStore {
  models: Models
  declare hooks: HarnessHooks
  private _agent?: Agent
  /** Thread the agent is currently running in. */
  thread?: string
  private lastAssistant?: AssistantMessage
  /** Session options for the current run (e.g. the computer it works on). */
  runOptions: SessionOptions = {}
  private turns = 0
  /** In-flight compaction per thread, so concurrent requests don't summarize twice. */
  private compacting = new Map<string, Promise<CompactResult>>()

  constructor(state: State, entry: AgentEntry, session: Session, models: Models, hooks: HarnessHooks = {}) {
    super(state, entry, session, hooks)
    this.models = models
  }

  override async load() {
    await super.load()
    this._agent = undefined
  }

  /** The pi-agent-core Agent, built on first use (so loading works even if the model isn't available). */
  get agent(): Agent {
    this._agent ??= this.buildAgent()
    return this._agent
  }

  model(): Model<any> {
    const m = this.models.getModel(this.config.provider as any, this.config.model)
    if (!m) throw new Error(`Unknown model ${this.config.provider}/${this.config.model}`)
    return m
  }

  override async setModel(provider: string, model: string) {
    if (!this.models.getModel(provider as any, model)) throw new Error(`Unknown model ${provider}/${model}`)
    await super.setModel(provider, model)
    if (this._agent) this._agent.state.model = this.model()
  }

  private buildAgent(): Agent {
    const agent = new Agent({
      initialState: { model: this.model(), tools: this.agentTools(), messages: [] },
      streamFn: this.models.streamSimple.bind(this.models),
      toolExecution: 'parallel',
      prepareRequest: async ({ context }, signal) => {
        if (!this.thread) throw new Error('no thread selected')
        await this.compactIfNeeded(this.thread, signal)
        return { context: { ...context, messages: this.compileTranscript(this.thread, undefined, this.runOptions) } }
      },
      beforeToolCall: async ({ toolCall }) => {
        const reason = await this.checkToolCall(toolCall.id, toolCall.name)
        return reason ? { block: true, reason } : undefined
      },
      finishTurn: async ({ message }) => {
        if (message.stopReason === 'error' || message.stopReason === 'aborted') return
        if (++this.turns >= MAX_TURNS_PER_RUN) return { action: 'end' as const }
      },
    })
    agent.subscribe((event) => this.onEvent(event))
    return agent
  }

  private agentTools(): AgentTool<any>[] {
    return TOOL_SPECS.map((spec) => ({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      parameters: spec.parameters as any,
      // Block edits must not interleave; machine tools and xrpc scripts may run in parallel.
      executionMode: takesLock(spec) ? ('sequential' as const) : ('parallel' as const),
      execute: async (toolCallId: string, params: any, signal?: AbortSignal) => {
        const r = await this.executeTool(spec.name, toolCallId, params, signal)
        const content = r.content?.length ? (r.content as any[]) : [{ type: 'text' as const, text: r.text }]
        return { content, details: r.details ?? { machine: r.machine }, isError: r.isError }
      },
    }))
  }

  override compactionSettings(contextWindow?: number): CompactionSettings | undefined {
    try {
      return compactionSettings(this.config, this.model(), contextWindow)
    } catch {
      return undefined // unknown model: no limits to enforce
    }
  }

  /**
   * Estimated tokens of the thread's next request. Uses the larger of a chars/4 estimate and the
   * provider's own count from the latest assistant turn (plus anything after it), when that turn
   * came after the latest summary (earlier counts include messages since compacted away).
   */
  contextTokens(thread: string): number {
    const transcript = this.compileTranscript(thread)
    const estimate = estimateContext(transcript)
    const since = Date.parse(this.latestSummary(thread)?.value.createdAt ?? '1970-01-01')
    for (let i = transcript.length - 1; i > 0; i--) {
      const m = transcript[i] as any
      if (m.role !== 'assistant') continue
      if (m.timestamp <= since || !m.usage?.totalTokens) break
      return Math.max(estimate, m.usage.totalTokens + estimateContext(transcript.slice(i + 1)))
    }
    return estimate
  }

  /** Compact the thread if its next request would be over the threshold. */
  async compactIfNeeded(thread: string, signal?: AbortSignal, contextWindow?: number): Promise<CompactResult | undefined> {
    const limits = this.compactionSettings(contextWindow)
    if (!limits || this.contextTokens(thread) <= limits.threshold) return undefined
    return this.compact(thread, { trigger: 'threshold', signal, contextWindow })
  }

  /**
   * Summarize the thread's older messages into an ai.languid.conversation.summary record, using the
   * agent's own model. The summary folds in the previous one; spans too big for one request are
   * summarized in several passes. Messages are kept; only the compiled context changes.
   */
  compact(thread: string, opts: CompactOptions = {}): Promise<CompactResult> {
    const running = this.compacting.get(thread)
    if (running) return running
    const p = this.doCompact(thread, opts).finally(() => this.compacting.delete(thread))
    this.compacting.set(thread, p)
    return p
  }

  private async doCompact(thread: string, opts: CompactOptions): Promise<CompactResult> {
    const model = this.model()
    const limits = compactionSettings(this.config, model, opts.contextWindow)
    const tokensBefore = this.contextTokens(thread)
    const live = this.liveMessages(thread)
    const groups = live.map((m) => this.compileRecord(m))
    // Keep at most half the room the system prompt (blocks, tools) and a summary leave under the threshold,
    // so the compacted context fits with space to grow.
    const fixed = estimateContext(this.compileTranscript(thread).slice(0, 1)) + SUMMARY_TOKENS
    const keep = Math.max(0, Math.min(limits.keepRecent, Math.floor((limits.threshold - fixed) / 2)))
    const cut = findCut(
      groups.map((g) => estimateContext(g)),
      live.map((m) => m.value.role),
      keep,
      opts.force,
    )
    if (cut <= 0) return { compacted: false, reason: 'nothing old enough to summarize', tokensBefore, tokensAfter: tokensBefore }

    const previous = this.latestSummary(thread)?.value
    let summary = previous?.summary
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    for (const chunk of serializeChunks(groups.slice(0, cut), chunkBudget(model))) {
      const res = await this.models
        .streamSimple(
          model,
          {
            messages: [
              createInitialSystemMessage(SUMMARY_SYSTEM_PROMPT, [])!,
              { role: 'user', content: summaryPrompt(chunk, summary, opts.instructions), timestamp: Date.now() },
            ],
          } as any,
          { maxTokens: summaryMaxTokens(model), signal: opts.signal } as any,
        )
        .result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`compaction failed: ${res.errorMessage ?? res.stopReason}`)
      if (res.stopReason === 'length') throw new Error('compaction failed: the summary hit the output limit')
      const text = res.content.filter((c) => c.type === 'text').map((c: any) => c.text).join('\n').trim()
      if (!text) throw new Error('compaction failed: the model returned no summary')
      summary = text
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) usage[k] += res.usage?.[k] ?? 0
    }

    const rec = await this.create<Summary>(NSID.summary, {
      thread,
      firstKept: live[cut].rkey,
      summary: summary!,
      messageCount: (previous?.messageCount ?? 0) + cut,
      tokensBefore,
      trigger: opts.trigger ?? (opts.force ? 'manual' : 'threshold'),
      provider: model.provider,
      model: model.id,
      usage,
      createdAt: now(),
    })
    this.summaries.push(rec)
    return { compacted: true, summary: summary!, tokensBefore, tokensAfter: estimateContext(this.compileTranscript(thread)) }
  }

  /** Send a user message and run until the agent stops. Throws if the model call fails. */
  async prompt(thread: string, text: string, session: SessionOptions = {}) {
    this.requireComputer(session.computer)
    this.runOptions = session
    this.thread = thread
    this.turns = 0
    this.lastAssistant = undefined
    this.agent.state.model = this.model()
    await this.agent.prompt({ role: 'user', content: text, timestamp: Date.now() })
    const last = this.lastAssistant as AssistantMessage | undefined
    if (last && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
      throw new Error(`model ${last.stopReason}: ${last.errorMessage ?? 'unknown error'}`)
    }
  }

  /** Inject a user message into the running agent after its current tool round. */
  steer(text: string) {
    this.agent.steer({ role: 'user', content: text, timestamp: Date.now() })
  }

  abort() {
    this.agent.abort()
  }

  get running() {
    return !!this._agent?.state.isStreaming
  }

  private async onEvent(event: AgentEvent) {
    if (event.type === 'message_update') {
      const e = event.assistantMessageEvent
      if (e.type === 'text_delta') this.hooks.onTextDelta?.(e.delta)
      else if (e.type === 'thinking_delta') this.hooks.onThinkingDelta?.(e.delta)
      return
    }
    if (event.type !== 'message_end' || !this.thread) return
    const msg = event.message
    if (msg.role === 'user') await this.persistUser(this.thread, msg, this.runOptions.from)
    else if (msg.role === 'assistant') {
      this.lastAssistant = msg
      await this.persistAssistant(this.thread, msg, this.runOptions)
    } else if (msg.role === 'toolResult') await this.persistToolResult(this.thread, msg)
  }
}
