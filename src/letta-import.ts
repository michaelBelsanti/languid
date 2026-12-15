// A Letta agent as Languid records (docs/site/import.md). Pure: the caller reads a Letta export
// (a folder of agent.json, blocks.json, conversations.json, messages.jsonl, passages.jsonl, as
// `languid import letta` reads it) and uploads what this yields with ai.languid.agent.importRecords.
//
// - Each Letta step (reasoning, assistant text and tool calls sharing a step_id) is one assistant
//   message; its tool calls and their returns are tool.call and tool.result records.
// - Record keys are TIDs made from each Letta message's own time, so history sorts as it happened,
//   stays older than anything written after the import, and a rerun writes the same keys.
// - The agent's default history is split into one thread per UTC day; each Letta conversation is a
//   thread of its own (also split by day).
// - Core memory blocks become blocks. Many blocks (early agents kept one per user) are imported
//   unpinned past the first PINNED_MAX, so a turn doesn't show thousands of them.
// - Archival passages become ai.languid.memory.passage records.
// - Letta's system prompt describes Letta's own tools, so it becomes an unpinned, read-only block
//   (`letta_system_prompt`) rather than the agent's instructions.

import { gateText } from './redact.ts'
import { NSID, type Block, type ImportOrigin, type Message, type MessagePart, type Passage, type Thread, type ToolCall, type ToolResult } from './records.ts'
import { dropped } from './dropped.ts'

export interface ImportWrite {
  collection: string
  rkey: string
  value: Record<string, unknown>
}

/** Pinned blocks past this many are imported unpinned. */
export const PINNED_MAX = 30

const S32 = '234567abcdefghijklmnopqrstuvwxyz'
/** A TID for a microsecond timestamp, clock id 0: deterministic, so a rerun makes the same keys. */
export function tidAt(micros: number): string {
  let n = BigInt(micros) << 10n
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
}

/** Hands out strictly increasing TIDs from times, so equal timestamps still get distinct, ordered keys. */
export class TidClock {
  private last = 0
  at(date: string | undefined): string {
    const ms = Date.parse(date ?? '')
    const micros = Math.max(Number.isFinite(ms) ? ms * 1000 : this.last + 1, this.last + 1)
    this.last = micros
    return tidAt(micros)
  }
}

const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/
/** A block label as a record key and block label (letters, digits, dashes, underscores; 64 at most). */
export const blockLabel = (label: string) => String(label || 'block').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

/** A tool call as Letta exports it. */
interface LettaToolCall {
  tool_call_id?: string
  name?: string
  arguments?: unknown
}

/** A tool's return as Letta exports it, alone or in `tool_returns`. */
interface LettaReturn {
  tool_call_id?: string
  status?: string
  tool_return?: unknown
  stdout?: unknown
  stderr?: unknown
}

/** One row of a Letta export: a message, block or passage, with only the fields read here. */
export interface LettaRow extends LettaReturn {
  id?: string
  message_type?: string
  date?: string
  step_id?: string | null
  run_id?: string | null
  conversation_id?: string
  content?: unknown
  reasoning?: string
  tool_call?: LettaToolCall | null
  tool_calls?: LettaToolCall[] | null
  tool_returns?: LettaReturn[] | null
  seq_id?: number
  /** Rebuilt by the export from the payload in Letta's error: Letta wouldn't render it. */
  letta_damaged?: boolean
  letta_error?: string
  label?: string
  value?: string
  limit?: number
  read_only?: boolean
  description?: string | null
  hidden?: boolean | null
  updated_at?: string
  text?: string
  created_at?: string
  tags?: unknown
}

/** Text out of Letta's content: a string, or a list of {type:'text', text} parts (others are named, not kept). */
export function contentText(content: unknown): string {
  // Imported text is gated like live text (src/redact.ts): a key in an old Letta thread never reaches the agent.
  return gateText(rawContentText(content))
}

function rawContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((p: { type?: unknown; text?: unknown } | null) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : p?.type ? `[${String(p.type)}]` : ''))
    .filter(Boolean)
    .join('\n')
}

const toolCallsOf = (m: LettaRow): { tool_call_id: string; name: string; arguments: string }[] => {
  const list = Array.isArray(m.tool_calls) && m.tool_calls.length ? m.tool_calls : m.tool_call ? [m.tool_call] : []
  return list.filter((c) => c?.tool_call_id).map((c) => ({ tool_call_id: String(c.tool_call_id), name: String(c.name ?? 'unknown'), arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) }))
}

const returnsOf = (m: LettaRow): { tool_call_id: string; status: string; output: string }[] => {
  const one = (r: LettaReturn) => {
    const out = typeof r.tool_return === 'string' ? r.tool_return : r.tool_return == null ? '' : JSON.stringify(r.tool_return)
    const extra = [r.stdout, r.stderr].flatMap((x) => (Array.isArray(x) ? x : x ? [x] : [])).map(String).filter(Boolean)
    return { tool_call_id: String(r.tool_call_id), status: String(r.status ?? 'success'), output: gateText(out || extra.join('\n')) }
  }
  if (Array.isArray(m.tool_returns) && m.tool_returns.length) return m.tool_returns.filter((r) => r?.tool_call_id).map(one)
  return m.tool_call_id ? [one(m)] : []
}

export interface ImportContext {
  /** The owner's DID: author of imported user turns. */
  owner: string
  /** The Languid agent's DID: author of imported assistant turns. */
  agent: string
}

export interface ImportStats {
  threads: number
  messages: number
  calls: number
  results: number
  damagedResults: number
  orphanResults: number
  skipped: Record<string, number>
  blocks: number
  passages: number
}

/**
 * Turns a Letta agent's messages, oldest first, into Languid records. Feed every message to `add`,
 * then call `finish`; each yields the writes it completed.
 */
export class LettaConverter {
  readonly stats: ImportStats = { threads: 0, messages: 0, calls: 0, results: 0, damagedResults: 0, orphanResults: 0, skipped: {}, blocks: 0, passages: 0 }
  private readonly msgClock = new TidClock()
  private readonly callClock = new TidClock()
  private readonly resultClock = new TidClock()
  private readonly threadClock = new TidClock()
  private readonly passageClock = new TidClock()
  private threadOf = new Map<string, string>() // conversation|day → thread rkey
  private calls = new Map<string, { rkey: string; thread: string; tool: string; at: string }>()
  private open?: { key: string; rkey: string; thread: string; at: string; parts: MessagePart[]; sendMessages: string[]; calls: number; origin: ImportOrigin; last: string }

  private readonly source: { id: string; name?: string; model?: string }
  private readonly ctx: ImportContext

  constructor(source: { id: string; name?: string; model?: string }, ctx: ImportContext) {
    this.source = source
    this.ctx = ctx
  }

  private origin(m: LettaRow, extra: Partial<ImportOrigin> = {}): ImportOrigin {
    return { source: 'letta', agent: this.source.id, ...(m?.id ? { id: String(m.id) } : {}), ...(m?.run_id ? { run: String(m.run_id) } : {}), ...(m?.step_id ? { step: String(m.step_id) } : {}), ...extra }
  }

  private *thread(conversation: string, date: string, titles: Map<string, string>): Generator<ImportWrite, string> {
    const day = (date || '').slice(0, 10) || 'undated'
    const key = `${conversation}|${day}`
    const have = this.threadOf.get(key)
    if (have) return have
    const rkey = this.threadClock.at(date)
    this.threadOf.set(key, rkey)
    this.stats.threads++
    const name = conversation === 'default' ? '' : (titles.get(conversation) ?? conversation)
    const value: Thread = { title: `${name ? `${name} · ` : ''}${day}`, createdAt: date || new Date(0).toISOString(), named: true, imported: { source: 'letta', agent: this.source.id, ...(conversation === 'default' ? {} : { id: conversation }) } }
    yield { collection: NSID.thread, rkey, value: value as unknown as Record<string, unknown> }
    return rkey
  }

