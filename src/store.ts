// AgentStore: an agent's state in its space, shared by every client.
//
// Loads the agent's records once and keeps an in-memory copy that it updates
// as it writes. It compiles the model context from records, persists turns
// as records, and executes languid tools (block edits in-process, computer
// tools on a runner). Clients drive the loop: Harness (pi-agent-core,
// headless) and pi-languid (the pi coding agent) both sit on top of this.
//
// One writer per agent at a time: the Spaces alpha has no compare-and-swap,
// so concurrent writers to the same block would silently overwrite each other.

import { plainText } from './plain-text.ts'
import { isDeepStrictEqual } from 'node:util'
import { isConnectionError } from './run-error.ts'
import { readableModelError } from './model-errors.ts'
import type { SpaceAccessHost } from './space-access.ts'
import { currentRun, type RunRecord } from './runs.ts'
import { validChatProof, type ChatProof } from './chat-proof.ts'
import os from 'node:os'
import { hasTempPath, PASTED_IMAGE, readableTurn, stripTempPaths } from './thread-names.ts'
import {
  type AssistantMessage,
  type Message as PiMessage,
  type SystemMessage,
  type ToolCall as PiToolCall,
  type ToolResultMessage,
  type UserMessage,
} from '@earendil-works/pi-ai'
import { SpaceRepo, type Actor, type SpaceRecord, } from './atproto/space.ts'
import { XrpcError, type AgentSession } from './atproto/xrpc.ts'
import { tid } from './atproto/tid.ts'
import { FileIndex, PassageIndexer, type QueryRow, type SearchHit, type Where } from './file-index.ts'
import { fileOfBlock, pathOfLabel, safeSegment, type FileEntry, type FileRecord, } from './files.ts'
import {
  NSID,
  SYSTEM_PATH,
  ONBOARDING_LABEL,
  OLD_ONBOARDING_MODEL_STEP,
  ONBOARDING_MODEL_STEP,
  OLD_PERSONA,
  OLD_SELF_PERSONA,
  personaMemory,
  now,
  type AgentConfig,
  type ColibriSettings,
  type Block,
  type ComputerPermissions,
  type ComputerNode,
  upgradeToolCall,
  upgradeToolJob,
  upgradeToolResult,
  spaceAgentLexicon,
  type Message,
  type BlobRef,
  type MessagePart,
  type NestedCall,
  type Placement,
  type Summary,
  type Thread,
  type ToolCall,
  type ToolJob,
  type ToolApproval,
  type ApprovalRequest,
  type ToolResult,
  type Wakeup,
  type StrongRef,
  type ChatIntent,
} from './records.ts'
import { resolveRepo, verifiedHandle } from './atproto/identity.ts'
import { type CompactionSettings } from './compaction.ts'
import { PromptContexts, type PromptRequest, type PromptSection, type PromptUpdate, type ToolDef } from './prompt-context.ts'
import { noRunners, type RunnerPool } from './hub.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES } from './images.ts'
import type { JobReport } from './jobs.ts'
import { awaitingOwner, } from './machines.ts'
import { BSKY_WAKE_REASONS, type BskyReason } from './bsky-listen.ts'
import { isDid, isTangledWho, type TangledWatch, type TangledWho } from './tangled-listen.ts'
import { updateState, type AgentEntry, type State } from './state.ts'
import { isMemorySpace } from './memory-space.ts'
import { sameUrlKey, untrusted, } from './web-search.ts'
import { callMethod, runScript } from './codemode.ts'
import type { McpProvider } from './mcp-host.ts'
import type { AccountGates } from './account-gates.ts'
import type { AccountChange, ChangeLog } from './account-writes.ts'
import { askInsteadOfAllow, DEFAULT_POLICY, parsePolicy, withBuiltins, type Policy } from './policy.ts'
import { agentShellProblem, decideCall, emptyRules, NO_RULES, type CallDecision, type ComputerRules } from './permissions.ts'
import { withCanonicalModel } from './model-aliases.ts'
import { runSpaceRead } from './space-read.ts'
import { appViewCall, channelRef, COLIBRI, colibriAppView, colibriCheck, colibriEnabled, colibriHooks, COLIBRI_REQUEST, runColibri, SENT_WINDOW_MS, sentUris, type ColibriRooms, type SentPost } from './colibri.ts'
import { VISITOR_EXCLUDED, VISITOR_TOOLS, } from './messaging.ts'
import { outsideThread } from './thread-origin.ts'
import { gateMessages, gateSecrets, gateText, removedNote } from './redact.ts'
import { HELPER_EXCLUDED, intentionProblem, isPack, TOOL_PACKS, type PackId, METHOD_TOOLS, migratePrompt, piTools, specByName, takesLock, withoutIntention } from './tools.ts'

import { snapshotBytes, SnapshotCache, toolDeclaration, usdMicros, type CallOutcome, type SnapshotKind, type Snapshot, type StepContext, type StepEnv } from './trace.ts'
import { languidVersion } from './telemetry.ts'
import { toAtif, type AtifSource, type AtifTrajectory } from './atif.ts'
import { cleanTitle } from './import/types.ts'
import {
  AgentRepo,
  EARLY_END_TTL_MS,
  IMAGE_CACHE_CHARS,
  JOB_ID_RE,
  LEGACY_APPROVALS_BEFORE,
  MAX_EARLY_ENDS,
  MAX_JOB_COMMAND_CHARS,
  MAX_JOB_LOG_PATH_CHARS,
  MAX_JOB_TAIL_CHARS,
  MESSAGES_NOTE,
  agentCollectionScope,
  approverRecords,
  at,
  attr,
  blockOf,
  cacheImageData,
  cachedImageData,
  clearImageCache,
  fitConversationLines,
  imageCacheSize,
  needsApproval,
  previewOf,
  renderEnvelope,
  tagSafe,
  transcriptKey,
  type AgentLink,
  type EvalHost,
  type FeedbackSink,
  type FileChange,
  type GroupsHost,
  type MachineHost,
  type MessageAttachment,
  type Messenger,
  type NotifyHost,
  type Rec,
  type Relation,
  type RevisionEntry,
  type RunningWork,
  type ScopeHost,
  type ScriptApproval,
  type Sender,
  type SessionOptions,
  type StoreHooks,
  type ToolOutcome,
  type WebHost,
} from './store-types.ts'
import { HELD_CONTEXT_MS, HYDRATE_THREADS_AT_ONCE, ThreadHydrator, stubCall, stubMessage, stubResult } from './store-hydration.ts'
import { AgentMemory } from './store-memory.ts'
import { buildSystemSections, cachedStoreImage, compileStoreMessages, compileStoreRecord, compileStoreRequest, fetchStoreImageData, liveStoreMessages, loadThreadImages, renderStoreSystemPrompt, restoreStorePrompt, type ContextHost } from './store-context.ts'
import { alreadyReported, dropped } from './dropped.ts'

/** Tools a thread someone outside wrote in never gets (excludedTools). */
const OUTSIDE_EXCLUDED = ['feedback_inbox', 'feedback_triage', 'ops_log', 'ops_issue', 'product_analytics']

export {
  AgentRepo,
  HYDRATE_THREADS_AT_ONCE,
  IMAGE_CACHE_CHARS,
  LEGACY_APPROVALS_BEFORE,
  MESSAGES_NOTE,
  agentCollectionScope,
  approverRecords,
  blockOf,
  cacheImageData,
  cachedImageData,
  clearImageCache,
  fitConversationLines,
  imageCacheSize,
  needsApproval,
  renderEnvelope,
  stubCall,
  stubMessage,
  stubResult,
  tagSafe,
  transcriptKey,
}
export type {
  AgentLink,
  EvalHost,
  FeedbackSink,
  FileChange,
  GroupsHost,
  MachineHost,
  MessageAttachment,
  Messenger,
  NotifyHost,
  RevisionEntry,
  RunningWork,
  ScopeHost,
  ScriptApproval,
  Sender,
  SessionOptions,
  StoreHooks,
  ToolOutcome,
  WebHost,
}


export class AgentStore {
  /**
   * Told when the space refuses an agent's write for a scope its sign-in lacks (AgentRepo): server.ts keeps the scope
   * for the owner's next sign-in, and their Inbox asks them to sign in.
   */
  static get onScopeMissing(): ((entry: AgentEntry, collections: string[]) => void) | undefined {
    return AgentRepo.onScopeMissing
  }
  static set onScopeMissing(fn: ((entry: AgentEntry, collections: string[]) => void) | undefined) {
    AgentRepo.onScopeMissing = fn
  }
  state: State
  entry: AgentEntry
  session: AgentSession
  repo: SpaceRepo
  hooks: StoreHooks
  /** Where send_message goes beyond the thread's own client. Set by the service. */
  messenger?: Messenger
  /** Where feedback goes: the agent's error-reports space (src/telemetry.ts). Set by the service. */
  feedback?: FeedbackSink

  /** Notes the agent hasn't been told yet (the maintainer's replies to its feedback), taken once. Best effort: none on failure. */
  async takeNotices(): Promise<string[]> {
    if (!this.feedback?.replies) return []
    try {
      return await this.feedback.replies(this.entry.name)
    } catch {
      return []
    }
  }
  /** Tasks (`task`). Set by the service. */
  agents?: AgentLink
  /** Hooks of the turn running in a thread, over the agent-wide ones (threads run at the same time). */
  threadHooks = new Map<string, StoreHooks>()
  /** How computer tool calls reach runners; the service sets its RunnerHub. */
  runners: RunnerPool = noRunners
  /**
   * What the agent's own eval methods need (src/methods.ts): the owner as authority of its space,
   * to make scratch copies, models, and somewhere to run a run in the background. Set by the service
   * and `languid run`; absent in a trial, so a trial can't start evals of its own.
   */
  evalHost?: EvalHost
  /** The agent's own Machines (MachineHost). Set by the service; absent elsewhere, so scripts there can't make them. */
  machineHost?: MachineHost
  /** Joining Spaces (src/space-access.ts). Set by the service; absent elsewhere. */
  spaceAccess?: SpaceAccessHost
  /** Web search and fetch through the service (src/web-search.ts). Absent outside the service. */
  webHost?: WebHost
  /** Notifications to the owner's channels (src/notify.ts). Absent outside the service. */
  notifyHost?: NotifyHost
  /** More OAuth access on the owner's account (ScopeHost). Absent outside the service. */
  scopeHost?: ScopeHost
  groups?: GroupsHost
  /**
   * The agent's Colibri room settings, read and changed by the service (server.ts colibriRooms): `plan` names a change in
   * words without saving it, `apply` saves it and tells the listener. Absent outside the service.
   */
  colibriRooms?: ColibriRooms
  /** The agent's MCP tools (src/mcp-host.ts). Set by the service; absent elsewhere. */
  mcp?: McpProvider
  /** MCP calls the owner approved, by tool call id, until they run. */
  private mcpApproved = new Set<string>()
  /** Snapshots stored lately (src/trace.ts), by sha256, so a repeat uploads nothing. */
  private snapshots = new SnapshotCache()
  /** The bytes of the latest snapshots, to upload again if their blob is gone by the time the reply is written. */
  private snapshotBytes = new Map<string, Uint8Array>()
  /** Who decided each call, by call id, until its result is written (and kept with it). */
  private decisions = new Map<string, CallOutcome>()
  /** URLs this agent's searches returned lately (sameUrlKey form): web_fetch opens these without asking. */
  searchedUrls = new Set<string>()
  /**
   * The languid-system block every agent of this service carries (records.ts languidSystemMemory),
   * and the service's origin, whose docs web_fetch reads without asking. Set by the service; unset
   * (local use, evals) nothing is synced.
   */
  system?: { origin: string; description: string; value: string }
  /** Remember URLs a search returned, keeping the newest 2000. */
  noteSearched(urls: string[]) {
    for (const u of urls) {
      const k = sameUrlKey(u)
      this.searchedUrls.delete(k)
      this.searchedUrls.add(k)
    }
    while (this.searchedUrls.size > 2000) this.searchedUrls.delete(this.searchedUrls.values().next().value!)
  }
  /** The thread a recorded tool call belongs to. */
  threadOfCall(toolCallId: string): string | undefined {
    return this.callsById.get(toolCallId)?.value.thread
  }

  /** The agent's config, with its model as named now (model-aliases.ts); the next write saves it so. */
  config!: AgentConfig
  /** The config record exactly as stored, for its proof. */
  private storedConfig!: AgentConfig
  /** The agent's memory files, by path (src/files.ts). */
  files = new Map<string, Rec<FileRecord>>()
  /** Memory blocks as loaded: each becomes a file when the agent is opened (migrateToFiles). The records stay for now. */
  private legacyBlocks: Rec<Block>[] = []
  computers = new Map<string, Rec<ComputerNode>>()
  /** What runs without asking, by computer name (ai.languid.computer.permissions). */
  permissions = new Map<string, Rec<ComputerPermissions>>()
  threads: Rec<Thread>[] = []
  messages: Rec<Message>[] = []
  calls: Rec<ToolCall>[] = []
  results: Rec<ToolResult>[] = []
  summaries: Rec<Summary>[] = []
  /** Background jobs, by job id. */
  jobs = new Map<string, Rec<ToolJob>>()
  /** Job ends reported before the call that started the job had returned. */
  private earlyEnds = new Map<string, { report: JobReport; at: number }>()

  /** Verified handles by DID, for message envelopes and the environment. Only handles that resolve back to their DID. */
  handles = new Map<string, string>()
  protected callsById = new Map<string, Rec<ToolCall>>()
  private writes: Promise<unknown> = Promise.resolve()
  /** The config record's URI and CID, for reads of it from scripts. */
  private configRef?: { uri: string; cid: string }
  /** Records in collections the store doesn't otherwise track, by collection. */
  private otherRecords = new Map<string, Rec<unknown>[]>()
  /** Deletions so far (threads, forgotten records): a listing of the space taken before one is stale (src/wakeups.ts). */
  removed = 0
  /** Methods called by xrpc scripts, by tool call id, until the call's result is recorded. */
  private nestedCalls = new Map<string, NestedCall[]>()

  /**
   * Run a read-modify-write of existing records (blocks, config) exclusively. Spaces has no
   * compare-and-swap, so every client of this store (service requests, a running harness)
   * funnels such edits through here. Not reentrant: fn must not call exclusive again.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writes.then(fn, fn)
    this.writes = next.catch(alreadyReported)
    return next
  }

  private _hydrator?: ThreadHydrator
  private _memory?: AgentMemory

  private get hydrator(): ThreadHydrator {
    if (!this._hydrator) {
      const self = this
      this._hydrator = new ThreadHydrator({
        get repo() { return self.repo },
        get messages() { return self.messages },
        set messages(v) { self.messages = v },
        get calls() { return self.calls },
        set calls(v) { self.calls = v },
        get results() { return self.results },
        set results(v) { self.results = v },
        get threads() { return self.threads },
        get callsById() { return self.callsById },
        get otherRecords() { return self.otherRecords },
        latestSummary: (t) => self.latestSummary(t),
        imageId: (p) => AgentStore.imageId(p),
        onHydrated: () => self.onHydrated,
        onStubbed: (thread) => self.promptContexts.reset(thread),
      })
    }
    return this._hydrator
  }

  private get memory(): AgentMemory {
    if (!this._memory) {
      const self = this
      this._memory = new AgentMemory({
        get entry() { return self.entry },
        get repo() { return self.repo },
        get files() { return self.files },
        get handles() { return self.handles },
        get filesRefused() { return self.filesRefused },
        set filesRefused(v) { self.filesRefused = v },
        sharedIndex: () => AgentStore.memoryIndex,
        sharedIndexer: () => AgentStore.passageIndexer,
        relationOf: (did) => self.relationOf(did),
        resolveSubject: (s) => self.resolveSubject(s),
      })
    }
    return this._memory
  }

  constructor(state: State, entry: AgentEntry, session: AgentSession, hooks: StoreHooks = {}) {
    this.state = state
    this.entry = entry
    this.session = session
    this.repo = new AgentRepo(session, entry)
    this.hooks = hooks
    this.handles.set(entry.agent.did, entry.agent.handle)
    if (state.owner) this.handles.set(state.owner.did, state.owner.handle)
  }

  private get stubbed() { return this.hydrator.stubbed }
  private get cutAt() { return this.hydrator.cutAt }
  /** The agent committed a public profile change; refresh the service's picture cache. */
  onProfileChanged?: (did: string) => void
  /** Told of each read-back: how many records, how long, and whether it paged (the service logs slow ones). */
  onHydrated?: (e: { thread: string; records: number; ms: number; paged: boolean }) => void

  /** Note that a thread is in use, so stubIdle leaves its bodies alone for a while. */
  touchThread(thread: string, at = Date.now()) { this.hydrator.touchThread(thread, at) }
  /** Whether a thread has stubbed records (in whole or in part). */
  private hasStubs(thread: string): boolean { return this.hydrator.hasStubs(thread) }
  /** Whether a thread's records are stubs right now. */
  isStubbed(thread: string): boolean { return this.hydrator.isStubbed(thread) }
  /** The threads whose records are stubs. */
  stubbedThreads(): string[] { return this.hydrator.stubbedThreads() }
  /** Threads in use whose history before their latest summary is stubs, and where that starts. */
  partlyStubbed(): Map<string, string> { return this.hydrator.partlyStubbed() }
  /** Read a thread's stubbed bodies back from the PDS before anything uses them. */
  hydrate(thread: string): Promise<void> { return this.hydrator.hydrate(thread) }
  /** Read only the messages a turn sees back from the PDS when a thread is stubbed or cut. */
  hydrateTail(thread: string): Promise<void> { return this.hydrator.hydrateTail(thread) }
  /** Ensure a thread's recent tail and any source threads it reviews are hydrated before a turn compiles context. */
  prepareThread(thread: string): Promise<void> { return this.hydrator.prepareThread(thread) }
  /** A rubric-aware agent's <graders> block (src/graders.ts rubricBlock), kept current by the service. */
  rubric?: { text: string; version: string }
  /** Source threads a wake in `thread` reviews, before their conversation text can be compiled. */
  reviewedThreads(thread: string): string[] { return this.hydrator.reviewedThreads(thread) }
  /** Hydrate any stubbed threads needed when reading or searching a record collection. */
  hydrateRecords(collection: string | undefined, rkey?: string, o?: { thread?: string; deadlineMs?: number }): Promise<boolean> { return this.hydrator.hydrateRecords(collection, rkey, o) }
  /** Whether a record belongs to a thread whose body is currently stubbed. */
  isStubRecord(collection: string, rec: Rec<unknown>): boolean { return this.hydrator.isStubRecord(collection, rec) }
  /** Hydrate picked records whose threads are currently stubbed. */
  hydratePicked<T extends Rec<unknown>>(pick: () => T[], collectionOf: (r: T) => string = (r) => r.collection): Promise<T[]> { return this.hydrator.hydratePicked(pick, collectionOf) }
  /** An image part in a stubbed thread's messages, by id, read from the PDS page by page and not kept. */
  findImagePart(id: string): Promise<Extract<MessagePart, { type: 'image' }> | undefined> { return this.hydrator.findImagePart(id) }
  /** Hydrate threads returned by a search without exceeding the concurrency cap. */
  hydrateAll(threads: Iterable<string>): Promise<void> { return this.hydrator.hydrateAll(threads).then(() => undefined) }
  /** Drop bodies for idle threads while keeping heads and cut pointers. */
  stubIdle(idleMs: number, busy: (thread: string) => boolean = () => false, at = Date.now()): number { return this.hydrator.stubIdle(idleMs, busy, at) }
  /** Load thread bodies page by page newest first, stubbing threads older than quietMs. */
  private loadBodies(quietMs: number, whole: Set<string>, at = Date.now()) { return this.hydrator.loadBodies(quietMs, whole, at) }

  /**
   * Set by the service: load() reads messages, calls and results page by page, newest first, and keeps
   * threads quiet this long (ms) as stubs from the start, so loading never holds a whole history at
   * once. Unset (CLI, evals): everything is loaded whole, as before.
   */
  stubQuietOnLoad?: number

  async load() {
    // Passages (archival memory) aren't loaded at all: there can be tens of thousands, and nothing reads them whole.
    // File revisions aren't either: they're read when a file's history is (revisionIndex).
    const bodyCollections = new Set<string>([NSID.message, NSID.toolCall, NSID.toolResult, NSID.passage, NSID.fileRevision])
    const quietMs = this.stubQuietOnLoad
    let all: SpaceRecord[]
    if (quietMs === undefined) all = (await this.repo.list()).filter((r) => r.collection !== NSID.passage && r.collection !== NSID.fileRevision)
    else {
      // Everything but the bodies' collections, each listed whole: they are small. The collections are the
      // ones the space type declares (the PDS takes no others), not a scan of every key, whose cost grows
      // with the history and the passages that loading skips.
      const collections = spaceAgentLexicon().defs.main.collections
      all = (await Promise.all(collections.filter((c) => !bodyCollections.has(c)).map((c) => this.repo.list(c)))).flat()
    }
    const of = <T>(c: string) => all.filter((r) => r.collection === c) as Rec<T>[]
    const cfg = of<AgentConfig>(NSID.agentConfig)[0]
    if (!cfg) throw new Error(`agent ${this.entry.name} has no ${NSID.agentConfig} record`)
    this.storedConfig = cfg.value
    this.config = withCanonicalModel(cfg.value)
    this.configRef = { uri: cfg.uri, cid: cfg.cid }
    this.legacyBlocks = of<Block>(NSID.block)
    this.filesRefused = false
    this.files = new Map()
    for (const r of of<FileRecord>(NSID.file).sort((a, b) => (a.value.updatedAt < b.value.updatedAt ? 1 : -1))) {
      if (typeof r.value?.path !== 'string') continue
      // Paths are unique; should two records share one, the newest is the file.
      if (this.files.has(r.value.path)) console.error(`${this.entry.name}: two files at ${r.value.path}; using the newer`)
      else this.files.set(r.value.path, r)
    }
    this.computers = new Map(of<ComputerNode>(NSID.computer).map((r) => [r.rkey, r]))
    this.permissions = new Map(of<ComputerPermissions>(NSID.computerPermissions).map((r) => [r.rkey, r]))
    const byRkey = <T>(xs: Rec<T>[]) => xs.sort((a, b) => (a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0))
    this.threads = byRkey(of<Thread>(NSID.thread))
    this.hydrator.reset()
    if (quietMs === undefined) {
      this.messages = byRkey(of<Message>(NSID.message))
      this.calls = byRkey(of<ToolCall>(NSID.toolCall)).map((r) => ({ ...r, value: upgradeToolCall(r.value) }))
      this.results = byRkey(of<ToolResult>(NSID.toolResult)).map((r) => ({ ...r, value: upgradeToolResult(r.value) }))
    } else {
      // Read below, once the approvals are known.
      this.messages = []
      this.calls = []
      this.results = []
    }
    this.summaries = byRkey(of<Summary>(NSID.summary))
    this.jobs = new Map(of<ToolJob>(NSID.toolJob).map((r) => [r.rkey, { ...r, value: upgradeToolJob(r.value) }]))
    this.callsById = new Map(this.calls.map((c) => [c.value.callId, c]))
    const tracked = new Set<string>([NSID.agentConfig, NSID.block, NSID.file, NSID.fileRevision, NSID.computer, NSID.legacyMachine, NSID.computerPermissions, NSID.thread, NSID.message, NSID.toolCall, NSID.toolResult, NSID.summary, NSID.toolJob])
    this.otherRecords = new Map()
    for (const r of all) {
      if (tracked.has(r.collection)) continue
      const list = this.otherRecords.get(r.collection) ?? []
      list.push(r)
      this.otherRecords.set(r.collection, list)
    }
    await this.refreshApprovals().catch((e: unknown) => console.error(`${this.entry.name}: approvals not read: ${e instanceof Error ? e.message : String(e)}`))
    if (quietMs !== undefined) {
      // Threads that recovery or an open question reads whole, whatever their age: chat intents (proofs
      // over whole records) and approval requests still open (answers live in the approvers' repos).
      const whole = new Set<string>([...of(NSID.chatIntent).map((r) => r.rkey), ...this.approvalRequests().filter((r) => this.requestOpen(r)).map((r) => r.value.thread)])
      const b = await this.loadBodies(quietMs, whole)
      this.messages = byRkey(b.messages)
      this.calls = byRkey(b.calls)
      this.results = byRkey(b.results)
      this.callsById = new Map(this.calls.map((c) => [c.value.callId, c]))
    }
    await this.trustConfig()
    await this.migrateConfig()
    await this.migrateComputers(of<ComputerNode>(NSID.legacyMachine))
    await this.trustControlRecords()
    await this.trustSignedRecords()
    const dids = [this.entry.owner, ...this.messages.map((m) => m.value.author), ...this.legacyBlocks.flatMap((b) => b.value.subject ?? []), ...[...this.files.values()].flatMap((f) => f.value.subject ?? [])]
    await Promise.all([...new Set(dids)].map((did) => this.learnHandle(did)))
    await this.migrateToFiles()
    await this.migrateBlocks()
    await this.syncSystemBlock()
    this.memory.resetLoaded()
    // The service's shared index reads this agent's passages in the background, if it hasn't yet (src/file-index.ts).
    if (AgentStore.memoryIndex) this.requestPassages()
  }

