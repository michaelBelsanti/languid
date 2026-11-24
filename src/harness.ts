// Harness: runs an agent headlessly on pi-agent-core, over an AgentStore.
//
// Threads are the unit of concurrency: each thread's turn (ThreadTurn) has its own pi-agent-core
// Agent, and an agent's threads run at the same time over one shared store. pi-agent-core owns
// each loop (model calls, tool execution, abort). The store owns the state:
//   - user messages are records before a turn sees them. A turn runs while its thread is pending
//     (its transcript ends in a user message), so a message sent into a running thread is answered
//     by that turn: it's in the context of the next model request (steering), or, if it arrived
//     during the last one, the turn goes round again.
//   - prepareRequest rebuilds the whole transcript from records before every model call,
//     compacting the thread first when it nears the model's context window (see src/compaction.ts).
//   - message_end listeners persist each assistant turn (plus one tool.call record per call) and
//     tool result. Agent listeners are awaited, so a call's record exists before the call runs.
// pi-agent-core's in-memory transcript is only scratch.

import { Agent, type AgentEvent, type AgentTool, type ThinkingLevel } from '@earendil-works/pi-agent-core'
import { clampThinkingLevel, createInitialSystemMessage, normalizeContext, PI_ATTRIBUTION, type AssistantMessage, type Model, type Models, type Tool } from '@earendil-works/pi-ai'
import type { Session } from './atproto/xrpc.ts'
import {
  cachedSummaryPrompt,
  chunkBudget,
  compactionSettings,
  estimateContext,
  findCut,
  messageOpening,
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
import { strictModels } from './strict-tools.ts'
import { visible } from './policy.ts'
import { CALL_INTENTION_GUIDANCE, HELPER_EXCLUDED, MAINTAINER_TOOLS, METHOD_TOOLS, takesLock, threadToolSpecs, TOOL_SPECS, withIntention } from './tools.ts'

export type HarnessHooks = StoreHooks & {
  onTextDelta?: (delta: string) => void
  onThinkingDelta?: (delta: string) => void
  /** A model call failed in a way that usually passes (overloaded, rate limited, 5xx, network); it's tried again after `waitMs`. */
  onRetry?: (attempt: number, error: string, waitMs: number) => void
  /** Before each model request: write the messages the owner queued during the run, so the request sees them. */
  beforeRequest?: () => Promise<void>
}

const MAX_TURNS_PER_RUN = 40

/** Waits before each retry of a model call that failed in passing: about a minute and a half in all. */
export const RETRY_WAITS_MS = [2_000, 8_000, 20_000, 60_000]

/** Whether a model error is one that usually passes on its own, so the call is worth trying again. */
export function isTransientModelError(message: string | undefined): boolean {
  return /overload|rate.?limit|too many requests|\b429\b|\b5\d\d\b|server error|internal error|bad gateway|service unavailable|temporarily|try again|timed? ?out|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|socket hang up|network|fetch failed/i.test(message ?? '')
}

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
  /** How the summary was asked for: after the thread's own context (cache-friendly), or from a text transcript. */
  via?: 'context' | 'transcript'
}

/** Room for the request asking for the summary, on top of the thread's context and the summary itself. */
const SUMMARY_REQUEST_TOKENS = 2_000

/** How hard a model that can reason does, when neither the thread nor the agent says. */
export const DEFAULT_REASONING = 'medium'

/** A summary just written, for the service's ops log. Counts only, never content. */
export interface CompactionEvent {
  thread: string
  trigger: Summary['trigger']
  via: 'context' | 'transcript'
  provider: string
  model: string
  tokensBefore: number
  tokensAfter: number
  /** Messages newly summarized. */
  messages: number
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

export class Harness extends AgentStore {
  models: Models
  /** Told of each summary written (the service logs it to ops). */
  onCompacted?: (e: CompactionEvent) => void
  declare hooks: HarnessHooks
  /** Each thread's turn loop, made on first use. */
  private turns = new Map<string, ThreadTurn>()
  /** In-flight compaction per thread, so concurrent requests don't summarize twice. */
  private compacting = new Map<string, Promise<CompactResult>>()
  /** Each thread's notices, held for the turn that answers its latest user message. */
  private notices = new Map<string, { at: string; notes: string[] }>()

  /**
   * The notices of the turn answering the thread's latest user message: taken (and so marked told)
   * when that turn starts, then the same for each of its requests, and gone once a newer message
   * starts another turn.
   */
  async turnNotices(thread: string): Promise<string[]> {
    const at = this.liveMessages(thread).findLast((m) => m.value.role === 'user')?.rkey ?? ''
    const held = this.notices.get(thread)
    if (held && held.at === at) return held.notes
    const notes = await this.takeNotices()
    this.notices.set(thread, { at, notes })
    return notes
  }

