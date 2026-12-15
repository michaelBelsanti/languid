// ATIF trajectories (Harbor's Agent Trajectory Interchange Format, any v1.x; src/atif.ts writes v1.8): one
// trajectory as JSON, or JSON lines of them (`languid agent export`). Steps are system, user or agent; an agent step
// is one model call with its message, reasoning_content, tool_calls and observation.results (by source_call_id).
// Steps copied in after a compaction (is_copied_context) were already seen and are left out. Subagent trajectories
// become sessions of their own, linked to the call whose result names them.

import { TurnBuilder } from './turns.ts'
import { argsText, bump, isObj, isoTime, mainModel, num, str, TranscriptError, titleFrom, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'
import { dropped } from '../dropped.ts'

function trajectoriesOf(text: string, name: string): Record<string, unknown>[] {
  const t = text.trim()
  try {
    const v = JSON.parse(t)
    return (Array.isArray(v) ? v : [v]).filter(isObj)
  } catch (e) {
    dropped("an ATIF file that isn't one JSON value: read as JSON lines", e)
  }
  const out: Record<string, unknown>[] = []
  for (const line of t.split('\n')) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line)
      if (isObj(v)) out.push(v)
    } catch {
      throw new TranscriptError(`${name}: not JSON or JSON lines`)
    }
  }
  return out
}

function trajectory(t: Record<string, unknown>, skipped: Record<string, number>, parent?: { session: string; callId?: string }): ImportedSession[] {
  const id = str(t.session_id) ?? str(t.trajectory_id)
  if (!id || !Array.isArray(t.steps)) {
    bump(skipped, 'trajectory without an id or steps')
    return []
  }
  const agent = isObj(t.agent) ? t.agent : {}
  const b = new TurnBuilder()
  const system: string[] = []
  const subRefs = new Map<string, string>() // subagent trajectory id → call id
  for (const s of t.steps.filter(isObj)) {
    if (s.is_copied_context) {
      bump(skipped, 'copied context step')
      continue
    }
    const at = isoTime(s.timestamp)
    const extra = isObj(s.extra) ? s.extra : {}
    const msg = typeof s.message === 'string' ? s.message : Array.isArray(s.message) ? s.message.map((p) => (isObj(p) && typeof p.text === 'string' ? p.text : '')).join('\n') : ''
    if (s.source === 'system') {
      if (isObj(extra.context_management)) b.summary(msg, at)
      else if (!system.length && !extra.reconstructed) system.push(msg)
      continue
    }
    if (s.source === 'user') {
      b.user(msg, at)
      continue
    }
    if (s.source !== 'agent') {
      bump(skipped, `${String(s.source ?? 'unknown')} step`)
      continue
    }
    b.close()
    const model = str(s.model_name) ?? str(agent.model_name)
    const slash = model?.indexOf('/') ?? -1
    const o = { at, ...(model ? (slash > 0 ? { provider: model.slice(0, slash), model: model.slice(slash + 1) } : { model }) : {}) }
    const r = b.reply(o)
    if (str(s.reasoning_content)) b.thinking(str(s.reasoning_content)!, o)
    b.text(msg, o)
    for (const c of Array.isArray(s.tool_calls) ? s.tool_calls.filter(isObj) : []) {
      if (typeof c.tool_call_id === 'string') r.calls.push({ id: c.tool_call_id, name: str(c.function_name) ?? 'tool', args: argsText(c.arguments) })
    }
    const obs = isObj(s.observation) && Array.isArray(s.observation.results) ? s.observation.results.filter(isObj) : []
    for (const x of obs) {
      const callId = str(x.source_call_id)
      const xe = isObj(x.extra) ? x.extra : {}
      const content = typeof x.content === 'string' ? x.content : x.content === undefined ? '' : JSON.stringify(x.content)
      const call = callId ? r.calls.find((c) => c.id === callId) : undefined
      if (call) call.result = { output: content, isError: xe.is_error === true, ...(isoTime(xe.finished_at) ? { at: isoTime(xe.finished_at) } : {}) }
      else bump(skipped, 'result with no call')
      for (const ref of Array.isArray(x.subagent_trajectory_ref) ? x.subagent_trajectory_ref.filter(isObj) : []) {
        const tid = str(ref.trajectory_id) ?? str(ref.session_id)
        if (tid && callId) {
          subRefs.set(tid, callId)
          if (call) call.child = tid
        }
      }
    }
    const m = isObj(s.metrics) ? s.metrics : undefined
    if (m) {
      const cached = num(m.cached_tokens)
      r.usage = { input: Math.max(0, num(m.prompt_tokens) - cached), output: num(m.completion_tokens), cacheRead: cached, cacheWrite: 0 }
    }
    if (isObj(extra.outcome) && extra.outcome.error) r.stopReason = 'error'
    b.close()
  }
  const turns = b.done()
  const out: ImportedSession[] = []
  if (turns.length) {
    out.push({
      id,
      title: str(isObj(isObj(t.extra) ? t.extra.thread : undefined) ? ((t.extra as Record<string, unknown>).thread as Record<string, unknown>).title : undefined) ?? titleFrom(turns),
      createdAt: turns[0].at,
      updatedAt: turns.at(-1)?.at,
      model: mainModel(turns),
      ...(str(agent.version) ? { sourceVersion: `${str(agent.name) ?? 'agent'} ${str(agent.version)}` } : {}),
      ...(system.length ? { system: system[0] } : {}),
      ...(parent ? { parent } : {}),
      turns,
    })
  } else bump(skipped, 'empty trajectory')
  for (const sub of Array.isArray(t.subagent_trajectories) ? t.subagent_trajectories.filter(isObj) : []) {
    const sid = str(sub.trajectory_id) ?? str(sub.session_id)
    out.push(...trajectory(sub, skipped, { session: id, ...(sid && subRefs.get(sid) ? { callId: subRefs.get(sid) } : {}) }))
  }
  return out
}

export function parseAtif(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const list = trajectoriesOf(f.text, f.name)
    if (!list.some((x) => Array.isArray(x.steps))) throw new TranscriptError(`${f.name}: not an ATIF trajectory (no steps)`)
    for (const x of list) sessions.push(...trajectory(x, skipped))
  }
  return { sessions, skipped }
}
