import type { ConnectionId, OwnServer, ProviderConnection } from './connect.ts'
import type { AtifTrajectory } from './atif.ts'
import { APP_PASSWORD_NSIDS, type AppPasswordInfo, type CreatedAppPassword } from './app-passwords.ts'
// Client for the languid service (src/server.ts). Holds no agent credentials:
// only the service URL and the owner's bearer token.

import type { RunRecord } from './runs.ts'
import type { ComputerRules } from './permissions.ts'
import type { Policy } from './policy.ts'
import type { JoinToken } from './enroll.ts'
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type ClientIdentity,
  type Message,
  type Model,
  type SystemMessage,
  type ToolResultMessage,
  type UserMessage,
} from '@earendil-works/pi-ai'
import { withRetryAfter, XrpcError, xrpc } from './atproto/xrpc.ts'
import { cliLedger, tracked, UNANSWERED, type RetryLedger } from './client-retry.ts'
import type { Block, Via, Schedule, Wakeup, StrongRef, Machine, MachineTrigger } from './records.ts'
import type { SpaceRecord } from './atproto/space.ts'
import type { MethodApprovalQuestion, ToolExecutionResult, ToolStreamEvent } from './tool-stream.ts'
import type { State } from './state.ts'
import type { FeedbackOwnerNotice } from './feedback-notice.ts'
import type { ErrorReport, FeedbackItem, FeedbackReply, ReplyStatus, Sharing, TelemetryStatus } from './telemetry.ts'
import type { ErrorGroup, ErrorOccurrence } from './error-stream.ts'
import { getEnv } from './config.ts'

/** An open approval request, as ai.languid.approval.list returns it. */
/** How a style profile did on its held-out fifth (src/style-profile.ts). */
export type StyleValidation = { checksPass: { reference: number; contrast: number }; scorePass: { reference: number; contrast: number }; batchPass: { reference: number; contrast: number }; auc: number }
export interface ApprovalRequestView {
  uri: string
  cid: string
  thread: string
  call: { uri: string; cid: string }
  n?: number
  method?: string
  tool: string
  arguments: string
  intention?: string
  computer?: string
  always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }
  /** The owner's yeses in the last 30 days to the same always rule (src/always-suggest.ts). */
  allowedBefore?: number
  /** Auto's check sent the call here: why. */
  auto?: { reason: string; rule?: string; reversible?: string; covered?: string }
  /** A Machine run's ask: the Machine. It waits with no run. */
  machine?: { uri: string; cid: string }
  expiresAt: string
  createdAt: string
  /** Absent for a Machine or an external tool execution. */
  run?: string
}

export interface AgentInfo {
  name: string
  did: string
  handle: string
  space: string
  /** reasoning: how hard the model thinks (absent on older services). */
  model: { provider: string; id: string; reasoning?: string }
  blocks: Block[]
  /** Recorded assistant and compaction usage across retained threads; absent on older services. */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number }
  computers: string[]
  threads: { rkey: string; title: string }[]
  /** The permissions mode saved on the agent; absent on older services (then "ask"). */
  approval?: ApprovalMode
}

/** What computer tool calls that change things do: ask the owner, Auto's check, or run unasked. */
export type ApprovalMode = 'ask' | 'auto' | 'allow'

/** An agent's grading (ai.languid.agent.getGrading): `lines` is the service's wording, for clients to print as is. */
/** One agent's answer from ai.languid.agent.pause, resume or delete. */
export type ManyAgentsResult = { agent: string; ok: true; already?: boolean; wasPaused?: boolean; routines?: number; failed?: number; purgeAfter?: string } | { agent: string; ok: false; error: string }

export interface GradingStatus {
  agent: string
  handle: string
  on: boolean
  cap: { usd: number; per: 'day' | 'week' | 'month' } | null
  spent: { usd: number; since: string }
  ownerCap: { usd: number; per: 'day' | 'week' | 'month' } | null
  ownerSpent?: { usd: number; since: string }
  /** Where grades are written: the agent's own space, or a grader account's private space. */
  to: { kind: 'agent' | 'grader'; did: string; handle: string; space: string }
  /** Set when the grader account's sign-in can't write its grades yet: where to sign in again. */
  signIn?: string
  lines: string[]
}

/** What ai.languid.eval.examine answers: each criterion and whether it was kept, the rewrite, the practice messages. */
export interface ExamineResult {
  source: { case: string; by: string; note: string }
  model: string
  criteria: { id: string; description: string; kind: string; kept: boolean; why: string }[]
  rewrite: string
  practice: { rkey: string; message: string }[]
  run?: string
}

/** What ai.languid.eval.sleep answers: a pass's record (or an undo's count, or the nightly setting). */
export interface SleepResult {
  pass?: string
  running?: boolean
  undoneAt?: string
  removed?: number
  nightly?: boolean
  costUsdMicros?: number
  turns?: number
  signals?: Record<string, { candidates: number; confirmed: number }>
  items?: { id: string; description: string; kind: string; kept: boolean; why: string; via?: 'rewrite' | 'replay' }[]
  added?: { practice: string[]; tests: string[]; regressions: string[]; training?: string[] }
  /** The cap a pass started now runs under, in dollars of the owner's credit. */
  maxUsd?: number
  /** The agent's handle, as the owner names it. */
  handle?: string
  /** What a running pass is doing now. */
  progress?: string
  stopped?: string
}

/** What ai.languid.eval.getFix answers for one fix. */
export interface FixResult {
  fix: string
  running?: boolean
  error?: string
  status?: string
  kind?: 'append' | 'revert'
  lines?: string[]
  why?: string
  scores?: { before: { heldout: { passed: number; trials: number }; regression: { passed: number; trials: number } }; after: { heldout: { passed: number; trials: number }; regression: { passed: number; trials: number } }; marginPermille: number }
}

/** An ai.languid.eval.result without its transcript. */
export interface RunResult {
  uri: string
  hasTrajectory?: boolean
  case: { uri: string }
  trial: number
  status: string
  passed: boolean
  error?: string
  checks: { id: string; verdict: string; reason?: string; evidence?: { excerpt?: string }[] }[]
}

/** One group, as ai.languid.group.listGroups gives it. */
export interface GroupSummary {
  did: string
  handle: string
  displayName?: string
  status: 'member' | 'pending'
  roles: string[]
  spaces: { uri: string; name: string; read: boolean; write: boolean }[]
  mainSpace?: string
  readEverything: boolean
  dailyCapUsd?: number
  threads: { thread: string; requester: string; state: string; updatedAt: string }[]
}

export type RunEvent =
  | { seq: number; type: 'text'; text: string }
  | { seq: number; type: 'tool_call'; id: string; tool: string; arguments: string; computer?: string; step?: import('./app-view.ts').AppStep }
  | { seq: number; type: 'tool_result'; id: string; tool: string; output: string; isError: boolean }
  /** Only in runs that ask the owner (the web chat). */
  | { seq: number; type: 'approval'; id: string; tool: string; arguments: string; computer?: string; request?: string; always?: ApprovalRequestView['always']; allowedBefore?: number }
  | { seq: number; type: 'decision'; id: string; approved: boolean; reason?: string }

/** How the service took a message (ai.languid.agent.run). */
export interface RunStarted {
  /** The run answering it: a new one, or the thread's running one. Empty for a duplicate with no run going, or a message waiting for a client's turn to end. */
  run: string
  thread: string
  accepted: 'started' | 'queued' | 'duplicate'
  /** Where this message's events start in the run's events. */
  since: number
  /** The message record's AT URI; empty while it waits in the thread's queue. */
  message: string
  /** Its id in the thread's queue, while it waits there (a client's turn is going in the thread). */
  queued?: string
}

export interface RunStatus {
  run: string
  agent: string
  thread: string
  status: 'running' | 'done' | 'error'
  error?: string
  events: RunEvent[]
  /** Assistant text streamed so far in the current turn. */
  partial?: string
  stopped?: boolean
  next: number
  startedAt: string
  finishedAt?: string
  /** It ended with a Slow turn waiting for spare compute (src/speed.ts): the words to show, with no timer. */
  waiting?: { label: string; tag: string }
}

export interface ServiceModel {
  provider: string
  id: string
  name: string
  reasoning: boolean
  thinkingLevelMap?: Model<Api>['thinkingLevelMap']
  input: ('text' | 'image')[]
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number }
  contextWindow: number
  maxTokens: number
}

export interface ComputerStatus {
  name: string
  online: boolean
  rex?: 'off' | 'ready' | 'missing'
  lastSeenAt?: string
  registeredAt?: string
  /** Registered by an older version (tailnet runner); can't connect until it joins again. */
  legacy?: boolean
  /** Labels from the join code it used (env=prod, role=db). */
  labels?: Record<string, string>
}

export interface ThreadInfo {
  rkey: string
  title: string
  /** What to show for it: its title if the owner named it, else the start of the first user message. */
  name: string
  /** The owner named this thread, so `title` is a name rather than the placeholder it was created with. */
  named: boolean
  createdAt: string
  updatedAt: string
  messages: number
  /** Start of the first user message. */
  preview: string
  /** A run going on there, waiting on the owner, or one that failed in the last hour (the shell's states). */
  state?: 'running' | 'waiting' | 'failed'
  /** Brought in by languid import from this tool (claude-code, codex, letta, …). */
  imported?: string
}

/** Where a client works: the computer its computer tools default to, and its working directory there. */
export interface Session {
  computer?: string
  cwd?: string
  /** The window of the model this client runs turns on, when that isn't the agent's (local inference). */
  contextWindow?: number
}

