// Hermes Agent (Nous Research) sessions. Hermes keeps every session in a SQLite database (state.db in its home,
// ~/.hermes, and one per profile under profiles/<name>/): a `sessions` row (id; source, the platform it ran on: cli,
// telegram, discord…; model; system_prompt; title; started_at and ended_at in epoch seconds; cwd; parent_session_id
// with a `_delegate_from` marker in model_config when a subagent's) and its `messages` rows in OpenAI chat shape (role
// user, assistant, tool or system; content; tool_calls [{ id, function: { name, arguments } }]; tool_call_id;
// reasoning; finish_reason; timestamp; active and compacted, both 0 for a row /undo or a rewind removed;
// _compressed_summary on a compaction's summary).
//
// This reads that shape as `hermes sessions export <file>` writes it (JSONL, the session row with its `messages`, one
// per line), as `/save json` writes it (one such object), and older Hermes's session logs (session_<id>.json:
// { session_id, platform, session_start, messages }) and transcript files (<id>.jsonl, one message per line).
// `languid import hermes` reads state.db itself and sends each session in the export's shape.

import { TurnBuilder } from './turns.ts'
import { bump, isObj, isoTime, jsonLines, mainModel, parseJson, sessionTitle, str, textOf, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript, type UploadedFile } from './types.ts'
import { dropped } from '../dropped.ts'

type Row = Record<string, unknown>

/** Hermes's marker on message content it stored as JSON (a list of parts). */
export const HERMES_JSON_CONTENT = '\u0000json:'

const isSession = (v: unknown): v is Row => isObj(v) && Array.isArray(v.messages)
const isMessage = (v: unknown): v is Row => isObj(v) && typeof v.role === 'string'

/** The sessions in one file, and the messages of a transcript file (one message per line) when it is one. */
function sessionsIn(f: UploadedFile, skipped: Record<string, number>): Row[] {
  const text = f.text.trimStart()
  if (text.startsWith('[')) {
    const v = parseJson(f)
    return Array.isArray(v) ? v.filter(isSession) : []
  }
  // One object (a /save json file, a session log) or lines of them (an export, a transcript file).
  try {
    const v = JSON.parse(text)
    if (isSession(v)) return [v]
  } catch (e) {
    dropped('Not one object: lines', e)
  }
  const lines = jsonLines(f.text, skipped)
  const sessions = lines.filter(isSession)
  if (sessions.length) return sessions
  const messages = lines.filter(isMessage)
  if (!messages.length) return []
  // A transcript file: its name is the session id (a session_meta line may say more).
  const meta = messages.find((m) => m.role === 'session_meta') ?? {}
  const id = str(meta.session_id) ?? str(messages.find((m) => str(m.session_id))?.session_id) ?? f.name.replace(/^.*\//, '').replace(/\.jsonl?$/, '')
  return [{ ...meta, id, messages: messages.filter((m) => m.role !== 'session_meta') }]
}

export function parseHermes(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const list = sessionsIn(f, skipped)
    if (!list.length) throw new TranscriptError(`${f.name}: not a Hermes session (expected what hermes sessions export writes: a session with its messages)`)
    for (const x of list) {
      const s = session(x, skipped)
      if (s) sessions.push(s)
      else bump(skipped, 'empty session')
    }
  }
  return { sessions, skipped }
}

/** Content as Hermes stores it: text, a list of parts, or a list kept as JSON behind its marker. */
function contentOf(v: unknown): unknown {
  if (typeof v === 'string' && v.startsWith(HERMES_JSON_CONTENT)) {
    try {
      return JSON.parse(v.slice(HERMES_JSON_CONTENT.length))
    } catch {
      return v
    }
  }
  return v
}

const IMAGE_PARTS = new Set(['image_url', 'image', 'input_image'])
const imagesIn = (c: unknown) => (Array.isArray(c) ? c.filter((p) => isObj(p) && IMAGE_PARTS.has(String(p.type))).length : 0)

const jsonOf = (v: unknown): unknown => {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    return undefined
  }
}

/** The first child or session id in a delegate call's result, however deep. */
function childSession(v: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = childSession(x, depth + 1)
      if (s) return s
    }
  } else if (isObj(v)) {
    const own = str(v.child_session_id) ?? str(v.session_id)
    if (own) return own
    for (const x of Object.values(v)) {
      const s = childSession(x, depth + 1)
      if (s) return s
    }
  }
  return undefined
}

