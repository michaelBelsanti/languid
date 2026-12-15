// Letta and Letta Code history.
//
// - Letta Code's local conversations (~/.letta/lc-local-backend/conversations/<id>/): messages.jsonl of pi-ai
//   messages (src/import/pi.ts), conversation.json (id, agent_id, summary, created_at) and system-prompt.json
//   ({ content }).
// - Letta Code's reflection transcripts (~/.letta/transcripts/<agent>/<conversation>/transcript.jsonl): lines of
//   { kind: user | assistant | reasoning | tool_call, text, captured_at }, a tool call with its result inline.
// - Letta's own messages (the API's list, or messages.jsonl from `languid agent import --letta`'s export): rows with
//   `message_type`, a reply's reasoning, text and tool calls sharing a `step_id`, results in tool_return_message
//   rows. Older agents spoke only through a send_message tool: what they said is shown as the reply's text too.

import { piBranch, piTurns } from './pi.ts'
import { TurnBuilder } from './turns.ts'
import { argsText, bump, isObj, isoTime, jsonLines, mainModel, parseJson, str, textOf, titleFrom, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript, type UploadedFile } from './types.ts'
import { dropped } from '../dropped.ts'

const base = (name: string) => name.split('/').pop() ?? name
const find = (t: Transcript, file: string) => t.files.find((f) => base(f.name) === file)
const jsonOf = (f: UploadedFile | undefined): Record<string, unknown> => {
  if (!f) return {}
  const v = parseJson(f)
  return isObj(v) ? v : {}
}

/** Rows of a file: JSON lines, or one JSON list. */
function rowsOf(f: UploadedFile, skipped: Record<string, number>): Record<string, unknown>[] {
  const t = f.text.trimStart()
  if (t.startsWith('[')) {
    const v = parseJson(f)
    return Array.isArray(v) ? v.filter(isObj) : []
  }
  return jsonLines(f.text, skipped)
}

/** Letta's message rows into turns. */
function lettaRows(rows: Record<string, unknown>[], skipped: Record<string, number>): TurnBuilder {
  const b = new TurnBuilder()
  const said = new Map<object, string[]>()
  for (const m of rows) {
    const type = str(m.message_type)
    const at = isoTime(m.date) ?? isoTime(m.created_at)
    if (type === 'user_message') b.user(textOf(m.content), at, str(m.id))
    else if (type === 'tool_return_message') {
      const returns = Array.isArray(m.tool_returns) && m.tool_returns.length ? m.tool_returns.filter(isObj) : [m]
      for (const r of returns) {
        const out = typeof r.tool_return === 'string' ? r.tool_return : r.tool_return == null ? [r.stdout, r.stderr].flat().filter(Boolean).map(String).join('\n') : JSON.stringify(r.tool_return)
        if (typeof r.tool_call_id === 'string') b.result(r.tool_call_id, out, r.status === 'error', at)
      }
    } else if (type === 'reasoning_message' || type === 'hidden_reasoning_message' || type === 'assistant_message' || type === 'tool_call_message' || type === 'approval_request_message') {
      const o = { at, key: str(m.step_id) ?? str(m.id), ...(str(m.model) ? { model: str(m.model) } : {}) }
      if (type === 'reasoning_message') b.thinking(str(m.reasoning) ?? '', o)
      else if (type === 'hidden_reasoning_message') b.thinking('', o)
      else if (type === 'assistant_message') b.text(textOf(m.content), o)
      else {
        const calls = Array.isArray(m.tool_calls) && m.tool_calls.length ? m.tool_calls.filter(isObj) : isObj(m.tool_call) ? [m.tool_call] : []
        for (const c of calls) {
          if (typeof c.tool_call_id !== 'string') continue
          const args = argsText(c.arguments)
          b.call({ id: c.tool_call_id, name: str(c.name) ?? 'tool', args }, o)
          if (c.name === 'send_message') {
            try {
              const v = JSON.parse(args)
              const r = b.reply(o)
              if (typeof v?.message === 'string') said.set(r, [...(said.get(r) ?? []), v.message])
            } catch (e) {
              dropped("Arguments that aren't JSON: the call is kept as it is", e)
            }
          }
        }
      }
    } else bump(skipped, `${type ?? 'unknown'} row`)
  }
  for (const t of b.turns) if (t.role === 'assistant' && !t.text && said.has(t)) t.text = said.get(t)!.join('\n\n')
  return b
}

