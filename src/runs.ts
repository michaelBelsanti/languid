// Run history: one ai.languid.run record per run an agent makes (a chat turn, a helper, a Machine
// run, a wakeup), in the agent's private space. The owner sees them on the agent's Activity tab
// (src/activity-page.ts), apps read them with ai.languid.run.listRuns, and the agent can read its own.
//
// A record says what started the run, the model, how long it took, what it used and cost, how
// many tools it called and approvals it asked for, and how it ended. Never content: prompts,
// replies and tool arguments stay in the thread's own records, which the run links to by thread.
// Only the service writes these (the policy floor refuses ai.languid.* writes from scripts).
//
// Model calls are counted through usageTag (src/usage.ts): a run's work happens inside
// withRunTally, and every metered call (src/owners.ts) adds itself to the tally it finds there.
// Records are kept: they are the agent's history. About 1 KB each.

import { tid } from './atproto/tid.ts'
import { usageTag, type UsageSource } from './usage.ts'
import { placementOf, type Placement } from './meter.ts'
import { scrub } from './telemetry.ts'
import type { Message, ToolCall } from './records.ts'

export type RunKind = 'chat' | 'helper' | 'machine' | 'wakeup'
/** done: finished. error: failed. stopped: the owner stopped it. waiting: parked on the owner's answer. */
export type RunOutcome = 'done' | 'error' | 'stopped' | 'waiting'
export type RunEventType = 'retry' | 'asked' | 'approved' | 'denied' | 'auto' | 'no_answer' | 'stopped' | 'outside'

/** At most this many events a run; the counts go on past it. */
export const RUN_EVENTS = 50
const ERROR_CHARS = 500

export interface RunEventEntry {
  type: RunEventType
  at: string
  /** The tool it was about (approvals). Never its arguments. */
  tool?: string
}

/** ai.languid.run. atproto has no floats, so money is in millionths of a dollar. */
export interface RunRecord {
  kind: RunKind
  /** The client that started it: web, discord, cli, api, mcp, memory, agent. */
  via?: string
  /** The thread's rkey. */
  thread: string
  /** A Machine run: the Machine's rkey. */
  machine?: string
  /** `provider/id` of the run's (last) model. */
  model: string
  status: RunOutcome
  /** Why it failed, scrubbed of keys and home paths. */
  error?: string
  startedAt: string
  finishedAt: string
  durationMs: number
  modelCalls: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  /** What the provider charged. */
  costUsdMicros: number
  /** What the owner paid Languid: 0 on their own key. */
  chargedUsdMicros: number
  /** Any of its calls ran on the owner's own key or plan. */
  ownKey?: boolean
  /** Any of its steps ran on the flexible lane (src/flex-lane.ts). */
  flexible?: true
  /** It ended with a step waiting at Sail; a later run picks up the answer. */
  deferred?: true
  toolCalls: number
  /** Sends to people outside Languid (src/outbound-sends.ts): posts, channel messages, replies a chat app relays. */
  sends?: number
  /** A rubric-aware agent's prompt held its <graders> block: the block's version (src/graders.ts rubricBlock). */
  rubric?: string
  /** outside: answers an app or script wrote straight into the owner's repo (they count in approved or denied too). */
  approvals: { asked: number; approved: number; denied: number; auto: number; outside?: number }
  events?: RunEventEntry[]
  createdAt: string
}

/** What a run has used so far. One per run, filled in while it goes. */
export class RunTally {
  /** Names the run before its record exists: the account change log groups a run's writes by it (src/account-writes.ts). */
  readonly id = tid()
  /** Records written and deleted through ai.languid.account.applyWrites, for its caps. */
  accountWrites = 0
  accountDeletes = 0
  modelCalls = 0
  input = 0
  output = 0
  cached = 0
  cost = 0
  charged = 0
  ownKey = false
  /** For failure attribution only: unlike ownKey, set even for a rejected step with no usage. */
  lastStepOwnKey?: boolean
  lastStepProvider?: string
  /** A step ran on the flexible lane, or one waits there (src/flex-lane.ts). */
  flexible = false
  deferred = false
  toolCalls = 0
  /** Sends to people outside Languid (src/outbound-sends.ts sendsOf). */
  sends = 0
  /** Tool calls by where they ran (meter.ts). */
  tools: Record<Placement, number> = { runner: 0, sandbox: 0, service: 0 }
  model?: string
  approvals: { asked: number; approved: number; denied: number; auto: number; outside?: number } = { asked: 0, approved: 0, denied: 0, auto: 0 }
  unanswered = 0
  events: RunEventEntry[] = []