/** True when the row is part of the session: rows /undo, a rewind or an edit removed are neither active nor compacted. */
const kept = (m: Row) => !(m.active === 0 || m.active === false) || m.compacted === 1 || m.compacted === true

function session(x: Row, skipped: Record<string, number>): ImportedSession | undefined {
  const id = str(x.id) ?? str(x.session_id)
  if (!id) return undefined
  const model = str(x.model)
  const b = new TurnBuilder()
  const system: string[] = []
  let n = 0
  for (const raw of x.messages as unknown[]) {
    n++
    if (!isMessage(raw)) {
      bump(skipped, 'not a message')
      continue
    }
    const m = raw
    if (!kept(m)) {
      bump(skipped, 'undone message')
      continue
    }
    const at = isoTime(m.timestamp)
    const mid = m.id !== undefined && m.id !== null ? String(m.id) : `${id}#${n}`
    const content = contentOf(m.content)
    if (m._compressed_summary) {
      b.summary(textOf(content), at, mid)
      continue
    }
    if (m.role === 'user') {
      b.user(textOf(content), at, mid, imagesIn(content))
    } else if (m.role === 'assistant') {
      b.close() // each assistant row is one model call
      const o = { at, key: mid, ...(model ? { model } : {}) }
      const thinking = str(m.reasoning) ?? str(m.reasoning_content)
      if (thinking) b.thinking(thinking, o)
      b.text(textOf(content), o)
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : Array.isArray(jsonOf(m.tool_calls)) ? (jsonOf(m.tool_calls) as unknown[]) : []
      calls.forEach((c, i) => {
        if (!isObj(c)) return
        const fn = isObj(c.function) ? c.function : c
        const args = fn.arguments ?? fn.args ?? fn.input
        b.call({ id: str(c.id) ?? str(c.call_id) ?? `${mid}#${i}`, name: str(fn.name) ?? 'tool', args: typeof args === 'string' ? args : JSON.stringify(args ?? {}) }, o)
      })
      const r = b.reply(o)
      if (str(m.finish_reason)) r.stopReason = str(m.finish_reason)
      b.close()
    } else if (m.role === 'tool') {
      const callId = str(m.tool_call_id)
      if (!callId) {
        bump(skipped, 'tool result with no call')
        continue
      }
      b.result(callId, textOf(content), false, at)
    } else if (m.role === 'system') {
      const s = textOf(content)
      if (s.trim()) system.push(s)
    } else bump(skipped, `${m.role} message`)
  }
  const turns = b.done()
  if (b.orphans) bump(skipped, 'tool result with no call', b.orphans)
  if (!turns.length) return undefined
  // A delegate call's result names the subagent's session: the child's own import finds the call by it.
  for (const t of turns) if (t.role === 'assistant') for (const c of t.calls) if (/delegate|subagent/i.test(c.name) && c.result) c.child = childSession(jsonOf(c.result.output))
  const config = isObj(x.model_config) ? x.model_config : isObj(jsonOf(x.model_config)) ? (jsonOf(x.model_config) as Row) : {}
  const delegate = x.lineage_kind === 'delegate' || !!config._delegate_from
  const parent = str(config._delegate_from) ?? (delegate ? str(x.parent_session_id) : undefined)
  const prompt = str(x.system_prompt) ?? (system.length ? system.join('\n\n') : undefined)
  const platform = str(x.source) ?? str(x.platform)
  return {
    id,
    title: sessionTitle(str(x.title), turns),
    createdAt: isoTime(x.started_at) ?? isoTime(x.session_start) ?? turns[0].at,
    updatedAt: isoTime(x.ended_at) ?? isoTime(x.last_activity_at) ?? isoTime(x.last_updated) ?? turns.at(-1)?.at,
    model: model ?? mainModel(turns),
    ...(prompt ? { system: prompt } : {}),
    ...(str(x.cwd) ? { cwd: str(x.cwd) } : {}),
    ...(platform ? { platform } : {}),
    ...(parent ? { parent: { session: parent } } : {}),
    turns,
  }
}