  constructor(state: State, entry: AgentEntry, session: Session, models: Models, hooks: HarnessHooks = {}) {
    super(state, entry, session, hooks)
    // Tools go strict where the provider can take them (strict-tools.ts).
    this.models = strictModels(models)
  }

  override async load() {
    await super.load()
    // Idle turns are rebuilt on next use; a running one keeps going.
    for (const [thread, t] of this.turns) if (!t.running) this.turns.delete(thread)
  }

  override async deleteThread(rkey: string) {
    await super.deleteThread(rkey)
    this.turns.delete(rkey)
    this.notices.delete(rkey)
  }

  /** The thread's turn loop. */
  turn(thread: string): ThreadTurn {
    let t = this.turns.get(thread)
    if (!t) this.turns.set(thread, (t = new ThreadTurn(this, thread)))
    return t
  }

  /**
   * How hard a turn's model reasons: the thread's level if it has its own model, else the agent's,
   * clamped to what the model supports. Off for models that don't reason; Medium when nothing is set.
   */
  reasoning(thread?: string): ThinkingLevel {
    const model = this.model(thread)
    if (!model.reasoning) return 'off'
    const own = thread === undefined ? undefined : this.threads.find((t) => t.rkey === thread)?.value.model
    const usesOwn = own && this.models.getModel(own.provider as any, own.id)
    const level = (usesOwn ? own.reasoning : undefined) ?? this.config.reasoning ?? DEFAULT_REASONING
    return clampThinkingLevel(model, level as any) as ThinkingLevel
  }

  /** The model a turn uses: the thread's own, if it has one the catalog knows, else the agent's. */
  model(thread?: string): Model<any> {
    const own = thread === undefined ? undefined : this.threads.find((t) => t.rkey === thread)?.value.model
    const picked = own && this.models.getModel(own.provider as any, own.id)
    if (picked) return picked
    const m = this.models.getModel(this.config.provider as any, this.config.model)
    if (!m) throw new Error(`Unknown model ${this.config.provider}/${this.config.model}`)
    return m
  }

  override async setModel(provider: string, model: string) {
    if (!this.models.getModel(provider as any, model)) throw new Error(`Unknown model ${provider}/${model}`)
    await super.setModel(provider, model)
    // Running turns pick the new model up at their next step.
  }

  /** Use the same thread-specific tool catalog for the model prompt and runtime validation. */
  override compileTranscript(thread: string, tools: Tool[] = this.agentTools(thread), session: SessionOptions = {}) {
    // AgentTool also carries execute callbacks: only the serializable definition belongs in context.
    return super.compileTranscript(thread, tools.map(({ name, description, parameters }) => ({ name, description, parameters })), session)
  }

  /** The tools a turn in `thread` is offered; without a thread, every tool. Discord tools only where they apply (threadToolSpecs). */
  agentTools(thread?: string): AgentTool<any>[] {
    const all = thread === undefined ? TOOL_SPECS : threadToolSpecs(this.messenger?.reach?.(this.entry.name, thread) ?? { bot: false, discordThread: false })
    // The feedback inbox and ops log only for the maintainer's own agents (the service gives their harness them).
    let specs = all.filter((s) => !MAINTAINER_TOOLS.has(s.name) || (s.name === 'ops_log' ? !!this.feedback?.opsLog : s.name === 'ops_issue' ? !!this.feedback?.issues : !!this.feedback?.inbox))
    // Helpers get fewer tools (docs/agents.md).
    const excluded = thread === undefined ? undefined : this.excludedTools(thread)
    if (excluded) specs = specs.filter((s) => !excluded.has(s.name))
    // Desktop tools only when one of the agent's computers has desktop control.
    if (!this.hasDesktop()) specs = specs.filter((s) => !s.desktop)
    // web_search, web_fetch and notify only where the service provides them and the policy shows their method.
    specs = specs.filter((s) => {
      const nsid = METHOD_TOOLS[s.name]
      if (!nsid) return true
      if (!(s.name === 'notify' ? this.notifyHost : this.webHost)) return false
      return visible(this.policy(), nsid, { collection: false, repos: ['network'] })
    })
    const mcp = thread === undefined || !this.mcp ? [] : this.mcp.specs().filter((t) => !excluded?.has(t.name))
    return [...specs.map((spec) => ({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      parameters: spec.parameters as any,
      // Block edits must not interleave; computer tools and xrpc scripts may run in parallel.
      executionMode: takesLock(spec) ? ('sequential' as const) : ('parallel' as const),
      execute: async (toolCallId: string, params: any, signal?: AbortSignal) => {
        const r = await this.executeTool(spec.name, toolCallId, params, signal)
        const content = r.content?.length ? (r.content as any[]) : [{ type: 'text' as const, text: r.text }]
        return { content, details: r.details ?? { computer: r.computer }, isError: r.isError }
      },
    })),
    // MCP tools (src/mcp-host.ts): call_intention first and required, like every other tool.
    ...mcp.map((t) => ({
      name: t.name,
      label: t.name,
      description: `${CALL_INTENTION_GUIDANCE} ${t.description}`,
      parameters: withIntention(t.parameters) as any,
      executionMode: 'parallel' as const,
      execute: async (toolCallId: string, params: any, signal?: AbortSignal) => {
        const r = await this.executeTool(t.name, toolCallId, params, signal)
        const content = r.content?.length ? (r.content as any[]) : [{ type: 'text' as const, text: r.text }]
        return { content, details: {}, isError: r.isError }
      },
    }))]
  }