  /** A metered model call ended (src/owners.ts). */
  addCall(c: { model: string; input: number; output: number; cached: number; cost: number; charged: number; ownKey?: boolean; flex?: true }) {
    this.modelCalls++
    if (c.flex) this.flexible = true
    this.input += c.input
    this.output += c.output
    this.cached += c.cached
    this.cost += c.cost
    this.charged += c.charged
    if (c.ownKey) this.ownKey = true
    this.model = c.model
  }

  /** A tool call, placed on `computer` (none: the service runs it). */
  tool(computer?: string) {
    this.toolCalls++
    this.tools[placementOf(computer)]++
  }

  note(type: RunEventType, tool?: string, at = new Date()) {
    if (type === 'asked' || type === 'approved' || type === 'denied' || type === 'auto') this.approvals[type]++
    if (type === 'outside') this.approvals.outside = (this.approvals.outside ?? 0) + 1
    if (type === 'no_answer') this.unanswered++
    if (this.events.length < RUN_EVENTS) this.events.push({ type, at: at.toISOString(), ...(tool ? { tool } : {}) })
  }
}

/** The tally of the run this code is part of, if any. */
export const currentRun = (): RunTally | undefined => usageTag.getStore()?.run

/** Run `fn` with `tally` as the current run's, keeping what else the tag says (a Machine), its spending counted to `source`. */
export function withRunTally<T>(tally: RunTally, fn: () => T, extra: { machine?: string; source?: UsageSource } = {}): T {
  return usageTag.run({ ...usageTag.getStore(), ...extra, run: tally }, fn)
}

const micros = (usd: number) => (Number.isFinite(usd) && usd > 0 ? Math.round(usd * 1_000_000) : 0)

/** The record for a run that ended. */
export function runRecord(
  t: RunTally,
  info: { kind: RunKind; via?: string; thread: string; machine?: string; model: string; status: RunOutcome; error?: unknown; startedAt: string; finishedAt?: string },
): RunRecord {
  const finishedAt = info.finishedAt ?? new Date().toISOString()
  const durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(info.startedAt)) || 0
  const err = info.error === undefined ? undefined : typeof (info.error as any)?.message === 'string' ? (info.error as any).message : String(info.error)
  return {
    kind: info.kind,
    ...(info.via ? { via: info.via } : {}),
    thread: info.thread,
    ...(info.machine ? { machine: info.machine } : {}),
    model: t.model ?? info.model,
    status: info.status,
    ...(err ? { error: scrub(err, ERROR_CHARS) } : {}),
    startedAt: info.startedAt,
    finishedAt,
    durationMs,
    modelCalls: t.modelCalls,
    inputTokens: t.input,
    outputTokens: t.output,
    cachedTokens: t.cached,
    costUsdMicros: micros(t.cost),
    chargedUsdMicros: micros(t.charged),
    ...(t.ownKey ? { ownKey: true } : {}),
    ...(t.flexible || t.deferred ? { flexible: true as const } : {}),
    ...(t.deferred ? { deferred: true as const } : {}),
    toolCalls: t.toolCalls,
    ...(t.sends ? { sends: t.sends } : {}),
    approvals: { ...t.approvals },
    ...(t.events.length ? { events: t.events } : {}),
    createdAt: finishedAt,
  }
}

