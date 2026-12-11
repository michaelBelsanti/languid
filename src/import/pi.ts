// pi's sessions (~/.pi/agent/sessions/<cwd>/<time>_<id>.jsonl) and Letta Code's local conversations
// (~/.letta/lc-local-backend/conversations/<id>/messages.jsonl) both keep pi-ai messages: user (text or parts),
// assistant (text, thinking and toolCall parts, with api, provider, model, usage and stopReason: one model call
// each), and toolResult (toolCallId, content, isError). pi wraps each in an entry { type: 'message', id, parentId }
// beside model changes, compactions and branch summaries; the entries form a tree, and the conversation as last seen
// is the path up from the last entry. Letta Code's file is the messages alone, in order.

import { TurnBuilder } from './turns.ts'
import { argsText, bump, isObj, isoTime, jsonLines, mainModel, num, str, textOf, sessionTitle, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'

type Entry = Record<string, unknown>

/** pi's entries on the branch shown last: up from the last entry by parentId. */
export function piBranch(entries: Entry[]): Entry[] {
  const withIds = entries.filter((e) => typeof e.id === 'string' && e.type !== 'session')
  if (!withIds.some((e) => 'parentId' in e)) return withIds
  const byId = new Map(withIds.map((e) => [e.id as string, e]))
  const out: Entry[] = []
  const seen = new Set<string>()
  for (let e = withIds.at(-1); e && !seen.has(e.id as string); e = typeof e.parentId === 'string' ? byId.get(e.parentId) : undefined) {
    seen.add(e.id as string)
    out.push(e)
  }
  return out.reverse()
}

/** pi-ai messages, oldest first, into turns. */
export function piTurns(messages: { m: Record<string, unknown>; at?: string; id?: string }[], skipped: Record<string, number>, system: string[]): TurnBuilder {
  const b = new TurnBuilder()
  for (const { m, at: entryAt, id } of messages) {
    const at = isoTime(m.timestamp) ?? entryAt
    const role = str(m.role)
    if (role === 'user') {
      const images = Array.isArray(m.content) ? m.content.filter((p) => isObj(p) && p.type === 'image').length : 0
      b.user(textOf(m.content), at, id ?? str(m.id), images)
    } else if (role === 'assistant') {
      b.close()
      const o = { at, ...(str(m.model) ? { model: str(m.model) } : {}), ...(str(m.provider) ? { provider: str(m.provider) } : {}) }
      const r = b.reply(o)
      if (id ?? str(m.id)) r.id = id ?? str(m.id)
      for (const p of Array.isArray(m.content) ? m.content : []) {
        if (!isObj(p)) continue
        if (p.type === 'text' && typeof p.text === 'string') b.text(p.text, o)
        else if (p.type === 'thinking') b.thinking(p.redacted ? '' : (str(p.thinking) ?? ''), o)
        else if (p.type === 'toolCall' && typeof p.id === 'string') b.call({ id: p.id, name: str(p.name) ?? 'tool', args: argsText(p.arguments) }, o)
      }
      const u = isObj(m.usage) ? m.usage : undefined
      if (u) r.usage = { input: num(u.input), output: num(u.output), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite) }
      if (str(m.stopReason)) r.stopReason = str(m.stopReason)
      if (str(m.errorMessage)) r.error = str(m.errorMessage)
      b.close()
    } else if (role === 'toolResult' && typeof m.toolCallId === 'string') b.result(m.toolCallId, textOf(m.content, { name: true }), m.isError === true, at)
    else if (role === 'system') {
      const text = textOf(m.content)
      if (text.trim()) system.push(text)
    } else if (role === 'bashExecution') {
      // A command the owner ran in pi with `!`: their turn, with what it printed.
      b.user([`$ ${str(m.command) ?? ''}`, str(m.output) ?? ''].join('\n'), at, id)
    } else bump(skipped, `${role ?? 'unknown'} message`)
  }
  return b
}

function finish(b: TurnBuilder, skipped: Record<string, number>) {
  const turns = b.done()
  if (b.orphans) bump(skipped, 'result with no call', b.orphans)
  return turns
}

export function parsePi(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const entries = jsonLines(f.text, skipped)
    const head = entries.find((e) => e.type === 'session')
    if (!head) throw new TranscriptError(`${f.name}: not a pi session (no session line)`)
    const system: string[] = []
    let title: string | undefined
    const msgs: { m: Record<string, unknown>; at?: string; id?: string }[] = []
    // Compactions and branch summaries sit between messages: keep their order.
    const order: ({ kind: 'm'; m: Record<string, unknown>; at?: string; id?: string } | { kind: 's'; text: string; at?: string; id?: string })[] = []
    for (const e of piBranch(entries)) {
      const at = isoTime(e.timestamp)
      if (e.type === 'message' && isObj(e.message)) order.push({ kind: 'm', m: e.message, at, id: str(e.id) })
      else if ((e.type === 'compaction' || e.type === 'branch_summary') && typeof e.summary === 'string') order.push({ kind: 's', text: e.summary, at, id: str(e.id) })
      else if (e.type === 'session_info' && typeof e.name === 'string') title = e.name
    }
    // Turns in runs of messages, summaries between.
    const turns: ImportedSession['turns'] = []
    const flush = () => {
      if (!msgs.length) return
      turns.push(...finish(piTurns(msgs.splice(0), skipped, system), skipped))
    }
    for (const x of order) {
      if (x.kind === 'm') msgs.push({ m: x.m, at: x.at, id: x.id })
      else {
        flush()
        turns.push({ role: 'summary', text: x.text, ...(x.at ? { at: x.at } : {}), ...(x.id ? { id: x.id } : {}) })
      }
    }
    flush()
    if (!turns.length) {
      bump(skipped, 'empty session')
      continue
    }
    sessions.push({
      id: str(head.id) ?? f.name,
      title: sessionTitle(title, turns),
      createdAt: isoTime(head.timestamp) ?? turns[0].at,
      updatedAt: turns.at(-1)?.at,
      model: mainModel(turns),
      ...(head.version !== undefined ? { sourceVersion: String(head.version) } : {}),
      ...(str(head.cwd) ? { cwd: str(head.cwd) } : {}),
      ...(system.length ? { system: system.join('\n\n') } : {}),
      ...(str(head.parentSession) ? { parent: { session: str(head.parentSession)! } } : {}),
      turns,
    })
  }
  return { sessions, skipped }
}