  /** The service's index, shared by every agent (set at startup). Without it (the CLI, tests) each store keeps one in memory. */
  static memoryIndex?: FileIndex
  static passageIndexer?: PassageIndexer
  get index(): FileIndex { return this.memory.index }
  get indexer(): PassageIndexer { return this.memory.indexer }
  /** Index archived passages in the background (best effort; once per process per agent). */
  requestPassages() { this.memory.requestPassages() }
  /** Clear and re-index archived passages for this agent. */
  reindexPassages() { this.memory.reindexPassages() }
  /** Whether archived passage indexing is currently in flight for this agent. */
  passagesPending(): boolean { return this.memory.passagesPending() }
  private indexFile(rec: Rec<FileRecord>, oldPath?: string) { this.memory.indexFile(rec, oldPath) }
  private unindexFile(path: string) { this.memory.unindexFile(path) }
  /** The archive's passage count, once they're in the index. */
  archiveCount(): number { return this.memory.archiveCount() }
  /** Full-text search over files and the archive. `path` limits it to a folder. */
  searchMemory(query: string, opts: { path?: unknown; limit?: number } = {}): { hits: SearchHit[]; indexing: boolean } { return this.memory.searchMemory(query, opts) }
  /** Files under a folder by their frontmatter. */
  queryMemory(path: unknown, opts: { where?: Where; sort?: string; desc?: boolean; limit?: number; cursor?: string } = {}): { rows: QueryRow[]; cursor?: string } { return this.memory.queryMemory(path, opts) }
  /** Lines of files matching a regular expression (files only; search reaches the archive). */
  grepMemory(pattern: unknown, opts: { path?: unknown; ignoreCase?: boolean; limit?: number } = {}): { path: string; line: number; text: string }[] { return this.memory.grepMemory(pattern, opts) }
  /** What memory_search returns to the agent. */
  memorySearchTool(args: Record<string, unknown> | undefined): string { return this.memory.memorySearchTool(args) }
  /** What memory_query returns to the agent. */
  memoryQueryTool(args: Record<string, unknown> | undefined): string { return this.memory.memoryQueryTool(args) }


  /**
   * Each memory block becomes a file the first time the agent is opened after files shipped: `<label>.md`, or
   * `people/<handle>.md` for a block about someone else, with the same text, pin, limit and subject. The block
   * records are left where they are (they go in a later release). If the files can't be written (a space
   * declaration not yet republished, say), the blocks stand in as files until a later open moves them.
   */
  private async migrateToFiles() {
    const moved = new Set([...this.files.values()].flatMap((r) => r.value.block ?? []))
    // An imported block (a Letta import into a new agent) takes the place of a starting file of the same name, which no block made.
    const replaces = (b: Rec<Block>) => {
      const f = this.files.get(pathOfLabel(b.rkey))
      return f && b.value.imported && !f.value.block ? f : undefined
    }
    const todo = this.legacyBlocks.filter((b) => !moved.has(b.rkey) && (!this.files.has(pathOfLabel(b.rkey)) || replaces(b)))
    if (!todo.length) return
    const taken = new Set(this.files.keys())
    const t = now()
    const planned = todo.map((b) => {
      const { inContext, ...v } = b.value as Block & { inContext?: boolean }
      const over = replaces(b)
      const other = v.subject && this.relationOf(v.subject) === 'other'
      const base = other ? `people/${safeSegment(this.handles.get(v.subject!) ?? v.subject!)}` : safeSegment(b.rkey)
      let path = over ? over.value.path : `${base}.md`
      if (!over) for (let i = 2; taken.has(path); i++) path = `${base}-${i}.md`
      taken.add(path)
      const value = fileOfBlock({ ...v, label: b.rkey, pinned: v.pinned ?? inContext === true }, path, t)
      return { rkey: over?.rkey ?? tid(), op: over ? ('update' as const) : ('create' as const), value, block: b }
    })
    try {
      const done = await this.repo.applyWritesChunked(planned.map((p) => ({ op: p.op, collection: NSID.file, rkey: p.rkey, value: { $type: NSID.file, ...p.value } as Record<string, unknown> })))
      for (const [i, p] of planned.entries()) {
        const cid = done[i]?.cid ?? (await this.repo.get(NSID.file, p.rkey))?.cid ?? ''
        this.files.set(p.value.path, { uri: done[i]?.uri ?? '', cid, collection: NSID.file, rkey: p.rkey, value: { $type: NSID.file, ...p.value } as FileRecord })
      }
      console.error(`${this.entry.name}: moved ${planned.length} memory block${planned.length === 1 ? '' : 's'} to files`)
    } catch (e) {
      console.error(`${this.entry.name}: blocks not moved to files yet (${e instanceof Error ? e.message : String(e)}); they stand in until the next open`)
      // Most often the sign-in this agent writes with was granted before files existed (an agent on its owner's own
      // account): until it covers ai.languid.file, changes keep going to the blocks (putFile).
      this.filesRefused = true
      for (const p of planned) this.files.set(p.value.path, { uri: p.block.uri, cid: p.block.cid, collection: NSID.block, rkey: p.block.rkey, value: p.value })
    }
  }

