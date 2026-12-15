// An imported session as Languid records, as if the agent had run it under Languid's harness: a thread, the owner's
// messages, one assistant message per model call (thinking, text, provider and model, usage), each tool call and its
// result, and summaries where the source compacted. Every record carries `imported` (src/records.ts ImportOrigin),
// so training and evals can tell it from the agent's own history.
//
// Record keys are TIDs made from the source's own times, with a clock id from the source and session id: a rerun of
// the same transcript makes the same keys (and lands on the same records), a session that grew since keeps its
// earlier keys, and history sorts as it happened.

import { gateText } from '../redact.ts'
import { createHash } from 'node:crypto'
import { NSID, type ImportOrigin, type Message, type MessagePart, type Summary, type Thread, type ToolCall, type ToolResult } from '../records.ts'
import { sessionTitle, type ImportedSession, type TranscriptSource } from './types.ts'
import { cleanTid } from '../atproto/tid.ts'

export const IMPORTER_VERSION = 'languid-import/1'
/** Characters kept of any one text (a message part, arguments, a result): a record must stay well under the PDS's limit. */
export const TEXT_MAX = 200_000
export const SYSTEM_MAX = 100_000

export interface Write {
  collection: string
  rkey: string
  value: Record<string, unknown>
}

export interface WriteContext {
  source: TranscriptSource
  /** The owner's DID (author of user turns) and the agent's (author of replies). */
  owner: string
  agent: string
  job: string
  importedAt: string
  /** Where a subagent's session goes: the parent session's thread and the call that started it, if imported. */
  parentOf?: (session: string, callId?: string, child?: string) => { thread: string; call: string } | undefined
}

/** A TID for a microsecond time and clock id (or the next one the PDS doesn't refuse: src/atproto/tid.ts cleanTid). */
export function tidFor(micros: number, clock: number): string {
  return cleanTid(BigInt(Math.max(0, Math.floor(micros))), BigInt(clock & 1023)).key
}

/** Strictly increasing keys for one session, from its records' times (a missing time follows the one before). */
export class SessionClock {
  private last: number
  private readonly clock: number
  constructor(source: string, session: string, start?: string) {
    this.clock = createHash('sha256').update(`${source}\0${session}`).digest().readUInt16BE(0) & 1023
    const ms = Date.parse(start ?? '')
    // No time at all: a fixed one, so the keys still don't change between runs.
    this.last = (Number.isFinite(ms) ? ms * 1000 : Date.UTC(2000, 0, 1) * 1000) - 1
  }
  at(date?: string): string {
    const ms = Date.parse(date ?? '')
    const t = cleanTid(BigInt(Math.max(Number.isFinite(ms) ? ms * 1000 : this.last + 1, this.last + 1)), BigInt(this.clock))
    this.last = Number(t.micros)
    return t.key
  }
  /** The time of the last key, as ISO: what a record with no time of its own shows. */
  get time(): string {
    return new Date(Math.floor(this.last / 1000)).toISOString()
  }
}

// Imported text is gated like live text (src/redact.ts): a key in an old transcript never reaches the agent.
const cut = (raw: string, n = TEXT_MAX) => {
  const s = gateText(raw)
  return s.length > n ? `${s.slice(0, n)}\n[cut at ${n.toLocaleString('en-US')} characters on import]` : s
}
const prune = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T

export interface SessionWrites {
  thread: string
  writes: Write[]
  counts: { messages: number; calls: number; results: number; summaries: number }
}

