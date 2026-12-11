// Claude Code sessions (~/.claude/projects/<project>/<session>.jsonl): one JSON line per event. `user` and
// `assistant` lines carry an Anthropic Messages API `message`; a reply is split over several assistant lines (one per
// content block: thinking, text, tool_use) that share `message.id`; tool results come back as `tool_result` blocks
// in the next user line, with `toolUseResult` (a subagent's `agentId` among it). Lines link by `parentUuid`, so a
// rewound conversation leaves branches: the one kept is the path up from the last line. A compaction starts a new
// chain (`logicalParentUuid`) with a summary marked `isCompactSummary`. Subagents' transcripts sit beside the session
// in <session>/subagents/agent-<id>.jsonl (older versions put them in the main file, marked `isSidechain`).

import { TurnBuilder } from './turns.ts'
import { argsText, bump, isObj, isoTime, jsonLines, mainModel, num, str, sessionTitle, textOf, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'

type Line = Record<string, unknown>

/** The lines of the conversation as it stood last: up from the last message by parentUuid (across compactions), in the file's order. */
export function mainChain(lines: Line[]): Line[] {
  // A line written twice (a resumed session repeats some) counts once.
  const seenIds = new Set<string>()
  const msgs = lines.filter((l) => (l.type === 'user' || l.type === 'assistant') && typeof l.uuid === 'string' && !seenIds.has(l.uuid) && !!seenIds.add(l.uuid))
  const byId = new Map<string, Line>()
  for (const l of lines) if (typeof l.uuid === 'string') byId.set(l.uuid, l)
  const last = msgs.at(-1)
  if (!last) return []
  const chain: Line[] = []
  const seen = new Set<string>()
  for (let l: Line | undefined = last; l && !seen.has(String(l.uuid)); ) {
    seen.add(String(l.uuid))
    chain.push(l)
    const up: string | undefined = str(l.parentUuid) ?? str(l.logicalParentUuid)
    l = up ? byId.get(up) : undefined
  }
  // Parallel tool calls hang their results off the call each answers, beside the path: kept too, in the file's order.
  const on = new Set(chain.map((l) => String(l.uuid)))
  const isResult = (l: Line) => l.type === 'user' && isObj(l.message) && Array.isArray(l.message.content) && l.message.content.some((p) => isObj(p) && p.type === 'tool_result')
  const kept = msgs.filter((l) => on.has(String(l.uuid)) || (isResult(l) && on.has(String(l.parentUuid))))
  // A chain broken by a missing line: the file's order is the better record.
  return kept.length * 2 < msgs.length ? msgs : kept
}

const resultText = (content: unknown): { text: string; images: number } => {
  if (typeof content === 'string') return { text: content, images: 0 }
  if (!Array.isArray(content)) return { text: '', images: 0 }
  const images = content.filter((p) => isObj(p) && p.type === 'image').length
  return { text: textOf(content), images }
}

function session(lines: Line[], skipped: Record<string, number>, sub?: { agentId: string; parent: string; callId?: string }): { session: ImportedSession; agents: Map<string, string> } | undefined {
  const b = new TurnBuilder()
  const agents = new Map<string, string>() // subagent id → the tool_use id that started it
  let id: string | undefined
  let version: string | undefined
  let cwd: string | undefined
  // The owner's own name for it wins, then the one Claude Code wrote (its latest), then a compaction's summary.
  let custom: string | undefined
  let ai: string | undefined
  let summary: string | undefined
  for (const l of lines) {
    if (l.type === 'custom-title' && typeof l.customTitle === 'string' && l.customTitle.trim()) custom = l.customTitle
    if (l.type === 'ai-title' && typeof l.aiTitle === 'string' && l.aiTitle.trim()) ai = l.aiTitle
    if (l.type === 'summary' && typeof l.summary === 'string' && l.summary.trim()) summary ??= l.summary
  }
  const title = custom ?? ai ?? summary
  const chain = mainChain(sub ? lines : lines.filter((l) => !l.isSidechain))
  const sidechains = sub ? 0 : lines.filter((l) => l.isSidechain && (l.type === 'user' || l.type === 'assistant')).length
  if (sidechains) bump(skipped, 'sidechain line in the main file', sidechains)
  for (const l of chain) {
    id ??= str(l.sessionId)
    version ??= str(l.version)
    cwd ??= str(l.cwd)
    const m = isObj(l.message) ? l.message : undefined
    if (!m) continue
    const at = isoTime(l.timestamp)
    if (l.type === 'user') {
      if (l.isCompactSummary) {
        b.summary(textOf(m.content), at, str(l.uuid))
        continue
      }
      if (l.isMeta) {
        bump(skipped, 'harness note')
        continue
      }
      const tr = isObj(l.toolUseResult) ? l.toolUseResult : undefined
      if (Array.isArray(m.content)) {
        const texts: string[] = []
        let images = 0
        for (const p of m.content) {
          if (!isObj(p)) continue
          if (p.type === 'tool_result' && typeof p.tool_use_id === 'string') {
            const r = resultText(p.content)
            b.result(p.tool_use_id, r.text || (r.images ? `[${r.images} image${r.images === 1 ? '' : 's'}]` : ''), p.is_error === true, at)
            if (tr && typeof tr.agentId === 'string') agents.set(tr.agentId, p.tool_use_id)
          } else if (p.type === 'text' && typeof p.text === 'string') texts.push(p.text)
          else if (p.type === 'image') images++
        }
        if (texts.length || images) b.user(texts.join('\n'), at, str(l.uuid), images)
      } else if (typeof m.content === 'string') b.user(m.content, at, str(l.uuid))
      continue
    }
    // An assistant line: one block of a reply, keyed by the API message id.
    const key = str(m.id) ?? str(l.requestId) ?? str(l.uuid)
    const model = str(m.model)
    const o = { at, key, ...(model && model !== '<synthetic>' ? { model, provider: 'anthropic' } : {}) }
    if (l.isApiErrorMessage || model === '<synthetic>') {
      const r = b.reply(o)
      r.error = textOf(m.content) || 'error'
      r.stopReason = 'error'
      continue
    }
    for (const p of Array.isArray(m.content) ? m.content : []) {
      if (!isObj(p)) continue
      if (p.type === 'text' && typeof p.text === 'string') b.text(p.text, o)
      else if (p.type === 'thinking') b.thinking(str(p.thinking) ?? '', o)
      else if (p.type === 'redacted_thinking') b.thinking('', o)
      else if ((p.type === 'tool_use' || p.type === 'server_tool_use') && typeof p.id === 'string') b.call({ id: p.id, name: str(p.name) ?? 'tool', args: argsText(p.input) }, o)
      else if (p.type === 'web_search_tool_result' && typeof p.tool_use_id === 'string') b.result(p.tool_use_id, JSON.stringify(p.content ?? ''), false, at)
    }
    const r = b.reply(o)
    const u = isObj(m.usage) ? m.usage : undefined
    if (u) r.usage = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) }
    if (str(m.stop_reason)) r.stopReason = str(m.stop_reason)
  }
  const turns = b.done()
  if (b.orphans) bump(skipped, 'result with no call', b.orphans)
  if (!turns.length || !id) return undefined
  const out: ImportedSession = {
    id: sub ? `${id}/${sub.agentId}` : id,
    title: sessionTitle(title, turns),
    createdAt: turns[0].at,
    updatedAt: turns.at(-1)?.at,
    model: mainModel(turns),
    ...(version ? { sourceVersion: version } : {}),
    ...(cwd ? { cwd } : {}),
    ...(sub ? { parent: { session: sub.parent, ...(sub.callId ? { callId: sub.callId } : {}) } } : {}),
    turns,
  }
  // Which subagent each call started, for the subagents' files.
  return { session: out, agents }
}