  /**
   * Older agents' owner block began with a copy of the owner's handle, which went stale when handles
   * moved. Tie the block to the owner's DID instead (the handle is rendered from it) and drop the copy.
   */
  private async migrateBlocks() {
    // The starting persona and the onboarding block's model step said things that weren't true (2026-12-08): "an agent
    // hosted by languid", and Inkling 2 Small on Languid credit. Rewritten only while the agent hasn't changed them.
    const persona = this.blocks.get('persona')?.value
    const self = this.entry.agent.did === this.entry.owner
    // "my owner's agent" became "my principal's agent" (Cameron, 2026-12-16).
    const ownerWorded = (v: string) => v === personaMemory(this.entry.name, self).replace("my principal's", "my owner's")
    if (persona && (OLD_PERSONA.test(persona.value) || ownerWorded(persona.value) || (self && OLD_SELF_PERSONA.test(persona.value)))) {
      const value = personaMemory(this.entry.name, self)
      await this.exclusive(() => this.writeBlock({ ...persona, value, updatedAt: now() }, { via: 'migration' }))
    }
    const setup = this.blocks.get(ONBOARDING_LABEL)?.value
    if (setup?.value.includes(OLD_ONBOARDING_MODEL_STEP)) {
      const value = setup.value.replace(OLD_ONBOARDING_MODEL_STEP, () => ONBOARDING_MODEL_STEP)
      await this.exclusive(() => this.writeBlock({ ...setup, value, updatedAt: now() }, { via: 'migration' }))
    }
    const rec = this.blocks.get('owner')
    if (!rec || rec.value.subject) return
    const value = rec.value.value.replace(/^My owner's handle is \S+?\.(?:\s+|$)/, '')
    await this.exclusive(() => this.writeBlock({ ...rec.value, value, subject: this.entry.owner }, { via: 'migration' }))
  }

  /**
   * Bring the languid-system block to the service's current text: created pinned when missing (agents
   * made before it existed get it here), rewritten when Languid changed it. The agent's pin is kept,
   * so an agent who unpinned it stays unpinned. Writes nothing when it is already current.
   */
  async syncSystemBlock() {
    const sys = this.system
    if (!sys) return
    const rec = this.files.get(SYSTEM_PATH)
    const limit = Math.max(5000, sys.value.length)
    const v = rec?.value
    if (v && (rec.collection === NSID.file || this.filesRefused) && v.text === sys.value && v.description === sys.description && v.readOnly && v.limit === limit && !v.subject) return
    const t = now()
    await this.exclusive(() =>
      this.putFile(
        { path: SYSTEM_PATH, description: sys.description, text: sys.value, mimeType: 'text/markdown', limit, readOnly: true, pinned: v?.pinned ?? true, ...(v?.block ? { block: v.block } : {}), createdAt: v?.createdAt ?? t, updatedAt: t },
        rec,
        { revision: false },
      ),
    )
  }

  /**
   * Which computers the agent has and what runs on them unasked are the service's to write: anyone
   * holding the agent's account (an agent app password, an app) can write records to its space, and
   * a computer.permissions record saying "bash always runs" would be a shell on the owner's computer.
   * So these records carry the service's proof (as chat recovery records do), and the service
   * ignores the ones without: an unproven computer isn't the agent's, and an unproven record's allow
   * rules don't count (its deny rules still do; they only take away). Records from before proofs
   * existed are proven once, when `adoptUnsignedControl` says this agent hasn't been through it yet.
   */
  adoptUnsignedControl = false

  /** A computer.node or computer.permissions record the service wrote (always, without a proof key: local use). */
  controlTrusted(rec: Rec<object>): boolean {
    return !this.chatProof || validChatProof(this.chatProof, rec.collection, rec.rkey, rec.value as { serviceProof?: string })
  }

  /**
   * The agent's config (its policy, prompt and model), its Machines and the owner's answers to
   * approval requests are the service's to write too, for the same reason. Records from before they
   * carried proofs are proven once, when `adoptUnsignedRecords` says this agent hasn't been through it.
   */
  adoptUnsignedRecords = false
  /** Whether the config record carries the service's proof. When it doesn't, its policy can't widen anything (policy()). */
  configTrusted = true

  /** A value with the service's proof (none without a proof key: local use), ready to write under collection/rkey. */
  seal<T extends object>(collection: string, rkey: string, value: T): T {
    return this.sealControl(collection, rkey, value)
  }

  private sealControl<T extends object>(collection: string, rkey: string, value: T): T {
    const { serviceProof: _p, $type: _t, ...body } = value as T & { serviceProof?: string; $type?: string }
    return this.chatProof ? { ...body, serviceProof: this.chatProof(collection, rkey, body) } as T : (body as T)
  }

  /** Write a computer.node record for one of the owner's computers, with the service's proof. */
  async putComputer(name: string, node: ComputerNode) {
    const value = this.sealControl(NSID.computer, name, node)
    const ref = await this.repo.put(NSID.computer, name, { ...value })
    this.computers.set(name, { ...ref, collection: NSID.computer, rkey: name, value })
  }

  /** Records whose authority comes from the service: kept only with its proof (or adopted once, see adoptUnsignedRecords). */
  static readonly SIGNED = new Set<string>([NSID.machine])

  private async trustSignedRecords() {
    const adopt = this.adoptUnsignedRecords && !!this.chatProof
    const unproven = (rec: Rec<object>) => !(rec.value as { serviceProof?: string }).serviceProof
    for (const collection of AgentStore.SIGNED) {
      for (const rec of [...this.recordsOf<object>(collection)]) {
        if (this.controlTrusted(rec)) continue
        if (adopt && unproven(rec)) {
          const value = this.sealControl(collection, rec.rkey, rec.value)
          const ref = await this.repo.put(collection, rec.rkey, { $type: collection, ...value })
          this.remember([{ ...ref, collection, rkey: rec.rkey, value: { $type: collection, ...value } }])
        } else if (collection === NSID.machine) {
          this.dropRecord(collection, rec.rkey)
          console.error(`${this.entry.name}: ignoring ${collection}/${rec.rkey}: the service didn't write it`)
        }
        // An unproven tool.approval stays, but answers nothing (approvalOf).
      }
    }
  }

  /** The config record: adopted, or kept with a policy that can only ask or take away. */
  private async trustConfig() {
    const cfg: Rec<object> = { uri: '', cid: '', collection: NSID.agentConfig, rkey: 'self', value: this.storedConfig }
    if (this.controlTrusted(cfg)) return
    if (this.adoptUnsignedRecords && this.chatProof && !(this.config as { serviceProof?: string }).serviceProof) {
      await this.exclusive(() => this.putConfig({ ...this.config }, { trusted: true }))
      return
    }
    this.configTrusted = false
    // Nor can its approval mode: computer tools ask, whatever it says. Nor its sites: every fetch asks.
    if (this.config.approval !== 'ask') this.config = { ...this.config, approval: 'ask' }
    if (this.config.fetchDomains !== undefined) this.config = { ...this.config, fetchDomains: undefined }
    if (this.config.messaging !== undefined) this.config = { ...this.config, messaging: undefined }
    // Nor what lets others in (members too) or spends credit on its own (Bluesky wake, Colibri, scheduled evals): a later putConfig
    // would seal them as the owner's.
    for (const k of ['bskyWake', 'delveWake', 'tangled', 'colibri', 'evals', 'members', 'accountGates'] as const) if (this.config[k] !== undefined) this.config = { ...this.config, [k]: undefined }
    console.error(`${this.entry.name}: ${NSID.agentConfig} has no proof from the service; its policy's allow rules ask instead`)
  }

  private dropRecord(collection: string, rkey: string) {
    const list = this.otherRecords.get(collection)
    const i = list?.findIndex((x) => x.rkey === rkey) ?? -1
    if (i >= 0) list!.splice(i, 1)
  }

  private async trustControlRecords() {
    const adopt = this.adoptUnsignedControl && !!this.chatProof
    for (const rec of [...this.computers.values()]) {
      if (rec.collection !== NSID.computer || this.controlTrusted(rec)) continue
      if (adopt && !(rec.value as { serviceProof?: string }).serviceProof) await this.putComputer(rec.rkey, rec.value)
      else {
        this.computers.delete(rec.rkey)
        console.error(`${this.entry.name}: ignoring ${NSID.computer}/${rec.rkey}: the service didn't write it`)
      }
    }
    for (const rec of [...this.permissions.values()]) {
      if (this.controlTrusted(rec)) continue
      if (adopt && !(rec.value as { serviceProof?: string }).serviceProof) {
        const value = this.sealControl(NSID.computerPermissions, rec.rkey, rec.value)
        const { uri, cid } = await this.repo.put(NSID.computerPermissions, rec.rkey, { ...value })
        this.permissions.set(rec.rkey, { uri, cid, collection: NSID.computerPermissions, rkey: rec.rkey, value })
      } else console.error(`${this.entry.name}: ${NSID.computerPermissions}/${rec.rkey} has no proof from the service; its allow rules don't count`)
    }
  }

  /**
   * ai.languid.machine.node became ai.languid.computer.node (Nov 15). Move each old record to the new
   * collection under the same key: copy, then delete, so a failure part way loses nothing and the
   * next load finishes the move. If it fails (a space declaration not yet republished with the new
   * collection, say), the old record stands in until then, so the computer keeps working.
   */
  private async migrateComputers(legacy: Rec<ComputerNode>[]) {
    for (const old of legacy) {
      try {
        if (!this.computers.has(old.rkey)) {
          const { $type: _t, ...value } = old.value as ComputerNode & { $type?: string }
          await this.putComputer(old.rkey, value)
        }
        await this.repo.delete(NSID.legacyMachine, old.rkey)
      } catch (e: any) {
        if (!this.computers.has(old.rkey)) this.computers.set(old.rkey, old)
        console.error(`${this.entry.name}: couldn't move ${NSID.legacyMachine}/${old.rkey} to ${NSID.computer}: ${e?.message ?? e}`)
      }
    }
  }

  relationOf(did: string): Relation {
    return did === this.entry.agent.did ? 'self' : did === this.entry.owner ? 'owner' : this.members().includes(did) ? 'member' : 'other'
  }

  /** Accounts the owner trusts like themselves (AgentConfig.members), counted only in a config the service sealed. */
  members(): string[] {
    return (this.configTrusted ? this.config?.members : undefined) ?? []
  }

  /** A block subject as the agent names it ("self", "owner", a handle or a DID), as a DID. */
  async resolveSubject(subject: string): Promise<string> {
    const s = subject.trim()
    if (s === 'self') return this.entry.agent.did
    if (s === 'owner') return this.entry.owner
    const did = (await resolveRepo(s, this.state.pds)).did
    await this.learnHandle(did)
    return did
  }

  private subjectAttrs(b: { subject?: string }): string {
    if (!b.subject) return ''
    const handle = this.handles.get(b.subject)
    return ` subject="${attr(b.subject)}"${handle ? ` handle="${attr(handle)}"` : ''} relation="${this.relationOf(b.subject)}"`
  }

  /** Look up and cache a DID's verified handle. Best effort: an unknown handle leaves the envelope with the DID alone. */
  async learnHandle(did: string) {
    if (this.handles.has(did)) return
    const handle = await verifiedHandle(did, this.state.pds).catch((e) => {
      console.warn(`${this.entry.name}: verifiedHandle(${did}) failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (handle) this.handles.set(did, handle)
  }

  /** Bring an older config record's system prompt up to date (migratePrompt): older block sentences, an untouched older default. */
  private async migrateConfig() {
    const prompt = migratePrompt(this.config.systemPrompt)
    if (prompt === this.config.systemPrompt) return
    console.log(`prompt migration: ${this.entry.name}`)
    await this.exclusive(() => this.putConfig({ ...this.config, systemPrompt: prompt, updatedAt: now() }))
  }

  /**
   * Write the config with the service's proof. A config the service didn't write keeps a policy that
   * can't widen anything: sealing it as it is would make that policy count, so unless the owner gave
   * a policy now (`trusted`), its allow rules are written as asks; and unless they gave an approval
   * mode now (`approvalGiven`), it goes back to asking.
   */
  private async putConfig(config: AgentConfig, opts: { trusted?: boolean; approvalGiven?: boolean; domainsGiven?: boolean } = {}) {
    let next = withCanonicalModel(config)
    if (!this.configTrusted && !opts.trusted && next.policy !== undefined) next = { ...next, policy: askInsteadOfAllow(next.policy) }
    // Saved as Ask first, not left unset: unset is Auto while the owner has credit (approvals.ts).
    if (!this.configTrusted && !opts.approvalGiven && next.approval !== 'ask') next = { ...next, approval: 'ask' }
    if (!this.configTrusted && !opts.domainsGiven && next.fetchDomains !== undefined) {
      const { fetchDomains: _d, ...rest } = next
      next = rest
    }
    // Who may message the agent lets people in: only the owner's own choice through the service counts.
    if (!this.configTrusted && !opts.domainsGiven && next.messaging !== undefined) {
      const { messaging: _m, ...rest } = next
      next = rest
    }
    // Members are trusted like the owner: the same.
    if (!this.configTrusted && !opts.domainsGiven && next.members !== undefined) {
      const { members: _mb, ...rest } = next
      next = rest
    }
    // Where it may post on Colibri, the same: never from the agent's own write.
    if (!this.configTrusted && !opts.domainsGiven && next.colibri !== undefined) {
      const { colibri: _c, ...rest } = next
      next = rest
    }
    // What it may write on its account: only the owner's own choice through the service counts.
    if (!this.configTrusted && !opts.domainsGiven && next.accountGates !== undefined) {
      const { accountGates: _g, ...rest } = next
      next = rest
    }
    // Which of the owner's tools sync into it: the same, so an agent can't ask for the owner's files.
    if (!this.configTrusted && !opts.domainsGiven && next.importSync !== undefined) {
      const { importSync: _s, ...rest } = next
      next = rest
    }
    const sealed = this.sealControl(NSID.agentConfig, 'self', next)
    const { uri, cid } = await this.repo.put(NSID.agentConfig, 'self', { ...sealed })
    this.config = sealed
    this.storedConfig = sealed
    this.configRef = { uri, cid }
    this.configTrusted = true
  }

  /** Every record in the agent's space, by collection, as of this store's copy. */
  spaceRecords(): Map<string, Rec<unknown>[]> {
    const out = new Map<string, Rec<unknown>[]>()
    if (this.configRef) out.set(NSID.agentConfig, [{ ...this.configRef, collection: NSID.agentConfig, rkey: 'self', value: this.storedConfig }])
    out.set(NSID.file, [...this.files.values()])
    out.set(NSID.block, [...this.blocks.values()])
    out.set(NSID.computer, [...this.computers.values()])
    out.set(NSID.computerPermissions, [...this.permissions.values()])
    out.set(NSID.thread, this.threads)
    out.set(NSID.message, this.messages)
    out.set(NSID.toolCall, this.calls)
    out.set(NSID.toolResult, this.results)
    out.set(NSID.summary, this.summaries)
    // Jobs from this.jobs, which new and finished ones go to (getRecord on a job just started found nothing, 2026-12-16).
    out.set(NSID.toolJob, [...this.jobs.values()].sort((a, b) => (a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0)))
    for (const [c, rs] of this.otherRecords) out.set(c, rs)
    return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  }

  /**
   * Which XRPC methods the agent's scripts may call: its config record's policy, or the default.
   * A malformed policy allows nothing rather than falling back to the default.
   */
  policy(): Policy {
    if (this.config.policy === undefined) return DEFAULT_POLICY
    try {
      return withBuiltins(parsePolicy(this.configTrusted ? this.config.policy : askInsteadOfAllow(this.config.policy)))
    } catch {
      return { rules: [] }
    }
  }

  chatProof?: ChatProof
  chatAdmission?: (thread: string, intent: Pick<ChatIntent, 'message' | 'approval'>, op: 'check' | 'admit' | 'retire') => boolean
  chatApprovalMode?: (thread: string, message: string) => ChatIntent['approval'] | undefined
  chatApprovalReleased?: (thread: string, call: string, op: 'check' | 'release') => boolean
  chatBatches?: (thread: string, batch?: { reply: string; calls: string[] }) => { reply: string; calls: string[] }[]

  /**
   * Save a change to this agent's entry in state.json. Never for a trial's store (an in-memory copy, src/memory-space.ts):
   * it shares the agent's name, and its Colibri or Bluesky routes would otherwise become the real agent's.
   */
  private saveEntry(set: (e: AgentEntry | undefined) => void) {
    if (isMemorySpace(this.session)) return
    updateState(this.state, (s) => set(s.agents[this.entry.name]))
  }

  private attest<T extends object>(collection: string, rkey: string, value: T): T {
    if (!this.chatProof) throw new Error('chat recovery authority is not configured')
    return { ...value, serviceProof: this.chatProof(collection, rkey, value) }
  }

  authenticChatRecord(rec: Rec<{ serviceProof?: string }>): boolean {
    return validChatProof(this.chatProof, rec.collection, rec.rkey, rec.value)
  }

  /** A record the service wrote itself: it carries the service's proof, or nothing here can prove one (local use, no key). */
  provenRequest(rec: Rec<{ serviceProof?: string }>): boolean {
    return !this.chatProof || this.authenticChatRecord(rec)
  }

  protected async create<T extends object>(collection: string, value: T, attest = false): Promise<Rec<T>> {
    const rkey = tid()
    if (attest) value = this.attest(collection, rkey, value)
    const { uri, cid } = await this.repo.create(collection, { ...value } as Record<string, unknown>, rkey)
    return { uri, cid, collection, rkey, value }
  }

  /**
   * Write a run's record (src/runs.ts) and keep it for the Activity tab. With `rkey`, the record goes at that key,
   * replacing one already there: a client's turn is keyed by where it started, so a retry writes it once.
   */
  async writeRun(value: RunRecord, rkey?: string): Promise<Rec<RunRecord>> {
    let rec: Rec<RunRecord>
    if (rkey) {
      const { uri, cid } = await this.repo.put(NSID.run, rkey, { ...value } as Record<string, unknown>)
      rec = { uri, cid, collection: NSID.run, rkey, value }
    } else rec = await this.create(NSID.run, value)
    const list = (this.otherRecords.get(NSID.run) ?? []).filter((r) => r.rkey !== rec.rkey)
    list.push(rec)
    this.otherRecords.set(NSID.run, list)
    return rec
  }

  /** The change log of the agent's writes to its account (src/account-writes.ts), kept in its space. */
  accountChangeLog(): ChangeLog {
    return {
      put: async (rkey, value) => {
        const { uri, cid } = await this.repo.put(NSID.accountChange, rkey, { $type: NSID.accountChange, ...value })
        const list = (this.otherRecords.get(NSID.accountChange) ?? []).filter((r) => r.rkey !== rkey)
        list.push({ uri, cid, collection: NSID.accountChange, rkey, value })
        this.otherRecords.set(NSID.accountChange, list)
      },
      list: () => this.recordsOf<AccountChange>(NSID.accountChange).map((r) => ({ rkey: r.rkey, value: r.value })),
    }
  }

  /** The agent's run records, newest first. */
  runRecords(): Rec<RunRecord>[] {
    return [...this.recordsOf<RunRecord>(NSID.run)].sort((a, b) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0))
  }

  /**
   * Remember records written by the wakeup reconciler without reloading a live harness. With
   * `missingOnly`, keep the copies already held and add only records the harness doesn't have.
   */
  remember(records: Rec<any>[], opts: { missingOnly?: boolean } = {}) {
    // A whole history can come through here: index each list once and sort it once, not per record.
    const touched = new Map<string, { list: Rec<any>[]; at: Map<string, number>; changed: boolean }>()
    for (const r of records) {
      // A Machine the service didn't write never runs (trustSignedRecords).
      if (r.collection === NSID.machine && this.chatProof && !validChatProof(this.chatProof, r.collection, r.rkey, r.value)) continue
      let t = touched.get(r.collection)
      if (!t) {
        const list: Rec<any>[] = r.collection === NSID.thread ? this.threads : r.collection === NSID.message ? this.messages : this.otherRecords.get(r.collection) ?? []
        touched.set(r.collection, (t = { list, at: new Map(list.map((x, i) => [x.rkey, i])), changed: false }))
      }
      const i = t.at.get(r.rkey)
      if (i === undefined) {
        t.at.set(r.rkey, t.list.push(r) - 1)
        t.changed = true
      } else if (!opts.missingOnly) {
        t.list[i] = r
        t.changed = true
      }
    }
    for (const [collection, { list, changed }] of touched) {
      if (!changed) continue
      list.sort((a, b) => (a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0))
      if (collection !== NSID.thread && collection !== NSID.message) this.otherRecords.set(collection, list)
    }
  }

  /** The config record's URI and CID, once loaded. */
  configRecord(): { uri: string; cid: string } | undefined {
    return this.configRef ? { ...this.configRef } : undefined
  }

  /** The wakeup a thread was made for, if it's an automated thread. */
  wakeupOf(thread: string): Rec<Wakeup> | undefined {
    return ((this.otherRecords.get(NSID.wakeup) ?? []) as Rec<Wakeup>[]).find((w) => w.value.thread === thread)
  }

  /**
   * Every record the store holds, for measuring what the agent stores (meter.ts). Its config is left
   * out (one small record). A stubbed thread's records are here without their bodies: see stubbedThreads().
   */
  *allRecords(): Iterable<{ value: unknown }> {
    for (const m of [this.files, this.computers, this.permissions, this.jobs]) yield* m.values()
    for (const l of [this.threads, this.messages, this.calls, this.results, this.summaries]) yield* l as Iterable<{ value: unknown }>
    for (const l of this.otherRecords.values()) yield* l
  }

  /** Records of a collection the store keeps as is (machines, wakeups, approvals...). */
  recordsOf<T>(collection: string): Rec<T>[] {
    return (this.otherRecords.get(collection) ?? []) as Rec<T>[]
  }

  /** The conversation a Machine reviews: the thread's messages up to `subject`, as text for the model. */
  conversationText(
    subject: StrongRef,
    opts: { after?: StrongRef; maxChars?: number; priorChars?: number } = {},
  ): { thread: string; title?: string; text: string; prior?: string } | undefined {
    const maxChars = opts.maxChars ?? 60_000
    const priorChars = opts.priorChars ?? 4_000
    const rkey = subject.uri.slice(subject.uri.lastIndexOf('/') + 1)
    const last = this.messages.find((m) => m.rkey === rkey)
    if (!last) return undefined
    const thread = last.value.thread
    // The whole conversation, compacted or not, in transcript order, up to the message it settled on.
    const ordered = this.messages
      .filter((m) => m.value.thread === thread && m.value.stopReason !== 'error' && m.value.stopReason !== 'aborted')
      .sort((a, b) => (transcriptKey(a) < transcriptKey(b) ? -1 : 1))
    const lastIdx = ordered.indexOf(last)
    if (lastIdx < 0) return undefined
    const render = (m: Rec<Message>) => {
      const body = m.value.parts.filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('\n').trim()
      const calls = m.value.role === 'assistant' ? this.calls.filter((c) => c.value.message === m.rkey).map((c) => {
        let why = ''
        try { why = JSON.parse(c.value.argumentsJson)?.call_intention ?? '' } catch (e) { dropped("a tool call's arguments that aren't JSON: no intention shown", e) }
        return `[called ${c.value.tool}${why ? `: ${why}` : ''}]`
      }) : []
      const who = m.value.role === 'user' ? (this.handles.get(m.value.author) ?? m.value.author) : 'you'
      return body || calls.length ? `${who} (${m.value.createdAt}):\n${[body, ...calls].filter(Boolean).join('\n')}` : undefined
    }
    const format = (slice: Rec<Message>[]) => slice.map(render).filter((x): x is string => !!x)
    const title = this.threads.find((t) => t.rkey === thread)?.value.title
    const afterRkey = opts.after?.uri.slice(opts.after.uri.lastIndexOf('/') + 1)
    const afterIdx = afterRkey ? ordered.findIndex((m) => m.rkey === afterRkey) : -1
    if (afterIdx >= 0 && afterIdx < lastIdx) {
      const priorItems = format(ordered.slice(Math.max(0, afterIdx - 3), afterIdx + 1))
      const newItems = format(ordered.slice(afterIdx + 1, lastIdx + 1))
      return { thread, title, prior: fitConversationLines(priorItems, priorChars), text: fitConversationLines(newItems, maxChars) }
    }
    const allItems = format(ordered.slice(0, lastIdx + 1))
    return { thread, title, text: fitConversationLines(allItems, maxChars) }
  }

  /** The newest message in the same thread that this Machine already completed a review on before `wakeup`. */
  previousReviewedSubject(wakeup: Rec<Wakeup>): StrongRef | undefined {
    const subject = wakeup.value.subject
    if (!subject?.uri.includes(`/${NSID.message}/`)) return undefined
    const rkey = subject.uri.slice(subject.uri.lastIndexOf('/') + 1)
    const last = this.messages.find((m) => m.rkey === rkey)
    if (!last) return undefined
    const thread = last.value.thread
    const ordered = this.messages
      .filter((m) => m.value.thread === thread && m.value.stopReason !== 'error' && m.value.stopReason !== 'aborted')
      .sort((a, b) => (transcriptKey(a) < transcriptKey(b) ? -1 : 1))
    const lastIdx = ordered.indexOf(last)
    if (lastIdx <= 0) return undefined
    const indexByRkey = new Map(ordered.map((m, i) => [m.rkey, i]))
    const completed = new Set(
      this.messages
        .filter((m) => m.value.role === 'assistant' && !['error', 'aborted'].includes(m.value.stopReason ?? '') && m.value.wakeup)
        .map((m) => JSON.stringify([m.value.wakeup!.uri, m.value.wakeup!.cid])),
    )
    let bestIdx = -1
    let best: StrongRef | undefined
    for (const prev of this.recordsOf<Wakeup>(NSID.wakeup)) {
      if (prev.uri === wakeup.uri || prev.value.kind !== 'machine' || prev.value.source.uri !== wakeup.value.source.uri) continue
      if (!completed.has(JSON.stringify([prev.uri, prev.cid]))) continue
      const ps = prev.value.subject
      if (!ps?.uri.includes(`/${NSID.message}/`)) continue
      const idx = indexByRkey.get(ps.uri.slice(ps.uri.lastIndexOf('/') + 1))
      if (idx !== undefined && idx < lastIdx && idx > bestIdx) {
        bestIdx = idx
        best = ps
      }
    }
    return best
  }

  /** Drop a record the service deleted from the PDS. */
  forget(collection: string, rkey: string) {
    this.removed++
    const list = this.otherRecords.get(collection)
    const i = list?.findIndex((x) => x.rkey === rkey) ?? -1
    if (i >= 0) list!.splice(i, 1)
  }

  /**
   * Create or replace a record in a collection of the agent's space that languid doesn't use (a
   * script's generic write). languid's own ai.languid.* records are never written this way.
   */
  async putOtherRecord(collection: string, rkey: string, value: Record<string, unknown>, create: boolean): Promise<Rec<unknown>> {
    if (collection.toLowerCase().startsWith('ai.languid.')) throw new Error(`${collection} records are written only by languid`)
    return this.exclusive(async () => {
      const list = this.otherRecords.get(collection) ?? []
      if (create && list.some((r) => r.rkey === rkey)) throw new Error(`RecordAlreadyExists: ${collection}/${rkey} is already in your space; use putRecord to replace it`)
      const record = { ...value, $type: collection }
      const { uri, cid } = create ? await this.repo.create(collection, record, rkey) : await this.repo.put(collection, rkey, record)
      const rec: Rec<unknown> = { uri, cid, collection, rkey, value: record }
      this.remember([rec])
      return rec
    })
  }

  /** Delete such a record. False if there was none. */
  async deleteOtherRecord(collection: string, rkey: string): Promise<boolean> {
    if (collection.toLowerCase().startsWith('ai.languid.')) throw new Error(`${collection} records are written only by languid`)
    return this.exclusive(async () => {
      const list = this.otherRecords.get(collection) ?? []
      const i = list.findIndex((r) => r.rkey === rkey)
      if (i < 0) return false
      await this.repo.delete(collection, rkey)
      list.splice(i, 1)
      if (!list.length) this.otherRecords.delete(collection)
      return true
    })
  }

  async setWakeOnJobEnd(enabled: boolean) {
    return this.exclusive(() => this.putConfig({ ...this.config, wakeOnJobEnd: enabled, updatedAt: now() }))
  }

  /** Switch the agent's model; persisted in its config record. */
  async setModel(provider: string, model: string) {
    return this.exclusive(async () => {
      if (provider === this.config.provider && model === this.config.model) return
      // A model that can't run Slow takes the speed to Fast with it: Slow is never quietly run Fast (src/speed.ts).
      const { speed: _s, backgroundSpeed: _b, ...rest } = this.config
      const fast = this.defaultSpeed() === 'slow' && this.canRunSlow && !this.canRunSlow({ provider, id: model })
      await this.putConfig({ ...(fast ? rest : this.config), provider, model, updatedAt: now() } as AgentConfig)
    })
  }

  /** How hard the agent's model reasons, for threads that pick none of their own. */
  async setReasoning(reasoning: string | undefined) {
    return this.exclusive(async () => {
      if ((this.config.reasoning ?? undefined) === reasoning) return
      const { reasoning: _old, ...rest } = this.config
      await this.putConfig({ ...rest, ...(reasoning ? { reasoning } : {}), updatedAt: now() })
    })
  }

  /**
   * Change the owner-set parts of the config record (the settings page). A field given as undefined
   * is removed, so the default applies again.
   */
  async updateConfig(patch: Partial<Pick<AgentConfig, 'systemPrompt' | 'compaction' | 'policy' | 'wakeOnJobEnd' | 'evals' | 'approval' | 'fetchDomains' | 'messaging' | 'inbox' | 'members' | 'colibri' | 'limitGuests' | 'bskyWake' | 'delveWake' | 'tangled' | 'accountGates' | 'backgroundSpeed' | 'importSync' | 'speed'>>) {
    return this.exclusive(async () => {
      const next: Record<string, unknown> = { ...this.config, ...patch, updatedAt: now() }
      for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
      // A policy or approval mode given now is the owner's (through the service), so it counts as given.
      await this.putConfig(next as unknown as AgentConfig, { trusted: 'policy' in patch, approvalGiven: 'approval' in patch, domainsGiven: 'fetchDomains' in patch || 'messaging' in patch || 'members' in patch || 'colibri' in patch || 'limitGuests' in patch || 'bskyWake' in patch || 'delveWake' in patch || 'tangled' in patch || 'accountGates' in patch || 'importSync' in patch })
    })
  }

  /** What the agent may do on its account (src/account-gates.ts): the defaults unless the service sealed the config. */
  accountGates(): AccountGates | undefined {
    return this.configTrusted ? this.config.accountGates : undefined
  }

  /** Tools whose new conversations sync into the agent (src/import-sync.ts): none unless the service sealed the config. */
  importSync(): { source: string; since: string }[] {
    return this.configTrusted ? (this.config.importSync ?? []) : []
  }

  /** The sites web_fetch opens without asking (src/fetch-domains.ts): none unless the service sealed the config. */
  fetchDomains(): string[] {
    return this.configTrusted ? (this.config.fetchDomains ?? []) : []
  }

  // ---- computer permissions ------------------------------------------------

  /** The owner's rules for this computer (permissions.ts). */
  rulesFor(computer: string): ComputerRules {
    const rec = this.permissions.get(computer)
    const v = rec?.value
    if (!v) return NO_RULES
    // A record the service didn't write can only take away (controlTrusted).
    const trusted = this.controlTrusted(rec)
    return { allow: trusted ? v.alwaysAllow ?? [] : [], deny: v.deny ?? [], allowCommands: trusted ? v.allowCommands ?? [] : [], denyCommands: v.denyCommands ?? [] }
  }

  /** What the owner's rules say about a call: allow, deny, or ask. A call with no computer asks. */
  decideCall(call: { tool: string; argumentsJson: string; assignedComputer?: string }): CallDecision {
    if (!call.assignedComputer) return { effect: 'ask', reason: `${call.tool} has no computer` }
    return decideCall(this.rulesFor(call.assignedComputer), call.tool, call.argumentsJson, call.assignedComputer)
  }

  /** Whether the owner always allows this tool on this computer, so it runs without asking. */
  isAlwaysAllowed(computer: string, tool: string): boolean {
    return this.rulesFor(computer).allow.includes(tool)
  }

  /** Whether the agent is in a Colibri Space (src/colibri.ts): the pointer that offers it the Colibri tools, kept in state.json. */
  setColibriMember(member: boolean) {
    if (!!this.entry.colibri === member) return
    const set = (e: AgentEntry | undefined) => {
      if (!e) return
      if (member) e.colibri = true
      else delete e.colibri
    }
    set(this.entry)
    try {
      this.saveEntry(set)
    } catch (e) {
      dropped("A client without the service's state: the pointer lives in memory for this process", e)
    }
  }

  /** The thread a Colibri channel or thread's mentions wake the agent in (src/colibri-listen.ts), kept in state.json. */
  /** Change the Bluesky (or Delve) part of its state.json entry (src/bsky-listen.ts). */
  private setBsky(change: (b: NonNullable<AgentEntry['bsky']>) => void, key: 'bsky' | 'delve' = 'bsky') {
    const set = (e: AgentEntry | undefined) => {
      if (!e) return
      const was = e[key]
      const b = { ...(was ?? {}), ...(was?.routes ? { routes: { ...was.routes } } : {}) }
      change(b)
      if (Object.keys(b).length) e[key] = b
      else delete e[key]
    }
    set(this.entry)
    try {
      this.saveEntry(set)
    } catch (e) {
      dropped("A client without the service's state: kept in memory for this process", e)
    }
  }

  /** Which Bluesky notifications wake it (src/bsky-listen.ts): the sealed config, mirrored on the entry for the listener. */
  bskyWakeReasons(): Set<BskyReason> {
    const w = this.configTrusted ? this.config.bskyWake : undefined
    if (w === true) return new Set(BSKY_WAKE_REASONS)
    if (!w || typeof w !== 'object') return new Set()
    return new Set(BSKY_WAKE_REASONS.filter((r) => w[r] === true))
  }

  /** Whether any Bluesky notification wakes it. */
  bskyWake(): boolean {
    return this.bskyWakeReasons().size > 0
  }

  /** Turn waking on one kind of notification (or, with no reason, all three) on or off. */
  async setBskyWake(on: boolean, reason?: BskyReason) {
    const was = this.bskyWakeReasons()
    const next = new Set(was)
    for (const r of reason ? [reason] : BSKY_WAKE_REASONS) on ? next.add(r) : next.delete(r)
    await this.updateConfig({ bskyWake: next.size ? Object.fromEntries([...next].map((r) => [r, true])) : undefined })
    this.setBsky((b) => {
      if (next.size) {
        b.listen = true
        // Turning it on answers from now: nothing from before (the listener also never goes back over an hour).
        if (!was.size) b.since = new Date().toISOString()
      } else delete b.listen
    })
  }

  /** The newest Bluesky (or Delve) notification handled (indexedAt, ms). */
  bskyHandled(indexedAt: number, key: 'bsky' | 'delve' = 'bsky') {
    const iso = new Date(indexedAt).toISOString()
    const since = this.entry[key]?.since
    if (since && since >= iso) return
    this.setBsky((b) => {
      b.since = iso
    }, key)
  }

  /** Delve wakes it while connected (src/connections.ts), on the notifications its owner left on (all three at first), from now on. */
  setDelveListen(on: boolean) {
    const listen = on && this.delveWakeReasons().size > 0
    if (!!this.entry.delve?.listen === listen) return
    this.setBsky((b) => {
      if (listen) {
        b.listen = true
        b.since = new Date().toISOString()
      } else delete b.listen
    }, 'delve')
  }

  /** Which Delvetown notifications wake it while Delve is connected: the sealed config's `delveWake`, all three when it has none. */
  delveWakeReasons(): Set<BskyReason> {
    const w = this.configTrusted ? this.config.delveWake : undefined
    if (!w || typeof w !== 'object') return new Set(BSKY_WAKE_REASONS)
    return new Set(BSKY_WAKE_REASONS.filter((r) => w[r] === true))
  }

  /** Turn waking on one kind of Delvetown notification on or off; the listener follows while Delve is connected. */
  async setDelveWake(on: boolean, reason: BskyReason, connected: boolean) {
    const next = this.delveWakeReasons()
    if (on) next.add(reason)
    else next.delete(reason)
    await this.updateConfig({ delveWake: Object.fromEntries(BSKY_WAKE_REASONS.map((r) => [r, next.has(r)])) as Record<BskyReason, boolean> })
    this.setDelveListen(connected)
  }

  setBskyRoute(root: string, thread: string, key: 'bsky' | 'delve' = 'bsky') {
    if (this.entry[key]?.routes?.[root] === thread) return
    this.setBsky((b) => {
      const next = { ...(b.routes ?? {}) }
      delete next[root]
      next[root] = thread
      const keys = Object.keys(next)
      for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete next[k]
      b.routes = next
    }, key)
  }

  /** Tangled wakes (src/tangled-listen.ts): the sealed config, defaults filled in. */
  tangledSettings(): { on: boolean; watch: TangledWatch[]; who: TangledWho } {
    const t = this.configTrusted ? this.config.tangled : undefined
    return { on: t?.on === true, watch: Array.isArray(t?.watch) ? t.watch.filter((w) => isDid(w?.did) && (w.kind === 'repo' || w.kind === 'owner')) : [], who: isTangledWho(t?.who) ? t.who : 'collaborators' }
  }

  /** Change the Tangled settings, and mirror them on the state.json entry for the listener. */
  async setTangled(change: Partial<{ on: boolean; watch: TangledWatch[]; who: TangledWho }>) {
    const next = { ...this.tangledSettings(), ...change }
    const keep = next.on || next.watch.length || next.who !== 'collaborators'
    await this.updateConfig({ tangled: keep ? { ...(next.on ? { on: true } : {}), ...(next.watch.length ? { watch: next.watch } : {}), ...(next.who !== 'collaborators' ? { who: next.who } : {}) } : undefined })
    this.mirrorTangled()
  }

  /** Put the sealed Tangled settings on the state.json entry (also after a restart finds them out of step). */
  mirrorTangled() {
    const t = this.tangledSettings()
    const want = t.on ? { listen: true as const, ...(t.watch.length ? { watch: t.watch } : {}), ...(t.who !== 'collaborators' ? { who: t.who } : {}) } : {}
    const was = this.entry.tangled
    if (JSON.stringify({ ...want }) === JSON.stringify({ ...(was?.listen ? { listen: true } : {}), ...(was?.watch ? { watch: was.watch } : {}), ...(was?.who ? { who: was.who } : {}) })) return
    this.setTangledEntry((b) => {
      delete b.listen
      delete b.watch
      delete b.who
      Object.assign(b, want)
    })
  }

  /** The thread an issue's or pull request's wakes go to (src/tangled-listen.ts). */
  setTangledRoute(ticket: string, thread: string) {
    if (this.entry.tangled?.routes?.[ticket] === thread) return
    this.setTangledEntry((b) => {
      const next = { ...(b.routes ?? {}) }
      delete next[ticket]
      next[ticket] = thread
      const keys = Object.keys(next)
      for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete next[k]
      b.routes = next
    })
  }

  /** Mirror the agent's enabled network routines on its state.json entry (src/network-listen.ts). */
  setNetworkEntry(list: NonNullable<AgentEntry['network']>) {
    if (JSON.stringify(this.entry.network ?? []) === JSON.stringify(list)) return
    const set = (e: AgentEntry | undefined) => {
      if (!e) return
      if (list.length) e.network = list
      else delete e.network
    }
    set(this.entry)
    try {
      this.saveEntry(set)
    } catch (e) {
      dropped("A client without the service's state: kept in memory for this process", e)
    }
  }

  private setTangledEntry(change: (b: NonNullable<AgentEntry['tangled']>) => void) {
    const set = (e: AgentEntry | undefined) => {
      if (!e) return
      const b = { ...(e.tangled ?? {}), ...(e.tangled?.routes ? { routes: { ...e.tangled.routes } } : {}) }
      change(b)
      if (Object.keys(b).length) e.tangled = b
      else delete e.tangled
    }
    set(this.entry)
    try {
      this.saveEntry(set)
    } catch (e) {
      dropped("A client without the service's state: kept in memory for this process", e)
    }
  }

  setColibriRoute(place: string, thread: string) {
    if (this.entry.colibriRoutes?.[place] === thread) return
    const set = (e: AgentEntry | undefined) => {
      if (e) e.colibriRoutes = { ...(e.colibriRoutes ?? {}), [place]: thread }
    }
    set(this.entry)
    this.saveEntry(set)
  }

  /** A Colibri thread the agent owns (it opened it, or was the first agent addressed there): kept in state.json, at most 300. */
  ownColibriThread(ref: string, channel?: string) {
    if (this.entry.colibriThreads?.[ref] && (!channel || this.entry.colibriThreads[ref].channel === channel)) return
    const set = (e: AgentEntry | undefined) => {
      if (!e) return
      const next = { ...(e.colibriThreads ?? {}) }
      delete next[ref]
      next[ref] = { ...(channel ? { channel } : {}) }
      const keys = Object.keys(next)
      for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete next[k]
      e.colibriThreads = next
    }
    set(this.entry)
    try {
      this.saveEntry(set)
    } catch (e) {
      dropped("A client without the service's state: kept in memory for this process", e)
    }
    colibriHooks.threadOwned(this.entry.name)
  }

  private colibriChecked = false
  /** Posts this process made with colibri_send, the last SENT_WINDOW_MS: seen at once, before their results are kept. */
  private colibriPosts: (SentPost & { thread?: string })[] = []
  /** The colibri_send calls going, one after another. */
  private colibriSending: Promise<unknown> = Promise.resolve()

  /**
   * The agent's recent Colibri posts, for colibri_send's repeat check and read-your-writes: from its own tool records
   * (durable: a restart keeps them) and this process's posts. `thisTurn`: made in `thread` since its latest user message.
   */
  colibriSent(thread: string | undefined, now = Date.now()): SentPost[] {
    const last = thread ? this.liveMessages(thread).findLast((m) => m.value.role === 'user') : undefined
    const turnStart = last ? Date.parse(last.value.createdAt) || now : now
    const since = new Date(Math.min(now - SENT_WINDOW_MS, turnStart)).toISOString()
    const out: SentPost[] = []
    const seen = new Set<string>()
    const add = (p: SentPost, from: string | undefined) => {
      if (p.uris.some((u) => seen.has(u))) return
      for (const u of p.uris) seen.add(u)
      out.push({ ...p, thisTurn: !!thread && from === thread && p.at >= turnStart })
    }
    for (const p of this.colibriPosts) add(p, p.thread)
    for (const r of this.results) {
      if (r.value.tool !== 'colibri_send' || r.value.isError || !(r.value.startedAt >= since)) continue
      const uris = sentUris(r.value.output ?? '')
      const ref = uris.length ? channelRef(uris[0]) : undefined
      const call = ref ? this.calls.find((c) => c.rkey === r.value.call) : undefined
      let args: { action?: unknown; text?: unknown } = {}
      try {
        args = call ? JSON.parse(call.value.argumentsJson) : {}
      } catch (e) {
        dropped('Unreadable arguments: not a post this can match', e)
      }
      if (!ref || args.action !== 'post' || typeof args.text !== 'string') continue
      add({ ref, text: args.text.trim(), uris, at: Date.parse(r.value.startedAt) || now }, r.value.thread)
    }
    return out
  }


  /**
   * Once per process, for an agent its owner let call Colibri's AppView (a service rule for it) that
   * isn't marked as in a Space: ask Colibri whether it is (a join through xrpc.call, or before the
   * pointer existed). Other agents are never looked up, so Colibri hears only of agents that use it.
   */
  async prepareColibri() {
    if (this.entry.colibri || this.colibriChecked || !colibriEnabled()) return
    this.colibriChecked = true
    const service = colibriAppView().split('#')[0]
    if (!this.policy().rules.some((r) => r.service === service && r.effect !== 'deny')) return
    try {
      const r = (await appViewCall({ did: this.entry.agent.did, session: this.session, pds: this.state.pds }, COLIBRI.listCommunities, { method: 'GET', signal: AbortSignal.timeout(5000) })) as { communities?: unknown[] }
      if (r?.communities?.length) this.setColibriMember(true)
    } catch (e) {
      dropped("Colibri didn't answer: the tools still come with an invite link", e)
    }
  }

  /** The text of the thread's last few messages, for deciding which tools a turn is offered. */
  recentText(thread: string, n = 4): string[] {
    if (!this.messages) return []
    return this.liveMessages(thread).slice(-n).map((m) => JSON.stringify(m.value.parts ?? []))
  }

  /** Every always-allow rule, by computer then tool. */
  alwaysAllowed(): { computer: string; tool: string }[] {
    return [...this.permissions.keys()].sort().flatMap((computer) => this.rulesFor(computer).allow.map((tool) => ({ computer, tool })))
  }

  /** Every computer's rules, by computer name. */
  allRules(): { computer: string; rules: ComputerRules }[] {
    return [...this.permissions.keys()].sort().map((computer) => ({ computer, rules: this.rulesFor(computer) }))
  }

  /** Let a tool run on a computer without asking, from now on. */
  async allowAlways(computer: string, tool: string) {
    if (tool === 'rex_run') throw new Error('Interactive jobs always ask for approval.')
    return this.exclusive(async () => {
      const r = this.rulesFor(computer)
      if (r.allow.includes(tool)) return
      await this.putPermissions(computer, { ...r, allow: [...r.allow, tool], deny: r.deny.filter((t) => t !== tool) })
    })
  }

  /** Let a bash command (by its leading words) run on a computer without asking, from now on. */
  async allowCommand(computer: string, command: string) {
    return this.exclusive(async () => {
      const r = this.rulesFor(computer)
      if (r.allowCommands.includes(command)) return
      await this.putPermissions(computer, { ...r, allowCommands: [...r.allowCommands, command] })
    })
  }

  /** Ask before a tool on a computer again; without a tool, before every tool there (deny rules stay). */
  async askAgain(computer: string, tool?: string) {
    return this.exclusive(async () => {
      if (!this.permissions.has(computer)) return
      const r = this.rulesFor(computer)
      await this.putPermissions(computer, tool ? { ...r, allow: r.allow.filter((t) => t !== tool) } : { ...r, allow: [], allowCommands: [] })
    })
  }

  /** Replace a computer's rules. */
  async setRules(computer: string, rules: ComputerRules) {
    return this.exclusive(() => this.putPermissions(computer, rules))
  }

  /** Forget every rule for a computer (it was taken away from the agent). */
  async forgetRules(computer: string) {
    return this.exclusive(() => this.putPermissions(computer, NO_RULES))
  }

  /** Write a computer's permissions, or delete the record once nothing is left in it. */
  private async putPermissions(computer: string, rules: ComputerRules) {
    if (emptyRules(rules)) {
      if (!this.permissions.has(computer)) return
      await this.repo.delete(NSID.computerPermissions, computer)
      this.permissions.delete(computer)
      return
    }
    const value: ComputerPermissions = { alwaysAllow: rules.allow, updatedAt: now() }
    if (rules.deny.length) value.deny = rules.deny
    if (rules.allowCommands.length) value.allowCommands = rules.allowCommands
    if (rules.denyCommands.length) value.denyCommands = rules.denyCommands
    const sealed = this.sealControl(NSID.computerPermissions, computer, value)
    const { uri, cid } = await this.repo.put(NSID.computerPermissions, computer, { ...sealed })
    this.permissions.set(computer, { uri, cid, collection: NSID.computerPermissions, rkey: computer, value: sealed })
  }

  async newThread(title: string, opts: { ephemeral?: boolean; named?: boolean; parent?: Thread['parent']; visitor?: Thread['visitor'] } = {}) {
    const rec = await this.create<Thread>(NSID.thread, {
      title,
      createdAt: now(),
      ...(opts.named ? { named: true } : {}),
      ...(opts.ephemeral ? { ephemeral: true } : {}),
      ...(opts.parent ? { parent: { thread: opts.parent.thread, call: opts.parent.call, ...(opts.parent.wake ? { wake: true } : {}) } } : {}),
      ...(opts.visitor ? { visitor: { did: opts.visitor.did, ...(opts.visitor.handle ? { handle: opts.visitor.handle } : {}) } } : {}),
    })
    this.threads.push(rec)
    return rec
  }

  /**
   * A record of history (a thread, message, call, result or summary) as stored now, by rkey: what an import
   * (src/import-jobs.ts) compares with before writing it again.
   */
  historyRecord(collection: string, rkey: string): Rec<unknown> | undefined {
    const list: Rec<unknown>[] | undefined = ({ [NSID.thread]: this.threads, [NSID.message]: this.messages, [NSID.toolCall]: this.calls, [NSID.toolResult]: this.results, [NSID.summary]: this.summaries } as Record<string, Rec<unknown>[]>)[collection]
    return list?.find((r) => r.rkey === rkey)
  }

  /**
   * History an import wrote (src/import-jobs.ts), put in place by rkey: imported records keep their source's times,
   * so they go among the others rather than after them. Nothing runs because of them.
   */
  absorbImported(recs: Rec<unknown>[]) {
    const lists: Record<string, Rec<unknown>[]> = { [NSID.thread]: this.threads, [NSID.message]: this.messages, [NSID.toolCall]: this.calls, [NSID.toolResult]: this.results, [NSID.summary]: this.summaries }
    for (const r of recs) {
      const list = lists[r.collection]
      if (!list) continue
      let lo = 0
      let hi = list.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (list[mid].rkey < r.rkey) lo = mid + 1
        else hi = mid
      }
      if (list[lo]?.rkey === r.rkey) list[lo] = r
      else list.splice(lo, 0, r)
      if (r.collection === NSID.toolCall) this.callsById.set((r.value as ToolCall).callId, r as Rec<ToolCall>)
    }
  }

  /** Tools a thread's turns never get: a task's (HELPER_EXCLUDED), and in a visitor's thread all but VISITOR_TOOLS. */
  excludedTools(thread: string): Set<string> | undefined {
    const t = this.threads?.find((x) => x.rkey === thread)?.value
    if (t?.visitor) return VISITOR_EXCLUDED
    const base = t?.parent ? HELPER_EXCLUDED : undefined
    // Someone outside wrote in this thread (a chat-app guest, a Bluesky mention, a Colibri or group member): what
    // everyone shared with the maintainer, and the owner's product analytics, are never read out to them.
    if (this.entry?.agent && outsideThread(this.messages ?? [], thread, { owner: this.entry.owner, self: this.entry.agent.did })) return new Set([...(base ?? []), ...OUTSIDE_EXCLUDED])
    return base
  }

  /** The tool packs a thread loaded (src/tools.ts TOOL_PACKS). */
  packsOf(thread: string): string[] {
    return this.threads?.find((x) => x.rkey === thread)?.value.packs ?? []
  }

  /** Load a tool pack into a thread: its tools are offered from the next step on. */
  async loadPack(rkey: string, pack: PackId) {
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread) throw new Error(`unknown thread ${rkey}`)
    if (thread.value.packs?.includes(pack)) return thread
    const value: Thread = { ...thread.value, packs: [...(thread.value.packs ?? []), pack] }
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  /** Who the agent talks to in a thread when it isn't the owner (src/messaging.ts). */
  visitorOf(thread: string): { did: string; handle?: string } | undefined {
    return this.threads?.find((x) => x.rkey === thread)?.value.visitor
  }

  /** Who besides the owner may message the agent: only what a config the service sealed says. */
  /** Where the agent may post on Colibri, and whether it may join and leave: the defaults unless the service sealed the config. */
  colibriSettings(): ColibriSettings {
    return (this.configTrusted ? this.config.colibri : undefined) ?? {}
  }

  /** Whether guests in chat apps get turn and spend caps: only what a config the service sealed says; off by default. */
  /** How its routine runs and wakeups get inference: `flex` on Sail's flex compute, or `now`. */
  /** The speed of threads that pick none, and of routine runs (src/speed.ts). */
  defaultSpeed(): 'fast' | 'slow' {
    return this.config.speed === 'slow' || this.config.backgroundSpeed === 'flex' ? 'slow' : 'fast'
  }

  /** A thread's speed: the one saved with its model, else the agent's. */
  speed(thread?: string): 'fast' | 'slow' {
    const own = thread === undefined ? undefined : this.threads.find((t) => t.rkey === thread)?.value.model?.speed
    return own ?? this.defaultSpeed()
  }

  /** Set the agent's default speed (the older Background runs setting goes with it). */
  async setDefaultSpeed(speed: 'fast' | 'slow') {
    // Slow only for a model that can run slow: otherwise the setting would say Slow while turns run Fast.
    const slow = speed === 'slow' && (!this.canRunSlow || this.canRunSlow({ provider: this.config.provider, id: this.config.model }))
    await this.updateConfig({ speed: slow ? 'slow' : undefined, backgroundSpeed: undefined })
  }

  /** Whether a model can run Slow for this agent's owner (the service sets it: src/flex-lane.ts). Unset, any can. */
  canRunSlow?: (model: { provider: string; id: string }) => boolean

  limitGuests(): boolean {
    return this.configTrusted ? this.config.limitGuests === true : false
  }

  /** Whose inbox messages wake the agent (src/inbox.ts), counted only in a config the service sealed. */
  inboxPolicy(): AgentConfig['inbox'] {
    return this.configTrusted ? this.config.inbox : undefined
  }

  messaging(): NonNullable<AgentConfig['messaging']> {
    return (this.configTrusted ? this.config.messaging : undefined) ?? { who: 'me' }
  }

  /** Task threads: tasks' (`parent`) and one-off ones (`ephemeral`), which lists leave out. The settings page offers to delete them. */
  taskThreads(): Rec<Thread>[] {
    return this.threads.filter((t) => t.value.parent || t.value.ephemeral)
  }

  /** Delete a thread and every record in it: messages, tool calls and results, summaries, jobs. */
  async deleteThread(rkey: string) {
    this.removed++
    const inThread = <T extends { thread: string }>(xs: Rec<T>[]) => xs.filter((r) => r.value.thread === rkey)
    const doomed: Rec<any>[] = [...inThread(this.messages), ...inThread(this.calls), ...inThread(this.results), ...inThread(this.summaries), ...inThread([...this.jobs.values()])]
    const thread = this.threads.find((t) => t.rkey === rkey)
    // In transactions of 100, the thread record last: a thread with 400 records was 400 commits.
    await this.repo.applyWritesChunked([...doomed, ...(thread ? [thread] : [])].map((r) => ({ op: 'delete' as const, collection: r.collection, rkey: r.rkey })))
    const gone = new Set(doomed.map((r) => r.uri))
    const keep = <T>(xs: Rec<T>[]) => xs.filter((r) => !gone.has(r.uri))
    this.messages = keep(this.messages)
    this.calls = keep(this.calls)
    this.results = keep(this.results)
    this.summaries = keep(this.summaries)
    for (const [id, j] of this.jobs) if (gone.has(j.uri)) this.jobs.delete(id)
    for (const [id, c] of this.callsById) if (gone.has(c.uri)) this.callsById.delete(id)
    this.threads = this.threads.filter((t) => t.rkey !== rkey)
    this.promptContexts.reset(rkey)
    // Again at the end: a listing that overlapped the deletion is stale too.
    this.removed++
  }

  /** Retitle a thread, keeping its rkey, createdAt and every message in it. */
  async renameThread(rkey: string, title: string) {
    title = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
    if (!title) throw new Error('a title is required')
    if (title.length > 200) throw new Error('at most 200 characters')
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread) throw new Error(`unknown thread ${rkey}`)
    // A name given by hand replaces an automatic one.
    const { autoTitled: _auto, ...rest } = thread.value
    const value = { ...rest, title, named: true }
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  /**
   * Name a thread from its first message (src/auto-title.ts), only if it still has no name: never
   * over one the owner or the agent gave it. Undefined when it was left alone. Call it under
   * `exclusive` (and the service's own lock), so the check and the write are one step.
   */
  async autoTitleThread(rkey: string, title: string): Promise<Rec<Thread> | undefined> {
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread || thread.value.named || thread.value.ephemeral) return undefined
    const value: Thread = { ...thread.value, title, named: true, autoTitled: true }
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  /** Mark a thread as waiting on the owner (Thread.awaiting) until they next write in it. */
  async markAwaiting(rkey: string, need: string) {
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread) throw new Error(`unknown thread ${rkey}`)
    const value: Thread = { ...thread.value, awaiting: { since: now(), need } }
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  /** What the agent needs from the owner in this thread, while it waits on them (awaitingOwner). */
  awaiting(rkey: string): string | undefined {
    return awaitingOwner(this.threads.find((t) => t.rkey === rkey), this.messages, this.entry.owner)
  }

  /** Give a thread its own model, or (undefined) let it use the agent's again. */
  async setThreadModel(rkey: string, model: { provider: string; id: string; reasoning?: string; speed?: 'fast' | 'slow' } | undefined) {
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread) throw new Error(`unknown thread ${rkey}`)
    const { model: _old, ...rest } = thread.value
    // Slow only on a model that can run slow: a thread that would be Slow on one that can't is saved Fast.
    const slowWanted = model && (model.speed ?? this.defaultSpeed()) === 'slow'
    const speed = model && slowWanted && this.canRunSlow && !this.canRunSlow(model) ? 'fast' : model?.speed
    const value: Thread = model ? { ...rest, model: { provider: model.provider, id: model.id, ...(model.reasoning ? { reasoning: model.reasoning } : {}), ...(speed ? { speed } : {}) } } : rest
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  latestThread(): Rec<Thread> | undefined {
    const automated = new Set((this.otherRecords.get(NSID.wakeup) ?? []).map((r) => (r.value as Wakeup).thread))
    return this.threads.findLast((t) => !automated.has(t.rkey) && !t.value.ephemeral && !t.value.parent)
  }

  /** Recorded usage across retained threads, including every compaction, not a context estimate. */
  usageTotals() {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }
    const add = (u: Message['usage']) => {
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) usage[key] += u?.[key] ?? 0
    }
    for (const m of this.messages) if (m.value.role === 'assistant') add(m.value.usage)
    for (const s of this.summaries) add(s.value.usage)
    usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite
    return usage
  }

  /**
   * Every thread, most recently active first, with enough to tell them apart in a picker. Machine runs' threads (those a
   * wakeup made) are left out unless `runs`: they live under Machines and Activity.
   */
  threadList(o: { runs?: boolean; archived?: boolean } = {}) {
    const raw = (m: Rec<Message>) =>
      m.value.parts
        .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join(' ')
    const automated = o.runs ? undefined : new Set(this.recordsOf<Wakeup>(NSID.wakeup).map((r) => r.value.thread))
    // Every thread's messages in one pass, in order (filtering all messages per thread was threads × messages).
    const byThread = new Map<string, Rec<Message>[]>()
    for (const m of this.messages) {
      const list = byThread.get(m.value.thread)
      if (list) list.push(m)
      else byThread.set(m.value.thread, [m])
    }
    return this.threads
      // Task threads (tasks, one-offs) are kept, but lists leave them out.
      .filter((t) => !t.value.ephemeral && !t.value.parent && !automated?.has(t.rkey))
      .map((t) => {
        const msgs = byThread.get(t.rkey) ?? []
        const first = msgs.find((m) => m.value.role === 'user')
        const { preview, pasted } = first ? previewOf(first.value, raw(first)) : { preview: '', pasted: false }
        // An auto-title written from a pasted image's path doesn't count as a name.
        const named = t.value.named === true && !(t.value.autoTitled && hasTempPath(t.value.title)) && !t.value.title.includes('<channel_message ')
        // Threads imported before titles skipped harness envelopes and local paths: shown as an import now names them.
        const imported = t.value.imported ? (cleanTitle(t.value.title) ?? cleanTitle(first ? raw(first) : undefined) ?? 'Imported conversation') : undefined
        return {
          rkey: t.rkey,
          title: imported ?? t.value.title,
          // A name the owner set wins over the first message; otherwise the preview does.
          name: imported ?? (named ? t.value.title : preview || (pasted ? PASTED_IMAGE : t.value.title)),
          named,
          createdAt: t.value.createdAt,
          updatedAt: msgs.at(-1)?.value.createdAt ?? t.value.createdAt,
          messages: msgs.length,
          preview,
          // Archived, and nothing said since: lists leave it out unless asked for archived ones.
          archived: !!t.value.archivedAt && t.value.archivedAt >= (msgs.at(-1)?.value.createdAt ?? ''),
          ...(t.value.archivedAt ? { archivedAt: t.value.archivedAt } : {}),
          // The agent asked the owner something here and they haven't answered (wait_for_owner).
          ...(t.value.awaiting && awaitingOwner(t, msgs, this.entry.owner) ? { awaiting: true } : {}),
          // Brought in from another tool (languid import): which one.
          ...(t.value.imported?.source ? { imported: String(t.value.imported.source) } : {}),
        }
      })
      .filter((t) => o.archived || !t.archived)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  }

  private recentMemo?: { key: string; list: { rkey: string; name: string }[]; latest?: { at: string; text: string; you: boolean } }

  /**
   * The n most recently active listed threads, names only, for the app's nav on every page view (the phone drawer's Recent).
   * threadList reads every message, so the answer is kept until a thread, a message or a wakeup changes.
   */
  recentThreads(n = 6): { rkey: string; name: string }[] {
    let key = `${n}|${this.messages.length}|${this.messages.at(-1)?.cid ?? ''}|${this.recordsOf(NSID.wakeup).length}|${this.threads.length}`
    for (const t of this.threads) key += `|${t.cid ?? t.rkey}`
    if (this.recentMemo?.key !== key) {
      const list = this.threadList()
      this.recentMemo = { key, list: list.slice(0, n).map((t) => ({ rkey: t.rkey, name: t.name })), latest: this.latestOf(list[0]?.rkey, list[0]?.updatedAt) }
    }
    return this.recentMemo.list
  }

  /**
   * The newest listed thread's last words, for the Messenger column (Cameron, 2026-12-15): when, its text on one line, and
   * whether the owner wrote it. Kept with recentThreads, so a page view reads nothing new. Undefined with no threads.
   */
  latestMessage(): { at: string; text: string; you: boolean } | undefined {
    this.recentThreads()
    return this.recentMemo?.latest
  }

  private latestOf(rkey: string | undefined, at: string | undefined): { at: string; text: string; you: boolean } | undefined {
    if (!rkey || !at) return undefined
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i].value
      if (m.thread !== rkey) continue
      const raw = m.parts.filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('\n')
      // One line of plain words: markdown's marks (bold, ticks, links, bullets) aren't shown as characters.
      const text = plainText(raw.slice(0, 4000))
      if (!text) continue
      return { at: m.createdAt, text: text.slice(0, 160), you: m.role === 'user' && m.author === this.entry?.owner }
    }
    return { at, text: '', you: false }
  }

  /** A thread's name as lists show it (an owner's name, else its first words); undefined for a thread with neither. */
  threadName(rkey: string): string | undefined {
    const listed = this.threadList({ runs: true, archived: true }).find((t) => t.rkey === rkey)?.name
    const name = listed ?? this.threads.find((t) => t.rkey === rkey)?.value.title
    return name && !/^(run|thread|chat) \d{4}-\d\d-\d\dT/.test(name) ? name : undefined
  }

  /** Archive a thread (lists leave it out until something new is said in it), or bring it back. */
  async setThreadArchived(rkey: string, archived: boolean) {
    const thread = this.threads.find((t) => t.rkey === rkey)
    if (!thread) throw new Error(`unknown thread ${rkey}`)
    const { archivedAt: _was, ...rest } = thread.value
    const value: Thread = archived ? { ...rest, archivedAt: now() } : rest
    const { uri, cid } = await this.repo.put(NSID.thread, rkey, { ...value })
    const rec: Rec<Thread> = { ...thread, uri, cid, value }
    this.remember([rec])
    return rec
  }

  /**
   * The listed threads (archived ones too) whose name or messages contain every word of `query`,
   * newest first, each with a short excerpt around the first match in a message. Reads only what
   * the store already holds in memory: no index of message text is kept anywhere.
   */
  /**
   * searchThreads over every thread, stubbed ones too: their messages' text is read from the PDS page by
   * page for this search only and not kept (stubIdle).
   */
  async searchAllThreads(query: string, limit = 30, activeOnly = false) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length || (!this.stubbed.size && !this.cutAt.size)) return this.searchThreads(query, limit, undefined, activeOnly)
    const stubTexts = new Map<string, string[]>()
    let cursor: string | undefined
    do {
      const page = await this.repo.page<Message>(NSID.message, cursor)
      for (const r of page.records) {
        if (!this.hasStubs(r.value.thread)) continue
        const text = stripTempPaths((r.value.parts ?? []).filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join(' '))
        if (!text) continue
        const xs = stubTexts.get(r.value.thread)
        if (xs) xs.unshift(text)
        else stubTexts.set(r.value.thread, [text])
      }
      cursor = page.cursor
    } while (cursor)
    return this.searchThreads(query, limit, stubTexts, activeOnly)
  }

  /** Threads matching every word of `query`, by name and message text; `stubTexts` gives stubbed threads' text (searchAllThreads). */
  searchThreads(query: string, limit = 30, stubTexts?: Map<string, string[]>, activeOnly = false) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
    const list = this.threadList({ archived: !activeOnly, runs: activeOnly })
    if (!words.length) return list.filter((t) => !t.archived).slice(0, limit).map((t) => ({ ...t, excerpt: '' }))
    const texts = new Map<string, string[]>(stubTexts)
    for (const m of this.messages) {
      if (stubTexts && this.hasStubs(m.value.thread)) continue
      const text = stripTempPaths(readableTurn(m.value.parts.filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join(' ')))
      if (!text) continue
      const xs = texts.get(m.value.thread)
      if (xs) xs.push(text)
      else texts.set(m.value.thread, [text])
    }
    const out: (ReturnType<AgentStore['threadList']>[number] & { excerpt: string })[] = []
    for (const t of list) {
      const msgs = texts.get(t.rkey) ?? []
      const hay = (t.name + '\n' + msgs.join('\n')).toLowerCase()
      if (!words.every((w) => hay.includes(w))) continue
      let excerpt = ''
      if (!words.every((w) => t.name.toLowerCase().includes(w))) {
        for (const text of msgs) {
          const i = text.toLowerCase().indexOf(words.find((w) => text.toLowerCase().includes(w)) ?? '\0')
          if (i < 0) continue
          const start = Math.max(0, i - 40)
          excerpt = (start ? '…' : '') + text.slice(start, i + 80).replace(/\s+/g, ' ').trim() + (i + 80 < text.length ? '…' : '')
          break
        }
      }
      out.push({ ...t, excerpt })
      if (out.length >= limit) break
    }
    return out
  }

  /** A thread's latest words, as Home shows them: the agent's last reply with text, else its last message's text. */
  lastText(rkey: string, max = 280): string {
    const text = (m: Rec<Message>) => stripTempPaths(readableTurn(m.value.parts.filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join(' ')))
    const msgs = this.messages.filter((m) => m.value.thread === rkey)
    let said = ''
    for (let i = msgs.length - 1; i >= 0 && !said; i--) if (msgs[i].value.role === 'assistant') said = text(msgs[i])
    for (let i = msgs.length - 1; i >= 0 && !said; i--) said = text(msgs[i])
    return said.length > max ? `${said.slice(0, max - 1).trimEnd()}…` : said
  }

  async refreshComputers() {
    const fresh = await this.repo.list<ComputerNode>(NSID.computer)
    // Old records that couldn't be moved yet keep standing in (migrateComputers).
    const standIns = [...this.computers.values()].filter((r) => r.collection === NSID.legacyMachine)
    this.computers = new Map([...standIns, ...fresh.filter((m) => this.controlTrusted(m))].map((m) => [m.rkey, m]))
  }

  /** Delete a computer's record, under either collection name. True if there was one. */
  async removeComputer(name: string): Promise<boolean> {
    let removed = false
    for (const c of [NSID.computer, NSID.legacyMachine]) {
      if (!(await this.repo.get(c, name))) continue
      await this.repo.delete(c, name)
      removed = true
    }
    this.computers.delete(name)
    return removed
  }

  // ---- tool execution ------------------------------------------------------

  /** Run a languid tool. Throws on harness-tool failure; computer-tool failures come back as isError. */
  async executeTool(name: string, toolCallId: string, params: any, signal?: AbortSignal, policy?: Policy, approve?: ScriptApproval | null): Promise<ToolOutcome> {
    // A visitor's thread: only its few tools, and scripts under a policy where anything private or changing asks.
    const visiting = this.callsById.get(toolCallId)?.value.thread
    if (visiting && this.visitorOf(visiting)) {
      if (!VISITOR_TOOLS.has(name)) return { text: `${name} isn't available in this thread.`, isError: true }
      // Memory reads only: what someone else says doesn't go into memory without the owner.
      if (name === 'memory' && params?.command !== 'view') return { text: `memory's ${String(params?.command ?? '')} command isn't available in this thread: you can only view files here.`, isError: true }
      policy = { ...(policy ?? this.policy()), visitor: true }
    }
    if (!specByName.has(name) && this.mcp?.has(name)) return this.runMcpTool(name, toolCallId, params, signal)
    const spec = specByName.get(name)
    if (!spec) throw new Error(`unknown tool ${name}`)
    const blocked = agentShellProblem(name, params?.command) ?? intentionProblem(name, params)
    if (blocked) return { text: blocked, isError: true }
    params = withoutIntention(params)
    if (name === 'xrpc') {
      const r = await runScript(this, params?.code, signal, this.turnRecords(toolCallId), toolCallId, policy, approve)
      if (r.calls.length) this.nestedCalls.set(toolCallId, r.calls)
      return { text: r.text, isError: r.isError }
    }
    if (name === 'job_stop') return this.stopJob(String(params?.job ?? ''))
    if (METHOD_TOOLS[name]) return this.runMethodTool(name, toolCallId, params, signal, policy, approve)
    {
      const thread = this.callsById.get(toolCallId)?.value.thread
      if (thread && this.excludedTools(thread)?.has(name)) return { text: `${name} isn't available in this thread.`, isError: true }
    }
    if (name === 'task') return this.runTask(toolCallId, params)
    if (name === 'load_tools') {
      const thread = this.callsById.get(toolCallId)?.value.thread
      const pack = params?.pack
      if (!thread || !isPack(pack)) return { text: `Name a pack: ${Object.keys(TOOL_PACKS).join(', ')}.`, isError: true }
      await this.loadPack(thread, pack)
      return { text: `Loaded ${pack}: ${TOOL_PACKS[pack].tools.join(', ')}. They're yours from your next step on.`, isError: false }
    }
    if (name === 'message_agent') return this.runMessageAgent(toolCallId, params)
    // A room setting is the owner's: one Inbox card, and their yes saves it (methods.ts ai.languid.colibri.requestSetting).
    if (name === 'colibri_send' && params?.action === 'request') return this.requestColibriSetting(toolCallId, params, signal, policy, approve)
    if (name === 'colibri' || name === 'colibri_send') {
      const thread = this.callsById.get(toolCallId)?.value.thread
      const run = () => runColibri(name, { did: this.entry.agent.did, session: this.session, pds: this.state.pds }, params ?? {}, {
        signal,
        onMember: (m) => this.setColibriMember(m),
        onThread: (ref, channel) => this.ownColibriThread(ref, channel),
        sent: () => this.colibriSent(thread),
        onSent: (p) => {
          const now = Date.now()
          this.colibriPosts = [...this.colibriPosts.filter((x) => now - x.at <= SENT_WINDOW_MS), { ...p, ...(thread ? { thread } : {}) }]
        },
        ...(this.entry.self ? { settingsPath: `/agents/${encodeURIComponent(this.entry.agent.handle)}/apps/colibri` } : {}),
        // Posts go where this run was woken (its place routes to this thread), or anywhere the settings say.
        check: colibriCheck(this.colibriSettings(), {
          here: (place) => !!thread && this.entry.colibriRoutes?.[place] === thread,
          owns: (place) => !!this.entry.colibriThreads?.[place],
          parentOf: (place) => this.entry.colibriThreads?.[place]?.channel,
        }),
      })
      if (name === 'colibri') return run()
      // One send at a time per agent, so a reply's two identical posts (or two threads' at once) see each other's.
      // runColibri answers every failure with a result, and a rejection still lets the next one run.
      const next = this.colibriSending.then(run, run)
      this.colibriSending = next
      return next
    }
    if (name === 'inbox_read' || name === 'dm_send') {
      const inbox = this.agents?.inbox
      if (!inbox || this.entry.self) return { text: 'Inbox messages work only for agent accounts on a Languid service that runs them.', isError: true }
      const rec = this.callsById.get(toolCallId)
      try {
        if (name === 'inbox_read') return await inbox.read(this.entry.name, params ?? {})
        if (!rec) return { text: 'dm_send works only in a run.', isError: true }
        return await inbox.send(this.entry.name, rec.value.thread, params ?? {})
      } catch (e: unknown) {
        return { text: `${name === 'dm_send' ? 'Not sent' : 'Not read'}: ${e instanceof Error ? e.message : String(e)}`, isError: true }
      }
    }
    if (name === 'space_read') return runSpaceRead(this.session, params ?? {}, { localPds: this.state.pds, oauth: !!this.entry.self })
    if (name.startsWith('group_')) {
      const thread = this.callsById.get(toolCallId)?.value.thread
      if (!this.groups || !thread) return { text: 'Groups are off on this service.', isError: true }
      return this.groups.run(name, this, thread, toolCallId, params ?? {})
    }
    if (name === 'dismiss') return { text: 'dismissed: no answer will be sent', isError: false }
    if (name === 'wait_for_owner') {
      const thread = this.callsById.get(toolCallId)?.value.thread
      const need = typeof params?.need === 'string' ? params.need.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
      if (!thread) return { text: 'unknown tool call', isError: true }
      if (!need) return { text: 'need is required: say what you need from your principal', isError: true }
      await this.markAwaiting(thread, need)
      return { text: 'Marked: this conversation waits on your principal until they write in it. Ask your question now and end your turn.', isError: false }
    }
    if (name === 'ops_log') {
      if (!this.feedback?.opsLog) return { text: 'Only the Languid maintainer\'s agents can read the ops log.', isError: true }
      try {
        const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
        const since = typeof params?.since === 'number' ? params.since : str(params?.since)
        return { text: await this.feedback.opsLog({ mode: str(params?.mode), level: str(params?.level), kind: str(params?.kind), since, limit: Number(params?.limit) || undefined, stack: params?.stack === true, source: str(params?.source), code: str(params?.code), status: str(params?.status), subject: str(params?.subject), signature: str(params?.signature) }), isError: false }
      } catch (e: any) {
        return { text: `ops log not read: ${e?.message ?? e}`, isError: true }
      }
    }
    if (name === 'product_analytics') {
      if (!this.feedback?.analytics) return { text: 'Languid Analytics is off on this service.', isError: true }
      try {
        return { text: await this.feedback.analytics.report(params ?? {}), isError: false }
      } catch (e: unknown) {
        return { text: `analytics not read: ${e instanceof Error ? e.message : String(e)}`, isError: true }
      }
    }
    if (name === 'ops_issue') {
      if (!this.feedback?.issues) return { text: 'Only the Languid maintainer\'s agents can keep issues.', isError: true }
      try {
        return { text: await this.feedback.issues(params), isError: false }
      } catch (e: any) {
        return { text: `issue not saved: ${e?.message ?? e}`, isError: true }
      }
    }
    if (name === 'feedback' || name === 'feedback_share' || name === 'feedback_inbox' || name === 'feedback_triage') {
      if (!this.feedback) return { text: 'Feedback is off on this service.', isError: true }
      try {
        if (name === 'feedback_triage') {
          if (!this.feedback.triage) return { text: 'Only the Languid maintainer can triage feedback.', isError: true }
          return { text: await this.feedback.triage(params), isError: false }
        }
        if (name === 'feedback_inbox') {
          if (!this.feedback.inbox) return { text: 'Only the Languid maintainer\'s agents can read the feedback inbox.', isError: true }
          return { text: await this.feedback.inbox({ kind: typeof params?.kind === 'string' ? params.kind : undefined, limit: Number(params?.limit) || undefined, status: params?.status, open: params?.open === true }), isError: false }
        }
        if (name === 'feedback_share') return { text: await this.feedback.share(this.entry.name), isError: false }
        const r = await this.feedback.submit(this.entry.name, params?.kind, params?.text, { provider: this.config.provider, model: this.config.model })
        if (!r.saved) return { text: 'Not saved: you sent the same feedback a moment ago, or too much this hour.', isError: true }
        return {
          text: r.shared
            ? `Sent: your error reports and feedback are shared with ${r.recipient}, the Languid maintainer, who will see it.`
            : `Saved in your error-reports space, but the maintainer can't see it yet: your principal hasn't shared that space with ${r.recipient}, the Languid maintainer. ` +
              'Tell your principal what you sent and ask whether they\'ll share your error reports and feedback (only that space, never your memory or messages). Call feedback_share only if they say yes.',
          isError: false,
        }
      } catch (e: any) {
        return { text: `not saved: ${e?.message ?? e}`, isError: true }
      }
    }
    if (name === 'send_message' || name === 'discord_channels') {
      if (name === 'discord_channels') return { text: this.messenger ? await this.messenger.destinations(this.entry.name) : 'You have no Discord or Telegram bot.', isError: false }
      const text = typeof params?.text === 'string' ? params.text : ''
      const to = typeof params?.to === 'string' && params.to.trim() ? params.to.trim() : undefined
      const thread = this.callsById.get(toolCallId)?.value.thread ?? ''
      try {
        const attachments = await this.messageAttachments(thread, params?.attachments)
        if (!text.trim() && !attachments.length) return { text: 'Give text or an image attachment. Nothing was sent.', isError: true }
        if (attachments.length && !this.messenger) throw new Error('there is no Discord or Telegram connector to send attachments from here')
        // Without a messenger, or for an unrouted conversation, plain text is just the call shown by its client.
        const done = this.messenger ? await this.messenger.send(this.entry.name, thread, text, to, attachments) : to ? 'there is nowhere else to send messages from here' : 'sent'
        return { text: done, isError: false }
      } catch (e: any) {
        return { text: `not sent: ${e?.message ?? e}`, isError: true }
      }
    }
    if (spec.executor === 'harness') {
      const run = () => this.runHarnessTool(name, params)
      return { text: await (takesLock(spec) ? this.exclusive(run) : run()), isError: false }
    }
    const call = this.callsById.get(toolCallId)
    const computer = call?.value.assignedComputer
    if (!call || !computer) throw new Error('no computer assigned to this call')
    // `machine` is the argument's name in calls from before the rename (src/records.ts).
    const { computer: _c, machine: _m, ...args } = params ?? {}
    const cwd = call.value.cwd
    const origin = { agent: this.entry.name, call: call.rkey, thread: call.value.thread }
    const scoped = this.runners.rex?.(computer) !== undefined
    if (name === 'rex_run') {
      const problem = this.callProblem(toolCallId, name)
      if (problem) return { text: problem, isError: true, computer }
      const rule = this.decideCall(call.value)
      if (rule.effect === 'deny') return { text: rule.reason, isError: true, computer }
    }
    const res = await this.runners.dispatch(computer, { tool: name, args, ...(cwd ? { cwd } : {}), origin })
    const job = (res.details as any)?.job
    if ((name === 'bash' || name === 'rex_run') && job?.id) await this.recordJob(call, computer, job, scoped)
    return { text: res.output, isError: res.isError, computer, content: res.content, details: res.details }
  }

  /** Note that the owner approved an MCP call (a parked call answered after a restart, say). */
  markMcpApproved(toolCallId: string) {
    this.mcpApproved.add(toolCallId)
  }

  /**
   * An MCP tool call: runs only if its mode allows it or the owner approved this call (checkToolCall),
   * so no path around the approval gate can run a tool that asks.
   */
  private async runMcpTool(name: string, toolCallId: string, params: any, signal?: AbortSignal): Promise<ToolOutcome> {
    const blocked = intentionProblem(name, params)
    if (blocked) return { text: blocked, isError: true }
    const args = withoutIntention(params) ?? {}
    const d = this.mcp!.decide(name, JSON.stringify(params ?? {}))
    const approved = this.mcpApproved.delete(toolCallId)
    if (!d || d.effect === 'deny') return { text: `Not allowed: ${d?.reason ?? 'unknown MCP tool'}. Nothing was called.`, isError: true }
    if (d.effect !== 'allow' && !approved) return { text: `${d.reason}, and your principal hasn't approved this call. Nothing was called.`, isError: true }
    try {
      const rec = this.callsById.get(toolCallId)
      return await this.mcp!.call(name, args, signal, rec ? { thread: rec.value.thread, call: rec.rkey } : undefined)
    } catch (e: any) {
      return { text: `${name} failed: ${e?.message ?? e}`, isError: true }
    }
  }

  /** The agent's ai.languid.mcp.servers record, as stored (its signature is checked by src/mcp-config.ts). */
  mcpRecord(): unknown {
    return this.otherRecords.get(NSID.mcpServers)?.find((r) => r.rkey === 'self')?.value
  }

  /** Replace that record. Only the service calls this, with a record it signed. */
  async writeMcpRecord(value: Record<string, unknown>) {
    return this.exclusive(async () => {
      const { uri, cid } = await this.repo.put(NSID.mcpServers, 'self', { ...value })
      const list = (this.otherRecords.get(NSID.mcpServers) ?? []).filter((r) => r.rkey !== 'self')
      list.push({ uri, cid, collection: NSID.mcpServers, rkey: 'self', value: { ...value } })
      this.otherRecords.set(NSID.mcpServers, list)
    })
  }

  /** Only attach images already returned by read in this thread. Never grant a new file read here. */
  private async messageAttachments(thread: string, input: unknown): Promise<MessageAttachment[]> {
    if (input == null) return []
    if (!Array.isArray(input) || input.length > MAX_IMAGES) throw new Error(`give at most ${MAX_IMAGES} image references in attachments`)
    const files: MessageAttachment[] = []
    const maxTotalBytes = 8 * 1024 * 1024
    let totalBytes = 0
    for (const file of input) {
      const match = typeof file?.ref === 'string' ? /^image:([a-z0-9]{13}):([1-4])$/.exec(file.ref) : null
      let r = match && thread ? this.results.find((r) => r.rkey === match[1] && r.value.thread === thread && r.value.tool === 'read' && !r.value.isError) : undefined
      // A read from before the thread's latest summary is a stub: bring the thread's history back first.
      if (r && !r.value.content && this.hasStubs(thread)) {
        await this.hydrate(thread)
        r = this.results.find((x) => x.rkey === match![1] && x.value.thread === thread)
      }
      const image = r?.value.content?.filter((part) => part.type === 'image')[Number(match?.[2]) - 1]
      if (!image?.image) throw new Error('image reference not found; use the reference from a successful read in this thread')
      if (totalBytes + image.size > maxTotalBytes) throw new Error('attached images must total at most 8 MiB')
      const ext = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.slice('image/'.length)
      const filename = file.filename ?? `image-${files.length + 1}.${ext}`
      if (typeof filename !== 'string' || !/^[a-z0-9][a-z0-9 ._()-]{0,99}$/i.test(filename) || !(filename.toLowerCase().endsWith(`.${ext}`) || (ext === 'jpg' && filename.toLowerCase().endsWith('.jpeg')))) {
        throw new Error(`use a simple filename without folders ending in .${ext}`)
      }
      const data = await this.imageData(image)
      if (!data) throw new Error('the image is no longer available; read it again before attaching it')
      const bytes = Buffer.from(data, 'base64')
      if (bytes.length !== image.size) throw new Error('the stored image size does not match its reference')
      totalBytes += bytes.length
      files.push({ filename, mimeType: image.mimeType, bytes: Uint8Array.from(bytes) })
    }
    return files
  }

  /** web_search, web_fetch, notify, eval_propose and the account tools: their method, under the policy (a Machine's, in a run). Web text comes back marked untrusted. */
  /** colibri_send action "request": nothing is asked when the setting is so already; otherwise the owner decides. */
  private async requestColibriSetting(toolCallId: string, params: Record<string, unknown> | undefined, signal?: AbortSignal, policy: Policy = this.policy(), approve?: ScriptApproval | null): Promise<ToolOutcome> {
    if (!this.colibriRooms) return { text: 'Colibri room settings can be changed only on the Languid service.', isError: true }
    const input = { space: params?.space, target: params?.target ?? params?.channel, value: params?.value, reason: params?.reason }
    if (typeof input.reason !== 'string' || !input.reason.trim()) return { text: 'reason is required: why, in a sentence for your principal.', isError: true }
    const plan = await this.colibriRooms.plan(input).catch((e: unknown) => ({ error: `Colibri didn't answer: ${e instanceof Error ? e.message : e}` }))
    if ('error' in plan) return { text: plan.error, isError: true }
    if (plan.same) return { text: `Already so: ${plan.words}. Nothing was asked.`, isError: false }
    const r = await callMethod(this, COLIBRI_REQUEST, input, toolCallId, policy, signal, approve)
    if (r.calls.length) this.nestedCalls.set(toolCallId, r.calls)
    if (r.error !== undefined) return { text: r.error.replace(/^denied: /, 'Not changed: '), isError: true }
    return { text: `Your principal approved. ${(r.value as { changed?: string } | undefined)?.changed ?? plan.words}.`, isError: false }
  }

  private async runMethodTool(name: string, toolCallId: string, params: any, signal?: AbortSignal, policy: Policy = this.policy(), approve?: ScriptApproval | null): Promise<ToolOutcome> {
    const nsid = METHOD_TOOLS[name]
    const args =
      name === 'notify'
        ? { title: params?.title, text: params?.text }
        : name === 'web_search'
          ? { query: params?.query, count: params?.count }
          : name === 'eval_propose'
            ? { run: params?.run, summary: params?.summary }
            : name === 'account_apps'
              ? {}
              : name === 'account_records'
                ? { collection: params?.collection, limit: params?.limit, cursor: params?.cursor }
                : name === 'account_record'
                  ? { uri: params?.uri }
                  : name === 'account_write'
                    ? { writes: params?.writes }
                    : name === 'account_undo'
                        ? { ...(params?.change ? { change: params.change } : {}), ...(params?.run ? { run: params.run } : {}) }
                        : name === 'tile_publish'
                          ? { name: params?.name, description: params?.description, files: params?.files, sizing: params?.sizing, icon: params?.icon, ...(params?.rkey ? { rkey: params.rkey } : {}) }
                        : { url: params?.url, maxChars: params?.maxChars }
    const r = await callMethod(this, nsid, args, toolCallId, policy, signal, approve)
    if (r.calls.length) this.nestedCalls.set(toolCallId, r.calls)
    if (r.error !== undefined) return { text: r.error.replace(/^denied: /, 'Not allowed: '), isError: true }
    const v: any = r.value
    if (name === 'web_search') {
      const lines = (v?.results ?? []).map((x: any, i: number) => `${i + 1}. ${x.title}\n   ${x.url}${x.published ? ` (${x.published})` : ''}\n   ${x.snippet}`)
      return { text: untrusted(`search: ${String(args.query).slice(0, 200)}`, lines.length ? lines.join('\n') : 'No results.'), isError: false }
    }
    if (name === 'web_fetch') {
      const head = `${v.title ? `# ${v.title}\n` : ''}URL: ${v.url}${v.status && v.status >= 400 ? `\nStatus: ${v.status}` : ''}\n\n`
      return { text: untrusted(v.url, head + v.text + (v.truncated ? '\n\n[cut short]' : '')), isError: false }
    }
    if (name === 'account_apps' || name === 'account_write' || name === 'account_undo') return { text: JSON.stringify(v), isError: false }
    if (name === 'tile_publish') return { text: `Published, public: ${v.uri}\nOn the web: ${v.url}\nPut ${v.uri} alone on a line of your reply to show it.${v.change ? `\nUndo: account_undo change ${v.change}.` : ''}`, isError: false }
    if (name === 'account_records' || name === 'account_record') {
      const what = name === 'account_record' ? String(args.uri) : `${String(args.collection)} in your account`
      return { text: untrusted(what.slice(0, 300), JSON.stringify(v, null, 1)), isError: false }
    }
    if (name === 'eval_propose') {
      const applied = Array.isArray(v?.applied) ? v.applied.join(', ') : 'changes'
      return { text: `Applied from run ${v?.run ?? args.run}: ${applied}.`, isError: false }
    }
    return { text: v?.note ?? 'sent', isError: false }
  }

  /** message_agent, through the service (AgentLink): one message to another agent, and its reply if it comes in time. */
  private async runMessageAgent(toolCallId: string, params: { to?: unknown; text?: unknown } | undefined): Promise<ToolOutcome> {
    if (!this.agents?.message || !this.callsById.get(toolCallId)) return { text: 'message_agent works only in runs on the Languid service.', isError: true }
    const to = typeof params?.to === 'string' ? params.to.trim() : ''
    const text = typeof params?.text === 'string' ? params.text.trim() : ''
    if (!to || !text) return { text: 'to and text are required. Nothing was sent.', isError: true }
    try {
      return await this.agents.message(this.entry.name, { to, text })
    } catch (e: unknown) {
      return { text: `Not sent: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }

  /** task, through the service (AgentLink). */
  private async runTask(toolCallId: string, params: any): Promise<ToolOutcome> {
    const rec = this.callsById.get(toolCallId)
    if (!this.agents || !rec) return { text: 'task works only in runs on the Languid service.', isError: true }
    const text = (k: string) => (typeof params?.[k] === 'string' ? params[k].trim() : '')
    const prompt = text('prompt')
    if (!prompt) return { text: 'prompt is required: the whole job for the task. Nothing was started.', isError: true }
    try {
      return await this.agents.task(this.entry.name, { thread: rec.value.thread, call: rec.rkey }, { prompt, title: text('title') || undefined, model: text('model') || undefined })
    } catch (e: any) {
      return { text: `task failed: ${e?.message ?? e}`, isError: true }
    }
  }

  /**
   * The records of the turn a tool call belongs to, as "collection/rkey": its thread's messages from
   * the latest user message before the call's assistant message on, and their tool calls and results.
   * Empty for a call that wasn't recorded.
   */
  turnRecords(toolCallId: string): Set<string> {
    const out = new Set<string>()
    const call = this.callsById.get(toolCallId)?.value
    if (!call) return out
    const inThread = this.messages.filter((m) => m.value.thread === call.thread)
    const start = inThread.findLast((m) => m.value.role === 'user' && m.rkey < call.message)?.rkey ?? ''
    const messages = new Set(inThread.filter((m) => m.rkey >= start).map((m) => m.rkey))
    for (const m of messages) out.add(`${NSID.message}/${m}`)
    const calls = new Set(this.calls.filter((c) => messages.has(c.value.message)).map((c) => c.rkey))
    for (const c of calls) out.add(`${NSID.toolCall}/${c}`)
    for (const r of this.results) if (calls.has(r.value.call)) out.add(`${NSID.toolResult}/${r.rkey}`)
    return out
  }

  // ---- background jobs -----------------------------------------------------

  /** Only new runners persist the agent, call and thread needed to open a job. */
  private async recordJob(call: Rec<ToolCall>, computer: string, job: { id: string; command: string; logPath: string; startedAt: string }, scoped: boolean) {
    if (!JOB_ID_RE.test(String(job.id))) return
    const value: ToolJob = {
      thread: call.value.thread,
      call: call.rkey,
      callId: call.value.callId,
      computer,
      ...(scoped ? { interactive: call.value.tool === 'rex_run' } : {}),
      command: String(job.command ?? '').slice(0, MAX_JOB_COMMAND_CHARS),
      logPath: String(job.logPath ?? '').slice(0, MAX_JOB_LOG_PATH_CHARS),
      status: 'running',
      startedAt: String(job.startedAt ?? now()).slice(0, 64),
    }
    await this.exclusive(async () => {
      const { uri, cid } = await this.repo.put(NSID.toolJob, job.id, value as unknown as Record<string, unknown>)
      this.jobs.set(job.id, { uri, cid, collection: NSID.toolJob, rkey: job.id, value })
    })
    const early = this.earlyEnds.get(job.id)
    if (early) {
      this.earlyEnds.delete(job.id)
      if (Date.now() - early.at <= EARLY_END_TTL_MS) await this.finishJob(computer, early.report)
    }
  }

  /**
   * A runner reports that a background job ended. False if the job isn't this agent's, or isn't
   * on that computer. A report that beats the call's own return is held until the job is recorded.
   */
  async finishJob(computer: string, report: JobReport): Promise<boolean> {
    if (!report || typeof report.id !== 'string' || !JOB_ID_RE.test(report.id)) return false
    const rec = this.jobs.get(report.id)
    if (!rec) {
      if (report.origin?.agent !== this.entry.name) return false
      const call = this.calls.find((c) => c.rkey === report.origin?.call)
      if (!call || call.value.assignedComputer !== computer) return false
      const nowMs = Date.now()
      for (const [id, entry] of this.earlyEnds) {
        if (nowMs - entry.at > EARLY_END_TTL_MS) this.earlyEnds.delete(id)
      }
      const status = (['exited', 'killed', 'timeout', 'lost'] as const).find((s) => s === report.status) ?? 'lost'
      const sanitized: JobReport = {
        id: report.id,
        status,
        ...(typeof report.exitCode === 'number' && Number.isFinite(report.exitCode) ? { exitCode: Math.trunc(report.exitCode) } : {}),
        startedAt: String(report.startedAt ?? '').slice(0, 64),
        finishedAt: String(report.finishedAt ?? now()).slice(0, 64),
        tail: String(report.tail ?? '').slice(-MAX_JOB_TAIL_CHARS),
        logPath: String(report.logPath ?? '').slice(0, MAX_JOB_LOG_PATH_CHARS),
        ...(report.origin ? { origin: { agent: String(report.origin.agent).slice(0, 256), call: String(report.origin.call).slice(0, 256) } } : {}),
      }
      this.earlyEnds.delete(report.id)
      while (this.earlyEnds.size >= MAX_EARLY_ENDS) {
        const oldest = this.earlyEnds.keys().next().value
        if (oldest === undefined) break
        this.earlyEnds.delete(oldest)
      }
      this.earlyEnds.set(report.id, { report: sanitized, at: nowMs })
      return true
    }
    if (rec.value.computer !== computer) return false
    if (rec.value.status !== 'running') return true
    const status = (['exited', 'killed', 'timeout', 'lost'] as const).find((s) => s === report.status) ?? 'lost'
    const value: ToolJob = {
      ...rec.value,
      status,
      ...(typeof report.exitCode === 'number' && Number.isFinite(report.exitCode) ? { exitCode: Math.trunc(report.exitCode) } : {}),
      tail: String(report.tail ?? '').slice(-MAX_JOB_TAIL_CHARS),
      finishedAt: String(report.finishedAt ?? now()).slice(0, 64),
    }
    await this.exclusive(async () => {
      const ref = await this.repo.put(NSID.toolJob, rec.rkey, value as unknown as Record<string, unknown>)
      this.jobs.set(rec.rkey, { ...rec, ...ref, value })
    })
    this.hooks.onJobEnd?.(value, rec.rkey)
    return true
  }

  private async stopJob(id: string): Promise<ToolOutcome> {
    const rec = this.jobs.get(id)
    if (!rec) return { text: `no job ${id}`, isError: true }
    if (rec.value.status !== 'running') return { text: `job ${id} already ended (${rec.value.status})`, isError: false }
    const res = await this.runners.dispatch(rec.value.computer, { tool: 'job_stop', args: { job: id } })
    const report = (res.details as any)?.job as JobReport | undefined
    if (report?.id === id) await this.finishJob(rec.value.computer, report)
    return { text: res.output, isError: res.isError, computer: rec.value.computer }
  }

  /** Jobs worth showing the model: running ones, and ones that ended in the last day. */
  visibleJobs(): Rec<ToolJob>[] {
    const day = Date.now() - 86_400_000
    return [...this.jobs.values()]
      .filter((j) => j.value.status === 'running' || Date.parse(j.value.finishedAt ?? '') > day)
      .sort((a, b) => (a.value.startedAt < b.value.startedAt ? 1 : -1))
      .slice(0, 16)
  }

  /** Checks before a tool runs: its intention and placement, then owner approval. Returns a reason to block, if any. */
  async checkToolCall(toolCallId: string, toolName: string): Promise<string | undefined> {
    const blocked = this.callProblem(toolCallId, toolName)
    if (blocked) return blocked
    const rec = this.callsById.get(toolCallId)
    const approve = rec && this.hooksFor(rec.value.thread).approve
    if (!specByName.has(toolName) && this.mcp?.has(toolName)) {
      // MCP tools: the tool's mode, then the owner. Without anyone to ask, a tool that asks doesn't run.
      if (!rec) return 'unknown tool call (its assistant message was not recorded)'
      const d = this.mcp.decide(toolName, rec.value.argumentsJson)
      if (!d || d.effect === 'deny') {
        this.noteDecision(toolCallId, { by: 'rule', approved: false, reason: d?.reason ?? 'unknown MCP tool' })
        return `not allowed: ${d?.reason ?? 'unknown MCP tool'}`
      }
      if (d.effect === 'allow') {
        this.noteDecision(toolCallId, { by: 'rule', approved: true, reason: d.reason })
        return undefined
      }
      if (!approve) return `${d.reason}, and this session can't ask your principal`
      const ok = await approve(rec.value)
      if (ok !== true) return typeof ok === 'string' ? ok : 'the owner denied this tool call'
      this.mcpApproved.add(toolCallId)
      return undefined
    }
    if (rec && needsApproval(toolName)) {
      // Fail closed: a call that needs the owner's OK doesn't run where nobody can be asked.
      if (!approve) return "this needs your principal's OK, and this session can't ask them"
      const ok = await approve(rec.value)
      if (ok !== true) return typeof ok === 'string' ? ok : 'the owner denied this tool call'
    }
    return undefined
  }

  /**
   * Ask the owner about one method call of an xrpc script whose policy says "approve", the way
   * computer tools are asked about. `n` tells a script's calls apart. True if allowed, else why not.
   */
  /**
   * Fields the owner changed on a suggestion card before allowing it (src/machine-card.ts), by the
   * asked call's `<callId>.<n>`. The script's call takes them once, over the agent's arguments.
   */
  readonly approvalEdits = new Map<string, Record<string, unknown>>()
  takeApprovalEdits(toolCallId: string | undefined, n: number): Record<string, unknown> | undefined {
    if (!toolCallId) return undefined
    const key = `${toolCallId}.${n}`
    const edits = this.approvalEdits.get(key)
    this.approvalEdits.delete(key)
    return edits
  }

  async approveScriptCall(toolCallId: string | undefined, n: number, method: string, intention: string, args: unknown, signal: AbortSignal, scoped?: ScriptApproval | null): Promise<true | string> {
    const unavailable = 'needs owner approval, which is not available in this session'
    const argumentsJson = JSON.stringify({ ...(args && typeof args === 'object' ? args : {}), call_intention: intention })
    if (scoped !== undefined) return scoped ? scoped(n, method, argumentsJson, signal) : unavailable
    const rec = toolCallId ? this.callsById.get(toolCallId) : undefined
    const approve = rec && this.hooksFor(rec.value.thread).approve
    if (!rec || !approve) return unavailable
    const { placement: _p, assignedComputer: _c, cwd: _w, ...call } = rec.value
    const ok = await approve({ ...call, callId: `${rec.value.callId}.${n}`, tool: method, argumentsJson }, signal)
    return ok === true ? true : typeof ok === 'string' ? ok : 'the owner denied it'
  }

  /** Why a recorded call can't run before approval: safety, intention, or placement. */
  callProblem(toolCallId: string, toolName: string): string | undefined {
    const rec = this.callsById.get(toolCallId)
    if (rec) {
      let args: unknown
      try {
        args = JSON.parse(rec.value.argumentsJson)
      } catch (e) {
        dropped("a tool call's arguments that aren't JSON", e)
      }
      if (toolName === 'rex_run') {
        const computer = rec.value.assignedComputer
        if (!computer || rec.value.tool !== toolName || (args as { computer?: unknown } | undefined)?.computer !== computer || !this.computers.has(computer) || this.runners.rex?.(computer) !== 'ready') return 'Choose a connected computer with Rex turned on. Nothing was started.'
      }
      const blocked = agentShellProblem(toolName, (args as { command?: unknown } | undefined)?.command) ?? intentionProblem(toolName, args)
      if (blocked) return blocked
    }
    return this.placementProblem(toolCallId, toolName)
  }

  /** Whether one of the agent's computers has desktop control, so its turns get the desktop tools. */
  hasDesktop(): boolean {
    for (const key of this.computers?.keys() ?? []) if (this.runners?.desktop?.(key)) return true
    return false
  }

  /** Why a computer tool call can't be placed, if it can't. */
  placementProblem(toolCallId: string, toolName: string): string | undefined {
    if (specByName.get(toolName)?.executor !== 'computer') return undefined
    const rec = this.callsById.get(toolCallId)
    if (!rec) return 'unknown tool call (its assistant message was not recorded)'
    if (rec.value.assignedComputer) return undefined
    const want = rec.value.placement?.computers.join(', ')
    return want ? `computer ${want} is not registered or has no runner` : 'no computer with a runner is available'
  }

  getCall(toolCallId: string) {
    return this.callsById.get(toolCallId)
  }

  /** The hooks for a thread: its running turn's, falling back to the agent-wide ones. */
  hooksFor(thread: string): StoreHooks {
    const own = this.threadHooks.get(thread)
    return own ? { ...this.hooks, ...own } : this.hooks
  }

  /** A user message this author already sent with this client key, if any. */
  findClientMessage(author: string, clientMessageId: string): Rec<Message> | undefined {
    return this.messages.find((m) => m.value.role === 'user' && m.value.author === author && m.value.clientMessageId === clientMessageId)
  }

  /**
   * Whether the thread is waiting for an answer: its transcript ends in a user message. A message
   * that arrived while the latest reply was being written sorts after that reply (see contextEnd),
   * so it counts. A failed reply isn't in the transcript, so its question still counts too.
   */
  pending(thread: string): boolean {
    return this.liveMessages(thread).at(-1)?.value.role === 'user'
  }

  /**
   * Calls the thread's latest reply made that never got a result: the service stopped (a restart, a
   * deploy) while they ran or waited for the owner. Empty when the thread ended cleanly. A thread
   * whose latest message is the owner's isn't stuck, so it has none: its next run answers it.
   * `before` (ms) counts only calls made before then, such as when this process started: a call a
   * client is running right now (pi records its calls, then runs them) isn't interrupted.
   */
  interruptedCalls(thread: string, before = Infinity): Rec<ToolCall>[] {
    const parked = new Set(this.parkedCalls(thread).map((c) => c.rkey))
    return this.unfinishedCalls(thread).filter((c) => Date.parse(c.value.createdAt) < before && !parked.has(c.rkey))
  }

  /** Calls the thread's latest reply made that have no result yet. */
  private unfinishedCalls(thread: string, message?: string): Rec<ToolCall>[] {
    const last = message === undefined ? this.liveMessages(thread).at(-1) : undefined
    const key = message ?? (last?.value.role === 'assistant' ? last.rkey : undefined)
    if (!key) return []
    return this.calls.filter((c) => c.value.message === key && !this.results.some((r) => r.value.call === c.rkey))
  }

  // ---- approvals (ai.languid.approval.request, ai.languid.tool.approval) ----

  approvalRequests(): Rec<ApprovalRequest>[] {
    return (this.otherRecords.get(NSID.approvalRequest) ?? []) as Rec<ApprovalRequest>[]
  }

  approvalRequest(rkey: string): Rec<ApprovalRequest> | undefined {
    return this.approvalRequests().find((r) => r.rkey === rkey)
  }

  // ---- approvals: records the owner writes -------------------------------------------------------
  //
  // An answer to an approval request is an ai.languid.tool.approval record under the request's record
  // key, in the repo of one of the agent's approvers (its owner) in the agent's space: whoever wrote
  // it there (Languid's Inbox, Discord, a key, or any app of the owner's) answered. The PDS keeps each
  // member to its own repo, so the agent can't answer for its owner; nothing in the agent's own repo
  // answers anything. The agent can't read another member's repo on the Spaces alpha, so the service
  // reads the approvers' repos as them (`approverActor`).

  /** The DIDs whose tool.approval records answer this agent's requests: its owner. */
  approvers(): string[] {
    const owner = this.entry.owner ?? this.state.owner?.did
    return owner ? [owner] : []
  }

  /** How the service reads and writes as an approver (store.ts can't: the owner's sign-in is the service's). */
  approverActor?: (did: string) => Promise<Actor>

  /** Approvers' answers, by the request's record key. */
  private approverAnswers = new Map<string, Rec<ToolApproval>>()
  /** Each approver's repo rev when its answers were last listed (refreshApprovals). */
  private approverRevs = new Map<string, string>()

  /**
   * Read every approver's tool.approval records again. Returns the ones not seen before (written
   * outside this store: another app of the owner's, or the owner's own script).
   */
  async refreshApprovals(defer?: (rkey: string) => boolean): Promise<Rec<ToolApproval>[]> {
    if (!this.approverActor) return []
    const fresh: Rec<ToolApproval>[] = []
    const next = new Map<string, Rec<ToolApproval>>()
    for (const did of this.approvers()) {
      const repo = new SpaceRepo(await this.approverActor(did), this.entry.space, did)
      // The approver's latest commit first: unchanged since the last listing, nothing new to read
      // (their answers so far stay, by the loop below). A repo that can't say lists as before.
      const rev = await repo.latestCommit().then((c) => c?.rev, () => undefined)
      if (rev && this.approverRevs.get(did) === rev) continue
      const listed = await repo.list<ToolApproval>(NSID.toolApproval)
      if (rev) this.approverRevs.set(did, rev)
      for (const r of approverRecords(listed as Rec<ToolApproval>[], did)) {
        if (!this.approverAnswers.has(r.rkey)) {
          // Delivery skips an in-flight answer. Don't mark it seen if the writer
          // might still lose its receipt: let the next poll deliver it instead.
          if (defer?.(r.rkey)) {
            this.approverRevs.delete(did)
            continue
          }
          fresh.push(r)
        }
        next.set(r.rkey, r)
      }
    }
    // An answer this store just wrote may not be listed yet: keep it.
    for (const [k, r] of this.approverAnswers) if (!next.has(k)) next.set(k, r)
    this.approverAnswers = next
    return fresh
  }

  /**
   * The owner's answer to a request: an approver's tool.approval under the request's record key,
   * naming that request. Requests asked before approvals moved to the owner's repo keep the answer the
   * service wrote then, in the agent's repo with its proof (LEGACY_APPROVALS_BEFORE): such requests
   * never expire, and their answers would otherwise come back as open questions.
   */
  approvalOf(requestRkey: string): Rec<ToolApproval> | undefined {
    const request = this.approvalRequest(requestRkey)
    if (!request) return undefined
    const answer = this.approverAnswers.get(requestRkey)
    if (answer) return answer.value.request?.uri === request.uri ? answer : undefined
    if (!(Date.parse(request.value.createdAt) < Date.parse(LEGACY_APPROVALS_BEFORE))) return undefined
    const old = ((this.otherRecords.get(NSID.toolApproval) ?? []) as Rec<ToolApproval>[]).find((r) => r.rkey === requestRkey)
    return old && !!(old.value as { serviceProof?: string }).serviceProof && this.controlTrusted(old) && old.value.request?.uri === request.uri ? old : undefined
  }

  /** Neither answered nor past its expiry. (Whether anything still waits on it is the service's to say.) */
  requestOpen(r: Rec<ApprovalRequest>, at = Date.now()): boolean {
    return !this.approvalOf(r.rkey) && Date.parse(r.value.expiresAt) > at
  }

  /** The request for a call: the tool call itself, or a script's nth ask. */
  requestFor(callRkey: string, n?: number): Rec<ApprovalRequest> | undefined {
    return this.approvalRequests().findLast((r) => r.value.call.uri.endsWith(`/${callRkey}`) && r.value.n === n)
  }

  async writeApprovalRequest(value: ApprovalRequest, attest = false): Promise<Rec<ApprovalRequest>> {
    // Without a proof key (local use) nothing carries a proof.
    const rec = await this.create<ApprovalRequest>(NSID.approvalRequest, value, attest && !!this.chatProof)
    this.remember([rec])
    return rec
  }

  /**
   * Record an approver's answer under the request's key, written as them (`as`) into their own repo of
   * the agent's space. Fails if the request already has an answer.
   */
  async writeApproval(request: Rec<ApprovalRequest>, value: ToolApproval, as: Actor): Promise<Rec<ToolApproval>> {
    if (!this.approvers().includes(as.did)) throw new Error("only the agent's owner answers its approval requests")
    if (this.approvalOf(request.rkey)) throw new Error('that request was already answered')
    // Signed with the service's proof, so an answer Languid wrote can be told from one an app wrote straight into the repo.
    if (this.chatProof) value = this.attest(NSID.toolApproval, request.rkey, value)
    const repo = new SpaceRepo(as, this.entry.space)
    const collection = NSID.toolApproval
    const { rkey } = request
    const record = { $type: collection, ...value }
    // The connection may have dropped on either side of the commit. Only accept the
    // exact owner record (including the proof), never replay the action or replace a
    // different answer. If the record is absent, try the same create just once more.
    for (let attempt = 0; ; attempt++) {
      let receipt: { uri: string; cid: string }
      try {
        receipt = await repo.create(collection, record, rkey)
      } catch (e) {
        if (e instanceof XrpcError || !(e instanceof Error && isConnectionError(e.message))) throw e
        const saved = await repo.get<ToolApproval>(collection, rkey)
        if (!saved && !attempt) continue
        if (!saved || saved.uri !== `${repo.space}/${as.did}/${collection}/${rkey}` || !isDeepStrictEqual(saved.value, record)) throw e
        receipt = saved
      }
      const rec = { uri: receipt.uri, cid: receipt.cid, collection, rkey, value }
      this.approverAnswers.set(rkey, rec)
      return rec
    }
  }

  /**
   * An answer written straight into the owner's repo by something other than Languid (another app, a script): it carries
   * no valid service proof. It still answers its one request, but can't save an Always allow rule (Cameron, 2026-12-11).
   */
  answeredOutside(rec: Rec<ToolApproval>): boolean {
    return !!this.chatProof && !this.authenticChatRecord(rec)
  }

  /** Every approver's answer this store knows of. */
  approverApprovals(): Rec<ToolApproval>[] {
    return [...this.approverAnswers.values()]
  }

  /** An approver's answer the service saw written elsewhere: from now on it answers its request. */
  noteApproval(rec: Rec<ToolApproval>) {
    this.approverAnswers.set(rec.rkey, rec)
  }

  /**
   * Calls of the thread's latest reply that wait for the owner's answer to an open request, with no
   * result yet: they outlive a restart (a tool call's own ask, or a script's: its asked method call
   * runs once the owner allows it).
   */
  parkedCalls(thread: string, at = Date.now(), message?: string): Rec<ToolCall>[] {
    return this.unfinishedCalls(thread, message).filter((c) => {
      const r = this.requestFor(c.rkey)
      if (r && this.requestOpen(r, at)) return true
      return this.approvalRequests().some((q) => q.value.n !== undefined && !q.value.machine && q.value.call.uri.endsWith(`/${c.rkey}`) && this.requestOpen(q, at))
    })
  }

  /**
   * Whether the thread's latest reply asked for tools and every call has its result, so the agent
   * can go on from there (after closeInterrupted, or a run that hit its step limit).
   */
  canContinue(thread: string): boolean {
    const last = this.liveMessages(thread).at(-1)
    if (!last || last.value.role !== 'assistant' || last.value.stopReason !== 'toolUse') return false
    const calls = this.calls.filter((c) => c.value.message === last.rkey)
    return calls.length > 0 && calls.every((c) => this.results.some((r) => r.value.call === c.rkey))
  }

  /** Give each interrupted call a result saying it didn't finish, so the agent can pick up from there. Returns how many. */
  async closeInterrupted(thread: string, before = Infinity): Promise<number> {
    const calls = this.interruptedCalls(thread, before)
    for (const c of calls) {
      // A call that waited for the owner past its expiry never ran: say so, rather than "may not have run".
      const asked = this.requestFor(c.rkey)
      const unanswered = asked && !this.approvalOf(asked.rkey)
      await this.persistToolResult(thread, {
        role: 'toolResult',
        toolCallId: c.value.callId,
        toolName: c.value.tool,
        content: [{ type: 'text', text: unanswered ? 'Not run: the owner was asked, and there was no answer in time.' : 'Interrupted: the service restarted before this call finished, so it may not have run. Call it again if it is still needed.' }],
        isError: true,
        timestamp: Date.now(),
      })
    }
    return calls.length
  }

  /** A parked direct approval must be one the service really asked for this exact call. */
  chatRequestFor(call: Rec<ToolCall>): Rec<ApprovalRequest> | undefined {
    return this.approvalRequests().findLast((r) => r.value.n === undefined && !r.value.machine
      && r.value.thread === call.value.thread && r.value.call?.uri === call.uri && r.value.call?.cid === call.cid
      && this.authenticChatRecord(r))
  }

  /**
   * A script's asks for this exact call (`n` set) that are still open: the script waited on the
   * owner when the service restarted, and the question waits on in the Inbox until they answer.
   */
  chatScriptRequestsFor(call: Rec<ToolCall>): Rec<ApprovalRequest>[] {
    return this.approvalRequests().filter((r) => r.value.n !== undefined && !r.value.machine && !!r.value.method
      && r.value.thread === call.value.thread && r.value.call?.uri === call.uri && r.value.call?.cid === call.cid
      && this.requestOpen(r) && this.authenticChatRecord(r))
  }

  chatParkedCalls(thread: string, message?: string): Rec<ToolCall>[] {
    return this.unfinishedCalls(thread, message).filter((c) => {
      const r = this.chatRequestFor(c)
      const open = (!!r && this.requestOpen(r)) || this.chatScriptRequestsFor(c).length > 0
      return open && !this.chatApprovalReleased?.(thread, c.rkey, 'check')
    })
  }

  /** Missing results after a crash are not a license to execute the old call. */
  async closeUnknownChatCalls(thread: string, message: string) {
    const parked = new Set(this.chatParkedCalls(thread, message).map((c) => c.rkey))
    for (const c of this.unfinishedCalls(thread, message)) {
      if (parked.has(c.rkey)) continue
      const request = this.chatRequestFor(c)
      const answer = request && this.approvalOf(request.rkey)
      const text = answer && answer.value.approved === false ? 'Not run: the owner denied this call.'
        : request && !answer && !this.chatApprovalReleased?.(thread, c.rkey, 'check') ? 'Not run: the owner was asked, and there was no answer in time.'
        : 'Interrupted: the outcome is unknown. Verify what happened before considering another attempt; repeating this call could duplicate its effects.'
      await this.persistToolResult(thread, {
        role: 'toolResult', toolCallId: c.value.callId, toolName: c.value.tool,
        content: [{ type: 'text', text }], isError: true, timestamp: Date.now(),
      })
    }
  }

  // ---- persistence ---------------------------------------------------------

  chatIntent(thread: string): Rec<ChatIntent> | undefined {
    return this.recordsOf<ChatIntent>(NSID.chatIntent).find((r) => r.rkey === thread && this.isChatAdmitted(r))
  }

  isChatAdmitted(r: Rec<ChatIntent>): boolean {
    return this.authenticChatRecord(r) && this.chatAdmission?.(r.rkey, r.value, 'check') === true
  }

  recoveredChatApproval(thread: string): ChatIntent['approval'] | undefined {
    const intent = this.chatIntent(thread)
    return intent && this.chatApprovalMode?.(thread, intent.value.message)
  }

  setChatApproval(thread: string, approval: ChatIntent['approval']) {
    const rec = this.chatIntent(thread)
    if (!rec || !this.chatAdmission?.(thread, { ...rec.value, approval }, 'admit')) {
      throw new Error('chat recovery authority is unavailable')
    }
  }

  async retireChatIntent(thread: string) {
    const intent = this.chatIntent(thread)
    if (!intent) return
    // Revoke first. Even a restored copy of an authentic PDS record is no longer authority.
    this.chatAdmission!(thread, intent.value, 'retire')
    await this.repo.delete(NSID.chatIntent, thread)
    this.forget(NSID.chatIntent, thread)
  }

  /** Only inspect a transcript after finding a service-owned intent. */
  chatCheckpoint(intent: Rec<ChatIntent>) {
    const thread = intent.rkey
    const accepted = this.messages.find((m) => m.rkey === intent.value.message && m.value.thread === thread && m.value.role === 'user')
    if (!this.threads.some((t) => t.rkey === thread) || !accepted || !this.authenticChatRecord(accepted)) return
    // Validate the accepted suffix before reading it as a recovery checkpoint. History from
    // earlier runs is ordinary model context, not authority to execute a saved call.
    const batches = this.chatBatches?.(thread) ?? []
    for (const batch of batches) {
      const reply = this.messages.find((m) => m.rkey === batch.reply && m.value.thread === thread)
      if (!reply || !this.authenticChatRecord(reply)) return
      if (batch.calls.some((key) => !this.calls.some((c) => c.rkey === key && c.value.message === reply.rkey && this.authenticChatRecord(c)))) return
    }
    const live = this.liveMessages(thread)
    const suffix = live.filter((m) => transcriptKey(m) >= accepted.rkey)
    if (suffix.some((m) => !this.authenticChatRecord(m))) return
    const messages = new Set(suffix.map((m) => m.rkey))
    const calls = this.calls.filter((c) => messages.has(c.value.message))
    if (calls.some((c) => !this.authenticChatRecord(c) || this.getCall(c.value.callId) !== c)) return
    const callKeys = new Set(calls.map((c) => c.rkey))
    if (this.results.some((r) => callKeys.has(r.value.call) && !this.authenticChatRecord(r))) return
    const last = live.at(-1)
    if (!last || transcriptKey(last) < intent.value.message) return
    const reply = live.findLast((m) => m.value.role === 'assistant' && transcriptKey(m) > intent.value.message)
    return { pending: last.value.role === 'user', toolReply: reply?.value.stopReason === 'toolUse' ? reply.rkey : undefined }
  }

  async persistUser(thread: string, msg: UserMessage, from: Sender = { did: this.entry.owner, via: 'cli' }, clientMessageId?: string, extra: { task?: string; chat?: Omit<ChatIntent, 'message' | 'serviceProof'> } = {}) {
    const rawText =
      typeof msg.content === 'string'
        ? msg.content
        : msg.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n')
    // Keys never reach the agent (src/redact.ts gateSecrets): the owner who pasted one is told where keys go instead.
    const gated = gateSecrets(rawText)
    const text = gated.removed.length && from.did === this.entry.owner && !from.guest ? `${gated.text}\n\n${removedNote(gated.removed)}` : gated.text
    // Images go to the agent's PDS as blobs, referenced only from this space record, so they're as private as the space.
    const images: MessagePart[] = []
    for (const c of typeof msg.content === 'string' ? [] : msg.content) {
      if (c.type !== 'image') continue
      const bytes = Buffer.from(c.data, 'base64')
      const { blob } = await this.session.upload<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', bytes, c.mimeType)
      this.cacheImage(blob.ref.$link, c.data)
      images.push({ type: 'image', mimeType: blob.mimeType || c.mimeType, size: blob.size ?? bytes.length, image: blob })
    }
    const value: Message = {
      thread,
      role: 'user',
      author: from.did,
      via: from.via,
      ...(from.place ? { place: from.place.slice(0, 300) } : {}),
      ...(from.guest ? { guest: from.guest.slice(0, 200) } : {}),
      ...(from.source ? { source: from.source.slice(0, 512) } : {}),
      ...(from.admitted ? { admitted: from.admitted.slice(0, 40) } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
      ...(extra.task ? { task: extra.task } : {}),
      parts: [{ type: 'text', text }, ...images],
      createdAt: now(),
    }
    let rec: Rec<Message>
    if (extra.chat) {
      const rkey = tid()
      if (!this.chatAdmission?.(thread, { message: rkey, approval: extra.chat.approval }, 'admit')) throw new Error('chat recovery authority is not configured')
      await this.repo.applyWrites([
        { op: 'create', collection: NSID.message, rkey, value: { $type: NSID.message, ...this.attest(NSID.message, rkey, value) } },
        { op: this.recordsOf(NSID.chatIntent).some((r) => r.rkey === thread) ? 'update' : 'create', collection: NSID.chatIntent, rkey: thread, value: { $type: NSID.chatIntent, ...this.attest(NSID.chatIntent, thread, { ...extra.chat, message: rkey }) } },
      ])
      const [message, intent] = await Promise.all([this.repo.get<Message>(NSID.message, rkey), this.repo.get<ChatIntent>(NSID.chatIntent, thread)])
      if (!message || !intent || intent.value.message !== rkey || !this.authenticChatRecord(message) || !this.authenticChatRecord(intent)) throw new Error('chat acceptance transaction was not readable')
      this.remember([intent])
      rec = message
    } else rec = await this.create<Message>(NSID.message, value, !!this.chatIntent(thread))
    this.messages.push(rec)
    await this.learnHandle(from.did)
    return rec
  }

  /**
   * Note who decided whether a call ran (src/trace.ts). Kept on the call's result when it's written.
   * Merged with what was noted before, so the Auto judge's verdict stays when the owner then decides.
   */
  /** What was noted about a call's decision so far (noteDecision): Auto's verdict, before the owner answers. */
  decisionOf(callId: string): CallOutcome | undefined {
    return this.decisions.get(callId)
  }

  noteDecision(callId: string, d: CallOutcome) {
    const prior = this.decisions.get(callId)
    this.decisions.delete(callId)
    this.decisions.set(callId, { ...(prior?.auto ? { auto: prior.auto } : {}), ...d })
    // Calls that never get a result (a script's asks) mustn't pile up.
    while (this.decisions.size > 500) this.decisions.delete(this.decisions.keys().next().value as string)
  }

  /** What decides whether calls run, as of now: the run's mode, the script policy, each computer's rules and each MCP tool's mode. No URLs or secrets. */
  permissionsSnapshot(session: SessionOptions = {}): unknown {
    const mcp = this.mcpRecord() as { servers?: { slug?: string; tools?: Record<string, { mode?: string }> }[] } | undefined
    return {
      approval: session.approval ?? null,
      policy: session.machine?.policy ?? this.policy(),
      computers: Object.fromEntries([...this.permissions].map(([k, r]) => {
        const { serviceProof: _p, updatedAt: _u, ...rules } = r.value
        return [k, rules]
      })),
      mcp: Object.fromEntries((mcp?.servers ?? []).map((sv) => [sv.slug ?? '', Object.fromEntries(Object.entries(sv.tools ?? {}).map(([t, v]) => [t, v?.mode ?? 'ask']))])),
    }
  }

  /** Store one snapshot as a private blob, unless it was stored lately; undefined if the upload fails (the reply is written anyway). */
  private async snapshot(kind: SnapshotKind, value: unknown): Promise<Snapshot | undefined> {
    const { sha256, bytes } = snapshotBytes(kind, value)
    this.snapshotBytes.set(sha256, bytes)
    while (this.snapshotBytes.size > 6) this.snapshotBytes.delete(this.snapshotBytes.keys().next().value as string)
    let blob = this.snapshots.get(sha256)
    if (!blob) {
      // After a restart: a recent reply may have stored it already.
      for (let i = this.messages.length - 1, n = 0; i >= 0 && n < 200 && !blob; i--, n++) {
        const c = this.messages[i].value.context
        const s = c?.system?.sha256 === sha256 ? c.system : c?.tools?.sha256 === sha256 ? c.tools : c?.permissions?.sha256 === sha256 ? c.permissions : undefined
        if (s) blob = s.blob
      }
    }
    if (!blob) {
      try {
        blob = (await this.session.upload<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', bytes, 'application/json')).blob
      } catch (e) {
        // The reply is written without it, and its trajectory has no ${kind}: say so, not silently.
        console.error(`${this.entry.name}: the ${kind} snapshot wasn't stored: ${e instanceof Error ? e.message : String(e)}`)
        return undefined
      }
    }
    this.snapshots.set(sha256, blob)
    return { sha256, blob }
  }

  /**
   * Upload a reply's snapshots again, in place, after the PDS said one of their blobs is gone. A blob is
   * the account's, shared by every record that names it: when the last record naming it is deleted (an
   * eval trial's scratch space cleared while another trial of the same agent uploads the same prompt),
   * the PDS removes it, and a cached ref or a deduplicated upload points at nothing (2026-12-10: 3 of
   * about 220 trials failed with BlobNotFound). False if a snapshot's bytes aren't at hand.
   */
  async reuploadSnapshots(context: StepContext): Promise<boolean> {
    for (const k of ['system', 'tools', 'permissions'] as const) {
      const snap = context[k]
      if (!snap) continue
      const bytes = this.snapshotBytes.get(snap.sha256)
      if (!bytes) return false
      const blob = (await this.session.upload<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', bytes, 'application/json')).blob
      this.snapshots.set(snap.sha256, blob)
      context[k] = { ...snap, blob }
    }
    return true
  }

  /** A reply's context record (src/trace.ts) from the request it answered: the system message the model got, and the session. */
  async stepContext(system: { content?: unknown; toolsAdded?: { name: string; description?: string; parameters?: unknown }[] } | undefined, session: SessionOptions, env: StepEnv = {}): Promise<StepContext> {
    const text = typeof system?.content === 'string' ? system.content : Array.isArray(system?.content) ? (system.content as { type?: string; text?: string }[]).map((c) => (c?.type === 'text' ? c.text ?? '' : '')).join('') : ''
    const [sys, tools, permissions] = await Promise.all([
      system ? this.snapshot('system', text) : undefined,
      system ? this.snapshot('tools', (system.toolsAdded ?? []).map(toolDeclaration)) : undefined,
      this.snapshot('permissions', this.permissionsSnapshot(session)),
    ])
    const version = languidVersion()
    const e: StepEnv = {
      date: new Date().toISOString(),
      ...(version ? { harness: version } : {}),
      ...(session.from?.via ? { via: session.from.via } : {}),
      ...(session.computer ? { computer: session.computer } : {}),
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(session.machine?.record ? { machine: session.machine.record } : {}),
      ...(session.approval ? { approval: session.approval } : {}),
      ...env,
    }
    return { ...(sys ? { system: sys } : {}), ...(tools ? { tools } : {}), ...(permissions ? { permissions } : {}), env: e }
  }

  /**
   * What a client-run model call (ai.languid.model.stream) saw, waiting for the client to record its
   * reply (ai.languid.message.record), by thread and the reply's timestamp: the service made the call,
   * so the reply's record carries the prompt and tools it was sent, as a service-run reply's does.
   */
  private heldContexts = new Map<string, { context: StepContext; requestAt: number; latencyMs: number; at: number }>()

  /** Keep a client-run call's context until its reply is recorded (takeStepContext). */
  holdStepContext(thread: string, timestamp: number, held: { context: StepContext; requestAt: number; latencyMs: number }) {
    const now = Date.now()
    for (const [k, v] of this.heldContexts) if (now - v.at > HELD_CONTEXT_MS) this.heldContexts.delete(k)
    this.heldContexts.set(`${thread}|${timestamp}`, { ...held, at: now })
    while (this.heldContexts.size > 64) this.heldContexts.delete(this.heldContexts.keys().next().value as string)
  }

  /** The held context of the client-run call that produced the reply with this timestamp, once; undefined if none. */
  takeStepContext(thread: string, timestamp: unknown): { context: StepContext; requestAt: number; latencyMs: number } | undefined {
    if (typeof timestamp !== 'number') return undefined
    const key = `${thread}|${timestamp}`
    const held = this.heldContexts.get(key)
    if (!held) return undefined
    this.heldContexts.delete(key)
    if (Date.now() - held.at > HELD_CONTEXT_MS) return undefined
    return { context: held.context, requestAt: held.requestAt, latencyMs: held.latencyMs }
  }

  /** Parsed snapshot blobs lately read for exports, by CID. */
  private snapshotReads = new Map<string, { kind?: string; value?: unknown }>()

  /** A snapshot blob (src/trace.ts) parsed, read from the agent's space; undefined if it's gone or unreadable. */
  async readSnapshot(cid: string): Promise<{ kind?: string; value?: unknown } | undefined> {
    const at = this.snapshotReads.get(cid)
    if (at) return at
    try {
      const { data } = await this.session.download('com.atproto.space.getBlob', { space: this.repo.space, repo: this.repo.repo, cid })
      const v = JSON.parse(data.toString('utf8'))
      this.snapshotReads.set(cid, v)
      while (this.snapshotReads.size > 32) this.snapshotReads.delete(this.snapshotReads.keys().next().value as string)
      return v
    } catch {
      return undefined
    }
  }

  /** Everything src/atif.ts needs to export `thread` and its task threads, snapshots read. */
  async trajectorySource(thread: string): Promise<AtifSource> {
    const threads = new Set([thread])
    for (let grew = true; grew; ) {
      grew = false
      for (const t of this.threads) if (t.value.parent && threads.has(t.value.parent.thread) && !threads.has(t.rkey)) threads.add(t.rkey), (grew = true)
    }
    await this.hydrateAll(threads)
    const messages = this.messages.filter((m) => threads.has(m.value.thread))
    const cids = new Set<string>()
    for (const m of messages) for (const sn of [m.value.context?.system, m.value.context?.tools, m.value.context?.permissions]) if (sn?.blob?.ref?.$link) cids.add(sn.blob.ref.$link)
    const snapshots = new Map<string, { kind?: string; value?: unknown }>()
    for (const cid of cids) {
      const v = await this.readSnapshot(cid)
      if (v) snapshots.set(cid, v)
    }
    const version = languidVersion()
    return {
      agent: { name: this.entry.name, did: this.entry.agent.did, ...(version ? { version } : {}) },
      threads: this.threads.filter((t) => threads.has(t.rkey)),
      messages,
      calls: this.calls.filter((c) => threads.has(c.value.thread)),
      results: this.results.filter((r) => threads.has(r.value.thread)),
      summaries: this.summaries.filter((x) => threads.has(x.value.thread)),
      wakeups: this.recordsOf<Wakeup>(NSID.wakeup).filter((w) => threads.has(w.value.thread)),
      runs: this.recordsOf<RunRecord>(NSID.run).filter((r) => threads.has(r.value.thread)),
      approvalRequests: this.approvalRequests().filter((r) => threads.has(r.value.thread)),
      approvals: this.approverApprovals(),
      evalCases: this.recordsOf(NSID.evalCase),
      snapshots,
      reconstructedSystem: this.renderSystemPrompt({}, thread),
    }
  }

  /** The thread (an rkey) as an ATIF trajectory, its task threads embedded (src/atif.ts). */
  async exportTrajectory(thread: string): Promise<AtifTrajectory> {
    if (!this.threads.some((t) => t.rkey === thread)) throw new Error(`no thread ${thread}`)
    return toAtif(await this.trajectorySource(thread), thread)
  }

  async persistAssistant(thread: string, msg: AssistantMessage, session: SessionOptions = {}, extra: { wakeup?: StrongRef; contextEnd?: string; context?: StepContext; requestAt?: number; latencyMs?: number } = {}) {
    const hooks = this.hooksFor(thread)
    hooks.onAssistantDone?.(msg)
    const parts: MessagePart[] = []
    for (const b of msg.content) {
      if (b.type === 'text' && b.text) parts.push({ type: 'text', text: b.text })
      else if (b.type === 'thinking') {
        const p: MessagePart = { type: 'thinking', thinking: b.thinking }
        if (b.thinkingSignature) p.signature = b.thinkingSignature
        if (b.redacted) p.redacted = true
        parts.push(p)
      }
    }
    const message: Message = {
      thread,
      role: 'assistant',
      author: this.session.did,
      parts,
      api: msg.api,
      provider: msg.provider,
      model: msg.model,
      stopReason: msg.stopReason,
      usage: { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, cacheWrite: msg.usage.cacheWrite },
      createdAt: now(),
    }
    if (msg.stopReason === 'error') {
      const run = currentRun()
      if (run?.lastStepOwnKey !== undefined && run.lastStepProvider === msg.provider) message.errorOnOwnKey = run.lastStepOwnKey
    }
    if (extra.wakeup) message.wakeup = extra.wakeup
    if (extra.contextEnd) message.contextEnd = extra.contextEnd
    if (extra.context) message.context = extra.context
    const effort = (msg as { thinkingLevel?: unknown }).thinkingLevel
    if (typeof effort === 'string' && effort) message.reasoningEffort = effort
    // The provider's list price for the call, and what the metered wrapper charged (src/owners.ts).
    const cost = usdMicros((msg.usage as { cost?: { total?: number } } | undefined)?.cost?.total)
    if (cost) message.costUsdMicros = cost
    const charge = (msg as { languidCharge?: { cost: number; charged: number } }).languidCharge
    if (charge) {
      message.costUsdMicros = usdMicros(charge.cost)
      message.chargedUsdMicros = usdMicros(charge.charged)
    }
    if (extra.requestAt) {
      message.requestStartedAt = new Date(extra.requestAt).toISOString()
      message.latencyMs = Math.max(0, Math.round(extra.latencyMs ?? Date.now() - extra.requestAt))
    }
    if (this.blocks.size) message.blocks = [...this.blocks.values()].map((b) => ({ label: b.rkey, cid: b.cid })).sort((a, b) => (a.label < b.label ? -1 : 1))
    if (msg.errorMessage) message.errorMessage = readableModelError(msg.errorMessage)
    const toolCalls = msg.stopReason === 'error' || msg.stopReason === 'aborted' ? [] : msg.content.filter((b): b is PiToolCall => b.type === 'toolCall')
    const messageKey = session.durableChat && toolCalls.length ? tid() : undefined
    const callValues = (key: string) => toolCalls.map((tc, index): ToolCall => {
      const call: ToolCall = {
        thread, message: key, callId: tc.id, index, tool: tc.name,
        argumentsJson: JSON.stringify(tc.arguments ?? {}), createdAt: now(),
      }
      if (specByName.get(tc.name)?.executor === 'computer') {
        call.placement = this.placementFor(tc.arguments?.computer ?? tc.arguments?.machine, session.computer)
        const assigned = this.assign(call.placement)
        if (assigned) call.assignedComputer = assigned
        if (assigned && assigned === session.computer && session.cwd) call.cwd = session.cwd
      }
      return call
    })
    let msgRec!: Rec<Message>
    let calls: Rec<ToolCall>[] = []
    const write = async () => {
      if (messageKey) {
        const batch = callValues(messageKey).map((value) => {
          const rkey = tid()
          return { op: 'create' as const, collection: NSID.toolCall, rkey, value: { $type: NSID.toolCall, ...this.attest(NSID.toolCall, rkey, value) } }
        })
        await this.repo.applyWrites([{ op: 'create', collection: NSID.message, rkey: messageKey, value: { $type: NSID.message, ...this.attest(NSID.message, messageKey, message) } }, ...batch])
        const [saved, ...savedCalls] = await Promise.all([this.repo.get<Message>(NSID.message, messageKey), ...batch.map((c) => this.repo.get<ToolCall>(NSID.toolCall, c.rkey))])
        if (!saved || !this.authenticChatRecord(saved) || !savedCalls.every((r): r is Rec<ToolCall> => r !== null && this.authenticChatRecord(r))) throw new Error('chat tool batch was not readable')
        msgRec = saved
        calls = savedCalls
        // Remember the batch before exposing any call for execution. A deleted reply
        // must not make a restart ask the model to plan the same work from scratch.
        this.chatBatches?.(thread, { reply: messageKey, calls: batch.map((c) => c.rkey) })
      } else {
        if (!toolCalls.length) {
          msgRec = await this.create<Message>(NSID.message, message, !!session.durableChat)
          calls = []
        } else {
          // The reply and its calls in one transaction, as the durable path does: one commit, not 1 + n.
          const key = tid()
          const sealed = session.durableChat ? this.attest(NSID.message, key, message) : message
          const callRecs = callValues(key).map((value) => ({ rkey: tid(), value }))
          const refs = (await this.repo.applyWrites([
            { op: 'create', collection: NSID.message, rkey: key, value: { $type: NSID.message, ...sealed } },
            ...callRecs.map((c) => ({ op: 'create' as const, collection: NSID.toolCall, rkey: c.rkey, value: { $type: NSID.toolCall, ...c.value } })),
          ])) ?? []
          // A PDS that doesn't say the cids (or a stand-in repo): read them back.
          const refOf = async (i: number, collection: string, rkey: string) => {
            const r = refs[i]
            if (r?.cid) return { uri: r.uri, cid: r.cid }
            const got = await this.repo.get(collection, rkey)
            if (!got) throw new Error(`${collection}/${rkey} was not readable after writing it`)
            return { uri: got.uri, cid: got.cid }
          }
          msgRec = { ...(await refOf(0, NSID.message, key)), collection: NSID.message, rkey: key, value: sealed }
          calls = []
          for (const [i, c] of callRecs.entries()) {
            calls.push({ ...(await refOf(i + 1, NSID.toolCall, c.rkey)), collection: NSID.toolCall, rkey: c.rkey, value: c.value })
          }
        }
      }
    }
    try {
      await write()
    } catch (e) {
      // A snapshot's blob went away between its upload and this write: upload it again and write once more.
      if (!(e instanceof XrpcError && e.error === 'BlobNotFound') || !message.context || msgRec || !(await this.reuploadSnapshots(message.context))) throw e
      await write()
    }
    this.messages.push(msgRec)
    hooks.onAssistantSaved?.(msgRec.rkey, parts.some((p) => p.type === 'text'))
    for (const rec of calls) {
      this.calls.push(rec)
      this.callsById.set(rec.value.callId, rec)
      hooks.onToolCall?.(rec.value, rec.rkey)
    }
    return msgRec
  }

  async persistToolResult(thread: string, msg: ToolResultMessage) {
    const call = this.callsById.get(msg.toolCallId)
    // Keys in what a tool brought back (a file, a page, a command's output, an MCP server's answer) never reach the agent.
    const output = gateText(msg.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n'))
    const result: ToolResult = {
      thread,
      call: call?.rkey ?? '',
      callId: msg.toolCallId,
      tool: msg.toolName,
      output,
      isError: msg.isError,
      startedAt: call?.value.createdAt ?? now(),
      finishedAt: now(),
    }
    // Pi reloads server context before its next model call. Keeping images only in the
    // execute response loses them there (and after restart), so persist private blob refs.
    if (msg.content.some((c) => c.type === 'image')) {
      result.content = []
      let images = 0
      for (const c of msg.content) {
        if (c.type === 'text') result.content.push({ type: 'text', text: gateText(c.text) })
        else {
          // Runner/client output is untrusted. Bound decoding, storage and model payloads;
          // unsupported images become explicit text rather than breaking the whole result.
          let reason: string | undefined
          if (++images > MAX_IMAGES) reason = 'too many images'
          else if (!IMAGE_TYPES.has(c.mimeType)) reason = 'unsupported image type'
          else if (typeof c.data !== 'string' || !c.data.length || c.data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) reason = 'empty or oversized image'
          else if (c.data.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(c.data.replace(/={1,2}$/, ''))) reason = 'invalid base64'
          const bytes = reason ? undefined : Buffer.from(c.data, 'base64')
          if (bytes && bytes.length > MAX_IMAGE_BYTES) reason = 'oversized image'
          if (reason || !bytes) {
            result.content.push({ type: 'text', text: `[tool image omitted: ${reason}]` })
            continue
          }
          // An unattached upload is not public; only the private-space result references it.
          // Downloads below use the agent's authenticated space session, never sync.getBlob.
          const { blob } = await this.session.upload<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', bytes, c.mimeType)
          this.cacheImage(blob.ref.$link, c.data)
          result.content.push({ type: 'image', mimeType: c.mimeType, size: bytes.length, image: blob })
        }
      }
    }
    if (call?.value.assignedComputer) result.computer = call.value.assignedComputer
    const nested = this.nestedCalls.get(msg.toolCallId)
    if (nested) {
      result.nestedCalls = nested
      this.nestedCalls.delete(msg.toolCallId)
    }
    const decision = this.decisions.get(msg.toolCallId)
    if (decision) {
      result.decision = decision
      this.decisions.delete(msg.toolCallId)
    }
    const rec = await this.create<ToolResult>(NSID.toolResult, result, !!this.chatIntent(thread))
    this.results.push(rec)
    this.hooksFor(thread).onToolResult?.(result)
  }

  /** `wanted` is the call's `computer` argument (`machine` in calls from before the rename). */
  private placementFor(wanted?: unknown, computer?: string): Placement {
    if (typeof wanted === 'string' && wanted) return { mode: 'pinned', computers: [wanted] }
    if (computer) return { mode: 'pinned', computers: [computer] }
    return { mode: 'any', computers: [] }
  }

  /** Check a session's chosen computer against the agent's registered computers. */
  requireComputer(computer: string | undefined): string | undefined {
    if (!computer) return undefined
    if (this.computers.has(computer)) return computer
    const known = [...this.computers.keys()]
    throw new Error(`no computer named "${computer}" for ${this.entry.name}; known: ${known.join(', ') || 'none (add one with: languid computer invite)'}`)
  }

  /** Assign a call to exactly one computer, so runners never race for it. */
  private assign(p: Placement): string | undefined {
    const usable = (k: string) => this.computers.has(k) && this.runners.has(k)
    const listed = p.computers.find(usable)
    if (listed || p.mode === 'pinned') return listed
    // Otherwise any online computer, preferring the one the harness itself is running on.
    const keys = [...this.computers.keys()].filter(usable)
    const online = keys.filter((k) => this.runners.online(k))
    // Computers that are connected come first: a sleeping cloud sandbox costs time and money to start.
    const awake = online.filter((k) => this.runners.awake?.(k) ?? true)
    const pool = awake.length ? awake : online.length ? online : keys
    return pool.find((k) => this.computers.get(k)!.value.hostname === os.hostname()) ?? pool[0]
  }

  // ---- context compilation -------------------------------------------------

  /**
   * <running>: the agent's other work going on now. Tasks wake the thread that started them with
   * their result, so the agent can see what it is still waiting for; threads are its other
   * conversations with a run. `thread` (this conversation) is left out.
   */
  runningLines(thread?: string): string[] {
    const work = this.agents?.running?.(this.entry.name) ?? []
    const title = (rkey: string) => {
      const t = this.threads.find((x) => x.rkey === rkey)?.value
      return (t?.title ?? rkey).replace(/\s+/g, ' ').slice(0, 80)
    }
    return work
      .filter((w) => w.thread !== thread)
      .map((w) => {
        const from = w.task ? this.threads.find((x) => x.rkey === w.thread)?.value.parent?.thread : undefined
        const origin = from ? (from === thread ? ', started here' : `, started in thread ${from}`) : ''
        return `- ${w.task ? 'task' : 'thread'} ${w.thread} "${title(w.thread)}"${origin} [${w.state}, started ${at(w.since)}]`
      })
  }

  /** Characters of pinned files the system prompt shows in full (Harness: a share of the model's window). */
  protected pinnedRoom(_thread?: string): number {
    return Number.POSITIVE_INFINITY
  }

  private contextHost(): ContextHost {
    const self = this
    return {
      get rubric() { return self.rubric },
      get entry() { return self.entry },
      get state() { return self.state },
      get session() { return self.session },
      get repo() { return self.repo },
      get config() { return self.config },
      get files() { return self.files },
      get handles() { return self.handles },
      get computers() { return self.computers },
      get runners() { return self.runners },
      get threads() { return self.threads },
      get messages() { return self.messages },
      get calls() { return self.calls },
      get results() { return self.results },
      get otherRecords() { return self.otherRecords },
      promptContexts: this.promptContexts,
      get feedback() { return self.feedback },
      get mcp() { return self.mcp },
      get stubbed() { return self.stubbed },
      get cutAt() { return self.cutAt },
      pinnedRoom: (t) => self.pinnedRoom(t),
      archiveCount: () => self.archiveCount(),
      subjectAttrs: (b) => self.subjectAttrs(b),
      relationOf: (d) => self.relationOf(d),
      policy: () => self.policy(),
      recordsOf: <T>(c: string) => self.recordsOf<T>(c),
      visibleJobs: () => self.visibleJobs(),
      hasDesktop: () => self.hasDesktop(),
      runningLines: (t) => self.runningLines(t),
      compactionSettings: (cw, t) => self.compactionSettings(cw, t),
      latestSummary: (t) => self.latestSummary(t),
      reviewedThreads: (t) => self.reviewedThreads(t),
      previousReviewedSubject: (w) => self.previousReviewedSubject(w),
      conversationText: (s, o) => self.conversationText(s, o),
      readSnapshot: (cid) => self.readSnapshot(cid),
    }
  }

  /** The system prompt as it is now (its notices last). A thread's requests hold theirs still: see compileTranscript. */
  renderSystemPrompt(session: SessionOptions = {}, thread?: string): string {
    const host = typeof this.contextHost === 'function' ? this.contextHost() : (this as unknown as ContextHost)
    return renderStoreSystemPrompt(host, session, thread)
  }

  /** The system prompt's sections, most stable first. */
  systemSections(session: SessionOptions = {}, thread?: string): PromptSection[] {
    const host = typeof this.contextHost === 'function' ? this.contextHost() : (this as unknown as ContextHost)
    return buildSystemSections(host, session, thread)
  }

  /** Context limits for the agent's model; the Harness knows the model, a bare store doesn't. */
  compactionSettings(_contextWindow?: number, _thread?: string): CompactionSettings | undefined {
    return undefined
  }

  /** Each thread's system prompt as first sent, and the context updates after it (src/prompt-context.ts). */
  readonly promptContexts = new PromptContexts()

  /** The full transcript for the next model request (compileRequest's messages). */
  compileTranscript(thread: string, tools = piTools(), session: SessionOptions = {}): (SystemMessage | PiMessage)[] {
    return this.compileRequest(thread, tools, session).messages
  }

  /** The messages and tools the next model request sees, held steady for provider caching. */
  compileRequest(thread: string, tools = piTools(), session: SessionOptions = {}): { messages: (SystemMessage | PiMessage)[]; tools: ToolDef[]; prompt: PromptRequest } {
    const out = compileStoreRequest(this.contextHost(), thread, tools, session)
    // No key reaches the model, whatever was stored before the ingress gate (src/redact.ts).
    return { ...out, messages: gateMessages(out.messages) }
  }

  /** Restore this thread's held prompt and updates from its recorded snapshots. */
  restorePrompt(thread: string): Promise<void> {
    return restoreStorePrompt(this.contextHost(), thread)
  }

  latestSummary(thread: string): Rec<Summary> | undefined {
    return this.summaries.findLast((r) => r.value.thread === thread)
  }

  /** The thread's messages not covered by its latest summary, in transcript order. */
  liveMessages(thread: string, pool: Rec<Message>[] = this.messages): Rec<Message>[] {
    return liveStoreMessages(this.contextHost(), thread, pool)
  }

  /** The id an image part is served by: its blob CID, or for an older image, its sha256. */
  static imageId(p: Extract<MessagePart, { type: 'image' }>): string | undefined {
    return p.image?.ref?.$link ?? p.sha256
  }

  /** Image bytes by blob CID: the agent's PDS has them, this only saves fetching them for every model call. */
  private cacheImage(cid: string, base64: string) {
    cacheImageData(`${this.repo.space}|${cid}`, base64)
  }

  /** An image's bytes as base64 if they're at hand (fetched, or kept by the service), else undefined. */
  cachedImage(p: Extract<MessagePart, { type: 'image' }>): string | undefined {
    return cachedStoreImage(this.repo.space, p)
  }

  /** Fetch an image part's bytes from the PDS when missing from cache, or return it when already cached. */
  imageData(p: Extract<MessagePart, { type: 'image' }>): Promise<string | undefined> {
    return fetchStoreImageData(this.contextHost(), p)
  }

  /** Populate image cache for all image parts in a thread's live transcript and tool results. */
  loadImages(thread: string): Promise<void> {
    return loadThreadImages(this.contextHost(), thread)
  }

  compileMessages(thread: string, attachmentRefs?: boolean): PiMessage[]
  compileMessages(thread: string, attachmentRefs: boolean, updates: Map<string, PromptUpdate[]> | undefined): (SystemMessage | PiMessage)[]
  compileMessages(thread: string, attachmentRefs = false, updates?: Map<string, PromptUpdate[]>): (SystemMessage | PiMessage)[] {
    return compileStoreMessages(this.contextHost(), thread, attachmentRefs, updates)
  }

  compileRecord(m: Rec<Message>, attachmentRefs = false): PiMessage[] {
    return compileStoreRecord(this.contextHost(), m, attachmentRefs)
  }

  // ---- memory files (src/files.ts) ------------------------------------------

  fileByLabel(label: string): Rec<FileRecord> | undefined { return this.memory.fileByLabel(label) }
  fileEntries(): FileEntry[] { return this.memory.fileEntries() }
  /** The space refused file records this open (the agent's sign-in predates them): blocks stand in, and changes go to them. */
  filesRefused = false
  private putFile(next: FileRecord, prev: Rec<FileRecord> | undefined, how: FileChange = {}): Promise<Rec<FileRecord>> { return this.memory.putFile(next, prev, how) }
  listRevisions(path: string): Promise<RevisionEntry[]> { return this.memory.listRevisions(path) }
  restoreRevision(rkey: string, how: FileChange = {}): Promise<Rec<FileRecord>> { return this.memory.restoreRevision(rkey, how) }
  writeFile(path: string, doc: string, how: FileChange = {}, init: Partial<FileRecord> = {}): Promise<{ rec: Rec<FileRecord>; created: boolean }> { return this.memory.writeFile(path, doc, how, init) }
  editDocument(path: string, edit: (doc: string) => string, how: FileChange = {}): Promise<Rec<FileRecord>> { return this.memory.editDocument(path, edit, how) }
  deleteFiles(path: string, how: FileChange = {}): Promise<number> { return this.memory.deleteFiles(path, how) }
  renameFiles(from: string, to: string, how: FileChange = {}): Promise<number> { return this.memory.renameFiles(from, to, how) }
  documentOf(f: FileRecord): string { return this.memory.documentOf(f) }
  viewPath(path: unknown, range?: unknown): Promise<string> { return this.memory.viewPath(path, range) }
  memoryTool(args: Record<string, unknown> | undefined, how: FileChange = {}): Promise<string> { return this.memory.memoryTool(args, how) }

  get blocks(): Map<string, Rec<Block>> { return this.memory.blocks }
  private writeBlock(b: Block, how: FileChange = {}) { return this.memory.writeBlock(b, how) }
  appendBlock(label: string, text: string, how: FileChange = {}): Promise<Block> { return this.memory.appendBlock(label, text, how) }
  replaceBlock(label: string, oldText: string, newText: string, how: FileChange = {}): Promise<Block> { return this.memory.replaceBlock(label, oldText, newText, how) }
  rewriteBlock(label: string, value: string, how: FileChange = {}): Promise<Block> { return this.memory.rewriteBlock(label, value, how) }
  createBlock(label: string, description: string, value: string, pinned: boolean, subject?: string, how: FileChange = {}): Promise<Block> { return this.memory.createBlock(label, description, value, pinned, subject, how) }
  pinBlock(label: string, pinned: boolean, how: FileChange = {}): Promise<boolean> { return this.memory.pinBlock(label, pinned, how) }

  protected async runHarnessTool(tool: string, args: any): Promise<string> {
    const out = await this.memory.runHarnessTool(tool, args)
    if (out !== undefined) return out
    throw new Error(`unknown harness tool ${tool}`)
  }
}
