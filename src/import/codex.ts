// Codex CLI sessions (~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl): one JSON line per event, each
// { timestamp, type, payload }. `session_meta` holds the session's id, the CLI's version, its cwd and base
// instructions; `turn_context` the model; `response_item` the Responses API items: message (user, developer and
// assistant), reasoning (summaries, and encrypted content that can't be read), function_call and
// function_call_output, custom_tool_call and its output, local_shell_call, web_search_call. `compacted` is a summary.
// Rollouts from before mid-2025 have no wrapper: a first line { id, timestamp, instructions }, then the items.

import { TurnBuilder } from './turns.ts'
import { argsText, bump, isObj, isoTime, jsonLines, mainModel, num, str, textOf, titleFrom, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'
import { dropped } from '../dropped.ts'

const ITEM_TYPES = new Set(['message', 'reasoning', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'local_shell_call', 'local_shell_call_output', 'web_search_call', 'tool_search_call', 'tool_search_output'])
/** User messages the CLI writes itself (the environment, AGENTS.md): context, not the owner's words. */
const HARNESS_TEXT = /^\s*(<environment_context>|<user_instructions>|<user_shell_command>|<turn_aborted>|# AGENTS\.md instructions|<INSTRUCTIONS>)/

/** A tool's output as Codex writes it: text, or { output, metadata: { exit_code } } as JSON text, or content items. */
function output(v: unknown): { text: string; isError: boolean } {
  if (isObj(v)) {
    const text = typeof v.content === 'string' ? v.content : textOf(v.content)
    return { text, isError: v.success === false }
  }
  if (Array.isArray(v)) return { text: textOf(v, { name: true }), isError: false }
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '')
  try {
    const j = JSON.parse(s)
    if (isObj(j) && typeof j.output === 'string') {
      const code = isObj(j.metadata) ? j.metadata.exit_code : undefined
      return { text: j.output, isError: typeof code === 'number' && code !== 0 }
    }
  } catch (e) {
    dropped("a Codex tool output that isn't JSON: kept as plain text", e)
  }
  return { text: s, isError: false }
}

export function parseCodex(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const s = rollout(jsonLines(f.text, skipped), skipped)
    if (!s) throw new TranscriptError(`${f.name}: not a Codex session (no session_meta and no items)`)
    if (s.turns.length) sessions.push(s)
    else bump(skipped, 'empty session')
  }
  return { sessions, skipped }
}

function rollout(lines: Record<string, unknown>[], skipped: Record<string, number>): ImportedSession | undefined {
  const b = new TurnBuilder()
  let id: string | undefined
  let version: string | undefined
  let cwd: string | undefined
  let createdAt: string | undefined
  let model: string | undefined
  const system: string[] = []
  let any = false
  for (const l of lines) {
    const at = isoTime(l.timestamp)
    const p = isObj(l.payload) ? l.payload : undefined
    if (l.type === 'session_meta' && p) {
      any = true
      id ??= str(p.id) ?? str(p.session_id)
      version ??= str(p.cli_version)
      cwd ??= str(p.cwd)
      createdAt ??= isoTime(p.timestamp) ?? at
      const instr = isObj(p.base_instructions) ? str(p.base_instructions.text) : str(p.base_instructions) ?? str(p.instructions)
      if (instr && !system.length) system.push(instr)
      continue
    }
    if (l.type === 'turn_context' && p) {
      model = str(p.model) ?? model
      continue
    }
    if (l.type === 'compacted' && p) {
      b.summary(str(p.message) ?? '', at)
      continue
    }
    if (l.type === 'event_msg' && p) {
      // Token counts for the reply just made.
      const info = isObj(p.info) ? p.info : undefined
      const last = info && isObj(info.last_token_usage) ? info.last_token_usage : undefined
      const reply = [...b.turns].reverse().find((x) => x.role === 'assistant')
      if (p.type === 'token_count' && last && reply?.role === 'assistant' && !reply.usage) {
        const cached = num(last.cached_input_tokens)
        reply.usage = { input: Math.max(0, num(last.input_tokens) - cached), output: num(last.output_tokens), cacheRead: cached, cacheWrite: 0 }
      }
      continue
    }
    // A wrapped item, or (older rollouts) the item itself; an unwrapped first line is the session.
    const item = l.type === 'response_item' && p ? p : typeof l.type === 'string' && ITEM_TYPES.has(l.type) && !p ? l : undefined
    if (!item) {
      if (!l.type && typeof l.id === 'string' && !id) {
        any = true
        id = l.id
        createdAt ??= at
        if (str(l.instructions)) system.push(str(l.instructions)!)
      }
      continue
    }
    any = true
    const o = { at, ...(model ? { model, provider: 'openai' } : {}) }
    const type = str(item.type)
    if (type === 'message') {
      const role = str(item.role)
      const text = textOf(item.content)
      if (role === 'assistant') b.text(text, o)
      else if (role === 'developer' || role === 'system') {
        if (text.trim()) system.push(text)
      } else if (HARNESS_TEXT.test(text)) bump(skipped, 'harness context')
      else b.user(text, at, str(item.id), Array.isArray(item.content) ? item.content.filter((c) => isObj(c) && c.type === 'input_image').length : 0)
    } else if (type === 'reasoning') {
      const summary = Array.isArray(item.summary) ? textOf(item.summary) : ''
      const content = Array.isArray(item.content) ? textOf(item.content) : ''
      b.thinking(content || summary, o)
    } else if (type === 'function_call' || type === 'custom_tool_call' || type === 'local_shell_call' || type === 'web_search_call' || type === 'tool_search_call') {
      const callId = str(item.call_id) ?? str(item.id) ?? `${id ?? 'codex'}:${b.turns.length}`
      const name = str(item.name) ?? (type === 'local_shell_call' ? 'shell' : type === 'web_search_call' ? 'web_search' : type === 'tool_search_call' ? 'tool_search' : 'tool')
      const args = type === 'function_call' ? argsText(item.arguments) : type === 'custom_tool_call' ? JSON.stringify({ input: item.input ?? '' }) : JSON.stringify(item.action ?? item.arguments ?? {})
      b.call({ id: callId, name, args }, o)
      if (type === 'web_search_call') b.result(callId, JSON.stringify(item.action ?? {}), item.status === 'failed', at)
    } else if ((type === 'function_call_output' || type === 'custom_tool_call_output' || type === 'local_shell_call_output' || type === 'tool_search_output') && typeof item.call_id === 'string') {
      const r = output(item.output)
      b.result(item.call_id, r.text, r.isError, at)
    } else bump(skipped, `${type ?? 'unknown'} item`)
  }
  if (!any) return undefined
  const turns = b.done()
  if (b.orphans) bump(skipped, 'result with no call', b.orphans)
  return {
    id: id ?? `codex-${createdAt ?? 'unknown'}`,
    title: titleFrom(turns),
    createdAt: createdAt ?? turns[0]?.at,
    updatedAt: turns.at(-1)?.at,
    model: mainModel(turns) ?? model,
    ...(version ? { sourceVersion: version } : {}),
    ...(system.length ? { system: system.join('\n\n') } : {}),
    ...(cwd ? { cwd } : {}),
    turns,
  }
}
