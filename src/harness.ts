// Harness: runs an agent headlessly over an AgentStore.
//
// Threads are the unit of concurrency: each thread's turn (ThreadTurn) has its own loop, and an
// agent's threads run at the same time over one shared store. Each model call is a step through a
// lane (src/step.ts), as Machine runs take theirs. The store owns the state:
//   - user messages are records before a turn sees them. A turn runs while its thread is pending
//     (its transcript ends in a user message), so a message sent into a running thread is answered
//     by that turn: it's in the context of the next model request (steering), or, if it arrived
//     during the last one, the turn goes round again.
//   - each step rebuilds the whole transcript from records before its model call,
//     compacting the thread first when it nears the model's context window (see src/compaction.ts).
//   - each reply is written (plus one tool.call record per call) before its calls run, and each
//     tool result once its call ends. Nothing is held in memory between steps but the records.

import { evalRun, isFake } from './eval-guard.ts'
import { COMPUTER_TOOLS, runsInEval } from './tool-effects.ts'
import { stubFor } from './tool-stubs.ts'
import { learnWindow, windowOf } from './model-windows.ts'
import { createHash } from 'node:crypto'
import type { AgentTool, ThinkingLevel } from '@earendil-works/pi-agent-core'
import { clampThinkingLevel, createInitialSystemMessage, normalizeContext, PI_ATTRIBUTION, validateToolArguments, type AssistantMessage, type Model, type Models, type Tool, type ToolCall, type ToolResultMessage } from '@earendil-works/pi-ai'
import { MANAGED_MARKUP } from './owners.ts'
import { REMOTE_OK } from './remote-steps.ts'
import { STEP_OPTION } from './meter.ts'
import { advance, directLane, StepError, type Lane } from './step.ts'
import { currentRun } from './runs.ts'
import { latencyOf } from './speed.ts'
import { withTextToolCall } from './text-tool-call.ts'
import { errorCause, explainToolError, FailureTally, invalidFields, REPEAT_STOP, REPEAT_WARN, repeatWarning, ToolLoopError, type FailureKind, type ToolFailure, type ToolLoop } from './tool-failures.ts'
import type { AgentSession } from './atproto/xrpc.ts'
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
import { NSID, now, type StrongRef, type Summary, type Wakeup } from './records.ts'
import type { SpaceRecord } from './atproto/space.ts'
import { machineTools, stepLimitMessage, toolEffect } from './machines.ts'
import { pendingWakeups } from './wakeups.ts'
import type { Policy } from './policy.ts'
import type { AgentEntry, State } from './state.ts'
import { AgentStore, type SessionOptions, type StoreHooks } from './store.ts'
import { strictModels } from './strict-tools.ts'
import { visible } from './policy.ts'
import { COLIBRI_INVITE_WINDOW, colibriInviteNote, offerColibri } from './colibri.ts'
import { ACCOUNT_TOOLS, CALL_INTENTION_GUIDANCE, COLIBRI_TOOLS, GROUP_TOOLS, INBOX_TOOLS, MAINTAINER_TOOLS, METHOD_TOOLS, specByName, takesLock, threadToolSpecs, TOOL_SPECS, withIntention } from './tools.ts'
import { describeRunError, isTransientModelError } from './run-error.ts'
import { dropped } from './dropped.ts'
import { noop } from './noop.ts'

export type HarnessHooks = StoreHooks & {
  onTextDelta?: (delta: string) => void
  onThinkingDelta?: (delta: string) => void
  /** The step's reply starts (again): text streamed before it is dropped. */
  onTextReset?: () => void
  /** A model call failed in a way that usually passes (overloaded, rate limited, 5xx, network); it's tried again after `waitMs`. */
  onRetry?: (attempt: number, error: string, waitMs: number) => void
  /** Before each model request: write the messages the owner queued during the run, so the request sees them. */
  beforeRequest?: () => Promise<void>
}

/** Waits before each retry of a model call that failed in passing: about seven and a half minutes in all. */
export const RETRY_WAITS_MS = [2_000, 8_000, 20_000, 60_000, 120_000, 240_000]

export { isConnectionError, isTransientModelError } from './run-error.ts'

/** What a failed run says to the person: a short plain label (src/run-error.ts). Raw codes such as UND_ERR_SOCKET stay in the logs. */
export function runFailureText(message: string | undefined): string {
  return describeRunError(message).label
}