/** Every record for one session, the thread first. */
export function sessionWrites(s: ImportedSession, ctx: WriteContext): SessionWrites {
  const first = s.createdAt ?? s.turns.find((t) => t.at)?.at
  const clock = new SessionClock(ctx.source, s.id, first)
  const thread = clock.at(first)
  const origin = (id?: string): ImportOrigin => prune({ source: ctx.source, session: s.id, id })
  const writes: Write[] = []
  const counts = { messages: 0, calls: 0, results: 0, summaries: 0 }
  const parent = s.parent ? ctx.parentOf?.(s.parent.session, s.parent.callId, s.id) : undefined
  const system = s.system ? cut(s.system, SYSTEM_MAX) : undefined
  const startedAt = first ?? clock.time
  const threadValue: Thread = {
    title: (sessionTitle(s.title, s.turns) ?? 'Imported conversation').slice(0, 200),
    createdAt: startedAt,
    named: true,
    ...(parent ? { parent: { thread: parent.thread, call: parent.call } } : {}),
    imported: prune({
      source: ctx.source,
      session: s.id,
      job: ctx.job,
      importer: IMPORTER_VERSION,
      importedAt: ctx.importedAt,
      sourceVersion: s.sourceVersion?.slice(0, 100),
      model: s.model?.slice(0, 200),
      startedAt: first,
      endedAt: s.updatedAt ?? s.turns.at(-1)?.at,
      system,
      cwd: s.cwd?.slice(0, 1000),
      platform: s.platform?.slice(0, 100),
    }),
  }
  writes.push({ collection: NSID.thread, rkey: thread, value: threadValue as unknown as Record<string, unknown> })
  let since = 0
  for (const t of s.turns) {
    const rkey = clock.at(t.at)
    const at = t.at ?? clock.time
    if (t.role === 'summary') {
      // A compaction: what came before it is summarized, and the summary's first kept message is the next one.
      const next = tidFor(0, 0)
      const value: Summary = { thread, firstKept: next, summary: cut(t.text), messageCount: since, tokensBefore: 0, trigger: 'threshold', provider: 'import', model: ctx.source, createdAt: at }
      writes.push({ collection: NSID.summary, rkey, value: { ...value, imported: origin(t.id) } as unknown as Record<string, unknown> })
      counts.summaries++
      continue
    }
    since++
    if (t.role === 'user') {
      const text = t.images ? `${t.text}${t.text ? '\n' : ''}[${t.images} image${t.images === 1 ? '' : 's'} not imported]` : t.text
      const value: Message = { thread, role: 'user', author: ctx.owner, via: 'import', parts: [{ type: 'text', text: cut(text) }], createdAt: at, imported: origin(t.id) }
      writes.push({ collection: NSID.message, rkey, value: value as unknown as Record<string, unknown> })
      counts.messages++
      continue
    }
    const parts: MessagePart[] = []
    for (const th of t.thinking ?? []) parts.push({ type: 'thinking', thinking: cut(th) })
    if (t.hiddenThinking) parts.push({ type: 'thinking', thinking: '', redacted: true })
    if (t.text) parts.push({ type: 'text', text: cut(t.text) })
    const failed = !!t.error && !t.calls.length
    const value: Message = {
      thread,
      role: 'assistant',
      author: ctx.agent,
      parts,
      ...(t.provider ? { provider: t.provider.slice(0, 100) } : {}),
      ...(t.model ? { model: t.model.slice(0, 200) } : {}),
      stopReason: failed ? 'error' : t.calls.length ? 'toolUse' : 'stop',
      ...(t.error ? { errorMessage: t.error.slice(0, 2000) } : {}),
      ...(t.usage ? { usage: t.usage } : {}),
      createdAt: at,
      imported: origin(t.id),
    }
    writes.push({ collection: NSID.message, rkey, value: value as unknown as Record<string, unknown> })
    counts.messages++
    t.calls.forEach((c, index) => {
      const callKey = clock.at(t.at)
      const call: ToolCall = { thread, message: rkey, callId: c.id.slice(0, 500), index, tool: c.name.slice(0, 200), argumentsJson: cut(c.args), createdAt: at, imported: prune({ ...origin(c.id), child: c.child }) }
      writes.push({ collection: NSID.toolCall, rkey: callKey, value: call as unknown as Record<string, unknown> })
      counts.calls++
      // Every call gets a result, so the thread never reads as interrupted: a missing one says so.
      const r = c.result
      const result: ToolResult = {
        thread,
        call: callKey,
        callId: call.callId,
        tool: call.tool,
        output: r ? cut(r.output) : 'No result was recorded for this call.',
        isError: r ? r.isError : true,
        startedAt: at,
        finishedAt: r?.at ?? at,
        imported: prune({ ...origin(c.id), ...(r ? {} : { missing: true }) }),
      }
      writes.push({ collection: NSID.toolResult, rkey: clock.at(r?.at ?? t.at), value: result as unknown as Record<string, unknown> })
      counts.results++
    })
  }
  // A summary's first kept message is the next message after it.
  const msgKeys = writes.filter((w) => w.collection === NSID.message).map((w) => w.rkey)
  for (const w of writes) if (w.collection === NSID.summary) w.value.firstKept = msgKeys.find((k) => k > w.rkey) ?? w.rkey
  return { thread, writes, counts }
}

/**
 * What an import brings, counted the same way by the service's worker and by the CLI's dry run (one code path, so
 * the two agree): conversations, split into threads and subagent runs (a subagent's thread sits inside its parent's
 * and lists leave it out), and the records they make.
 */
export interface ImportTally {
  sessions: number
  /** Conversations that are threads of their own, and subagents' runs shown inside them. */
  threads: number
  subagents: number
  messages: number
  calls: number
  results: number
  summaries: number
  /** Records the conversations make: their threads, messages, tool calls, results and summaries. */
  records: number
}

export const emptyTally = (): ImportTally => ({ sessions: 0, threads: 0, subagents: 0, messages: 0, calls: 0, results: 0, summaries: 0, records: 0 })

/** Count one session's records into `t`. */
export function tallySession(t: ImportTally, s: ImportedSession, w: SessionWrites): void {
  t.sessions++
  if (s.parent) t.subagents++
  else t.threads++
  t.messages += w.counts.messages
  t.calls += w.counts.calls
  t.results += w.counts.results
  t.summaries += w.counts.summaries
  t.records += w.writes.length
}

/** Add one tally to another. */
export function addTally(into: ImportTally, t: ImportTally): void {
  for (const k of Object.keys(t) as (keyof ImportTally)[]) into[k] = (into[k] ?? 0) + t[k]
}