/** A session file, with its subagents' files (named subagents/agent-<id>.jsonl, or holding `agentId`). */
export function parseClaudeCode(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  const subFile = (name: string) => /(^|\/)subagents\/[^/]+\.jsonl$/.test(name) || /(^|\/)agent-[^/]+\.jsonl$/.test(name)
  const mains = t.files.filter((f) => !subFile(f.name))
  const subs = t.files.filter((f) => subFile(f.name))
  if (!mains.length && !subs.length) throw new TranscriptError(`${t.name}: no Claude Code session`)
  const agents = new Map<string, { session: string; callId?: string }>()
  for (const f of mains) {
    const lines = jsonLines(f.text, skipped)
    if (!lines.some((l) => l.type === 'user' || l.type === 'assistant')) {
      // Claude Code leaves files with only titles or settings in them: nothing to bring in. Anything else isn't its.
      if (!lines.length || lines.every((l) => typeof l.type === 'string' && typeof l.sessionId === 'string' || l.type === 'summary')) bump(skipped, 'session with no messages')
      else throw new TranscriptError(`${f.name}: not a Claude Code session (no user or assistant lines)`)
      continue
    }
    const r = session(lines, skipped)
    if (!r) continue
    for (const [a, call] of r.agents) agents.set(a, { session: r.session.id, callId: call })
    sessions.push(r.session)
  }
  for (const f of subs) {
    const lines = jsonLines(f.text, skipped)
    const agentId = str(lines.find((l) => typeof l.agentId === 'string')?.agentId) ?? /agent-([^/]+)\.jsonl$/.exec(f.name)?.[1]
    const parent = str(lines.find((l) => typeof l.sessionId === 'string')?.sessionId)
    if (!agentId || !parent) {
      bump(skipped, 'subagent file without ids')
      continue
    }
    const link = agents.get(agentId)
    const r = session(lines, skipped, { agentId, parent, ...(link?.callId ? { callId: link.callId } : {}) })
    if (r) sessions.push(r.session)
  }
  return { sessions, skipped }
}