  private *flush(): Generator<ImportWrite> {
    const g = this.open
    if (!g) return
    this.open = undefined
    const parts = [...g.parts]
    // Older Letta agents spoke only through send_message: show what they said as text too.
    if (!parts.some((p) => p.type === 'text') && g.sendMessages.length) parts.push({ type: 'text', text: g.sendMessages.join('\n\n') })
    const value: Message = {
      thread: g.thread,
      role: 'assistant',
      author: this.ctx.agent,
      parts,
      provider: 'letta',
      ...(this.source.model ? { model: this.source.model } : {}),
      stopReason: g.calls ? 'toolUse' : 'stop',
      createdAt: g.at,
      imported: g.origin,
    }
    this.stats.messages++
    yield { collection: NSID.message, rkey: g.rkey, value: value as unknown as Record<string, unknown> }
  }

  *add(m: LettaRow, titles: Map<string, string> = new Map()): Generator<ImportWrite> {
    const type = String(m?.message_type ?? '')
    const date = String(m?.date ?? '')
    const conversation = String(m?.conversation_id ?? 'default')
    if (type === 'tool_return_message') {
      for (const r of returnsOf(m)) {
        const call = this.calls.get(r.tool_call_id)
        if (!call) {
          this.stats.orphanResults++
          continue
        }
        const value: ToolResult = {
          thread: call.thread,
          call: call.rkey,
          callId: r.tool_call_id,
          tool: call.tool,
          output: r.output,
          isError: r.status === 'error',
          startedAt: call.at,
          finishedAt: date || call.at,
          imported: this.origin(m, m.letta_damaged ? { damaged: true } : {}),
        }
        if (m.letta_damaged) {
          // Its id was made up by the export (the stored record has none Letta would return).
          delete value.imported?.id
          this.stats.damagedResults++
        }
        this.stats.results++
        yield { collection: NSID.toolResult, rkey: this.resultClock.at(date || call.at), value: value as unknown as Record<string, unknown> }
      }
      return
    }
    if (type === 'user_message') {
      yield* this.flush()
      const text = contentText(m.content)
      const thread = yield* this.thread(conversation, date, titles)
      const value: Message = { thread, role: 'user', author: this.ctx.owner, via: 'letta', parts: [{ type: 'text', text }], createdAt: date, imported: this.origin(m) }
      this.stats.messages++
      yield { collection: NSID.message, rkey: this.msgClock.at(date), value: value as unknown as Record<string, unknown> }
      return
    }
    if (type === 'reasoning_message' || type === 'hidden_reasoning_message' || type === 'assistant_message' || type === 'tool_call_message' || type === 'approval_request_message') {
      const key = `${conversation}|${m.step_id ?? `id:${m.id}`}`
      if (this.open && this.open.key !== key) yield* this.flush()
      if (!this.open) {
        const thread = yield* this.thread(conversation, date, titles)
        this.open = { key, rkey: this.msgClock.at(date), thread, at: date, parts: [], sendMessages: [], calls: 0, origin: this.origin(m), last: date }
      }
      const g = this.open
      if (type === 'reasoning_message' && typeof m.reasoning === 'string' && m.reasoning) g.parts.push({ type: 'thinking', thinking: gateText(m.reasoning) })
      else if (type === 'hidden_reasoning_message') g.parts.push({ type: 'thinking', thinking: '', redacted: true })
      else if (type === 'assistant_message') {
        const text = contentText(m.content)
        if (text) g.parts.push({ type: 'text', text })
      } else {
        for (const c of toolCallsOf(m)) {
          if (this.calls.has(c.tool_call_id)) continue
          const rkey = this.callClock.at(date)
          this.calls.set(c.tool_call_id, { rkey, thread: g.thread, tool: c.name, at: date })
          if (c.name === 'send_message') {
            try {
              const said = JSON.parse(c.arguments)?.message
              if (typeof said === 'string' && said) g.sendMessages.push(said)
            } catch (e) {
              dropped('Not JSON: the call is still kept', e)
            }
          }
          const value: ToolCall = { thread: g.thread, message: g.rkey, callId: c.tool_call_id, index: g.calls++, tool: c.name, argumentsJson: c.arguments, createdAt: date, imported: this.origin(m) }
          this.stats.calls++
          yield { collection: NSID.toolCall, rkey, value: value as unknown as Record<string, unknown> }
        }
      }
      return
    }
    // system_message (Letta rewrites it as memory changes; the latest is kept as a block),
    // approval_response_message and anything newer.
    this.stats.skipped[type || 'unknown'] = (this.stats.skipped[type || 'unknown'] ?? 0) + 1
  }