/** The model refused the prompt as longer than its window ("prompt is too long: 79075 tokens > 65536 maximum"). */
export function isContextOverflow(message: string | undefined): boolean {
  // Anthropic ("prompt is too long"), OpenAI and vLLM/OpenRouter ("maximum context length is", context_length_exceeded),
  // Gemini ("input token count … exceeds the maximum"), Mistral ("too large for model with … maximum context length"),
  // Bedrock ("input is too long"), llama.cpp ("exceeds the available context size"), and the plainer ones.
  return /prompt is too long|input is too long|too long for (?:this|the) model|context_length_exceeded|maximum context length|context.?(?:length|window) (?:exceeded|of)|exceeds? (?:the )?(?:model'?s? )?(?:available )?(?:context|maximum)|too large for (?:the )?model|too many (?:input |prompt )?tokens|reduce the length of the (?:messages|prompt)/i.test(message ?? '')
}

/** The window a refusal names ("> 65536 maximum", "maximum context length is 65536", "(65536)"), when it names one. */
export function overflowWindow(message: string | undefined): number | undefined {
  const text = message ?? ''
  const patterns = [
    />\s*(\d[\d,]{3,})\s*(?:tokens?\s*)?maximum/i,
    /maximum context length (?:is|of)\s*(\d[\d,]{3,})/i,
    /(\d[\d,]{3,})\s*(?:tokens?\s*)?maximum context length/i,
    /maximum number of tokens allowed\s*\(?\s*(\d[\d,]{3,})/i,
    /available context size\s*\(?\s*(\d[\d,]{3,})/i,
    /context (?:window|length|limit) (?:is|of)\s*(\d[\d,]{3,})/i,
    /limit (?:is|of)\s*(\d[\d,]{3,})/i,
  ]
  for (const p of patterns) {
    const m = p.exec(text)
    const n = m ? Number(m[1].replace(/,/g, '')) : Number.NaN
    if (Number.isFinite(n) && n > 0) return n
  }
  return undefined
}

/**
 * A tool result's text, cut to a tenth of the model's window (about 4 characters a token): one result can't fill a
 * small model's context by itself (a tuned Mini has 64K; 13 calls of 30K characters each made a 79K prompt).
 */
export function clipToolContent<T extends { type?: string; text?: unknown }>(content: T[], window: number): T[] {
  const max = Math.max(4000, Math.floor(window * 0.1) * 4)
  return content.map((c) => {
    if (c?.type !== 'text' || typeof c.text !== 'string' || c.text.length <= max) return c
    return { ...c, text: `${c.text.slice(0, max)}\n… [${c.text.length - max} more characters cut to fit your context; ask for less, or page through it]` }
  })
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
  /** Where model calls go (src/step.ts); unset, the model's own provider at the price cap. */
  lanes?: Lane[]
  lanesFor(): Lane[] {
    return this.lanes ?? [directLane(this.models, MANAGED_MARKUP)]
  }
  /** Told of each summary written (the service logs it to ops). */
  onCompacted?: (e: CompactionEvent) => void
  /** Told of each failed tool call, by tool and kind only (the service logs it to ops). */
  onToolFailed?: (e: ToolFailure) => void
  /** Told when a run stops because one call kept failing the same way (src/tool-failures.ts). */
  onToolLoop?: (e: ToolLoop) => void
  /** An eval trial's fixture tools (src/eval-fixtures.ts): given the tools a turn would get, the ones it gets. */
  fixtures?: { apply(own: AgentTool[]): AgentTool[] }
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
    const taken = await this.takeNotices()
    const last = this.liveMessages(thread).findLast((m) => m.value.role === 'user')
    const invite = last && colibriInviteNote(JSON.stringify(last.value.parts ?? []))
    const notes = invite ? [...taken, invite] : taken
    this.notices.set(thread, { at, notes })
    return notes
  }

  constructor(state: State, entry: AgentEntry, session: AgentSession, models: Models, hooks: HarnessHooks = {}) {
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

  /** Pinned files take at most a third of the model's window (about 4 characters a token), so the prompt always fits. */
  protected override pinnedRoom(thread?: string): number {
    let window: number
    try {
      window = windowOf(this.model(thread))
    } catch {
      // A model the catalog doesn't know fails at the model call with its own error; nothing to fit here.
      return Number.POSITIVE_INFINITY
    }
    return Math.floor(window / 3) * 4
  }

  override async setModel(provider: string, model: string) {
    if (!this.models.getModel(provider as any, model)) throw new Error(`Unknown model ${provider}/${model}`)
    await super.setModel(provider, model)
    // Running turns pick the new model up at their next step.
  }

  /**
   * The conversation's cache key for a model call: pi sends it as OpenAI's and xAI's prompt_cache_key
   * and OpenRouter's session id, and Modal (the house models) takes it as Modal-Routing-Affinity-Key;
   * each routes the thread's requests to the server holding its cached prompt (measured 2026-12-09:
   * Grok read 6% of an unchanged prompt from cache on some steps without it). A hash, so no DID or
   * record key goes to the provider, and a new one after a compaction, whose prompt starts afresh
   * (Modal: "a new key when the prefix changes"). Not for Anthropic's Messages API, where pi also
   * opens a server-side thread for a session, which Languid doesn't use.
   */
  cacheSession(thread: string, model: { api: string; baseUrl?: string }): { sessionId?: string; headers?: Record<string, string> } {
    if (model.api === 'anthropic-messages') return {}
    const summary = this.latestSummary(thread)?.rkey ?? ''
    const sessionId = createHash('sha256').update(`${this.entry.agent.did} ${thread} ${summary}`).digest('hex').slice(0, 32)
    return { sessionId, ...(onModal(model.baseUrl) ? { headers: { 'Modal-Routing-Affinity-Key': sessionId } } : {}) }
  }

  /** Use the same thread-specific tool catalog for the model prompt and runtime validation. */
  override compileRequest(thread: string, tools: Tool[] = this.agentTools(thread), session: SessionOptions = {}) {
    // AgentTool also carries execute callbacks: only the serializable definition belongs in context.
    return super.compileRequest(thread, tools.map(({ name, description, parameters }) => ({ name, description, parameters })), session)
  }

  override compileTranscript(thread: string, tools: Tool[] = this.agentTools(thread), session: SessionOptions = {}) {
    return this.compileRequest(thread, tools, session).messages
  }

  /**
   * A Machine run's tools (src/machines.ts machineTools): only what its narrowed policy grants, each
   * run under that policy. Asking the owner goes through the same hook as any conversation.
   */
  machineAgentTools(policy: Policy): AgentTool[] {
    const own = machineTools(policy, this.feedback).map(
      (t): AgentTool => ({
        name: t.name,
        label: t.name,
        description: t.description,
        parameters: t.parameters as AgentTool['parameters'],
        executionMode: t.name.startsWith('block_') ? 'sequential' : 'parallel',
        execute: async (toolCallId: string, params: unknown, signal?: AbortSignal) => {
          const r = await this.executeTool(t.name, toolCallId, params, signal, policy)
          const content = r.content?.length ? r.content : [{ type: 'text' as const, text: r.text }]
          return { content, details: r.details ?? {}, isError: r.isError } as Awaited<ReturnType<AgentTool['execute']>>
        },
      }),
    )
    return this.fixtures ? this.fixtures.apply(own) : own
  }

  /**
   * Whether a call may run in a Machine run: what its policy says (deny, ask, allow), and an ask goes
   * to the owner exactly as in any conversation (the thread's approve hook). Undefined: it may run.
   */
  async checkMachineCall(toolCallId: string, toolName: string, policy: Policy): Promise<string | undefined> {
    const blocked = this.callProblem(toolCallId, toolName)
    if (blocked) return blocked
    let args: unknown
    if (toolName === 'memory') {
      try {
        args = JSON.parse(this.getCall(toolCallId)?.value.argumentsJson ?? '{}')
      } catch {
        args = {}
      }
    }
    const effect = toolEffect(policy, toolName, this.feedback, args)
    if (effect === 'deny') return `Not run: this routine may not ${toolName === 'memory' ? `use memory's ${String((args as { command?: unknown } | undefined)?.command ?? '')} command` : `use ${toolName}`}.`
    // Method tools (eval_propose, web_*, notify) ask through their method, as in any conversation,
    // so the owner sees the method's own card (an eval proposal's evidence, say).
    if ((effect !== 'approve' && toolName !== 'rex_run') || METHOD_TOOLS[toolName]) return undefined
    const rec = this.getCall(toolCallId)
    // Asked already, before a restart: the owner's answer stands.
    const asked = rec && this.requestFor(rec.rkey)
    const answer = asked && this.approvalOf(asked.rkey)
    if (answer) return answer.value.approved ? undefined : 'Declined: your principal said no to this call. It did not run.'
    const approve = rec && this.hooksFor(rec.value.thread).approve
    if (!rec || !approve) return `${toolName} needs your principal's yes, and this run can't ask`
    const ok = await approve(rec.value)
    return ok === true ? undefined : typeof ok === 'string' ? ok : 'the owner denied this tool call'
  }

  /** The tools a turn in `thread` is offered; without a thread, every tool. Discord tools only where they apply (threadToolSpecs). */
  agentTools(thread?: string, aliases = false): AgentTool<any>[] {
    const all = thread === undefined ? TOOL_SPECS : threadToolSpecs(this.messenger?.reach?.(this.entry.name, thread) ?? { bot: false, discordThread: false })
    // The feedback inbox and ops log only for the maintainer's own agents (the service gives their harness them).
    // Old names (the block_* tools) aren't offered; a call to one finds it here (prepare's fallback).
    let specs = all.filter((s) => aliases || !s.alias).filter((s) => !MAINTAINER_TOOLS.has(s.name) || (s.name === 'ops_log' ? !!this.feedback?.opsLog : s.name === 'ops_issue' ? !!this.feedback?.issues : !!this.feedback?.inbox))
    // Product analytics while the owner has a project.
    if (!this.feedback?.analytics?.available()) specs = specs.filter((s) => s.name !== 'product_analytics')
    // Group tools while the agent is in a group.
    if (!this.groups?.joined(this.entry.agent.did)) specs = specs.filter((s) => !GROUP_TOOLS.has(s.name))
    // Inbox tools while the service runs inboxes, and never for an agent on its owner's own account (v1: agent accounts only).
    if (!this.agents?.inbox || this.entry.self) specs = specs.filter((s) => !INBOX_TOOLS.has(s.name))
    // Colibri tools only for an agent in a Colibri Space, or a thread with an invite link in it.
    // The window is wide: a preview, a docs fetch and a reply can come between the link and the join,
    // and the join failed with "Tool colibri not found" when only the last 4 messages counted (2026-12-03).
    if (!offerColibri(!!this.entry.colibri, thread === undefined ? [] : this.recentText(thread, COLIBRI_INVITE_WINDOW))) specs = specs.filter((s) => !COLIBRI_TOOLS.has(s.name))
    // Tool packs only once the thread loaded them (src/tools.ts TOOL_PACKS).
    if (thread !== undefined) {
      const loaded = new Set(this.packsOf(thread))
      specs = specs.filter((s) => !s.pack || loaded.has(s.pack))
    }
    // Helpers get fewer tools (docs/agents.md).
    const excluded = thread === undefined ? undefined : this.excludedTools(thread)
    if (excluded) specs = specs.filter((s) => !excluded.has(s.name))
    // Computer tools only when the agent has a computer; desktop tools only when one has desktop control.
    // Both are read each turn, so a computer connected mid-thread brings its tools on the next turn.
    if (!this.computers?.size) specs = specs.filter((s) => s.executor !== 'computer' && s.name !== 'job_stop')
    else if (!this.hasDesktop()) specs = specs.filter((s) => !s.desktop)
    if (![...(this.computers?.keys() ?? [])].some((key) => this.runners?.rex?.(key) === 'ready')) specs = specs.filter((s) => !s.rex)
    // web_search, web_fetch, notify and eval_propose only where the service provides them and the policy shows their method.
    specs = specs.filter((s) => {
      const nsid = METHOD_TOOLS[s.name]
      if (!nsid) return true
      if (s.name === 'eval_propose') {
        if (!this.evalHost?.applyChange) return false
        return visible(this.policy(), nsid, { collection: true, repos: ['self'] })
      }
      if (ACCOUNT_TOOLS.has(s.name)) return visible(this.policy(), nsid, { collection: s.name === 'account_records' || s.name === 'account_record', repos: ['network'], write: s.name === 'account_write' || s.name === 'account_undo' || s.name === 'tile_publish' })
      if (!(s.name === 'notify' ? this.notifyHost : this.webHost)) return false
      return visible(this.policy(), nsid, { collection: false, repos: ['network'] })
    })
    // A visitor's thread gets no MCP tools: they act as the owner somewhere else (src/messaging.ts).
    const mcp = thread === undefined || !this.mcp || this.visitorOf(thread) ? [] : this.mcp.specs().filter((t) => !excluded?.has(t.name))
    const own: AgentTool[] = [...specs.map((spec) => ({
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
    return this.fixtures ? this.fixtures.apply(own) : own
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

  /** Count and summarize the same request the turn sends. A routine's tools can be empty:
   * falling back to chat tools inflates the estimate and announces new tools to the summarizer. */
  private compactionTranscript(thread: string) {
    const session = this.turns.get(thread)?.options ?? {}
    const tools = session.machine ? this.machineAgentTools(session.machine.policy) : undefined
    return this.compileTranscript(thread, tools, session)
  }

  /**
   * Estimated tokens of the thread's next request. Uses the larger of a chars/4 estimate and the
   * provider's own count from the latest assistant turn (plus anything after it), when that turn
   * came after the latest summary (earlier counts include messages since compacted away).
   */
  contextTokens(thread: string): number {
    const transcript = this.compactionTranscript(thread)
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
    await this.prepareThread(thread)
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
    await this.prepareThread(thread)
    const model = this.model(thread)
    const limits = compactionSettings(this.config, model, opts.contextWindow)
    const tokensBefore = this.contextTokens(thread)
    const live = this.liveMessages(thread)
    const groups = live.map((m) => this.compileRecord(m))
    // Keep at most half the room the system prompt (blocks, tools) and a summary leave under the threshold,
    // so the compacted context fits with space to grow.
    const fixed = estimateContext(this.compactionTranscript(thread).slice(0, 1)) + SUMMARY_TOKENS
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
    const window = windowOf(model)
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
            { maxTokens: summaryMaxTokens(model), signal: opts.signal, [REMOTE_OK]: 'now' } as any,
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
    const tokensAfter = estimateContext(this.compactionTranscript(thread))
    try {
      this.onCompacted?.({ thread, trigger: rec.value.trigger, via, provider: model.provider, model: model.id, tokensBefore, tokensAfter, messages: cut, usage })
    } catch (e) {
      dropped('a compaction listener that threw', e)
    }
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
    addUsage: (u?: AssistantMessage['usage']) => void = noop,
  ): Promise<string | undefined> {
    await this.loadImages(thread)
    const messages = this.summaryRequestMessages(thread, firstKept, hasPrevious, opts.instructions)
    const level = this.reasoning(thread)
    let res: AssistantMessage
    try {
      res = await this.models
        .streamSimple(model, normalizeContext({ messages } as any), { reasoning: level === 'off' ? undefined : level, identity: { attribution: PI_ATTRIBUTION }, signal: opts.signal, [REMOTE_OK]: 'now', ...this.cacheSession(thread, model) } as any)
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
    return [
      ...this.compactionTranscript(thread),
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

/** The roles a provider request carries (the rest of a transcript is the service's own). */
const LLM_ROLES = new Set(['system', 'user', 'assistant', 'toolResult'])

/** An assistant message standing for a step that failed before or around its model call. */
function failureMessage(model: Model<any> | undefined, error: unknown, aborted: boolean): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: '' }],
    api: model?.api ?? 'unknown',
    provider: model?.provider ?? 'unknown',
    model: model?.id ?? 'unknown',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  } as AssistantMessage
}

const errorResult = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

/**
 * One thread's turn loop over the agent's shared store, so an agent's threads run at the same time.
 * A thread runs one turn at a time. Each model call is a step (src/step.ts) through a lane; the
 * reply and its calls are written, the calls run, their results are written, and it goes round.
 */
/** A Machine run worked by a ThreadTurn: its wakeup, its narrowed policy and, for eval trials only, how many replies it may make. */
export interface MachineRun {
  wakeup: SpaceRecord<Wakeup>
  policy: Policy
  /** Unset for real runs: they go until the model stops calling tools. Eval trials set it so they stay bounded. */
  maxSteps?: number
}

/** A Machine run's output cap per reply. */
const MACHINE_MAX_TOKENS = 4096
const ref = (r: SpaceRecord): StrongRef => ({ uri: r.uri, cid: r.cid })

export class ThreadTurn {
  readonly thread: string
  private h: Harness
  /** Hooks for this thread's events, over the agent-wide ones; the service's runs set them. */
  hooks: HarnessHooks = {}
  /** Session options for the current run (e.g. the computer it works on, who sent it). */
  options: SessionOptions = {}
  private lastAssistant?: AssistantMessage
  /** This run's failed calls (src/tool-failures.ts), and the call that stopped it, if one did. */
  private failed = new FailureTally()
  private loop?: ToolLoopError
  /** When the latest model request started (ms). */
  requestAt?: number
  /** The rkey of the newest message record in the latest request's context. */
  private contextEnd?: string
  /** Writes into this thread that the next model request must see. */
  private writes = new Set<Promise<unknown>>()
  private active = false
  /** The tools the current run offers. */
  private tools: AgentTool<any>[] = []
  private controller?: AbortController
  /** Set while the turn works a Machine run: its wakeup, its narrowed policy and an eval trial's step limit. */
  private machine?: MachineRun
  /** The run's last step was handed to the flexible lane, which answers later (src/flex-lane.ts). */
  deferred = false

  constructor(h: Harness, thread: string) {
    this.h = h
    this.thread = thread
  }

  get running() {
    return this.active
  }

  /** Hold the next model request until this write lands (see Harness.steer). */
  track(write: Promise<unknown>) {
    const p = write.catch((e) => dropped('a tracked write that failed: the next model request goes ahead', e))
    this.writes.add(p)
    void p.finally(() => this.writes.delete(p))
  }

  abort() {
    this.aborted = true
    this.controller?.abort()
  }

  private aborted = false
  /** Test hook: how long to wait before each retry. */
  retryWaits = RETRY_WAITS_MS

  /**
   * Run while the thread is pending: answer its latest user message, and any that arrive meanwhile.
   * Returns whether the thread was answered or handed to a deferred lane. A failed or aborted
   * model call (or an eval trial's step limit) throws; unfinished work stays available to resume.
   * With `resume`, it also goes on from a reply whose calls all have results but that nothing
   * answered yet (a run cut off by a restart, once its calls are closed).
   */
  async run(options: SessionOptions = {}, { resume = false, machine }: { resume?: boolean; machine?: MachineRun } = {}): Promise<boolean> {
    if (this.active) throw new Error(`thread ${this.thread} already has a turn running`)
    this.h.requireComputer(options.computer)
    this.active = true
    this.machine = machine
    // A Machine run is a conversation like any other, working on its goal under its own policy.
    this.options = machine ? { ...options, machine: { policy: machine.policy, ...(machine.wakeup.value.kind === 'machine' ? { record: machine.wakeup.value.source } : {}) } } : options
    this.aborted = false
    this.failed = new FailureTally()
    this.loop = undefined
    this.deferred = false
    let failures = 0
    let overflowed = false
    this.h.threadHooks.set(this.thread, this.hooks)
    try {
      // Its records (and a Machine's source conversation) whole again if they were stubs.
      await this.h.prepareThread(this.thread)
      // After a restart, the prompt the thread's requests have been sending, from its records.
      await this.h.restorePrompt(this.thread).catch((e) => console.error(`restoring the prompt of ${this.thread} failed: ${e?.message ?? e}`))
      // Which tools apply can change between turns (a Discord channel starts talking in this thread).
      await this.h.prepareMcp()
      await this.h.prepareColibri()
      this.tools = machine ? this.h.machineAgentTools(machine.policy) : this.h.agentTools(this.thread)
      await this.deliver()
      const notices = await this.h.turnNotices(this.thread)
      if (notices.length) this.options = { ...this.options, notices }
      if (machine) await this.settleOpenCalls()
      const hasWork = (allowContinuation: boolean) => this.h.pending(this.thread) || this.machineDue() || (allowContinuation && this.h.canContinue(this.thread))
      while (hasWork(resume)) {
        resume = false
        this.lastAssistant = undefined
        await this.h.loadImages(this.thread)
        this.controller = new AbortController()
        if (this.aborted) this.controller.abort()
        await this.continue(this.controller.signal)
        const last = this.lastAssistant as AssistantMessage | undefined
        // Failed replies aren't in the live thread. After a tool batch it ends in toolUse, not a
        // pending user message. Resume from the saved results, but never skip an unfinished batch.
        const canRetry = last?.stopReason === 'error' && !this.aborted && !this.loop && hasWork(true)
        if (canRetry && isTransientModelError(last.errorMessage) && failures < this.retryWaits.length) {
          const wait = this.retryWaits[failures++]
          ;(this.h.hooksFor(this.thread) as HarnessHooks).onRetry?.(failures, last.errorMessage ?? 'unknown error', wait)
          for (const until = Date.now() + wait; Date.now() < until && !this.aborted; ) await new Promise((r) => setTimeout(r, Math.min(250, until - Date.now())))
          if (this.aborted) throw new Error('model aborted: the run was stopped')
          resume = true
          continue
        }
        // The prompt didn't fit the model's window (one it didn't know, or a big tool result): summarize the
        // thread to fit the window the refusal names, once a run, and ask again. The failed reply isn't kept.
        if (canRetry && !overflowed && isContextOverflow(last.errorMessage)) {
          overflowed = true
          const window = overflowWindow(last.errorMessage)
          const m = this.h.model(this.thread)
          if (window) learnWindow(m.provider, m.id, window)
          const r = await this.h.compact(this.thread, { trigger: 'overflow', signal: this.controller.signal, ...(window ? { contextWindow: window } : {}) }).catch((e: unknown) => ({ compacted: false, reason: e instanceof Error ? e.message : String(e) }))
          if (r.compacted) {
            resume = true
            continue
          }
        }
        if (this.deferred) return true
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
      this.controller = undefined
      this.machine = undefined
    }
  }

  /**
   * Calls the thread's latest reply made that have no result (a restart cut the run off, or the owner
   * answered a question since): checked and run like any call, so an answer given in the Inbox runs.
   */
  private async settleOpenCalls() {
    const h = this.h
    const last = h.liveMessages(this.thread).at(-1)
    if (!last || last.value.role !== 'assistant') return
    const open = h.calls.filter((c) => c.value.message === last.rkey && !h.results.some((r) => r.value.call === c.rkey)).sort((a, b) => a.value.index - b.value.index)
    if (!open.length) return
    const calls: ToolCall[] = open.map((c) => {
      let args: ToolCall['arguments'] = {}
      try {
        args = JSON.parse(c.value.argumentsJson)
      } catch (e) {
        dropped("Unreadable arguments: checked as empty, so validation explains what's missing", e)
      }
      return { type: 'toolCall', id: c.value.callId, name: c.value.tool, arguments: args }
    })
    this.controller = new AbortController()
    if (this.aborted) this.controller.abort()
    await this.runCalls({ stopReason: 'toolUse' } as AssistantMessage, calls, this.controller.signal)
  }

  /**
   * A Machine run has work left: no reply names its wakeup yet, and the thread isn't waiting on calls
   * (an unanswered question, or calls a restart cut off, which are settled first).
   */
  private machineDue(): boolean {
    const m = this.machine
    if (!m) return false
    const live = this.h.liveMessages(this.thread)
    if (!pendingWakeups([m.wakeup], live).length) return false
    const last = live.at(-1)
    return !last || last.value.role !== 'assistant' || last.value.stopReason !== 'toolUse' || this.h.canContinue(this.thread)
  }

  private async settle() {
    while (this.writes.size) await Promise.all([...this.writes])
  }

  /** Queued messages written, then every write the next request waits for. */
  private async deliver() {
    await this.hooks.beforeRequest?.()
    await this.settle()
  }

  /**
   * Steps until a reply calls no tools, a step fails, or the owner stops it. There's no step count
   * (an eval trial's maxSteps aside): long async runs go on. Each failure, in the
   * model call or around it, is written as a failed reply (it isn't part of the transcript).
   */
  private async continue(signal: AbortSignal) {
    const h = this.h
    let model: Model<any> | undefined
    try {
      while (true) {
        await this.deliver()
        const m = this.machine
        // A pack loaded in the step before (load_tools) brings its tools to this one.
        if (!m) this.tools = h.agentTools(this.thread)
        // An eval trial's step limit: close the run with a note of it, so it doesn't go round again.
        if (m?.maxSteps !== undefined && h.liveMessages(this.thread).filter((x) => x.value.role === 'assistant' && x.value.stopReason !== 'error').length >= m.maxSteps) {
          const note = stepLimitMessage(h.model(this.thread), m.maxSteps) as unknown as AssistantMessage
          this.lastAssistant = note
          await h.persistAssistant(this.thread, note, this.options, { wakeup: ref(m.wakeup) })
          return
        }
        await h.compactIfNeeded(this.thread, signal, this.options.contextWindow)
        const live = h.liveMessages(this.thread)
        // The provider caches this request's prompt from now: idle compaction counts its quiet from here.
        this.requestAt = Date.now()
        this.contextEnd = live.reduce<string | undefined>((max, m) => (max === undefined || m.rkey > max ? m.rkey : max), undefined)
        model = h.model(this.thread)
        const level = h.reasoning(this.thread)
        const compiled = h.compileRequest(this.thread, this.tools, this.options)
        const messages = compiled.messages.filter((m: any) => LLM_ROLES.has(m.role))
        const prompt = compiled.prompt
        const hooks = () => h.hooksFor(this.thread) as HarnessHooks
        let message: AssistantMessage
        let lane: string | undefined
        try {
          const task = !!h.threads.find((t) => t.rkey === this.thread)?.value.parent
          const latency = latencyOf(task ? 'fast' : h.speed(this.thread), !m)
          const step = await advance(
            {
              thread: this.thread,
              // A Machine run has no one waiting on it: it can wait for a worker (src/remote-steps.ts). A Slow
              // turn waits for spare compute (src/speed.ts); a task's thread always runs Fast, its parent waits on it.
              latency,
              model,
              context: normalizeContext({ messages } as any),
              reasoning: level,
              // A Machine with no tools makes one short reply, as schedules did; one with tools gets room to work.
              ...(m ? { maxTokens: this.tools.length ? MACHINE_MAX_TOKENS : 1024 } : {}),
              signal,
              // STEP_OPTION: counted as a step, after the fair-use check (meter.ts).
              options: { identity: { attribution: PI_ATTRIBUTION }, transport: 'auto', [REMOTE_OK]: latency === 'now' ? 'now' : 'soon', [STEP_OPTION]: true, ...h.cacheSession(this.thread, model) },
              onEvent: (e) => {
                // A step that starts again (its remote worker stopped partway, src/remote-steps.ts): drop what streamed so far.
                if (e.type === 'start') hooks().onTextReset?.()
                else if (e.type === 'text_delta') hooks().onTextDelta?.(e.delta)
                else if (e.type === 'thinking_delta') hooks().onThinkingDelta?.(e.delta)
              },
            },
            h.lanesFor(),
            MANAGED_MARKUP,
          )
          // A flexible step (src/flex-lane.ts) answers later: nothing is written, and the run ends here. The thread
          // stays unfinished, and the wakeup sweep runs it again once Sail has the answer.
          if (typeof step.next === 'object') {
            this.deferred = true
            const tally = currentRun()
            if (tally) tally.deferred = true
            return
          }
          // A tool call written as the reply's text (Inkling does this): run it as the call it is.
          message = withTextToolCall(step.message, this.tools.map((t) => t.name))
          lane = step.lane
        } catch (e) {
          if (!(e instanceof StepError)) throw e
          message = e.output
        }
        const latencyMs = Date.now() - this.requestAt
        Object.assign(message, { thinkingLevel: level })
        // What this call saw, for trajectory exports (src/trace.ts): stored once per distinct prompt.
        const requested = `${model.provider}/${model.id}`
        const first = messages[0]?.role === 'system' ? { content: messages[0].content, toolsAdded: compiled.tools ?? messages[0].toolsAdded } : undefined
        const context = await h.stepContext(first, this.options, {
          ...(lane ? { lane } : {}),
          ...(message.provider && message.model && `${message.provider}/${message.model}` !== requested ? { requested } : {}),
        })
        // The update this request told, and the held prompt after it: a restart carries on from them, and exports show them.
        if (prompt.update) context.update = prompt.update
        if (prompt.update || prompt.base || prompt.toolsAdded?.length) {
          context.prompt = { base: prompt.base, sections: prompt.sections, ...(prompt.toolsAdded?.length ? { toolsAdded: prompt.toolsAdded } : {}) }
        }
        this.lastAssistant = message
        const calls = message.content.filter((c): c is ToolCall => c.type === 'toolCall')
        const failed = message.stopReason === 'error' || message.stopReason === 'aborted'
        // The reply that calls nothing completes a Machine run: it names the wakeup.
        await h.persistAssistant(this.thread, message, this.options, { contextEnd: this.contextEnd, context, requestAt: this.requestAt, latencyMs, ...(m && !failed && !calls.length ? { wakeup: ref(m.wakeup) } : {}) })
        if (failed) return
        // Answered: later requests repeat its update in the same place.
        prompt.commit(live.at(-1)?.rkey)
        if (calls.length) await this.runCalls(message, calls, signal)
        // One call failed the same way REPEAT_STOP times: end the run rather than ask again.
        if (this.loop) throw this.loop
        if (!calls.length) return
      }
    } catch (e) {
      if (e instanceof ToolLoopError) h.onToolLoop?.({ thread: this.thread, ...e.loop, provider: model?.provider, model: model?.id })
      const failure = failureMessage(model, e, signal.aborted)
      this.lastAssistant = failure
      await h.persistAssistant(this.thread, failure, this.options, { contextEnd: this.contextEnd })
    }
  }

  /**
   * Run a reply's tool calls and write their results, in call order. All at once, unless one of them
   * takes the agent's lock (block edits): then one after another. Each is checked first (intention,
   * placement, the owner's approval); a blocked or failed call gets an error result.
   */
  private async runCalls(message: AssistantMessage, calls: ToolCall[], signal: AbortSignal) {
    const window = windowOf(this.h.model(this.thread))
    const results = (r: { content?: any[]; details?: any; isError?: boolean }, call: ToolCall, durationMs?: number): ToolResultMessage => ({
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: clipToolContent(r.content ?? [], window),
      details: r.details,
      isError: r.isError === true,
      ...(durationMs === undefined ? {} : { durationMs }),
      timestamp: Date.now(),
    }) as ToolResultMessage
    // Why each failed call failed, for ops and the repeat tally (src/tool-failures.ts).
    const kinds = new Map<string, { kind: FailureKind; fields?: string[] }>()
    const fail = (call: ToolCall, text: string, kind: FailureKind, fields?: string[]) => {
      kinds.set(call.id, { kind, ...(fields?.length ? { fields } : {}) })
      return results({ ...errorResult(text), isError: true }, call)
    }
    // Each result is tallied before it's written: the second identical failure in the run is told
    // so, the third ends the run (continue() throws this.loop once the reply's calls are written).
    const persist = async (r: ToolResultMessage) => {
      if (r.isError) {
        const text = (r.content ?? []).map((c: any) => (c.type === 'text' ? c.text : '')).join('\n')
        const n = this.failed.note(r.toolName, true, text, calls.find((c) => c.id === r.toolCallId)?.arguments)
        const k = kinds.get(r.toolCallId) ?? { kind: 'error' as const }
        const model = this.lastAssistant
        const cause = k.kind === 'error' ? errorCause(text) : undefined
        this.h.onToolFailed?.({ thread: this.thread, tool: r.toolName, ...k, ...(cause ? { cause } : {}), repeat: n, provider: model?.provider, model: model?.model })
        if (n >= REPEAT_STOP && !this.loop && k.kind !== 'aborted') this.loop = new ToolLoopError({ tool: r.toolName, count: n, error: text, args: calls.find((c) => c.id === r.toolCallId)?.arguments, kind: k.kind, ...(cause ? { cause } : {}) })
        else if (n >= REPEAT_WARN && k.kind !== 'aborted') r = { ...r, content: [...(r.content ?? []), { type: 'text', text: repeatWarning(r.toolName, n) }] } as ToolResultMessage
      } else this.failed.note(r.toolName, false)
      await this.h.persistToolResult(this.thread, r)
    }
    // A reply cut off by the output limit may carry truncated arguments: run none of them.
    if (message.stopReason === 'length') {
      for (const call of calls) {
        const text = `Tool call "${call.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`
        await persist(fail(call, text, 'truncated'))
      }
      return
    }
    const routed = () => this.h.messenger?.reach?.(this.h.entry.name, this.thread)?.discordThread === true
    const prepare = async (call: ToolCall): Promise<{ tool: AgentTool<any>; args: any } | ToolResultMessage> => {
      if (signal.aborted) return fail(call, 'Operation aborted', 'aborted')
      let tool = this.tools.find((t) => t.name === call.name)
      // A pack's tool called by name (load_tools lists them): load its pack and go on, rather than fail.
      const pack = !tool && !this.machine ? specByName.get(call.name)?.pack : undefined
      if (pack && !this.h.excludedTools(this.thread)?.has(call.name)) {
        await this.h.loadPack(this.thread, pack)
        this.tools = this.h.agentTools(this.thread)
        tool = this.tools.find((t) => t.name === call.name)
      }
      // An old tool name (block_read and the other block tools, now the memory tool): still runs, for a while.
      if (!tool && specByName.get(call.name)?.alias && !this.h.excludedTools(this.thread)?.has(call.name)) {
        tool = this.h.agentTools(this.thread, true).find((t) => t.name === call.name)
      }
      if (!tool) return fail(call, `Tool ${call.name} not found. Call only the tools you are given.`, 'unknown-tool')
      let args: any
      try {
        args = validateToolArguments(tool as any, call)
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        return fail(call, explainToolError(tool, text, { routed: routed() }), 'invalid', invalidFields(text))
      }
      try {
        const reason = this.machine ? await this.h.checkMachineCall(call.id, call.name, this.machine.policy) : await this.h.checkToolCall(call.id, call.name)
        if (signal.aborted) return fail(call, 'Operation aborted', 'aborted')
        if (reason) return fail(call, reason, 'blocked')
        return { tool, args }
      } catch (e) {
        return fail(call, e instanceof Error ? e.message : String(e), 'error')
      }
    }
    const execute = async (call: ToolCall, p: { tool: AgentTool<any>; args: any }): Promise<ToolResultMessage> => {
      const started = performance.now()
      // An eval run never runs a tool with outside effects (src/tool-effects.ts): it gets a stub, and nothing happens.
      // Fixture tools are fakes; a confined workspace's computer tools (the factory) reach nothing outside it.
      const run = evalRun()
      if (run && !runsInEval(call.name) && !isFake(p.tool) && !(run.confined && COMPUTER_TOOLS.has(call.name))) {
        const stub = stubFor({ id: call.id, name: call.name, args: p.args ?? {} })
        return results({ content: [{ type: 'text', text: stub.text }], details: { evalStub: true } }, call, 0)
      }
      try {
        const r = await p.tool.execute(call.id, p.args, signal, noop)
        return results(r as any, call, Math.round(performance.now() - started))
      } catch (e) {
        kinds.set(call.id, { kind: signal.aborted ? 'aborted' : 'error' })
        return results({ ...errorResult(e instanceof Error ? e.message : String(e)), isError: true }, call, Math.round(performance.now() - started))
      }
    }
    const sequential = calls.some((c) => this.tools.find((t) => t.name === c.name)?.executionMode === 'sequential')
    if (sequential) {
      for (const call of calls) {
        const p = await prepare(call)
        await persist('role' in p ? p : await execute(call, p))
      }
      return
    }
    // Checked one by one (an approval asks the owner), then run together; results written in order.
    const pending: (ToolResultMessage | (() => Promise<ToolResultMessage>))[] = []
    for (const call of calls) {
      const p = await prepare(call)
      pending.push('role' in p ? p : () => (signal.aborted ? Promise.resolve(fail(call, 'Operation aborted', 'aborted')) : execute(call, p)))
    }
    const done = await Promise.all(pending.map((x) => (typeof x === 'function' ? x() : x)))
    for (const r of done) await persist(r)
  }
}

/** Whether a model is served by Modal (the house models' endpoints), which routes by Modal-Routing-Affinity-Key. */
export function onModal(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false
  try {
    const host = new URL(baseUrl).hostname
    return host.endsWith('.modal.direct') || host.endsWith('.modal.run')
  } catch {
    return false
  }
}