  /** Read the agent's MCP servers' tools before a turn (cached on the host; never fails the turn). */
  async prepareMcp() {
    try {
      await this.mcp?.prepare()
    } catch (e: any) {
      console.error(`${this.entry.name}: MCP tools not read: ${e?.message ?? e}`)
    }
  }

  /** Limits for the model the thread runs on (its own, else the agent's): a thread can have its own model. */
  override compactionSettings(contextWindow?: number, thread?: string): CompactionSettings | undefined {
    try {
      return compactionSettings(this.config, this.model(thread), contextWindow)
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
    const limits = this.compactionSettings(contextWindow, thread)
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
    const model = this.model(thread)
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
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    const add = (u?: Partial<typeof usage>) => {
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) usage[k] += u?.[k] ?? 0
    }
    // First, the cache-friendly way: the thread's context as its turns send it, then the request.
    // It's skipped when the thread is too big for the model to take whole (the overflow case), or when
    // a client runs the turns on its own model (a different cache entirely).
    let summary: string | undefined
    let via: CompactResult['via'] = 'transcript'
    const window = model.contextWindow || 128_000
    if (opts.trigger !== 'overflow' && !opts.contextWindow && tokensBefore + summaryMaxTokens(model) + SUMMARY_REQUEST_TOKENS <= window) {
      const first = live[cut]
      const said = first.value.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n').trim()
      const opening = said ? (said.length > 300 ? `${said.slice(0, 300)}…` : said) : messageOpening(groups[cut])
      summary = await this.summarizeInContext(thread, model, { role: first.value.role, at: first.value.createdAt, opening }, !!previous, opts, add)
      if (summary) via = 'context'
    }
    if (!summary) {
      summary = previous?.summary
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
        add(res.usage)
      }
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
    const tokensAfter = estimateContext(this.compileTranscript(thread))
    try {
      this.onCompacted?.({ thread, trigger: rec.value.trigger, via, provider: model.provider, model: model.id, tokensBefore, tokensAfter, messages: cut, usage })
    } catch {}
    return { compacted: true, summary: summary!, tokensBefore, tokensAfter, via }
  }

  /**
   * The summary request as the thread's next turn: the same system prompt, tool declarations,
   * messages, session and reasoning level the turns send (so the provider reads it all from its
   * prompt cache), then one more user message asking for the summary of everything before
   * `firstKept`. No tools run. Undefined when the model didn't return a usable summary (it called a
   * tool, ran out of room, failed): the caller falls back to the transcript way.
   */
  async summarizeInContext(
    thread: string,
    model: Model<any>,
    firstKept: Parameters<typeof cachedSummaryPrompt>[0],
    hasPrevious: boolean,
    opts: CompactOptions,
    addUsage: (u?: AssistantMessage['usage']) => void = () => {},
  ): Promise<string | undefined> {
    await this.loadImages(thread)
    const messages = this.summaryRequestMessages(thread, firstKept, hasPrevious, opts.instructions)
    const level = this.reasoning(thread)
    let res: AssistantMessage
    try {
      res = await this.models
        .streamSimple(model, normalizeContext({ messages } as any), { reasoning: level === 'off' ? undefined : level, identity: { attribution: PI_ATTRIBUTION }, signal: opts.signal } as any)
        .result()
    } catch (e) {
      if (opts.signal?.aborted) throw e
      return undefined
    }
    addUsage(res.usage)
    if (res.stopReason === 'aborted' && opts.signal?.aborted) throw new Error('compaction failed: aborted')
    if (res.stopReason !== 'stop' || res.content.some((c) => c.type === 'toolCall')) return undefined
    const text = res.content.filter((c) => c.type === 'text').map((c: any) => c.text).join('\n').trim()
    return text || undefined
  }