  *finish(): Generator<ImportWrite> {
    yield* this.flush()
  }

  /** Core memory blocks, plus Letta's system prompt as a read-only block. */
  *blocks(blocks: LettaRow[], systemPrompt?: string): Generator<ImportWrite> {
    const at = new Date().toISOString()
    const seen = new Set<string>()
    let pinned = 0
    for (const b of blocks) {
      const label = blockLabel(b?.label ?? '')
      if (seen.has(label) || !RKEY.test(label)) continue
      seen.add(label)
      const value = String(b?.value ?? '')
      const pin = pinned < PINNED_MAX && !b?.hidden
      if (pin) pinned++
      const block: Block = {
        label,
        description: String(b?.description ?? ''),
        value,
        limit: Math.max(Number(b?.limit) || 5000, value.length),
        readOnly: Boolean(b?.read_only),
        pinned: pin,
        updatedAt: String(b?.updated_at ?? at),
        imported: { source: 'letta', agent: this.source.id, ...(b?.id ? { id: String(b.id) } : {}) },
      }
      this.stats.blocks++
      yield { collection: NSID.block, rkey: label, value: block as unknown as Record<string, unknown> }
    }
    if (systemPrompt && !seen.has('letta_system_prompt')) {
      const block: Block = {
        label: 'letta_system_prompt',
        description: 'The system prompt this agent ran with on Letta, kept for reference. It describes Letta\'s tools, not Languid\'s.',
        value: systemPrompt,
        limit: systemPrompt.length,
        readOnly: true,
        pinned: false,
        updatedAt: at,
        imported: { source: 'letta', agent: this.source.id },
      }
      this.stats.blocks++
      yield { collection: NSID.block, rkey: 'letta_system_prompt', value: block as unknown as Record<string, unknown> }
    }
  }

  /** Archival passages, oldest first. */
  *passage(p: LettaRow): Generator<ImportWrite> {
    const text = String(p?.text ?? '')
    if (!text) return
    const createdAt = String(p?.created_at ?? new Date(0).toISOString())
    const tags = Array.isArray(p?.tags) ? p.tags.map(String).filter(Boolean).slice(0, 50) : []
    const value: Passage = { text, ...(tags.length ? { tags } : {}), createdAt, imported: { source: 'letta', agent: this.source.id, ...(p?.id ? { id: String(p.id) } : {}) } }
    this.stats.passages++
    yield { collection: NSID.passage, rkey: this.passageClock.at(createdAt), value: value as unknown as Record<string, unknown> }
  }
}

/** Collections ai.languid.agent.importRecords accepts. */
export const IMPORT_COLLECTIONS: readonly string[] = [NSID.thread, NSID.message, NSID.toolCall, NSID.toolResult, NSID.block, NSID.passage]

/** Records per ai.languid.agent.importRecords call. */
export const IMPORT_BATCH = 200
/** Characters of a tool result's output kept: a record must stay well under the PDS's size limit. */
export const OUTPUT_MAX = 200_000

