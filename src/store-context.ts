// Prompt section rendering, context compilation, prompt cache restore, and image fetching for AgentStore.

import {
  createInitialSystemMessage,
  type AssistantMessage,
  type Message as PiMessage,
  type SystemMessage,
  type ToolResultMessage,
  type UserMessage,
} from '@earendil-works/pi-ai'
import type { SpaceRepo } from './atproto/space.ts'
import { XrpcError, type AgentSession } from './atproto/xrpc.ts'
import { colibriEnabled, COLIBRI_HINT } from './colibri.ts'
import { estimateContext, PRESSURE_NOTE, summaryMessage, type CompactionSettings } from './compaction.ts'
import { renderXrpcContext } from './codemode.ts'
import { labelText } from './enroll.ts'
import { ARCHIVE } from './file-index.ts'
import { entryOf, fileTree, limitOf, renderProps, shown, type FileEntry, type FileRecord } from './files.ts'
import type { RunnerPool } from './hub.ts'
import { IMAGE_TYPES, loadImage, MAX_IMAGE_BYTES } from './images.ts'
import { machineInput, machinePolicy, machinesContext, machineToolNames } from './machines.ts'
import type { McpProvider } from './mcp-host.ts'
import { inboxSpace, visitorNote } from './messaging.ts'
import { SPACE_COLLECTIONS } from './methods.ts'
import type { Policy } from './policy.ts'
import { CONTEXT_UPDATE_NOTE, PromptContexts, renderSections, type PromptRequest, type PromptSection, type PromptUpdate, type ToolDef } from './prompt-context.ts'
import {
  NSID,
  SYSTEM_PATH,
  type AgentConfig,
  type ComputerNode,
  type Machine,
  type Message,
  type MessagePart,
  type StrongRef,
  type Summary,
  type Thread,
  type ToolCall,
  type ToolJob,
  type ToolResult,
  type Wakeup,
} from './records.ts'
import { skillsContext } from './skills.ts'
import type { AgentEntry, State } from './state.ts'
import { DESKTOP_INTRO, piTools } from './tools.ts'
import { cacheImageData, cachedImageData, FILES_HINT, jobLine, MESSAGES_NOTE, renderEnvelope, renderNotices, tagSafe, transcriptKey, type AgentLink, type FeedbackSink, type Rec, type Relation, type SessionOptions } from './store-types.ts'

export interface ContextHost {
  /** A rubric-aware agent's graders block (src/graders.ts rubricBlock), shown while `config.evals.rubricAware` is on. */
  readonly rubric?: { text: string; version: string }
  readonly entry: AgentEntry
  readonly state: State
  readonly session: AgentSession
  readonly repo: SpaceRepo
  readonly config: AgentConfig
  readonly files: Map<string, Rec<FileRecord>>
  readonly handles: Map<string, string>
  readonly computers: Map<string, Rec<ComputerNode>>
  readonly runners: RunnerPool
  readonly threads: Rec<Thread>[]
  readonly messages: Rec<Message>[]
  readonly calls: Rec<ToolCall>[]
  readonly results: Rec<ToolResult>[]
  readonly otherRecords: Map<string, Rec<unknown>[]>
  readonly promptContexts: PromptContexts
  readonly feedback?: FeedbackSink
  readonly mcp?: McpProvider
  /** The service's links (tasks, messaging, the inbox). Absent outside the service. */
  readonly agents?: AgentLink
  readonly stubbed: Set<string>
  readonly cutAt: Map<string, string>
  pinnedRoom(thread?: string): number
  archiveCount(): number
  subjectAttrs(b: { subject?: string }): string
  relationOf(did: string): Relation
  policy(): Policy
  recordsOf<T>(collection: string): Rec<T>[]
  visibleJobs(): Rec<ToolJob>[]
  hasDesktop(): boolean
  runningLines(thread?: string): string[]
  compactionSettings(contextWindow?: number, thread?: string): CompactionSettings | undefined
  latestSummary(thread: string): Rec<Summary> | undefined
  reviewedThreads(thread: string): string[]
  previousReviewedSubject(wakeup: Rec<Wakeup>): StrongRef | undefined
  conversationText(subject: StrongRef, opts?: { after?: StrongRef }): { thread: string; title?: string; text: string; prior?: string } | undefined
  readSnapshot(cid: string): Promise<{ kind?: string; value?: unknown } | undefined>
}