  /** The messages of a cache-friendly summary request: the turn's own transcript, then the ask. */
  summaryRequestMessages(thread: string, firstKept: Parameters<typeof cachedSummaryPrompt>[0], hasPrevious: boolean, instructions?: string) {
    // The options of the thread's latest run (its computer, its sender), so the system prompt matches what was cached.
    const session = this.turns.get(thread)?.options ?? {}
    return [
      ...this.compileTranscript(thread, undefined, session),
      { role: 'user' as const, content: cachedSummaryPrompt(firstKept, hasPrevious, instructions), timestamp: Date.now() },
    ]
  }

  /** Record a user message and run the thread until it's answered. Throws if the model call fails. */
  async prompt(thread: string, text: string, session: SessionOptions = {}) {
    this.requireComputer(session.computer)
    await this.persistUser(thread, { role: 'user', content: text, timestamp: Date.now() }, session.from)
    await this.turn(thread).run(session)
  }

  /**
   * Send a message into a thread, running or not. A running turn answers it: its next model request
   * sees it (it waits for this write first), or it goes round again if the message came too late.
   */
  steer(thread: string, text: string, from?: SessionOptions['from']) {
    const write = this.persistUser(thread, { role: 'user', content: text, timestamp: Date.now() }, from)
    this.turn(thread).track(write)
    return write
  }

  /** Stop one thread's turn, or every running turn. */
  abort(thread?: string) {
    if (thread) this.turns.get(thread)?.abort()
    else for (const t of this.turns.values()) t.abort()
  }

  get running() {
    return [...this.turns.values()].some((t) => t.running)
  }

  /** When the thread's latest model request started (ms since epoch), while this process has seen one. */
  lastRequestAt(thread: string): number | undefined {
    return this.turns.get(thread)?.requestAt
  }

  /** Whether a turn is running in the thread. */
  turnRunning(thread: string): boolean {
    return this.turns.get(thread)?.running ?? false
  }
}

/**
 * One thread's turn loop: a pi-agent-core Agent of its own over the agent's shared store, so an
 * agent's threads run at the same time. A thread runs one turn at a time.
 */
export class ThreadTurn {
  readonly thread: string
  private h: Harness
  private _agent?: Agent
  /** Hooks for this thread's events, over the agent-wide ones; the service's runs set them. */
  hooks: HarnessHooks = {}
  /** Session options for the current run (e.g. the computer it works on, who sent it). */
  options: SessionOptions = {}
  private steps = 0
  private lastAssistant?: AssistantMessage
  /** When the latest model request started (ms). */
  requestAt?: number
  /** The rkey of the newest message record in the latest request's context. */
  private contextEnd?: string
  /** Writes into this thread that the next model request must see. */
  private writes = new Set<Promise<unknown>>()
  private active = false

  constructor(h: Harness, thread: string) {
    this.h = h
    this.thread = thread
  }

  /** The pi-agent-core Agent, built on first use (so loading works even if the model isn't available). */
  get agent(): Agent {
    this._agent ??= this.buildAgent()
    return this._agent
  }

  get running() {
    return this.active
  }

  /** Hold the next model request until this write lands (see Harness.steer). */
  track(write: Promise<unknown>) {
    const p = write.catch(() => {})
    this.writes.add(p)
    void p.finally(() => this.writes.delete(p))
  }

  abort() {
    this.aborted = true
    this._agent?.abort()
  }

  private aborted = false
  /** Test hook: how long to wait before each retry. */
  retryWaits = RETRY_WAITS_MS