class ImportInputError extends Error {}
export { ImportInputError }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Check one write sent to ai.languid.agent.importRecords and make it safe to store: a collection an
 * import makes, a record key, `imported` set, authors from the caller (never the input), and nothing
 * only the service may write (proofs, run context, costs). Throws ImportInputError.
 */
export function cleanImportWrite(w: unknown, i: number, who: ImportContext): ImportWrite {
  const bad = (m: string) => new ImportInputError(`writes[${i}]: ${m}`)
  if (!isObj(w)) throw bad('must be { collection, rkey, value }')
  const { collection, rkey } = w
  if (typeof collection !== 'string' || !IMPORT_COLLECTIONS.includes(collection)) throw bad(`collection must be one of: ${IMPORT_COLLECTIONS.join(', ')}`)
  if (typeof rkey !== 'string' || !RKEY.test(rkey)) throw bad('rkey is not a record key')
  if (!isObj(w.value)) throw bad('value must be an object')
  const v: Record<string, unknown> = { ...w.value }
  for (const k of ['$type', 'serviceProof', 'context', 'costUsdMicros', 'chargedUsdMicros', 'blocks', 'contextEnd', 'wakeup', 'task', 'clientMessageId', 'nestedCalls', 'decision', 'placement', 'assignedComputer', 'computer', 'parent', 'ephemeral', 'awaiting', 'archivedAt']) delete v[k]
  const origin = v.imported
  if (!isObj(origin) || origin.source !== 'letta' || typeof origin.agent !== 'string') throw bad('imported must be { source: "letta", agent }')
  const str = (k: string) => {
    if (typeof v[k] !== 'string') throw bad(`${k} must be a string`)
    return v[k] as string
  }
  if (collection === NSID.message) {
    str('thread')
    str('createdAt')
    if (v.role !== 'user' && v.role !== 'assistant') throw bad('role must be user or assistant')
    v.author = v.role === 'user' ? who.owner : who.agent
    if (v.role === 'user') v.via = 'letta'
    if (!Array.isArray(v.parts)) throw bad('parts must be a list')
    for (const p of v.parts) {
      if (!isObj(p) || !((p.type === 'text' && typeof p.text === 'string') || (p.type === 'thinking' && typeof p.thinking === 'string'))) throw bad('parts may hold only text and thinking')
    }
  } else if (collection === NSID.toolCall) {
    for (const k of ['thread', 'message', 'callId', 'tool', 'argumentsJson', 'createdAt']) str(k)
    if (!Number.isInteger(v.index)) throw bad('index must be an integer')
  } else if (collection === NSID.toolResult) {
    for (const k of ['thread', 'call', 'callId', 'tool', 'output', 'startedAt', 'finishedAt']) str(k)
    if (typeof v.isError !== 'boolean') throw bad('isError must be true or false')
    delete v.content
    if ((v.output as string).length > OUTPUT_MAX) v.output = `${(v.output as string).slice(0, OUTPUT_MAX)}\n[cut at ${OUTPUT_MAX} characters on import]`
  } else if (collection === NSID.thread) {
    str('title')
    str('createdAt')
  } else if (collection === NSID.block) {
    if (str('label') !== rkey) throw bad('a block\'s rkey is its label')
    str('value')
    str('description')
    if (!Number.isInteger(v.limit) || (v.limit as number) < (v.value as string).length) throw bad('limit must be an integer at least the value\'s length')
    if (typeof v.pinned !== 'boolean' || typeof v.readOnly !== 'boolean') throw bad('pinned and readOnly must be true or false')
  } else if (collection === NSID.passage) {
    str('text')
    str('createdAt')
    if (v.tags !== undefined && (!Array.isArray(v.tags) || v.tags.some((t) => typeof t !== 'string'))) throw bad('tags must be a list of strings')
  }
  return { collection, rkey, value: { $type: collection, ...v } }
}