/**
 * The run of a turn a client ran itself (pi, the CLI): it streamed each step through ai.languid.model.stream and
 * recorded each message with ai.languid.message.record, so no run went by on the service to write a record. Made from
 * the thread's records when `reply`, a reply that asks for no tools, ends the turn: the turn is the replies since the
 * latest user message before it. Keyed by that user message (or, with none, the turn's first reply), so a reply after
 * a failed try, or the same reply recorded again, rewrites the turn's one record. Undefined when `reply` asks for
 * tools (the turn goes on) or isn't in the thread.
 */
export function clientTurnRun(
  thread: string,
  messages: readonly { rkey: string; value: Message }[],
  calls: readonly { value: ToolCall }[],
  reply: string,
  via: string,
): { rkey: string; record: RunRecord; tally: RunTally } | undefined {
  const inThread = messages.filter((m) => m.value.thread === thread).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt))
  const end = inThread.findIndex((m) => m.rkey === reply)
  const last = inThread[end]
  if (!last || last.value.role !== 'assistant' || last.value.stopReason === 'toolUse') return undefined
  let start = end
  while (start > 0 && inThread[start - 1]!.value.role !== 'user') start--
  const asked = start > 0 ? inThread[start - 1] : undefined
  const steps = inThread.slice(start, end + 1)
  const tally = new RunTally()
  for (const m of steps) {
    const v = m.value
    tally.addCall({
      model: v.provider && v.model ? `${v.provider}/${v.model}` : (v.model ?? ''),
      input: v.usage?.input ?? 0,
      output: v.usage?.output ?? 0,
      cached: v.usage?.cacheRead ?? 0,
      cost: (v.costUsdMicros ?? 0) / 1_000_000,
      charged: (v.chargedUsdMicros ?? 0) / 1_000_000,
    })
    for (const c of calls) if (c.value.thread === thread && c.value.message === m.rkey) tally.tool(c.value.assignedComputer)
  }
  const first = steps[0]!.value
  const stop = last.value.stopReason
  const status: RunOutcome = stop === 'aborted' ? 'stopped' : stop === 'error' ? 'error' : 'done'
  const record = runRecord(tally, {
    kind: chatKind(via),
    via,
    thread,
    model: tally.model ?? '',
    status,
    ...(status === 'error' ? { error: last.value.errorMessage ?? 'the model call failed' } : {}),
    startedAt: asked?.value.createdAt ?? first.requestStartedAt ?? first.createdAt,
    finishedAt: last.value.createdAt,
  })
  return { rkey: asked?.rkey ?? steps[0]!.rkey, record, tally }
}

/** A chat run's kind, from the client that started it. */
export const chatKind = (via: unknown): RunKind => (via === 'agent' ? 'helper' : 'chat')

/** Totals over some runs, for the Activity tab's summary. */
export function runTotals(runs: RunRecord[]) {
  let failed = 0
  let charged = 0
  let tokens = 0
  for (const r of runs) {
    if (r.status === 'error') failed++
    charged += r.chargedUsdMicros ?? 0
    tokens += (r.inputTokens ?? 0) + (r.outputTokens ?? 0)
  }
  return { runs: runs.length, failed, chargedUsd: charged / 1_000_000, tokens }
}

// Live runs: the service's runs going on now and the last few that ended (src/server.ts). A thread
// has at most one active run, its claim; each active run has controls (its open approvals, stopping
// it, its approval mode) that are not part of what getRun returns. In memory only: a restart loses
// them, and interruptRuns/pickUpRuns carry what has to go on.

/** How long a finished run keeps its events whole: after that its thread's records hold the full text. */
export const RUN_TRIM_AFTER_MS = 10 * 60_000
/** The most characters a finished run's event field keeps once trimmed. */
export const RUN_EVENT_CHARS = 2_000

/**
 * Shorten a finished run's tool outputs and arguments in place (its text, the reply, stays whole). The service
 * keeps the last 200 runs in memory, and whole tool outputs in them came to tens of MB; anyone
 * reading a run this old reads the thread instead. Returns the characters dropped.
 */