export interface AgentPermissions {
  /** Each computer the agent has, and any with rules left for a name it no longer has (attached: false). */
  computers: { computer: string; attached: boolean; rules: ComputerRules }[]
  policy: Policy
  /** The agent uses the default script rules. */
  defaultPolicy: boolean
}

/** A tool that runs on a computer without asking (ai.languid.computer.permissions). */
export interface PermissionRule {
  computer: string
  tool: string
}

export interface RecordedCall {
  callId: string
  /** Present for tools supporting interactive method approval. */
  ref?: StrongRef
  tool: string
  computer?: string
  needsApproval: boolean
  blocked?: string
  /** Set when the session's mode decided the call: Auto's verdict, or "allowed" under Allow all. */
  auto?: { approved: boolean; reason: string; rule?: string }
}

export type SignupSummary = { did: string; handle: string; createdAt: string; lastSeenAt?: string; invite?: string; agents: string[]; steps: { step: string; at: string; detail?: string }[]; problems: { level: string; at: string; message: string; count?: number }[] }
export type OwnerSummary = { did: string; handle: string; createdAt: string; budgetUsd?: number; spentUsd: number; model?: { provider: string; model: string }; agents?: string[] }

/** How long answerApproval waits before each try again: about seven seconds in all, longer than a restart takes. */
const ANSWER_RETRY_MS = [500, 1500, 2500, 3000]
/** Waits between tries of a tool stream the service didn't answer (a deploy's restart takes up to ~30 s). */
const STREAM_RETRY_MS = [1000, 2000, 4000, 8000, 15000]
/** Waits between tries of a call a deploy's restart left unanswered: about a minute in all, twice what a restart takes. */
/** Statuses the proxy answers when no machine took the call: the service never saw it. */
const RESTART_REFUSED = new Set([502, 503])
export const RESTART_RETRY_MS = [1000, 2000, 4000, 8000, 15000, 15000, 15000]
/**
 * Call until the service answers, through a deploy's restart (RESTART_RETRY_MS). Only for calls safe to send
 * again: idempotent ones, or (with `statuses` 502/503 and `dropped` false) ones the proxy refused before the
 * service saw them.
 */
export async function untilAnswered<T>(call: (attempt: number) => Promise<T>, o: { statuses?: Set<number>; dropped?: boolean; signal?: AbortSignal; waits?: number[] } = {}): Promise<T> {
  const waits = o.waits ?? RESTART_RETRY_MS
  for (let i = 0; ; i++) {
    try {
      return await call(i)
    } catch (e) {
      if (o.signal?.aborted || i >= waits.length) throw e
      if (!(e instanceof XrpcError ? (o.statuses ?? UNANSWERED).has(e.status) : o.dropped !== false && e instanceof TypeError)) throw e
      await sleep(waits[i], o.signal)
    }
  }
}
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/** ai.languid.colibri.getSettings's answer. */
export interface ColibriSettingsView {
  spaces: { did: string; name: string; handle?: string; default: 'off' | 'mentions' | 'all'; channels: { space: string; name: string; level?: 'off' | 'mentions' | 'all' }[]; threads: boolean; typing: boolean; instructions: string; quiet?: number }[]
  join: boolean
  leave: boolean
  listening?: boolean
}

/** ai.languid.inbox.getPolicy's answer. */
export interface InboxPolicyView {
  inbox: string
  domains: string[]
  allow: string[]
  follows: boolean
  mutuals: boolean
  lines: string[]
}

export class LanguidClient {
  url: string
  agent: string
  /** The client label recorded on user turns this client sends (see VIA in records.ts). */
  via: Via = 'api'
  private headers: Record<string, string>
  /** Counts tries the service didn't answer and reports them on the next call (src/client-retry.ts). */
  ledger: RetryLedger | undefined = cliLedger()

  constructor(url: string, token: string, agent: string) {
    this.url = url
    this.agent = agent
    this.headers = { authorization: `Bearer ${token}` }
  }

  createSchedule(input: { prompt: string; startsAt: string; intervalSeconds?: number; enabled?: boolean }) {
    return this.post<{ schedule: SpaceRecord<Schedule> }>('ai.languid.run.createSchedule', input)
  }

  setScheduleEnabled(rkey: string, enabled: boolean) {
    return this.post('ai.languid.run.setScheduleEnabled', { rkey, enabled })
  }

  deleteSchedule(rkey: string) {
    return this.post('ai.languid.run.deleteSchedule', { rkey })
  }

  setJobWakeups(enabled: boolean) {
    return this.post('ai.languid.run.setJobWakeups', { enabled })
  }

  listWakeups() {
    return this.get<{ schedules: SpaceRecord<Schedule>[]; machines: SpaceRecord<Machine>[]; wakeups: SpaceRecord<Wakeup>[]; pending: StrongRef[]; wakeOnJobEnd: boolean }>('ai.languid.run.list')
  }

  /** The agent's runs, newest first (docs/site/records.md). Pass the returned cursor for the next page. */
  listRuns(params: { limit?: number; cursor?: string } = {}) {
    return this.get<{ runs: SpaceRecord<RunRecord>[]; cursor?: string }>('ai.languid.run.listRuns', params)
  }

  /** The agent's Machines (docs/routines.md), each with its runs today and latest run. */
  listMachines() {
    return this.get<{ machines: (SpaceRecord<Machine> & { runsToday: number; lastRun?: { uri: string; thread: string; createdAt: string; status: 'done' | 'waiting' | 'pending' } })[] }>('ai.languid.machine.listMachines')
  }

  createMachine(input: Partial<Omit<Machine, 'trigger'>> & { trigger: Partial<MachineTrigger> & { type: MachineTrigger['type'] } }) {
    return this.post<{ machine: SpaceRecord<Machine> }>('ai.languid.machine.create', input)
  }

  /** A routine with the agent's own permissions (ai.languid.routines.create): `trigger` as the lexicon has it. */
  createRoutine(input: { name: string; goal: string; trigger: Record<string, unknown> & { type: string }; enabled?: boolean }) {
    return this.post<{ machine: SpaceRecord<Machine> }>('ai.languid.routines.create', input)
  }

  /** Change some of a Machine's fields; `model: null` or `permissions: null` clears them. */
  updateMachine(rkey: string, input: Record<string, unknown>) {
    return this.post<{ machine: SpaceRecord<Machine> }>('ai.languid.machine.update', { rkey, ...input })
  }

  deleteMachine(rkey: string) {
    return this.post('ai.languid.machine.delete', { rkey })
  }

  /** This agent's error reports, and whether they're shared (src/telemetry.ts). */
  telemetryStatus() {
    return this.get<TelemetryStatus>('ai.languid.telemetry.getStatus')
  }

  /** Record a client-side error (a CLI crash) for this agent. */
  reportError(error: { name: string; message: string; stack?: string; method?: string; version?: string; platform?: string }) {
    return this.post<{ rkey?: string; decided: boolean; shared: boolean; recipient: string }>('ai.languid.telemetry.report', { error })
  }

  setErrorSharing(share: boolean) {
    return this.post<{ sharing: Sharing }>('ai.languid.telemetry.setSharing', { share })
  }

  /** Private maintainer triage. Never sends a reply or changes the original report. */
  triageFeedback(input: { feedback: string; status: 'open' | 'resolved'; note?: string; fix?: string }) {
    return this.post<{ triage: import('./feedback-triage.ts').FeedbackTriage }>('ai.languid.telemetry.triageFeedback', input)
  }

  /** Save the agent's feedback in its error-reports space (the feedback tool, run outside the service). */
  sendFeedback(feedback: { kind?: unknown; text?: unknown; provider?: string; model?: string }) {
    return this.post<{ saved: boolean; shared: boolean; recipient: string }>('ai.languid.telemetry.sendFeedback', feedback)
  }

  /** What agents shared with the maintainer, as text. The installation owner only. */
  feedbackInbox(opts: { kind?: string; limit?: number; status?: string; open?: boolean } = {}) {
    return xrpc<{ text: string }>(this.url, 'ai.languid.telemetry.feedbackInbox', { params: { ...opts, open: opts.open ? 'true' : undefined }, headers: this.headers, ledger: this.ledger })
  }