/** A reflection transcript's lines: each run of non-user lines is one reply. */
function reflectionLines(lines: Record<string, unknown>[]): TurnBuilder {
  const b = new TurnBuilder()
  lines.forEach((l, i) => {
    const at = isoTime(l.captured_at)
    const text = str(l.text) ?? ''
    if (l.kind === 'user') b.user(text, at, str(l.source_line_id))
    else if (l.kind === 'assistant') b.text(text, { at })
    else if (l.kind === 'reasoning') b.thinking(text, { at })
    else if (l.kind === 'tool_call') {
      const id = `${str(l.source_line_id) ?? 'line'}:${i}`
      b.call({ id, name: str(l.name) ?? 'tool', args: str(l.argsText) ?? '{}' }, { at })
      if (l.resultText !== undefined || l.resultOk !== undefined) b.result(id, str(l.resultText) ?? '', l.resultOk === false, at)
      // The reply goes on after its call in these files: results don't end it.
    }
  })
  return b
}

function done(b: TurnBuilder, skipped: Record<string, number>) {
  const turns = b.done()
  if (b.orphans) bump(skipped, 'result with no call', b.orphans)
  return turns
}

/** One Letta Code conversation folder, one reflection transcript, or a file of Letta message rows. */
export function parseLetta(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  const messages = find(t, 'messages.jsonl')
  const conv = jsonOf(find(t, 'conversation.json'))
  const manifest = jsonOf(find(t, 'manifest.json'))
  const sys = jsonOf(find(t, 'system-prompt.json'))
  const reflection = find(t, 'transcript.jsonl')
  const push = (turns: ImportedSession['turns'], s: Partial<ImportedSession> & { id: string }) => {
    if (!turns.length) return bump(skipped, 'empty conversation')
    sessions.push({ title: titleFrom(turns), createdAt: turns[0].at, updatedAt: turns.at(-1)?.at, model: mainModel(turns), ...s, turns })
  }
  if (messages) {
    const rows = rowsOf(messages, skipped)
    if (rows.some((r) => typeof r.message_type === 'string')) {
      // Letta's own rows: one session per conversation.
      const byConv = new Map<string, Record<string, unknown>[]>()
      for (const r of rows) {
        const c = str(r.conversation_id) ?? str(r.agent_id) ?? 'default'
        byConv.set(c, [...(byConv.get(c) ?? []), r])
      }
      for (const [c, list] of byConv) push(done(lettaRows(list, skipped), skipped), { id: `${t.name}:${c}` })
    } else {
      const system: string[] = str(sys.content) ? [str(sys.content)!] : []
      // Newer conversations keep pi's session entries (a session line, then { type: 'message', message }): their branch shown last.
      const entries = rows.some((r) => r.type === 'session') ? piBranch(rows).flatMap((e) => (e.type === 'message' && isObj(e.message) ? [{ m: e.message, id: str(e.id), at: isoTime(e.timestamp) }] : [])) : rows.map((m) => ({ m, id: str(m.id) }))
      const turns = done(piTurns(entries, skipped, system), skipped)
      push(turns, {
        id: str(conv.id) ?? t.name,
        ...(str(conv.summary) ? { title: str(conv.summary) } : {}),
        ...(isoTime(conv.created_at) ? { createdAt: isoTime(conv.created_at) } : {}),
        ...(system.length ? { system: system.join('\n\n') } : {}),
        ...(manifest.schema_version !== undefined ? { sourceVersion: String(manifest.schema_version) } : {}),
      })
    }
  } else if (reflection) {
    const lines = jsonLines(reflection.text, skipped)
    if (!lines.some((l) => typeof l.kind === 'string')) throw new TranscriptError(`${reflection.name}: not a Letta Code transcript`)
    push(done(reflectionLines(lines), skipped), { id: t.name })
  } else {
    // Any other file: Letta message rows.
    for (const f of t.files) {
      const rows = rowsOf(f, skipped)
      if (!rows.some((r) => typeof r.message_type === 'string')) throw new TranscriptError(`${f.name}: no Letta messages (expected messages.jsonl, transcript.jsonl or a list of messages)`)
      const byConv = new Map<string, Record<string, unknown>[]>()
      for (const r of rows) {
        const c = str(r.conversation_id) ?? 'default'
        byConv.set(c, [...(byConv.get(c) ?? []), r])
      }
      for (const [c, list] of byConv) push(done(lettaRows(list, skipped), skipped), { id: `${f.name}:${c}` })
    }
  }
  return { sessions, skipped }
}