export function buildSystemSections(host: ContextHost, session: SessionOptions = {}, thread?: string): PromptSection[] {
  const files = [...host.files.values()].map((r) => r.value).sort((a, b) => (a.path < b.path ? -1 : 1))
  const pinnedish = (f: FileRecord) => f.pinned === true && !f.blob && !(session.machine && f.path === SYSTEM_PATH)
  let room = host.pinnedRoom(thread)
  const left = new Set<string>()
  for (const f of files.filter(pinnedish)) {
    const n = (f.text ?? '').length
    if (n <= room) room -= n
    else left.add(f.path)
  }
  const inFull = (f: FileRecord) => pinnedish(f) && !left.has(f.path)
  const pinned = files.filter(inFull)
  const listed = files.filter((f) => !inFull(f))
  const esc = (s: string) => s.replace(/"/g, '&quot;')
  const visitor = thread ? host.threads?.find((x) => x.rkey === thread)?.value.visitor : undefined
  const out: PromptSection[] = [
    { key: 'instructions', text: host.config.systemPrompt },
    // Rubric-aware (Cameron, 2026-12-14): the graders as one tagged block, which training data leaves out (graders.ts stripRubric).
    ...(host.config.evals?.rubricAware && host.rubric ? [{ key: 'graders', text: host.rubric.text }] : []),
    { key: 'xrpc', text: renderXrpcContext(session.machine?.policy ?? host.policy(), SPACE_COLLECTIONS) },
  ]
  if (!session.machine) {
    out.push({ key: 'messages', text: MESSAGES_NOTE })
    const machines = machinesContext(host.policy(), host.recordsOf<Machine>(NSID.machine).map((m) => m.value))
    if (machines) out.push({ key: 'machines', text: machines })
  }
  out.push({ key: 'context_updates', text: CONTEXT_UPDATE_NOTE })
  if (!pinned.length) out.push({ key: 'pinned_files:none', text: '', group: 'pinned_files' })
  for (const f of pinned) {
    const text = f.text ?? ''
    out.push({
      key: `file:${f.path}`,
      group: 'pinned_files',
      text: `<file path="${esc(shown(f.path))}"${f.description ? ` description="${esc(f.description)}"` : ''}${host.subjectAttrs(f)} chars="${text.length}/${limitOf(f)}"${f.readOnly ? ' read_only="true"' : ''}>\n${renderProps(f.props)}${text}\n</file>`,
    })
  }
  const about = (e: FileEntry) => {
    const subject = host.files.get(e.path)?.value.subject
    return subject ? `about ${host.handles.get(subject) ?? subject} (${host.relationOf(subject)})` : ''
  }
  const tree = fileTree(listed.map(entryOf), about)
  const archived = host.archiveCount()
  if (archived) tree.push({ key: `files:${ARCHIVE}/`, text: `${shown(ARCHIVE)}/ (${archived} passages, read only)` })
  if (!tree.length) out.push({ key: 'files:none', text: '', group: 'files' })
  for (const line of tree) out.push({ ...line, group: 'files' })
  out.push({ key: 'files:hint', group: 'files', text: FILES_HINT })
  if (left.size) out.push({ key: 'files:over-room', group: 'files', text: `Pinned, but too big to show in full with your model's context window: ${[...left].map(shown).join(', ')}. View them when you need them; shorten or unpin files so the rest fit.` })
  if (session.machine) {
    out.push({ key: 'environment', text: `<environment>\nyou: ${host.entry.name} (${host.entry.agent.handle}, ${host.entry.agent.did})\nyour principal: ${host.handles.get(host.entry.owner) ?? host.entry.owner}\ncurrent date: ${new Date().toDateString()}\n</environment>` })
    if (visitor) out.push({ key: 'visitor', text: visitorNote(visitor, host.handles?.get(host.entry.owner) ?? host.entry.owner, inboxVisitor(host, thread), !!host.agents?.colleague?.(visitor.did)) })
    return out
  }
  const computers = ['<computers>']
  if (host.computers.size === 0) computers.push('None connected yet, so you have no file or shell tools. Your principal can connect a computer on the Computers page (/computers).')
  for (const [key, m] of host.computers) {
    const status = host.runners.online(key) ? '' : ' [offline]'
    const caps = m.value.capabilities.filter((cap) => cap !== 'rex')
    if (host.runners.desktop?.(key)) caps.push('desktop')
    if (host.runners.rex?.(key) === 'ready') caps.push('rex')
    const labels = labelText(m.value.labels)
    computers.push(`- ${key}${status}: ${tagSafe(m.value.hostname)} (${tagSafe(m.value.os)}), capabilities: ${tagSafe(caps.join(', '))}${labels ? `, labels: ${tagSafe(labels)}` : ''}`)
  }
  computers.push('</computers>')
  out.push({ key: 'computers', text: computers.join('\n') })
  if (host.hasDesktop()) out.push({ key: 'desktop', text: `<desktop>\n${DESKTOP_INTRO}\n</desktop>` })
  const skills = skillsContext(host.computers.keys(), (computer) => host.runners.skills?.(computer) ?? [])
  if (skills) out.push({ key: 'available_skills', text: skills })
  const mcp = host.mcp?.prompt()
  if (mcp) out.push({ key: 'mcp', text: mcp })
  const jobs = host.visibleJobs()
  if (jobs.length) out.push({ key: 'jobs', text: ['<jobs>', ...jobs.map((j) => jobLine(j.rkey, j.value)), '</jobs>'].join('\n') })
  const running = host.runningLines(thread)
  if (running.length) out.push({ key: 'running', text: ['<running>', 'Your work going on now. Each task wakes the thread that started it with its result when it ends, so there is no need to check on it.', ...running, '</running>'].join('\n') })
  if (session.computer) {
    const where = session.cwd ? `, in ${session.cwd}` : ''
    out.push({
      key: 'computer',
      text:
        `<computer>\nYou are working on ${session.computer}${where} in this session: computer tools run there unless you pass another computer. ` +
        `Other computers start in their home directory. Calls to different computers run at the same time.\n</computer>`,
    })
  }
  const account = host.entry.agent.did === host.entry.owner ? ", on your principal's own account: what you post or write to its public repo appears as them" : ', an account of your own'
  out.push({
    key: 'environment',
    text:
      `<environment>\nyou: ${host.entry.self ? `${host.entry.agent.handle} (${host.entry.agent.did})` : `${host.entry.name} (${host.entry.agent.handle}, ${host.entry.agent.did})`}${account}\n` +
      `your principal: ${host.handles.has(host.entry.owner) ? `${host.handles.get(host.entry.owner)} (${host.entry.owner})` : host.entry.owner}\n` +
      `your PDS: ${host.entry.pds ?? host.state.pds}\n${whereThingsLive(host)}your model: ${host.config.provider}/${host.config.model}\ncurrent date: ${new Date().toDateString()}\n</environment>`,
  })
  if (visitor) out.push({ key: 'visitor', text: visitorNote(visitor, host.handles?.get(host.entry.owner) ?? host.entry.owner, inboxVisitor(host, thread), !!host.agents?.colleague?.(visitor.did)) })
  return out
}

/**
 * Where the agent's records are (Cameron, 2026-12-16: "we want to make sure that agents like know which records are where
 * so that they can write whatever they need to"): its private space, its public repo, and its inbox when it has one.
 */
function whereThingsLive(host: Pick<ContextHost, 'entry' | 'agents' | 'handles'>): string {
  const did = host.entry.agent.did
  const lines: string[] = []
  // An eval trial runs on a scratch copy (`<agent>.eval.<key>`, src/evals.ts isTrialSpace): it names the agent's own space,
  // so a trial's prompt is the agent's, and trials of one case share their prompt (preference pairs need that).
  const space = host.entry.space?.replace(/(\/ai\.languid\.space\.agent\/[a-z0-9-]+)\.eval\.[A-Za-z0-9._-]+$/, '$1')
  if (space) lines.push(`your private space: ${space} (memory files, threads, messages, tool calls, settings; only you and your principal read it)`)
  lines.push(
    host.entry.self
      ? `your public repo: at://${did} (your principal's own account: what's there is public and theirs)`
      : `your public repo: at://${did} (only the public links between you and your principal; never write private things here)`,
  )
  if (host.agents?.inbox && !host.entry.self) {
    lines.push(`your inbox: ${inboxSpace(did)} (only messages from senders your principal accepts reach you). To message any account's inbox (dm_send) or read yours (inbox_read), call load_tools with { pack: "messaging" }`)
    // Messages that didn't wake the agent (Cameron, 2026-12-16: "a passive check where they just like look at whatever's in that inbox").
    const u = host.agents.inbox.unread?.(host.entry.name)
    if (u) lines.push(`inbox unread: ${u.count} new message${u.count === 1 ? '' : 's'} from ${u.from.slice(0, 5).map((d) => host.handles.get(d) ?? d).join(', ')}${u.from.length > 5 ? ` and ${u.from.length - 5} more` : ''}. inbox_read reads them`)
  }
  return lines.map((l) => `${l}\n`).join('')
}

/** A visitor thread with a message through the agent's inbox: the inbox note's values. */
function inboxVisitor(host: Pick<ContextHost, 'entry' | 'messages'>, thread: string | undefined): { agent: string } | undefined {
  if (!thread) return undefined
  return host.messages.some((m) => m.value.thread === thread && m.value.role === 'user' && m.value.via === 'inbox') ? { agent: host.entry.agent.did } : undefined
}

export function renderStoreSystemPrompt(host: ContextHost, session: SessionOptions = {}, thread?: string): string {
  const text = renderSections(buildSystemSections(host, session, thread))
  return session.notices?.length ? `${text}\n${renderNotices(session.notices)}` : text
}

export function liveStoreMessages(host: Pick<ContextHost, 'messages' | 'latestSummary'>, thread: string, pool: Rec<Message>[] = host.messages): Rec<Message>[] {
  const ordered = pool
    .filter((m) => m.value.thread === thread && m.value.stopReason !== 'error' && m.value.stopReason !== 'aborted')
    .map((m) => ({ m, key: transcriptKey(m) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((x) => x.m)
  const from = host.latestSummary(thread)?.value.firstKept
  if (!from) return ordered
  const at = ordered.findIndex((m) => m.rkey === from)
  return at >= 0 ? ordered.slice(at) : ordered.filter((m) => m.rkey >= from)
}

export function compileStoreRequest(host: ContextHost, thread: string, tools = piTools(), session: SessionOptions = {}): { messages: (SystemMessage | PiMessage)[]; tools: ToolDef[]; prompt: PromptRequest } {
  const sections = buildSystemSections(host, session, thread)
  if (colibriEnabled() && !tools.some((tool) => tool.name === 'colibri')) sections.push({ key: 'colibri_hint', text: COLIBRI_HINT })
  const attachmentRefs = tools.some((tool) => tool.name === 'send_message')
  const limits = host.compactionSettings(session.contextWindow, thread)
  if (limits) {
    const now = createInitialSystemMessage(renderSections(sections), tools)!
    if (estimateContext([now, ...compileStoreMessages(host, thread, attachmentRefs)]) > limits.pressure) sections.push({ key: 'memory_pressure', text: PRESSURE_NOTE })
  }
  const live = liveStoreMessages(host, thread).map((m) => m.rkey)
  const held = host.promptContexts.compile(thread, sections, tools, { live, summary: host.latestSummary(thread)?.rkey, notices: session.notices, renderNotices })
  const messages: (SystemMessage | PiMessage)[] = [createInitialSystemMessage(held.system, held.baseTools)!, ...compileStoreMessages(host, thread, attachmentRefs, held.after)]
  if (held.pendingToolsAdded?.length) messages.push({ role: 'system', content: '', toolsAdded: held.pendingToolsAdded as SystemMessage['toolsAdded'], timestamp: Date.now() })
  if (held.pending) messages.push({ role: 'user', content: held.pending, timestamp: Date.now() })
  return { messages, tools: held.tools, prompt: held.request }
}

export async function restoreStorePrompt(host: ContextHost, thread: string): Promise<void> {
  if (host.promptContexts.has(thread)) return
  const live = liveStoreMessages(host, thread)
  const replies = live.map((m, i) => ({ m, i })).filter(({ m }) => m.value.role === 'assistant' && m.value.context?.prompt)
  const last = replies.at(-1)
  if (!last) return
  const baseAt = replies.findLastIndex(({ m }) => m.value.context!.prompt!.base)
  if (baseAt < 0) return
  const base = replies[baseAt].m.value.context
  const hasMidTools = replies.slice(baseAt).some(({ m }) => (m.value.context?.prompt?.toolsAdded?.length ?? 0) > 0)
  const baseToolsLink = base?.tools?.blob.ref.$link
  const lastToolsLink = last.m.value.context?.tools?.blob.ref.$link
  const [system, tools, baseToolsSnap] = await Promise.all([
    base?.system ? host.readSnapshot(base.system.blob.ref.$link) : undefined,
    lastToolsLink ? host.readSnapshot(lastToolsLink) : undefined,
    hasMidTools && baseToolsLink && baseToolsLink !== lastToolsLink ? host.readSnapshot(baseToolsLink) : undefined,
  ])
  if (typeof system?.value !== 'string' || !Array.isArray(tools?.value)) return
  if (host.promptContexts.has(thread)) return
  const allTools = tools.value as ToolDef[]
  const byName = new Map(allTools.map((t) => [t.name, t]))
  const canSplitTools = hasMidTools && Array.isArray(baseToolsSnap?.value)
  const updates = replies.slice(baseAt).flatMap(({ m, i }) => {
    const text = m.value.context?.update
    const added = canSplitTools ? m.value.context?.prompt?.toolsAdded?.map((n) => byName.get(n)).filter((t): t is ToolDef => !!t) : undefined
    if (!text && !added?.length) return []
    return [{ after: i > 0 ? live[i - 1].rkey : '', ...(text ? { text } : {}), ...(added?.length ? { toolsAdded: added } : {}) }]
  })
  host.promptContexts.restore(thread, {
    base: system.value,
    ...(canSplitTools ? { baseTools: baseToolsSnap.value as ToolDef[] } : {}),
    tools: allTools,
    updates,
    sections: last.m.value.context!.prompt!.sections,
    summary: host.latestSummary(thread)?.rkey,
  })
}

export function cachedStoreImage(space: string, p: Extract<MessagePart, { type: 'image' }>): string | undefined {
  if (p.image) return cachedImageData(`${space}|${p.image.ref.$link}`)
  return p.sha256 ? loadImage(p.sha256) : undefined
}

export async function fetchStoreImageData(host: Pick<ContextHost, 'repo' | 'session'>, p: Extract<MessagePart, { type: 'image' }>): Promise<string | undefined> {
  if (!IMAGE_TYPES.has(p.mimeType) || p.size > MAX_IMAGE_BYTES) return undefined
  const at = cachedStoreImage(host.repo.space, p)
  if (at || !p.image) return at
  const cid = p.image.ref.$link
  try {
    const { data } = await host.session.download('com.atproto.space.getBlob', { space: host.repo.space, repo: host.repo.repo, cid })
    if (!data.length || data.length > MAX_IMAGE_BYTES) return undefined
    const b64 = data.toString('base64')
    cacheImageData(`${host.repo.space}|${cid}`, b64)
    return b64
  } catch (e) {
    if (e instanceof XrpcError && (e.error === 'BlobNotFound' || e.status === 404 || e.status === 400)) return undefined
    throw e
  }
}

export async function loadThreadImages(host: Pick<ContextHost, 'entry' | 'repo' | 'session' | 'messages' | 'calls' | 'results' | 'latestSummary'>, thread: string): Promise<void> {
  const live = liveStoreMessages(host, thread)
  for (const m of live) {
    for (const p of m.value.parts) {
      if (p.type === 'image') await fetchStoreImageData(host, p).catch((e) => console.warn(`${host.entry.name}: imageData(${p.image?.ref.$link ?? p.sha256 ?? ''}) failed: ${e instanceof Error ? e.message : e}`))
    }
  }
  const messages = new Set(live.map((m) => m.rkey))
  const calls = new Set(host.calls.filter((c) => messages.has(c.value.message)).map((c) => c.rkey))
  for (const r of host.results) {
    if (!calls.has(r.value.call)) continue
    for (const p of r.value.content ?? []) {
      if (p.type === 'image') await fetchStoreImageData(host, p).catch((e) => console.warn(`${host.entry.name}: imageData(${p.image?.ref.$link ?? p.sha256 ?? ''}) failed: ${e instanceof Error ? e.message : e}`))
    }
  }
}

export function compileStoreMessages(host: ContextHost, thread: string, attachmentRefs = false, updates?: Map<string, PromptUpdate[]>): (SystemMessage | PiMessage)[] {
  for (const t of [thread, ...(host.stubbed.size || host.cutAt.size ? host.reviewedThreads(thread) : [])]) {
    if (host.stubbed.has(t) || (t !== thread && host.cutAt.has(t))) throw new Error(`thread ${t}'s records aren't loaded: prepareThread() first`)
  }
  const cut = host.cutAt.get(thread)
  if (cut !== undefined && !((host.latestSummary(thread)?.value.firstKept ?? '') >= cut)) throw new Error(`thread ${thread}'s history isn't loaded: hydrate() first`)
  const summary = host.latestSummary(thread)
  const out: (SystemMessage | PiMessage)[] = summary ? [summaryMessage(summary.value.summary, summary.value.messageCount, summary.value.createdAt)] : []
  if (!summary) {
    for (const r of host.otherRecords.get(NSID.wakeup) ?? []) {
      const w = r.value as Wakeup
      if (w.thread !== thread) continue
      if (w.kind === 'machine') {
        const machine = host.recordsOf<Machine>(NSID.machine).find((m) => m.uri === w.source.uri)
        const after = host.previousReviewedSubject(r as Rec<Wakeup>)
        const conversation = w.subject?.uri.includes(`/${NSID.message}/`) ? host.conversationText(w.subject, { after }) : undefined
        const tools = !!machine && machineToolNames(machinePolicy(host.policy(), machine.value), host.feedback).length > 0
        out.push({ role: 'user', content: machineInput(w, { name: machine?.value.name, tools, ...(conversation ? { conversation } : {}) }), timestamp: Date.parse(w.createdAt) })
        continue
      }
      out.push({ role: 'user', content: `Automated wakeup (not a message from your principal). No tools or new permissions are granted.\n${JSON.stringify({ kind: w.kind, source: w.source, scheduledFor: w.scheduledFor, prompt: w.prompt })}`, timestamp: Date.parse(w.createdAt) })
    }
  }
  const told = (after: string) => {
    for (const u of updates?.get(after) ?? []) {
      if (u.toolsAdded?.length) out.push({ role: 'system', content: '', toolsAdded: u.toolsAdded as SystemMessage['toolsAdded'], timestamp: 0 })
      if (u.text) out.push({ role: 'user', content: u.text, timestamp: 0 })
    }
  }
  told('')
  for (const m of liveStoreMessages(host, thread)) {
    out.push(...compileStoreRecord(host, m, attachmentRefs))
    told(m.rkey)
  }
  return out
}

export function compileStoreRecord(host: Pick<ContextHost, 'repo' | 'handles' | 'calls' | 'results' | 'relationOf'>, m: Rec<Message>, attachmentRefs = false): PiMessage[] {
  const ts = Date.parse(m.value.createdAt)
  const text = m.value.parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
  if (m.value.role === 'user') {
    const did = m.value.author
    const content = renderEnvelope(text, {
      did,
      handle: host.handles.get(did),
      relation: host.relationOf(did),
      via: m.value.via,
      ...(m.value.place ? { place: m.value.place } : {}),
      ...(m.value.guest ? { guest: m.value.guest } : {}),
      ...(m.value.source ? { record: m.value.source } : {}),
      ...(m.value.admitted ? { admitted: m.value.admitted } : {}),
      at: m.value.createdAt,
      uri: m.uri,
      cid: m.cid,
    })
    const images = m.value.parts.filter((p): p is Extract<MessagePart, { type: 'image' }> => p.type === 'image')
    if (!images.length) return [{ role: 'user', content, timestamp: ts }]
    const blocks: UserMessage['content'] = [{ type: 'text', text: content }]
    for (const i of images) {
      const data = cachedStoreImage(host.repo.space, i)
      // Its CID, so the agent can read it (com.atproto.sync.getBlob) and reuse it, say as its avatar.
      if (data && i.image) blocks.push({ type: 'text', text: `[image blob ${i.image.ref.$link}, ${i.mimeType}, ${i.size} bytes]` })
      blocks.push(data ? { type: 'image', data, mimeType: i.mimeType } : { type: 'text', text: '[an image sent with this message is no longer available]' })
    }
    return [{ role: 'user', content: blocks, timestamp: ts }]
  }
  const out: PiMessage[] = []
  const calls = host.calls.filter((c) => c.value.message === m.rkey).sort((a, b) => a.value.index - b.value.index)
  const content: AssistantMessage['content'] = []
  for (const p of m.value.parts) {
    if (p.type === 'text') content.push({ type: 'text', text: p.text })
    else if (p.type === 'thinking') content.push({ type: 'thinking', thinking: p.thinking, thinkingSignature: p.signature, redacted: p.redacted })
  }
  for (const c of calls) {
    content.push({ type: 'toolCall', id: c.value.callId, name: c.value.tool, arguments: JSON.parse(c.value.argumentsJson) })
  }
  const u = m.value.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  out.push({
    role: 'assistant',
    content,
    api: m.value.api as AssistantMessage['api'],
    provider: m.value.provider as AssistantMessage['provider'],
    model: m.value.model ?? '',
    usage: {
      ...u,
      totalTokens: u.input + u.output + u.cacheRead + u.cacheWrite,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: (m.value.stopReason ?? 'stop') as AssistantMessage['stopReason'],
    timestamp: ts,
  } as AssistantMessage)
  for (const c of calls) {
    const r = host.results.find((r) => r.value.call === c.rkey)
    let imageIndex = 0
    const resultContent: ToolResultMessage['content'] = r?.value.content?.length ? r.value.content.flatMap((p): ToolResultMessage['content'] => {
      if (p.type === 'text') return [{ type: 'text', text: p.text }]
      const index = ++imageIndex
      const data = cachedStoreImage(host.repo.space, p)
      if (!data) return [{ type: 'text', text: '[an image returned by this tool is no longer available]' }]
      const image = { type: 'image' as const, data, mimeType: p.mimeType }
      return attachmentRefs && r.value.tool === 'read' && !r.value.isError && p.image
        ? [{ type: 'text', text: `Discord attachment reference for the following image: image:${r.rkey}:${index}` }, image]
        : [image]
    }) : [{ type: 'text', text: r ? r.value.output : 'No result was recorded for this call (interrupted).' }]
    out.push({
      role: 'toolResult',
      toolCallId: c.value.callId,
      toolName: c.value.tool,
      content: resultContent,
      isError: r ? r.value.isError : true,
      timestamp: r ? Date.parse(r.value.finishedAt) : ts,
    })
  }
  return out
}