  /**
   * Run while the thread is pending: answer its latest user message, and any that arrive meanwhile.
   * Returns whether it stopped because the thread was answered (false: it hit its step limit).
   * Throws if a model call fails or is aborted; a message it hadn't answered stays pending.
   * With `resume`, it also goes on from a reply whose calls all have results but that nothing
   * answered yet (a run cut off by a restart, once its calls are closed).
   */
  async run(options: SessionOptions = {}, { resume = false }: { resume?: boolean } = {}): Promise<boolean> {
    if (this.active) throw new Error(`thread ${this.thread} already has a turn running`)
    this.h.requireComputer(options.computer)
    this.active = true
    this.options = options
    this.steps = 0
    this.aborted = false
    let failures = 0
    this.h.threadHooks.set(this.thread, this.hooks)
    // Which tools apply can change between turns (a Discord channel starts talking in this thread).
    await this.h.prepareMcp()
    if (this._agent) this._agent.state.tools = this.h.agentTools(this.thread)
    try {
      await this.deliver()
      const notices = await this.h.turnNotices(this.thread)
      if (notices.length) this.options = { ...options, notices }
      while (this.h.pending(this.thread) || (resume && this.h.canContinue(this.thread))) {
        resume = false
        if (this.steps >= MAX_TURNS_PER_RUN) return false
        this.lastAssistant = undefined
        this.agent.state.model = this.h.model(this.thread)
        this.agent.state.thinkingLevel = this.h.reasoning(this.thread)
        await this.h.loadImages(this.thread)
        this.agent.state.messages = this.h.compileMessages(this.thread)
        await this.agent.continue()
        const last = this.lastAssistant as AssistantMessage | undefined
        // A failure that usually passes (the provider overloaded, a rate limit, a dropped connection):
        // wait and ask again. The failed message isn't part of the thread, so it's still pending.
        if (last?.stopReason === 'error' && !this.aborted && isTransientModelError(last.errorMessage) && failures < this.retryWaits.length) {
          const wait = this.retryWaits[failures++]
          ;(this.h.hooksFor(this.thread) as HarnessHooks).onRetry?.(failures, last.errorMessage ?? 'unknown error', wait)
          for (const until = Date.now() + wait; Date.now() < until && !this.aborted; ) await new Promise((r) => setTimeout(r, Math.min(250, until - Date.now())))
          if (this.aborted) throw new Error('model aborted: the run was stopped')
          continue
        }
        if (last?.stopReason !== 'error') failures = 0
        if (last && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
          throw new Error(`model ${last.stopReason}: ${last.errorMessage ?? 'unknown error'}`)
        }
        if (!last) return false
        await this.deliver()
      }
      return true
    } finally {
      this.h.threadHooks.delete(this.thread)
      this.active = false
      // The transcript is rebuilt from records each time; don't hold an idle thread's copy.
      if (this._agent) this._agent.state.messages = []
    }
  }

  private async settle() {
    while (this.writes.size) await Promise.all([...this.writes])
  }

  /** Queued messages written, then every write the next request waits for. */
  private async deliver() {
    await this.hooks.beforeRequest?.()
    await this.settle()
  }

  private buildAgent(): Agent {
    const h = this.h
    const agent = new Agent({
      initialState: { model: h.model(this.thread), thinkingLevel: h.reasoning(this.thread), tools: h.agentTools(this.thread), messages: [] },
      streamFn: h.models.streamSimple.bind(h.models),
      toolExecution: 'parallel',
      prepareRequest: async ({ context }, signal) => {
        await this.deliver()
        await h.compactIfNeeded(this.thread, signal, this.options.contextWindow)
        const live = h.liveMessages(this.thread)
        // The provider caches this request's prompt from now: idle compaction counts its quiet from here.
        this.requestAt = Date.now()
        this.contextEnd = live.reduce<string | undefined>((max, m) => (max === undefined || m.rkey > max ? m.rkey : max), undefined)
        return { context: { ...context, messages: h.compileTranscript(this.thread, this.agent.state.tools, this.options) } }
      },
      beforeToolCall: async ({ toolCall }) => {
        const reason = await h.checkToolCall(toolCall.id, toolCall.name)
        return reason ? { block: true, reason } : undefined
      },
      finishTurn: async ({ message }) => {
        if (message.stopReason === 'error' || message.stopReason === 'aborted') return
        if (++this.steps >= MAX_TURNS_PER_RUN) return { action: 'end' as const }
      },
    })
    agent.subscribe((event) => this.onEvent(event))
    return agent
  }

  private async onEvent(event: AgentEvent) {
    const hooks = this.h.hooksFor(this.thread) as HarnessHooks
    if (event.type === 'message_update') {
      const e = event.assistantMessageEvent
      if (e.type === 'text_delta') hooks.onTextDelta?.(e.delta)
      else if (e.type === 'thinking_delta') hooks.onThinkingDelta?.(e.delta)
      return
    }
    if (event.type !== 'message_end') return
    // User messages are records before a turn sees them; only the agent's own output is written here.
    const msg = event.message
    if (msg.role === 'assistant') {
      this.lastAssistant = msg
      await this.h.persistAssistant(this.thread, msg, this.options, { contextEnd: this.contextEnd })
    } else if (msg.role === 'toolResult') await this.h.persistToolResult(this.thread, msg)
  }
}