  /**
   * Shared feedback as items: each one's agent, rkey, private triage, and replyStatus (the latest
   * reply's status, or 'open' until there is one). The installation owner only.
   */
  feedbackItems(opts: { kind?: string; open?: boolean; status?: string; limit?: number } = {}) {
    const params: Record<string, unknown> = { format: 'json', ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.open ? { open: 'true' } : {}), ...(opts.status ? { status: opts.status } : {}), ...(opts.limit ? { limit: opts.limit } : {}) }
    return xrpc<{ items: (FeedbackItem & { uri: string; cid: string; agent: string; handle: string; replyStatus: string; triage?: import('./feedback-triage.ts').FeedbackTriage })[] }>(this.url, 'ai.languid.telemetry.feedbackInbox', { params, headers: this.headers, ledger: this.ledger })
  }

  /** Answer one agent's feedback; the agent is told on its next turn. The installation owner only. */
  replyFeedback(reply: { agent: string; rkey: string; status: ReplyStatus; text: string; version?: string; action?: string }) {
    return xrpc<{ rkey: string; reply: FeedbackReply; owner?: FeedbackOwnerNotice }>(this.url, 'ai.languid.telemetry.replyFeedback', { body: reply, headers: this.headers, ledger: this.ledger })
  }

  /** Tell an agent's owner, in their Inbox, about the latest reply to one feedback item (once per reply). The installation owner only. */
  notifyFeedbackOwner(input: { agent: string; rkey: string; action?: string; dryRun?: boolean }) {
    return xrpc<{ owner: FeedbackOwnerNotice }>(this.url, 'ai.languid.telemetry.notifyFeedbackOwner', { body: input, headers: this.headers, ledger: this.ledger })
  }

  /** The launch numbers per day (src/site-traffic.ts). The installation owner only. */
  getTraffic(days?: number) {
    return xrpc<import('./site-traffic.ts').TrafficReport>(this.url, 'ai.languid.ops.getTraffic', { params: days ? { days } : {}, headers: this.headers, ledger: this.ledger })
  }

  /** The error stream (src/error-stream.ts): error groups by signature. The installation owner only. */
  listErrors(params: { since?: string; source?: string; code?: string; subject?: string; status?: string; limit?: number; warn?: boolean } = {}) {
    return xrpc<{ groups: ErrorGroup[]; total: number; since: string; fromMemory: boolean }>(this.url, 'ai.languid.ops.listErrors', { params, headers: this.headers, ledger: this.ledger })
  }

  /** One error group and its latest occurrences. */
  getError(signature: string, limit?: number) {
    return xrpc<{ group: ErrorGroup; occurrences: ErrorOccurrence[] }>(this.url, 'ai.languid.ops.getError', { params: { signature, ...(limit ? { limit } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** Mark an error group acknowledged or resolved, or open again. */
  updateError(signature: string, status: 'open' | 'acknowledged' | 'resolved', note?: string) {
    return xrpc<{ signature: string; status: string }>(this.url, 'ai.languid.ops.updateError', { body: { signature, status, ...(note ? { note } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** The maintainer's replies this agent hasn't been told of yet, as notes; marked told (a local run's next turn). */
  takeFeedbackReplies() {
    return this.post<{ notes: string[] }>('ai.languid.telemetry.takeReplies')
  }

  clearErrors() {
    return this.post<{ deleted: number }>('ai.languid.telemetry.clear')
  }

  /** Error reports other owners shared with the signed-in account. */
  listSharedErrors(limit = 100) {
    return xrpc<{ agents: { agent: string; handle: string; reports: (ErrorReport & { rkey: string })[]; feedback?: (FeedbackItem & { uri: string; cid: string })[] }[] }>(this.url, 'ai.languid.telemetry.listShared', { params: { limit }, headers: this.headers, ledger: this.ledger })
  }

  /** The agent's Colibri Spaces, channels and levels (src/colibri.ts readColibriSpaces). */
  getColibriSettings() {
    return this.get<ColibriSettingsView>('ai.languid.colibri.getSettings')
  }

  /** One Colibri room setting, named in words; the service resolves the Space and channel and says what's wrong. */
  setColibriSetting(input: { space?: string; target: string; value: string }) {
    return this.post<{ changed: string; same: boolean }>('ai.languid.colibri.setSetting', input)
  }

  /** A client for the service configured in local state (`languid serve` writes it). */
  static fromState(state: State, agent: string) {
    const url = getEnv('LANGUID_SERVER') ?? state.server?.url
    const token = getEnv('LANGUID_SERVER_TOKEN') ?? state.server?.token
    if (!url || !token) throw new Error('not signed in; run: languid login')
    return new LanguidClient(url, token, agent)
  }

  private get<T>(nsid: string, params: Record<string, unknown> = {}) {
    return xrpc<T>(this.url, nsid, { params: { agent: this.agent, ...params }, headers: this.headers, ledger: this.ledger })
  }
  private post<T>(nsid: string, body: Record<string, unknown> = {}, signal?: AbortSignal) {
    return xrpc<T>(this.url, nsid, { body: { agent: this.agent, ...body }, headers: this.headers, ledger: this.ledger, signal })
  }

  /** The owner's model connections (src/connect.ts): ChatGPT, Grok, Claude, OpenRouter. */
  async listConnections() {
    return (await this.get<{ connections: ProviderConnection[] }>('ai.languid.connection.list')).connections
  }

  /** The connections, and the owner's own model servers (src/custom-endpoints.ts). Older services send no servers. */
  async listConnectionsAndServers() {
    const r = await this.get<{ connections: ProviderConnection[]; servers?: OwnServer[] }>('ai.languid.connection.list')
    return { connections: r.connections, servers: r.servers ?? [] }
  }

  /** Add one of the owner's own model servers, or change one (`server`: its id). The service sends it a test message first. */
  async saveServer(input: Record<string, unknown>) {
    return (await this.post<{ server: OwnServer }>('ai.languid.connection.saveServer', input)).server
  }

  async removeServer(server: string) {
    return (await this.post<{ removed: OwnServer }>('ai.languid.connection.removeServer', { server })).removed
  }

  /** Start a ChatGPT or Grok device sign-in; the answer carries the code once the provider sends it. */
  async startConnection(provider: ConnectionId) {
    return (await this.post<{ connection: ProviderConnection }>('ai.languid.connection.start', { provider })).connection
  }

  /** Save a Claude or OpenRouter API key on the service, once the provider accepts it. */
  async setConnectionKey(provider: ConnectionId, key: string) {
    return (await this.post<{ connection: ProviderConnection }>('ai.languid.connection.setKey', { provider, key })).connection
  }

  /** Disconnect a plan, remove a key, or cancel a sign-in in progress. */
  async removeConnection(provider: ConnectionId) {
    return (await this.post<{ connection: ProviderConnection }>('ai.languid.connection.remove', { provider })).connection
  }

  describe() {
    return this.get<AgentInfo>('ai.languid.agent.describe')
  }

  /**
   * Create an agent for the signed-in owner. Its space is created under the owner's own DID. `{ handle }` is the
   * full handle it gets, which the service checks; `{ name }` gets the service's handle domain.
   */
  createAgent(who: { name: string } | { handle: string }, model?: { provider: string; model: string }) {
    return xrpc<{ name: string; did: string; handle: string; space: string }>(this.url, 'ai.languid.agent.create', { body: { ...who, model }, headers: this.headers, ledger: this.ledger })
  }

  /** Agent spaces a failed create left under the signed-in owner's DID: what each holds, or (`remove`) delete the empty ones. */
  straySpaces(names: string[], remove = false) {
    return xrpc<{ spaces: { name: string; space: string; status: 'gone' | 'empty' | 'deleted' | 'kept'; reason?: string }[] }>(this.url, 'ai.languid.agent.straySpaces', { body: { names, delete: remove }, headers: this.headers, ledger: this.ledger })
  }

  /** Models the service can call for its agents. */
  async listModels() {
    return (await this.get<{ models: ServiceModel[] }>('ai.languid.model.list')).models
  }

  /**
   * One model call, made by the service: it compiles the context from the agent's records and calls
   * the agent's configured model with its own credentials. Returns pi-ai's event stream, so it can be a
   * pi provider's streamSimple. `model` only labels errors; the service decides which model answers.
   */
  streamModel(model: Model<any>, thread: string, opts: Session & { reasoning?: string; identity?: ClientIdentity; signal?: AbortSignal; tools?: string[] } = {}): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream()
    const fail = (message: string, reason: 'error' | 'aborted' = 'error') => {
      const error: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: reason,
        errorMessage: message,
        timestamp: Date.now(),
      }
      stream.push({ type: 'error', reason, error })
    }
    // Pushed anything yet: until then, a restart's 502 or a stream cut off before its first event is tried again.
    let pushed = false
    const attempt = async (): Promise<'retry' | void> => {
      let res: Response
      try {
        res = await tracked(
          this.ledger,
          'ai.languid.model.stream',
          (retry) =>
            fetch(new URL('/xrpc/ai.languid.model.stream', this.url), {
              method: 'POST',
              headers: { ...this.headers, ...retry, 'content-type': 'application/json' },
              body: JSON.stringify({
                agent: this.agent,
                thread,
                computer: opts.computer,
                cwd: opts.cwd,
                reasoning: opts.reasoning,
                identity: opts.identity,
                ...(opts.tools ? { tools: opts.tools } : {}),
              }),
              signal: opts.signal,
            }),
          (r) => r.status,
        )
      } catch (e: any) {
        if (!opts.signal?.aborted && e instanceof TypeError) return 'retry'
        return fail(opts.signal?.aborted ? 'aborted' : `languid service unreachable: ${e.message}`, opts.signal?.aborted ? 'aborted' : 'error')
      }
      if (!res.ok || !res.body) {
        if (UNANSWERED.has(res.status)) return 'retry'
        const body: any = await res.json().catch(() => ({}))
        return fail(`languid service: ${body.error ?? res.status}${body.message ? `: ${body.message}` : ''}`)
      }
      let partial: AssistantMessage | undefined
      let buffer = ''
      let ended = false
      const handle = (line: string) => {
        if (!line.trim()) return
        const event = JSON.parse(line) as AssistantMessageEvent
        if ('partial' in event && event.partial) partial = event.partial
        else if (partial && (event.type === 'text_delta' || event.type === 'thinking_delta')) {
          const block: any = partial.content[event.contentIndex]
          if (block?.type === 'text' && event.type === 'text_delta') block.text += event.delta
          if (block?.type === 'thinking' && event.type === 'thinking_delta') block.thinking += event.delta
          ;(event as any).partial = partial
        }
        if (event.type === 'done' || event.type === 'error') ended = true
        pushed = true
        stream.push(event)
      }
      try {
        const decoder = new TextDecoder()
        for await (const chunk of res.body as any) {
          buffer += decoder.decode(chunk, { stream: true })
          let nl
          while ((nl = buffer.indexOf('\n')) >= 0) {
            handle(buffer.slice(0, nl))
            buffer = buffer.slice(nl + 1)
          }
        }
        handle(buffer)
        if (!ended && !pushed && !opts.signal?.aborted) return 'retry'
        if (!ended) fail('languid service closed the stream early')
      } catch (e: any) {
        if (!ended && !pushed && !opts.signal?.aborted) return 'retry'
        if (!ended) fail(opts.signal?.aborted ? 'aborted' : `languid stream failed: ${e.message}`, opts.signal?.aborted ? 'aborted' : 'error')
      }
    }
    ;(async () => {
      // A deploy's restart: wait it out (about a minute), then say the service is unreachable.
      for (let i = 0; ; i++) {
        let next: 'retry' | void
        try {
          next = await attempt()
        } catch (e: any) {
          return fail(`languid stream failed: ${e?.message ?? e}`)
        }
        if (next !== 'retry') return
        if (i >= RESTART_RETRY_MS.length) return fail('languid service unreachable: it did not answer for about a minute (restarting?)')
        try {
          await sleep(RESTART_RETRY_MS[i], opts.signal)
        } catch {
          return fail('aborted', 'aborted')
        }
      }
    })()
    return stream
  }

  async getContext(thread: string, session: Session = {}) {
    return (await untilAnswered(() => this.get<{ messages: (SystemMessage | Message)[] }>('ai.languid.agent.getContext', { thread, ...session }))).messages
  }

  /** A thread as apps draw it (src/app-view.ts): your messages, routine starts, task results, replies with their steps. */
  async threadItems(thread: string) {
    return this.get<{ items: import('./app-view.ts').AppItem[]; hidden: number; run?: string; rexJobs?: ReturnType<typeof import('./rex-service.ts').rexJobs>; waiting?: { label: string; tag: string; speed: 'slow' } }>('ai.languid.thread.getItems', { thread })
  }

  /** Show an existing job on its original computer, never replay the command. */
  async openRex(thread: string, job: string) {
    return this.post<{ session: string; computer: string; message: string }>('ai.languid.thread.openRex', { thread, job })
  }

  /** The model menu for apps: the agent's current model and the offered ones, grouped. */
  async modelPicker() {
    return this.get<{ current: { provider: string; id: string; name: string; reasoning: string; levels?: string[] }; groups: { label: string; models: { provider: string; id: string; name: string; levels?: string[] }[] }[] }>('ai.languid.model.picker', {})
  }

  /** Home for apps: the greeting in `zone`, the day's ideas for this agent, and every agent with its state. */
  async home(zone?: string) {
    return this.get<{ greeting: string; ideas: { text: string; sub: string; thread?: string }[]; agents: { name: string; state: string; thread?: string }[] }>('ai.languid.home.get', zone ? { zone } : {})
  }

  /** The agent's threads, most recently active first. */
  async listThreads() {
    return (await this.get<{ threads: ThreadInfo[] }>('ai.languid.thread.list', {})).threads
  }

  /** Without a change, read the current cutoff and the latest completed reply. */
  threadMark(thread: string, change?: import('./thread-mark.ts').ThreadMarkChange) {
    return this.post<import('./thread-mark.ts').ThreadMarkStatus>('ai.languid.thread.mark', { thread, ...change })
  }

  /** A thread as an ATIF trajectory, its task threads embedded (docs/site/trajectories.md). */
  async exportTrajectory(thread: string) {
    return (await this.get<{ trajectory: AtifTrajectory }>('ai.languid.conversation.exportTrajectory', { thread, format: 'atif' })).trajectory
  }

  /** Examine one of the owner's saved cases: criteria that discriminate, and practice cases (src/examiner.ts). */
  async examineCase(input: { case: string; by?: 'holdout' | 'owner' | 'agent'; practice?: number; baseline?: number; split?: 'practice' | 'test' }, seen: (progress: string) => void = () => undefined) {
    // A job (async first): followed to its end through a busy or restarting service. An older service answers with the result.
    const r = await this.post<ExamineResult | { job: string }>('ai.languid.eval.examine', { ...input, async: true })
    if (!('job' in r)) return r
    return (await this.trainWaitJob(r.job, seen)) as ExamineResult
  }

  /** Write eval cases into the agent's repo (what it may learn from) or the holdout. */
  async putCases(cases: { rkey: string; value: Record<string, unknown> }[], by: 'agent' | 'owner' | 'holdout' = 'agent') {
    return this.post<{ written: number }>('ai.languid.eval.putCases', { cases, by })
  }

  /** Training (src/training.ts): the oldest queued run of the signed-in owner's, now claimed by `worker`; {} when none waits. */
  async trainClaim(worker: string) {
    // history: this client downloads a history run's data (src/train-worker.ts datasetFile); older ones only train on files.
    return this.post<{ key?: string; run?: import('./training.ts').TrainRun }>('ai.languid.train.claim', { worker, history: true })
  }

  /** Build training data from an agent's history: into a run (key), or a preview of its counts (agent). Answers with a job. */
  async trainBuildDataset(input: { agent: string } | { key: string }) {
    return this.post<{ job: string }>('ai.languid.train.buildDataset', input)
  }

  /** A history run's built examples, for the computer that trains it. */
  /**
   * A history run's examples streamed into a file (one JSON example a line), never held whole in memory: how many,
   * and what changed in the agent's records since it was built. Undefined from a service without the stream.
   */
  async trainStreamDataset(key: string, file: string): Promise<{ examples: number; drift?: { changed: number; missing: number } } | undefined> {
    const res = await fetch(`${this.url}/xrpc/ai.languid.train.streamDataset?key=${encodeURIComponent(key)}`, { headers: { ...this.headers, 'accept-encoding': 'gzip' } })
    if (res.status === 404 && /MethodNotImplemented/.test(await res.clone().text())) return undefined
    if (!res.ok || !res.body) {
      const b = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
      throw new Error(`ai.languid.train.streamDataset: ${res.status} ${b.error ?? ''}: ${b.message ?? res.statusText}`)
    }
    const head = JSON.parse(res.headers.get('x-languid-dataset') ?? '{}') as { drift?: { changed: number; missing: number } }
    const { createWriteStream } = await import('node:fs')
    const { Readable } = await import('node:stream')
    const { pipeline } = await import('node:stream/promises')
    let n = 0
    let last = ''
    const counter = new (await import('node:stream')).Transform({
      transform(chunk: Buffer, _e, done) {
        const t = last + chunk.toString('utf8')
        const lines = t.split('\n')
        last = lines.pop() ?? ''
        n += lines.filter((l) => l.trim()).length
        done(null, chunk)
      },
      flush(done) {
        if (last.trim()) n++
        done(null, last.length && !last.endsWith('\n') ? '\n' : undefined)
      },
    })
    await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(file, { mode: 0o600 }))
    return { examples: n, ...(head.drift ? { drift: head.drift } : {}) }
  }

  async trainGetDataset(key: string) {
    return this.get<{ examples: { messages: unknown[]; tools: unknown[] }[] }>('ai.languid.train.getDataset', { key })
  }

  /** Report on a training run: progress, loss, a checkpoint or its end. Answers with the run's status (stopped: stop). */
  async trainReport(key: string, report: import('./training.ts').Report) {
    return this.post<{ status: string }>('ai.languid.train.report', { key, ...report })
  }

  /** Queue a training run, as the page's form does (fields by the form's names). */
  async trainCreate(fields: Record<string, string | number>) {
    return (await this.post<{ key: string }>('ai.languid.train.create', fields)).key
  }

  /** Rollouts (src/train-rollouts.ts): k trials of each case on a model, written into the training run's space. Answers with the eval run's URI. */
  async trainSample(input: { key: string; cases: string[]; k?: number; model?: string; by?: 'agent' | 'owner' }) {
    return (await this.post<{ run: string }>('ai.languid.train.sample', input)).run
  }

  /** A training run's rollouts: each batch, or as training data (sft: passing trials; pairs: pass/fail pairs) with the refs used. */
  async trainData(key: string, format?: 'sft' | 'pairs', run?: string) {
    return this.get<{ rollouts?: { uri: string; model: string; status: string; trials: number; passed: number; createdAt: string }[]; sft?: unknown[]; pairs?: unknown[]; from?: { uri: string; cid: string }[] }>('ai.languid.train.getData', { key, ...(format ? { format } : {}), ...(run ? { run } : {}) })
  }

  /**
   * Log to a training run from any trainer (ai.languid.train.log): step points by series name (loss, reward,
   * reward/<part>, …), checkpoints, cost in dollars and status. `run` is a key or a name; a new name makes the run
   * (with base and method).
   */
  async trainLog(input: { agent: string; run: string; base?: string; method?: string; status?: 'running' | 'done' | 'failed'; cost?: number; lossBatch?: number; removeCheckpoints?: number[]; step?: number; steps?: number; points?: { step: number; values: Record<string, number> }[]; checkpoints?: { step: number; sampler: string; name?: string }[]; rollouts?: unknown[] }) {
    return this.post<{ key: string; status: string; created: boolean; rollouts?: number }>('ai.languid.train.log', input)
  }

  /** Score a run's checkpoints and, when missing or stale, the agent's current model, in the background. */
  async trainEvaluate(input: { key: string; steps?: number[]; current?: boolean; force?: boolean; trials?: number; maxCost?: number }) {
    return this.post<{ checkpoints: number; current: boolean; reused?: boolean; maxCost?: number; estimate?: string }>('ai.languid.train.evaluate', input)
  }

  /** A run and its scores: each checkpoint's newest complete scores, an attempt after them, why one failed, its gate. */
  async trainGetRun(input: { run?: string; agent?: string }) {
    return this.get<TrainRunShow>('ai.languid.train.getRun', input)
  }

  /** What scoring a run's current model would cost, before it runs, and whether its scores can be reused. */
  async trainEstimate(key: string, trials?: number) {
    return this.get<{ model: string; modelName: string; trials: number; evals: number; standards?: number; replays: number; current: { usd: number; reusable: boolean }; checkpoints: { step: number; usd?: number }[] }>('ai.languid.train.estimate', { key, ...(trials ? { trials } : {}) })
  }

  /** Make episodes for an agent: cut from its threads (generate), or hand-made cases under an ATIF file's prompt and tools (import). */
  async trainPutEpisodes(input: { agent: string; mode: 'generate'; channels?: string[] } | { agent: string; mode: 'import'; cases: string; context: unknown; label?: string; maxSteps?: number }) {
    return this.post<{ job?: string; count?: number; holdout?: number; kinds?: Record<string, number> }>('ai.languid.train.putEpisodes', input)
  }

  /** Fit the agent's style profile from JSONL of {text, contrast?, at?}, kept private on the service. */
  async trainFitStyle(agent: string, texts: string, label?: string) {
    return this.post<{ fittedAt: string; reference: number; contrast: number; checks: number; batchChecks: number; validation: StyleValidation }>('ai.languid.train.fitStyle', { agent, texts, ...(label ? { label } : {}) })
  }

  /** Score texts against the agent's style profile; without texts, what the profile holds. */
  async trainScoreStyle(agent: string, texts: string[] = []) {
    type Summary = { fittedAt: string; reference: number; contrast: number; checks: number; batchChecks: number; validation: StyleValidation }
    return this.post<{ profile: Summary | null; replies?: { passed: boolean; score: number; checks: [number, number]; failed: { feature: string; value: number }[] }[]; batch?: { replies: number; passed: [number, number]; replyPass: number; meanScore: number; metrics: { metric: string; value: number; min: number; max: number; pass: boolean }[] } }>('ai.languid.train.scoreStyle', { agent, texts })
  }

  /** Validate the agent's episode checks again now: each check's agreement on what the agent really did, and whether it is flagged. */
  async trainValidateChecks(agent: string) {
    return this.post<{ job: string }>('ai.languid.train.validateChecks', { agent })
  }

  /** A long Training call's job (generating episodes, validating checks): how it's going, and its result once done. */
  async trainGetJob(job: string) {
    // A short wait: a poll that hangs on a busy host is retried, not waited out (trainWaitJob).
    return xrpc<{ id: string; kind: string; agent: string; status: 'running' | 'done' | 'failed'; progress?: string; result?: unknown; error?: string; startedAt: string; endedAt?: string }>(this.url, 'ai.languid.train.getJob', {
      params: { agent: this.agent, job },
      headers: this.headers,
      ledger: this.ledger,
      signal: AbortSignal.timeout(20_000),
    })
  }

  /**
   * Follow a job to its end, calling `seen` with each new progress line. A busy or restarting service doesn't end it:
   * timeouts, 5xx (Cloudflare's 524 too) and dropped connections are tried again, backing off to 30 s, for as long as
   * the job exists; a job missing over a restart is looked for again for a few minutes (jobs are kept across restarts).
   */
  async trainWaitJob(job: string, seen: (progress: string) => void, o: { sleep?: (ms: number) => Promise<void>; missingFor?: number } = {}) {
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)))
    let last = ''
    let wait = 3000
    let missing = 0
    for (;;) {
      let j: Awaited<ReturnType<LanguidClient['trainGetJob']>>
      try {
        j = await this.trainGetJob(job)
        wait = 3000
        missing = 0
      } catch (e) {
        const msg = e instanceof Error ? `${e.message} ${(e as { cause?: { code?: string } }).cause?.code ?? ''}` : String(e)
        const gone = /JobNotFound|\b404\b/.test(msg)
        if (gone && ++missing > (o.missingFor ?? 10)) throw new Error('the job is gone: the service lost it; run the command again')
        if (!gone && !transient(msg)) throw e
        seen(gone ? 'the service is restarting; waiting for the job' : `the service is busy (${msg.trim().slice(0, 60)}); trying again`)
        await sleep(wait)
        wait = Math.min(30_000, wait * 2)
        continue
      }
      if (j.progress && j.progress !== last) seen((last = j.progress))
      if (j.status === 'done') return j.result
      if (j.status === 'failed') throw new Error(j.error ?? 'the job failed')
      await sleep(3000)
    }
  }

  /** A trainer's reward for one rollout on a training episode: the checks and the reward, flagged checks left out. */
  async trainScoreReply(input: { agent: string; episode: string; steps: { text: string; calls: { name: string; args: Record<string, unknown> }[] }[] }) {
    return this.post<{ passed: boolean; reward: number; end: string; sends: number; checks: { name: string; gate: boolean; passed: boolean; flagged?: boolean }[]; error?: string }>('ai.languid.train.scoreReply', input)
  }

  /** The agent's eval results between two times, each with what its trial tried to send. */
  async evalListResults(input: { since?: string; until?: string; space?: 'main' | 'holdout' | 'all' }) {
    return this.get<{ results: { uri: string; createdAt: string; run: string; trial?: number; case?: string; model?: string; ranOn: string; status?: string; passed?: boolean; sends: { tool: string; at?: string; collection?: string; text?: string; reply?: { root?: string; parent?: string } }[] }[]; unread?: { space: string; repo: string; reason: string }[] }>('ai.languid.eval.listResults', input)
  }

  /** When the agent's replies to others were good (validation's known-good moments); `says` is the service's line. */
  async trainGoodEra(agent: string) {
    return this.get<{ agent: string; goodEra?: { from?: string; until?: string }; says: string }>('ai.languid.train.getGoodEra', { agent })
  }

  /** Train on the community suite: turn it on or off, or (without `on`) read it; `says` is the service's line. */
  async trainSetCommunity(input: { agent: string; on?: boolean }) {
    return this.post<{ agent: string; community: boolean; holdout: number; examples: number; says: string }>('ai.languid.train.setCommunity', input)
  }

  /** Set the agent's good era (YYYY-MM-DD, `until` not included); both empty clears it. */
  async trainSetGoodEra(input: { agent: string; from?: string; until?: string }) {
    return this.post<{ agent: string; goodEra?: { from?: string; until?: string }; says: string }>('ai.languid.train.setGoodEra', input)
  }

  /** Import past replies the owner says were good (JSONL text) as validation's known-good references. */
  async trainImportGood(agent: string, replies: string) {
    return this.post<{ added: number; kept: number; says: string }>('ai.languid.train.importGood', { agent, replies })
  }

  /** The agent's label tasks (src/annotate.ts), newest first, with each question's answers and the judge's agreement. */
  async annotateList(agent: string) {
    return this.get<Awaited<ReturnType<import('./annotate-service.ts').AnnotateService['list']>>>('ai.languid.annotate.listTasks', { agent })
  }

  /** A label task from JSONL items, or the agent's newest replies; asks the agent's checks unless questions are given. */
  async annotateCreate(input: { agent: string; items?: string; replies?: number; name?: string; questions?: string[] }) {
    return this.post<{ key: string; agent?: string; name: string; count: number; questions: number; says: string }>('ai.languid.annotate.createTask', input)
  }

  /** One task, or every task, with items and answers. */
  async annotateExport(input: { agent: string; task?: string }) {
    return this.get<{ agent: string; tasks: unknown[] }>('ai.languid.annotate.exportTasks', input)
  }

  async annotateDelete(input: { agent: string; task: string }) {
    return this.post<{ deleted: string }>('ai.languid.annotate.deleteTask', input)
  }

  /** Stretches of the agent's history never trained on: add one (from, to, why), clear them, or read them. */
  async trainExcluded(input: { agent: string; from?: string; to?: string; why?: string; clear?: boolean }) {
    return this.post<{ agent: string; excluded: { from: string; to: string; why?: string }[]; says: string }>('ai.languid.train.setExcluded', input)
  }

  /** One step's rollouts on a run (src/rollouts.ts): its numbers and each rollout. */
  async trainRollouts(key: string, step: number) {
    return this.get<{ step: number; stats: Record<string, unknown>; rollouts: import('./rollouts.ts').Rollout[] }>('ai.languid.train.getRollouts', { key, step })
  }

  /** A run's failing exact-check replays per checkpoint (optionally one step or check). */
  async trainFailures(input: { run: string; step?: number; check?: string }) {
    return this.get<{ run: string; checkpoints: { step: number; name?: string; counts: Record<string, number>; failures: import('./training.ts').CheckFailure[] }[]; notKept?: number[]; says?: string }>('ai.languid.train.getFailures', input)
  }

  /** Mark a moment bad for validating the agent's checks: a thread key, or an episode id. */
  async trainMarkBad(input: { agent: string; ref: string; note?: string; kind?: 'bad' | 'silent'; eval?: string }) {
    return this.post<{ marks: number }>('ai.languid.train.markBad', input)
  }

  /** Grade the agent's replies against its evals (a decision model, after each run), or stop. */
  async setGrading(on: boolean) {
    return this.post<{ on: boolean }>('ai.languid.agent.setGrading', { on })
  }

  /** The agent's grading as the service states it: on or off, its cap and the owner's, what's spent, where grades go. */
  async gradingStatus() {
    return this.get<GradingStatus>('ai.languid.agent.getGrading')
  }

  /** Change the agent's grading: on or off, its cap (dollars, or null for no limit, over `per`), or where grades go. */
  async changeGrading(input: { on?: boolean; cap?: { usd: number | null; per?: string }; to?: string }) {
    return this.post<GradingStatus>('ai.languid.agent.setGrading', input)
  }

  /** The owner's grading cap across all their agents (dollars, or null for none, over `per`). */
  async setOwnerGradeCap(input: { usd: number | null; per?: string }) {
    return this.post<{ cap: { usd: number; per: string } | null; spent: { usd: number; since: string } | null; lines: string[] }>('ai.languid.owner.setGradeCap', input)
  }

  /** The agent's episode sets; with format train, the episodes a trainer may learn from. */
  async trainGetEpisodes(agent: string, format?: 'train') {
    return this.get<{ sets: { key: string; source: string; label: string; count: number; holdout: number; kinds: Record<string, number>; createdAt: string }[]; contexts?: Record<string, unknown>; episodes?: unknown[] }>('ai.languid.train.getEpisodes', { agent, ...(format ? { format } : {}) })
  }

  /** Run cases by key on scratch copies of the agent, optionally on another model; answers with the run's URI. */
  async runCases(input: { cases: string[]; by?: 'agent' | 'owner' | 'holdout'; trials?: number; model?: string; judge?: string }) {
    return (await this.post<{ run: string }>('ai.languid.eval.runCases', input)).run
  }

  /** The sleep-time pass: run it now over the last `hours`, undo one, or turn the nightly pass on or off. */
  async sleep(input: { hours?: number; maxUsd?: number; undo?: string; nightly?: boolean }) {
    return this.post<SleepResult>('ai.languid.eval.sleep', input)
  }

  /** A sleep-time pass's record, or `running` while it goes on; without a pass, every pass. */
  async getSleep(pass?: string) {
    return this.get<SleepResult & { running?: boolean; error?: string; passes?: SleepResult[] }>('ai.languid.eval.getSleep', pass ? { pass } : {})
  }

  /** Set (dollars a day) or remove (null) this agent's daily credit cap. */
  /** Whose inbox messages wake the agent (src/inbox.ts). */
  inboxPolicy() {
    return this.get<InboxPolicyView>('ai.languid.inbox.getPolicy')
  }
  setInboxPolicy(change: { allow?: string[]; domains?: string[]; follows?: boolean; mutuals?: boolean }) {
    const body: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(change)) if (v !== undefined) body[k] = v
    return this.post<InboxPolicyView>('ai.languid.inbox.setPolicy', body)
  }

  setSpendCap(dailyUsd: number | string | null) {
    return this.post<{ dailyUsd?: number }>('ai.languid.agent.setSpendCap', { dailyUsd })
  }

  /** Make an agent or bring it in line with a fleet spec (ai.languid.agent.apply). */
  applyAgent(spec: Record<string, unknown>, dryRun = false) {
    return xrpc<{ name: string; handle?: string; did?: string; created: boolean; changes: string[]; webhooks?: Record<string, string>; dryRun?: boolean }>(this.url, 'ai.languid.agent.apply', { body: { spec, ...(dryRun ? { dryRun: true } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** Pause, resume or delete many of the owner's agents (at most 100 a call): one result per agent. */
  manyAgents(action: 'pause' | 'resume' | 'delete', agents: string[]) {
    return xrpc<{ results: ManyAgentsResult[] }>(this.url, `ai.languid.agent.${action}`, { body: { agents, ...(action === 'delete' ? { confirm: 'delete' } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** What each of the owner's agents spent over the last `days` days (src/spend-caps.ts agentSpend). */
  usageByAgent(days = 1) {
    return xrpc<{ days: number; agents: import('./spend-caps.ts').AgentSpend[] }>(this.url, 'ai.languid.usage.byAgent', { params: { days }, headers: this.headers, ledger: this.ledger })
  }

  /** The agent's instructions: read them, set them, append lines, or undo the last change. */
  async instructions(input: { set?: string; append?: string; undo?: boolean } = {}) {
    return this.post<{ instructions: string; version?: string; undone?: string }>('ai.languid.agent.instructions', input)
  }

  /** Try the cheapest fix for cases' checks (an instruction edit, tested); answers at once with the fix's key. */
  async fix(input: { cases: string[]; maxUsd?: number; revert?: boolean }) {
    return this.post<{ fix: string; running?: boolean; status?: string }>('ai.languid.eval.fix', input)
  }

  /** A fix's record: `running` until it's scored, then its status, lines and scores. */
  async getFix(fix: string) {
    return this.get<FixResult>('ai.languid.eval.getFix', { fix })
  }

  /** One eval result's ATIF trajectory. */
  async resultTrajectory(result: string) {
    return (await this.get<{ trajectory: AtifTrajectory }>('ai.languid.eval.getResultTrajectory', { result })).trajectory
  }

  /** Ask the grading judge again with graders and choices reordered (src/judge-order.ts): a job, followed to its end. */
  async checkOrder(input: { grader?: string; replies?: number; rounds?: number }, seen: (progress: string) => void = () => undefined) {
    const r = await this.post<{ job: string }>('ai.languid.eval.checkOrder', input)
    return (await this.trainWaitJob(r.job, seen)) as Omit<import('./judge-order.ts').OrderReport, 'byQuestion'> & { judge: string; replies: number; graders: number; costUsd: number; line: string; byQuestion: (import('./judge-order.ts').QuestionOrder & { title?: string; grader?: string })[] }
  }

  /** Review a case or grader (by key) or a draft: located findings, problems first (src/eval-review.ts). Writes nothing. */
  async reviewEval(input: { case?: string; grader?: string; draft?: unknown; by?: 'owner' | 'agent' | 'holdout'; model?: boolean }) {
    return this.post<import('./eval-review.ts').ReviewReport & { model?: string; modelError?: string }>('ai.languid.eval.review', input)
  }

  /** An eval run's record and its results, without transcripts. */
  async runResults(run: string) {
    return this.get<{ run: Record<string, unknown>; results: RunResult[] }>('ai.languid.eval.getRunResults', { run })
  }

  /** Tasks out from a thread, and the service-side run answering in it now ('' for none). */
  async threadActivity(thread: string) {
    return this.get<{ pending: number; run: string; last?: string; waiting?: { label: string; tag: string; speed: 'slow' } }>('ai.languid.thread.activity', { thread })
  }

  /** Upload transcripts from another tool into this agent (src/import-run.ts): the first call makes the job, `done` queues it. */
  importTranscripts(body: Record<string, unknown>) {
    return this.post<{ job: string; status: string; chunks: number }>('ai.languid.agent.importTranscripts', body)
  }

  /** How an import is going. */
  /** What may be left out of a source's files before upload (src/import/strip.ts). */
  importRules(source: string) {
    return this.get<{ rules?: unknown }>('ai.languid.agent.importRules', { source })
  }

  /** How many of these conversations the agent already has, whole or in part (src/import-run.ts checkImport). */
  checkImport(body: { source: string; sessions: { id: string; messages: number }[] }) {
    return this.post<{ conversations: number; imported: number; partial: number; new: number }>('ai.languid.agent.checkImport', body)
  }

  /** Turn a tool's sync into this agent on or off (src/import-sync.ts). */
  setImportSync(source: string, on: boolean) {
    return this.post<{ syncs: import('./import-sync.ts').ShownSync[] }>('ai.languid.agent.setImportSync', { source, on })
  }

  /** Every tool sync the owner turned on, across their agents. */
  listImportSync() {
    return this.get<{ syncs: import('./import-sync.ts').ShownSync[] }>('ai.languid.agent.listImportSync')
  }

  cancelImport(job?: string) {
    return this.post<{ job: string; status: string }>('ai.languid.agent.cancelImport', job ? { job } : {})
  }

  getImport(job: string) {
    return this.get<import('./import-cli.ts').ImportStatus>('ai.languid.agent.getImport', { job })
  }

  /** The owner's latest imports. */
  async listImports() {
    return (await this.get<{ imports: import('./import-cli.ts').ImportStatus[] }>('ai.languid.agent.getImport')).imports
  }

  /** This agent's memory files (src/files.ts), paths as ai.languid.file/<path>. */
  async listFiles() {
    return (await this.get<{ files: { path: string }[] }>('ai.languid.file.list')).files
  }

  readFile(path: string) {
    return this.get<{ body: string; description: string; pinned: boolean }>('ai.languid.file.read', { path })
  }

  /** Create or replace a memory file from its whole text; `limit` raises its character limit. */
  writeFile(path: string, text: string, limit?: number) {
    return this.post<{ path: string; created: boolean }>('ai.languid.file.write', { path, text, ...(limit ? { limit } : {}) })
  }

  /** Write a batch of imported records into this agent (src/letta-import.ts); `finish` on the last one. */
  importRecords(writes: { collection: string; rkey: string; value: Record<string, unknown> }[], finish = false) {
    return this.post<{ written: number; unchanged?: number }>('ai.languid.agent.importRecords', { writes, ...(finish ? { finish: true } : {}) })
  }

  async createThread(title?: string) {
    return (await this.post<{ thread: string }>('ai.languid.thread.create', { title })).thread
  }

  /** Retitle a thread. The rkey, its messages and its createdAt are unchanged. */
  async renameThread(thread: string, title: string) {
    return this.post<{ thread: string; title: string }>('ai.languid.thread.rename', { thread, title })
  }

  /**
   * Record one message. A deploy's restart doesn't lose it: tried again until the service answers, and recorded
   * once (a user message by its own key, made from its thread and time; the service knows the rest by their calls).
   */
  async recordMessage(thread: string, message: UserMessage | AssistantMessage | ToolResultMessage, session: Session = {}, approval?: ApprovalMode) {
    const key = message.role === 'user' ? { clientMessageId: `rec:${thread}:${message.timestamp}`.slice(0, 128) } : {}
    return untilAnswered(() => this.post<{ calls?: RecordedCall[] }>('ai.languid.message.record', { thread, message, via: this.via, ...session, ...key, ...(approval ? { approval } : {}) }))
  }

  /**
   * Run a recorded tool call. A proxy's 502/503 (a deploy's restart; the service never saw the call) is tried
   * again until the service answers. A call never runs twice: if it ran after all, its output was lost.
   */
  async executeTool(callId: string, tool: string, args: unknown, approved = false) {
    try {
      return await untilAnswered(() => this.post<ToolExecutionResult>('ai.languid.tool.execute', { callId, tool, args, approved }), { statuses: RESTART_REFUSED, dropped: false })
    } catch (e) {
      if (e instanceof XrpcError && e.error === 'ToolAlreadyRan') return { output: `${tool} ran, but its output was lost when Languid restarted. Check what it did before running it again.`, isError: true }
      throw e
    }
  }

  /** Run an already recorded tool call, asking about each method separately on the live stream. */
  async streamTool(callId: string, ref: StrongRef, ask: (question: MethodApprovalQuestion, signal: AbortSignal) => Promise<boolean | { approved: boolean; always?: boolean } | undefined>, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const nsid = 'ai.languid.tool.stream'
    const stop = new AbortController()
    const running = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
    const pending = new Map<string, AbortController>()
    let askError: unknown
    try {
      // A deploy's restart answers 502/503/504 (or nothing) before the service sees the call: try again
      // for about half a minute. Safe: a call the service did start comes back ToolBusy or ToolNotCurrent.
      let res!: Response
      for (let i = 0; i <= STREAM_RETRY_MS.length; i++) {
        if (i > 0) await sleep(STREAM_RETRY_MS[i - 1], running)
        try {
          res = await tracked(this.ledger, nsid, (retry) => fetch(new URL(`/xrpc/${nsid}`, this.url), {
            method: 'POST',
            headers: { ...this.headers, ...retry, 'content-type': 'application/json' },
            body: JSON.stringify({ agent: this.agent, callId, ref }),
            signal: running,
          }), (r) => r.status)
        } catch (e) {
          if (running.aborted || !(e instanceof TypeError) || i === STREAM_RETRY_MS.length) throw e
          continue
        }
        if (!UNANSWERED.has(res.status) || i === STREAM_RETRY_MS.length) break
        await res.body?.cancel().catch((e) => console.warn(`client stream: body cancel failed: ${e instanceof Error ? e.message : e}`))
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw withRetryAfter(new XrpcError(nsid, res.status, body.error, body.message), res.headers)
      }
      if (!res.body || res.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson') {
        throw new Error('languid service returned no tool stream')
      }
      let buffer = ''
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
        buffer += chunk
        let nl: number
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          if (!line) continue // heartbeat
          const event: ToolStreamEvent = JSON.parse(line)
          if (event.type === 'result') return event.result
          if (event.type === 'decision') {
            pending.get(event.request)?.abort()
            pending.delete(event.request)
          } else if (event.type === 'approval') {
            const prompt = new AbortController()
            pending.set(event.request, prompt)
            const waiting = AbortSignal.any([running, prompt.signal])
            // Keep reading while the dialog is open: the Inbox can answer, or the request can expire.
            void Promise.resolve().then(async () => {
              if (waiting.aborted) return
              const answer = await ask(event, waiting)
              if (answer !== undefined && !waiting.aborted) {
                const approved = typeof answer === 'boolean' ? answer : answer.approved
                const always = typeof answer === 'object' ? answer.always : undefined
                await this.answerApproval(event.request, approved, { ...(always ? { always: true } : {}), via: this.via, signal: waiting })
              }
            }).catch((err: unknown) => {
              if (waiting.aborted || (err instanceof XrpcError && err.error === 'NotWaiting')) return
              askError = err
              stop.abort()
            })
          }
        }
      }
      throw new Error('languid service closed the tool stream early')
    } catch (err) {
      throw askError ?? err
    } finally {
      stop.abort()
    }
  }

  /**
   * Send a message and have the service answer it: a new run, or the thread's running run when it
   * has one (accepted: "queued"; follow that run's events from `since`). With a clientMessageId,
   * sending the same message again returns the first one (accepted: "duplicate"). Poll getRun.
   */
  run(prompt: string, opts: Session & { thread?: string; continue?: boolean; approveWrites?: boolean; approval?: 'ask' | 'allow' | 'auto' | 'deny'; clientMessageId?: string; images?: { data: string; mimeType: string }[] } = {}) {
    return this.post<RunStarted>('ai.languid.agent.run', { prompt, via: this.via, ...opts })
  }

  /** Calls waiting for the owner's yes (runs started with approval: "ask"), optionally in one thread. */
  async listApprovals(thread?: string) {
    return (await this.get<{ approvals: ApprovalRequestView[] }>('ai.languid.approval.list', thread ? { thread } : {})).approvals
  }

  /**
   * Answer one: records the owner's ai.languid.tool.approval and wakes the run. `always` also saves its always-allow rule.
   * When the service doesn't answer (a deploy's restart: 502, 503 or 504 from the proxy, or no connection), it tries
   * again a few times; an answer that did land comes back NotWaiting, which callers already treat as done.
   */
  async answerApproval(request: string, approved: boolean, opts: { always?: boolean; via?: string; signal?: AbortSignal } = {}) {
    const { signal, ...body } = opts
    let last: unknown
    for (let i = 0; i < ANSWER_RETRY_MS.length + 1; i++) {
      if (i > 0) await sleep(ANSWER_RETRY_MS[i - 1], signal)
      try {
        return await this.post<{ rule?: { computer: string; tool: string; command?: string; service?: string; domain?: string } }>('ai.languid.approval.answer', { request, approved, ...body }, signal)
      } catch (e) {
        if (signal?.aborted) throw e
        const unanswered = e instanceof XrpcError ? UNANSWERED.has(e.status) : e instanceof TypeError
        if (!unanswered) throw e
        last = e
      }
    }
    const why = last instanceof XrpcError ? `${last.status}` : 'no connection'
    throw new Error(`Couldn't reach Languid to send your answer (${why}). Answer in the Inbox: ${new URL('/inbox', this.url)}`)
  }

  /** The agent's always-allow rules: which tools run on which of its computers without asking. */
  async listPermissions() {
    return (await this.get<{ rules: PermissionRule[] }>('ai.languid.computer.listPermissions')).rules
  }

  /** Always allow a tool on one of the agent's computers (saved in its space). */
  async allowTool(computer: string, tool: string) {
    return (await this.post<{ rules: PermissionRule[] }>('ai.languid.computer.allowTool', { computer, tool })).rules
  }

  /** Ask before a tool on a computer again; without a tool, before every tool there. */
  async revokeTool(computer: string, tool?: string) {
    return (await this.post<{ rules: PermissionRule[] }>('ai.languid.computer.revokeTool', { computer, tool })).rules
  }

  /** Every permission the owner set for the agent: each computer's rules, and its script rules. */
  /** The groups this agent is in or asked to join, and invites waiting (src/routes/groups.ts). */
  listGroups() {
    return this.get<{ groups: GroupSummary[]; invites: { did: string; handle: string; displayName?: string; createdAt: string }[] }>('ai.languid.group.listGroups')
  }

  joinGroup(group: string, message?: string) {
    return this.post<{ status: 'admitted' | 'pending'; group: { did: string; handle: string; displayName?: string } }>('ai.languid.group.join', { group, ...(message ? { message } : {}) })
  }

  leaveGroup(group: string) {
    return this.post<{ left: string; withdrawn: boolean }>('ai.languid.group.leave', { group })
  }

  getPermissions() {
    return this.get<AgentPermissions>('ai.languid.agent.getPermissions')
  }

  /** Replace one computer's rules (all lists empty: back to asking before everything). */
  async setComputerRules(computer: string, rules: ComputerRules) {
    return (await this.post<{ computer: string; rules: ComputerRules }>('ai.languid.computer.setRules', { computer, rules })).rules
  }

  /** Replace the agent's script rules; null goes back to the default. */
  setPolicy(policy: Policy | null) {
    return this.post<{ policy: Policy; defaultPolicy: boolean }>('ai.languid.agent.setPolicy', { policy })
  }

  getRun(run: string, since = 0) {
    return this.get<RunStatus>('ai.languid.agent.getRun', { run, since })
  }

  /** Stop a run, as the web chat's Stop does. `stopped` is false when it had already ended. */
  stopRun(run: string) {
    return this.post<{ stopped: boolean }>('ai.languid.agent.stopRun', { run })
  }

  /** Start a run and wait for it, calling onEvent for each event as it arrives. */
  async runToCompletion(prompt: string, opts: Parameters<LanguidClient['run']>[1] & { onEvent?: (e: RunEvent) => void; onWaiting?: (w: { label: string; tag: string }) => void; pollMs?: number; waitPollMs?: number } = {}) {
    const { onEvent, onWaiting, pollMs = 500, waitPollMs = 5000, ...runOpts } = opts
    const { run: first, thread, since: from } = await this.run(prompt, runOpts)
    if (!first) throw new Error('that message was already sent (same clientMessageId), and no run is going on its thread')
    let run = first
    let since = from ?? 0
    for (;;) {
      const st = await this.getRun(run, since)
      for (const e of st.events) onEvent?.(e)
      since = st.next
      if (st.status === 'running') {
        await new Promise((r) => setTimeout(r, pollMs))
        continue
      }
      if (!st.waiting) return { ...st, thread }
      // A Slow turn waits at Sail with no deadline: say so once (the service's words), then follow the run that takes
      // the answer when it starts.
      onWaiting?.(st.waiting)
      let next: string | undefined
      while (!next) {
        await new Promise((r) => setTimeout(r, waitPollMs))
        const items = await this.threadItems(thread)
        if (items.run && items.run !== run) next = items.run
        else if (!items.waiting && !items.run) {
          // The answer came and its run ended between two looks: its replies, from the thread.
          const lastYou = items.items.findLastIndex((i) => i.kind === 'you')
          for (const i of items.items.slice(lastYou + 1)) if (i.kind === 'reply' && i.text) onEvent?.({ type: 'text', text: i.text } as RunEvent)
          return { ...st, waiting: undefined, thread }
        }
      }
      run = next
      since = 0
    }
  }

  /** Summarize the thread's older messages now. `force: false` compacts only if it's over the threshold. */
  compact(thread: string, opts: { instructions?: string; force?: boolean; trigger?: 'manual' | 'threshold' | 'overflow'; contextWindow?: number } = {}) {
    return this.post<{ compacted: boolean; reason?: string; summary?: string; tokensBefore?: number; tokensAfter?: number }>(
      'ai.languid.thread.compact',
      { thread, ...opts },
    )
  }

  // ---- computers (owner-wide, not per agent) ----

  /** A one-time join code for a new computer; no agents means all of them. */
  /** A one-time sign-up link for a new owner (installation owner only). */
  /** budgetUsd is required unless unlimited is true: no budget means unlimited spend. */
  signInLink(handle?: string) {
    return xrpc<{ url: string; expiresAt: string }>(this.url, 'ai.languid.admin.signInLink', { body: handle ? { handle } : {}, headers: this.headers })
  }

  inviteOwner(opts: { ttlDays?: number; budgetUsd?: number; unlimited?: boolean; model?: { provider: string; model: string }; uses?: number }) {
    return xrpc<{ code: string; url?: string; expiresAt: string; budgetUsd?: number; model?: { provider: string; model: string }; uses?: number }>(
      this.url,
      'ai.languid.admin.inviteOwner',
      { body: opts, headers: this.headers },
    )
  }

  /** Invited owners, what they've spent, and how many invites are still open (installation owner only). */
  listOwners() {
    return xrpc<{ owners: OwnerSummary[]; openInvites: number }>(this.url, 'ai.languid.admin.listOwners', { headers: this.headers, ledger: this.ledger })
  }

  /** Who signed up in the last `hours`, each funnel step they reached and the problems logged about them (installation owner only). */
  listSignups(hours?: number) {
    return xrpc<{ since: string; owners: SignupSummary[]; failedSignUps: { at: string; handle?: string; detail?: string }[] }>(this.url, 'ai.languid.admin.listSignups', { params: hours ? { hours: String(hours) } : {}, headers: this.headers, ledger: this.ledger })
  }

  /** Give an owner a plan with no Stripe subscription, for `days` or for good (installation owner only). */
  /** An agent's graders, from the host (ai.languid.admin.graders). */
  adminGraders(input: { agent?: string; migrate?: boolean; add?: { text: string; group?: string }[]; enabled?: boolean; list?: boolean; resplit?: 'dry' | 'apply'; dedupe?: 'dry' | 'apply'; retire?: string[]; convert?: { name: string; code: string }[]; titles?: boolean; capCents?: number; backup?: boolean; migrated?: boolean }) {
    return xrpc<Record<string, unknown>>(this.url, 'ai.languid.admin.graders', { body: input, headers: this.headers, ledger: this.ledger })
  }
  givePlan(owner: string, plan: 'sandbox' | 'familiar', days?: number) {
    return xrpc<{ owner: string; plan: string; id: string; status: string; periodEnd?: string; replaced?: string }>(this.url, 'ai.languid.admin.givePlan', { body: { owner, plan, ...(days ? { days } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** Add credit to an owner's budget; the same `key` again adds nothing (installation owner only). */
  addCredit(owner: string, usd: number, key?: string) {
    return xrpc<OwnerSummary & { added: boolean }>(this.url, 'ai.languid.admin.addCredit', { body: { owner, usd, ...(key ? { key } : {}) }, headers: this.headers, ledger: this.ledger })
  }

  /** Set an invited owner's model budget in US dollars, or remove it with 'unlimited' (installation owner only). */
  setBudget(owner: string, budget: number | 'unlimited') {
    const body = budget === 'unlimited' ? { owner, unlimited: true } : { owner, budgetUsd: budget }
    return xrpc<OwnerSummary>(this.url, 'ai.languid.admin.setBudget', { body, headers: this.headers, ledger: this.ledger })
  }

  /**
   * A join code for a new computer; no agents means all of them. Single-use unless `uses` is given
   * (a number, or "unlimited"): then many computers may join with it, each getting `labels`.
   */
  inviteComputer(agents?: string[], ttlMinutes?: number, more: { uses?: number | 'unlimited'; labels?: Record<string, string> } = {}) {
    return this.post<{ code: string; id: string; expiresAt: string; agents: string[]; url?: string; reusable?: boolean; uses?: number; labels?: Record<string, string> }>(
      'ai.languid.computer.invite',
      { agents, ttlMinutes, ...more },
    )
  }

  /** The owner's open reusable join codes (ids, uses, labels; never the codes). */
  async listJoinTokens() {
    return (await this.get<{ tokens: JoinToken[] }>('ai.languid.computer.tokens')).tokens
  }

  /** Stop a join code working, by its id from listJoinTokens. */
  revokeJoinToken(id: string) {
    return this.post<{ id: string }>('ai.languid.computer.revokeToken', { id })
  }

  async listComputers() {
    return (await this.get<{ computers: ComputerStatus[] }>('ai.languid.computer.list')).computers
  }

  attachComputer(name: string, agents: string[]) {
    return this.post<{ name: string; agents: string[]; attachedTo: number }>('ai.languid.computer.attach', { name, agents })
  }

  removeComputer(name: string) {
    return this.post<{ removedFrom: number; hadRunner: boolean }>('ai.languid.computer.remove', { name })
  }

  listAppPasswords() {
    return this.get<{ passwords: AppPasswordInfo[] }>(APP_PASSWORD_NSIDS.list)
  }

  createAppPassword(name: string) {
    return this.post<CreatedAppPassword>(APP_PASSWORD_NSIDS.create, { name })
  }

  revokeAppPassword(name: string) {
    return this.post<{ ok: true }>(APP_PASSWORD_NSIDS.revoke, { name })
  }

  /** Save the agent's permissions mode, shared with the web chat's Permissions menu. */
  setApproval(approval: ApprovalMode) {
    return this.post<{ approval: ApprovalMode }>('ai.languid.agent.setApproval', { approval })
  }

  setModel(provider: string, model: string) {
    return this.post('ai.languid.agent.setModel', { provider, model })
  }

  /** Save how hard the agent's model reasons, shared with the web chat and Settings. */
  setReasoning(reasoning: string) {
    return this.post('ai.languid.agent.setModel', { reasoning })
  }
}

/** An error worth trying again: a timeout, a dropped connection, or the service (or Cloudflare in front of it) failing for now. */
export const transient = (msg: string) => /timeout|timed out|UND_ERR|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|fetch failed|other side closed|\b5\d\d\b|\b52[0-9]\b/i.test(msg)

/** One model's scores as ai.languid.train.getRun gives them. */
export interface TrainScoresShow {
  state: 'running' | 'waiting on provider' | 'done' | 'failed' | 'stopped at cap'
  model: string
  reason?: string
  error?: string
  evals?: { passed: number; trials: number }
  stopping?: { passed: number; trials: number; kinds?: Record<string, [number, number]> }
  checks?: Record<string, [number, number]>
  flagged?: string[]
  cost?: number
  progress?: [number, number]
  /** While waiting on a provider that is queueing: why, and when the next try is. */
  waiting?: string
  episodes?: string
  at: string
}

/** A training run as ai.languid.train.getRun gives it. */
export interface TrainRunShow {
  key: string
  name: string
  agent: string
  status: string
  /** The status in words, as the Training page says it. */
  statusLine?: string
  base: string
  method: string
  cost?: number
  current?: TrainScoresShow
  currentAttempt?: TrainScoresShow
  evaluating: boolean
  checkpoints: { step: number; name?: string; sampler: string; scores?: TrainScoresShow; attempt?: TrainScoresShow; gate?: { open: boolean; label: string }; promotion?: unknown }[]
}
