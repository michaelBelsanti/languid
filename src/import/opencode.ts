// OpenCode sessions, in the shape `opencode export <session>` writes: { info, messages: [{ info, parts }] }. The
// session's info has id, title, version, time.created and parentID (a subagent's session); a message's info has
// role, time, modelID, providerID and tokens. An assistant message can hold several model calls, each opened by a
// step-start part; its parts are text, reasoning, and tool (callID, tool, state: { status, input, output, error }),
// the call and its result in one part. `languid import opencode` builds the same shape from OpenCode's storage folder
// or its database, so this reads them all.

import { TurnBuilder } from './turns.ts'
import { bump, isObj, isoTime, mainModel, num, parseJson, str, sessionTitle, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'

/** The sessions in a file: one export, or a list of them. */
const exportsOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : []).filter((x) => isObj(x.info) && Array.isArray(x.messages))

export function parseOpenCode(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const list = exportsOf(parseJson(f))
    if (!list.length) throw new TranscriptError(`${f.name}: not an OpenCode session (expected { info, messages } as opencode export writes)`)
    for (const x of list) {
      const s = session(x, skipped)
      if (s) sessions.push(s)
      else bump(skipped, 'empty session')
    }
  }
  return { sessions, skipped }
}

function session(x: Record<string, unknown>, skipped: Record<string, number>): ImportedSession | undefined {
  const info = x.info as Record<string, unknown>
  const id = str(info.id)
  if (!id) return undefined
  const b = new TurnBuilder()
  const system: string[] = []
  const children = new Map<string, string>() // a subagent's session id → the task call that started it
  for (const msg of x.messages as unknown[]) {
    if (!isObj(msg) || !isObj(msg.info)) continue
    const mi = msg.info
    const time = isObj(mi.time) ? mi.time : {}
    const at = isoTime(time.created)
    const parts = Array.isArray(msg.parts) ? msg.parts.filter(isObj) : []
    if (mi.role === 'user') {
      if (typeof mi.system === 'string' && mi.system.trim() && !system.length) system.push(mi.system)
      const text = parts.filter((p) => p.type === 'text' && !p.synthetic && typeof p.text === 'string').map((p) => p.text as string).join('\n')
      b.user(text, at, str(mi.id), parts.filter((p) => p.type === 'file' && String(p.mime ?? '').startsWith('image/')).length)
      continue
    }
    if (mi.role !== 'assistant') {
      bump(skipped, `${String(mi.role ?? 'unknown')} message`)
      continue
    }
    const model = str(mi.modelID)
    const provider = str(mi.providerID)
    let step = 0
    const o = () => ({ at, key: `${str(mi.id) ?? 'msg'}#${step}`, ...(model ? { model } : {}), ...(provider ? { provider } : {}) })
    if (Array.isArray(mi.system) && !system.length) system.push(mi.system.map(String).join('\n'))
    for (const p of parts) {
      if (p.type === 'step-start') {
        b.close()
        step++
      } else if (p.type === 'text' && typeof p.text === 'string' && !p.synthetic) b.text(p.text, o())
      else if (p.type === 'reasoning') b.thinking(str(p.text) ?? '', o())
      else if (p.type === 'tool' && typeof p.callID === 'string') {
        const st = isObj(p.state) ? p.state : {}
        const meta = isObj(st.metadata) ? st.metadata : {}
        if (typeof meta.sessionId === 'string') children.set(meta.sessionId, p.callID)
        const r = b.reply(o())
        r.calls.push({
          id: p.callID,
          name: str(p.tool) ?? 'tool',
          args: JSON.stringify(st.input ?? {}),
          ...(st.status === 'completed' || st.status === 'error' ? { result: { output: st.status === 'error' ? (str(st.error) ?? 'error') : (str(st.output) ?? ''), isError: st.status === 'error', ...(isObj(st.time) && isoTime(st.time.end) ? { at: isoTime(st.time.end) } : {}) } } : {}),
        })
      } else if (p.type === 'compaction' || p.type === 'summary') b.summary(str(p.text) ?? str(p.summary) ?? '', at)
      else if (p.type === 'step-finish') {
        const tk = isObj(p.tokens) ? p.tokens : undefined
        const cache = tk && isObj(tk.cache) ? tk.cache : {}
        const r = b.reply(o())
        if (tk) r.usage = { input: num(tk.input), output: num(tk.output) + num(tk.reasoning), cacheRead: num(cache.read), cacheWrite: num(cache.write) }
        if (str(p.reason)) r.stopReason = str(p.reason)
      }
    }
    if (isObj(mi.error)) {
      const r = b.reply(o())
      r.error = str(isObj(mi.error.data) ? mi.error.data.message : undefined) ?? str(mi.error.name) ?? 'error'
      r.stopReason = 'error'
    }
    b.close()
  }
  const turns = b.done()
  if (!turns.length) return undefined
  const time = isObj(info.time) ? info.time : {}
  // Each subagent call names its session: the child's own import finds the call by it.
  for (const t of turns) if (t.role === 'assistant') for (const c of t.calls) for (const [child, call] of children) if (call === c.id) c.child = child
  return {
    id,
    title: sessionTitle(str(info.title), turns),
    createdAt: isoTime(time.created) ?? turns[0].at,
    updatedAt: isoTime(time.updated) ?? turns.at(-1)?.at,
    model: mainModel(turns),
    ...(str(info.version) ? { sourceVersion: str(info.version) } : {}),
    ...(str(info.directory) ? { cwd: str(info.directory) } : {}),
    ...(system.length ? { system: system.join('\n\n') } : {}),
    ...(str(info.parentID) ? { parent: { session: str(info.parentID)! } } : {}),
    turns,
  }
}