export function trimRunEvents(events: object[], max = RUN_EVENT_CHARS): number {
  let dropped = 0
  for (const e of events as Record<string, unknown>[]) {
    for (const field of ['output', 'arguments']) {
      const v = e[field]
      if (typeof v !== 'string' || v.length <= max) continue
      e[field] = `${v.slice(0, max)}… [${v.length - max} more characters, in the thread's records]`
      dropped += v.length - max
    }
  }
  return dropped
}

/** The key of an agent's thread: one active run per key. */
export const runKey = (agent: string, thread: string) => `${agent}/${thread}`

/** What Runs needs of a run. */
export interface LiveRun {
  id: string
  agent: string
  thread: string
}

/** A live run's controls. */
export interface RunControls<Mode extends string = string> {
  /** Open approvals by call id: answering one wakes the call waiting on it. */
  approvals: Map<string, (approved: boolean, reason?: string) => void>
  stop: (lockHeld?: boolean) => void | Promise<void>
  setMode?: (m: Mode) => void | Promise<void>
  /** The run's approval mode now, which its tasks start with (docs/agents.md). */
  mode?: () => Mode
}

/** A thread's claim: the run active on it. */
export interface RunClaim {
  agent: string
  thread: string
  id: string
}

export class Runs<R extends LiveRun, Mode extends string = string> {
  /** Runs by id, oldest first: the active ones and the last ones that ended. */
  private readonly byId = new Map<string, R>()
  /** runKey -> the thread's active run. */
  private readonly claims = new Map<string, RunClaim>()
  private readonly live = new Map<string, RunControls<Mode>>()

  /** Keep a run and make it its thread's active run. */
  start(run: R) {
    this.claims.set(runKey(run.agent, run.thread), { agent: run.agent, thread: run.thread, id: run.id })
    this.byId.set(run.id, run)
  }

  /** Forget the oldest runs past `keep` (active ones included, as they are the oldest only when stuck). */
  prune(keep: number) {
    for (const old of [...this.byId.keys()].slice(0, Math.max(0, this.byId.size - keep))) this.byId.delete(old)
  }

  get(id: string): R | undefined {
    return this.byId.get(id)
  }

  /** Forget a run (its thread's claim stays until released). */
  remove(id: string) {
    this.byId.delete(id)
  }

  /** Every run kept, oldest first. */
  list(): R[] {
    return [...this.byId.values()]
  }

  /** The id of the run active on a thread, if any. */
  activeId(agent: string, thread: string): string | undefined {
    return this.claims.get(runKey(agent, thread))?.id
  }

  /** The run active on a thread, if it is still kept. */
  activeFor(agent: string, thread: string): R | undefined {
    const id = this.activeId(agent, thread)
    return id === undefined ? undefined : this.byId.get(id)
  }

  /** Whether a thread has an active run. */
  busy(agent: string, thread: string): boolean {
    return this.claims.has(runKey(agent, thread))
  }

  /** Whether this run is still its thread's active run. */
  isCurrent(run: LiveRun): boolean {
    return this.claims.get(runKey(run.agent, run.thread))?.id === run.id
  }

  /** Free a thread for its next run. */
  release(agent: string, thread: string) {
    this.claims.delete(runKey(agent, thread))
  }

  /** The threads with an active run, all or one agent's. */
  active(agent?: string): RunClaim[] {
    const all = [...this.claims.values()]
    return agent === undefined ? all : all.filter((c) => c.agent === agent)
  }

  /** How many threads have an active run. */
  get activeCount(): number {
    return this.claims.size
  }

  setControls(id: string, controls: RunControls<Mode>) {
    this.live.set(id, controls)
  }

  controls(id: string): RunControls<Mode> | undefined {
    return this.live.get(id)
  }

  dropControls(id: string) {
    this.live.delete(id)
  }

  /** How many of a run's calls wait on the owner's answer now. */
  approvalsWaiting(id: string): number {
    return this.live.get(id)?.approvals.size ?? 0
  }
}
