// ChatGPT's data export (Settings → Data controls → Export): conversations.json, a list of conversations. Each is a
// tree (`mapping`: node id → { message, parent, children }) because edits and regenerations branch it; the
// conversation as last seen is the path from `current_node` up to the root. Messages carry `content.content_type`:
// text and multimodal_text (parts: strings, or image and file pointers), code (a tool call when `recipient` isn't
// "all"), execution_output and tether_* (a tool's result), thoughts (reasoning), reasoning_recap (a caption, left out),
// user_editable_context (the owner's custom instructions: the system prompt).

import { TurnBuilder } from './turns.ts'
import { bump, isObj, isoTime, parseJson, str, sessionTitle, TranscriptError, type ImportedSession, type ParsedTranscript, type Transcript } from './types.ts'

type Node = { id?: string; message?: Record<string, unknown> | null; parent?: string | null; children?: string[] }

/** The conversations in a file: the export's list, one conversation, or { conversations }. */
function conversationsOf(v: unknown): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.filter(isObj)
  if (isObj(v) && Array.isArray(v.conversations)) return v.conversations.filter(isObj)
  if (isObj(v) && isObj(v.mapping)) return [v]
  return []
}

/** The branch shown last: current_node up to the root, or the newest leaf's when there's no current_node. */
export function currentPath(mapping: Record<string, Node>, current?: string): Node[] {
  let leaf = current && mapping[current] ? current : undefined
  if (!leaf) {
    let best = -1
    for (const [id, n] of Object.entries(mapping)) {
      if (n.children?.length) continue
      const t = Number(n.message?.create_time ?? 0)
      if (t >= best) (best = t), (leaf = id)
    }
  }
  const path: Node[] = []
  const seen = new Set<string>()
  for (let id = leaf; id && mapping[id] && !seen.has(id); id = mapping[id].parent ?? undefined) {
    seen.add(id)
    path.push(mapping[id])
  }
  return path.reverse()
}

const partsText = (parts: unknown[]): { text: string; images: number } => {
  let images = 0
  const text = parts
    .map((p) => {
      if (typeof p === 'string') return p
      if (isObj(p)) {
        if (typeof p.text === 'string') return p.text
        if (p.content_type === 'image_asset_pointer') images++
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
  return { text, images }
}

/** A message's text: its parts, or `text` (code, execution output), or a browsing result's. */
function contentText(c: Record<string, unknown>): { text: string; images: number } {
  if (Array.isArray(c.parts)) return partsText(c.parts)
  if (typeof c.text === 'string') return { text: c.text, images: 0 }
  if (typeof c.result === 'string') return { text: c.result, images: 0 }
  if (typeof c.summary === 'string') return { text: c.summary, images: 0 }
  return { text: '', images: 0 }
}

export function parseChatGpt(t: Transcript): ParsedTranscript {
  const skipped: Record<string, number> = {}
  const sessions: ImportedSession[] = []
  for (const f of t.files) {
    const list = conversationsOf(parseJson(f))
    if (!list.length) throw new TranscriptError(`${f.name}: no ChatGPT conversations (expected conversations.json from a ChatGPT data export)`)
    for (const conv of list) {
      const s = conversation(conv, skipped)
      if (s) sessions.push(s)
      else bump(skipped, 'empty conversation')
    }
  }
  return { sessions, skipped }
}

function conversation(conv: Record<string, unknown>, skipped: Record<string, number>): ImportedSession | undefined {
  const id = str(conv.conversation_id) ?? str(conv.id)
  if (!id || !isObj(conv.mapping)) return undefined
  const b = new TurnBuilder()
  const system: string[] = []
  /** Calls still waiting for a result, oldest first: a tool message answers the latest one of its name. */
  const waiting: { id: string; name: string }[] = []
  for (const node of currentPath(conv.mapping as Record<string, Node>, str(conv.current_node))) {
    const m = node.message
    if (!isObj(m) || !isObj(m.content)) continue
    const author = isObj(m.author) ? m.author : {}
    const role = str(author.role)
    const c = m.content as Record<string, unknown>
    const type = str(c.content_type) ?? 'text'
    const meta = isObj(m.metadata) ? m.metadata : {}
    const at = isoTime(m.create_time)
    const mid = str(m.id) ?? node.id
    if (type === 'user_editable_context') {
      const ctx = [str(c.user_profile), str(c.user_instructions)].filter(Boolean).join('\n\n')
      if (ctx) system.push(ctx)
      continue
    }
    if (role === 'system') {
      const { text } = contentText(c)
      if (text.trim() && !meta.is_visually_hidden_from_conversation) system.push(text)
      else bump(skipped, 'hidden system message')
      continue
    }
    if (role === 'user') {
      if (meta.is_visually_hidden_from_conversation) {
        bump(skipped, 'hidden message')
        continue
      }
      const { text, images } = contentText(c)
      b.user(text, at, mid, images)
      continue
    }
    if (role === 'tool') {
      const name = str(author.name) ?? 'tool'
      const i = waiting.map((w) => w.name).lastIndexOf(name)
      const call = i >= 0 ? waiting.splice(i, 1)[0] : waiting.shift()
      const { text } = contentText(c)
      if (!call) {
        // A tool that ran without a call shown (image generation, memory updates): kept as a call with its result.
        const made = { id: `${mid}:call`, name, args: '{}' }
        b.call(made, { at })
        b.result(made.id, text, false, at)
        continue
      }
      const status = str(isObj(meta.aggregate_result) ? meta.aggregate_result.status : undefined)
      b.result(call.id, text, status === 'failed' || status === 'error', at)
      continue
    }
    if (role !== 'assistant') {
      bump(skipped, `${role ?? 'unknown'} message`)
      continue
    }
    const model = str(meta.model_slug)
    const recipient = str(m.recipient) ?? 'all'
    if (type === 'thoughts') {
      const thoughts = Array.isArray(c.thoughts) ? c.thoughts.filter(isObj) : []
      for (const th of thoughts) b.thinking([str(th.summary), str(th.content)].filter(Boolean).join('\n'), { at, model, provider: 'openai' })
      continue
    }
    if (type === 'reasoning_recap') {
      bump(skipped, 'reasoning caption')
      continue
    }
    const { text } = contentText(c)
    if (recipient !== 'all') {
      // A call to a tool (python, browser, web.run, dalle.text2im, canmore…): its input is the message's text.
      let args = text
      try {
        const v = JSON.parse(text)
        if (!isObj(v)) args = JSON.stringify({ input: text })
      } catch {
        args = JSON.stringify({ input: text })
      }
      const callId = mid ?? `${id}:${b.turns.length}`
      b.call({ id: callId, name: recipient, args }, { at, model, provider: 'openai' })
      waiting.push({ id: callId, name: recipient })
      continue
    }
    b.text(text, { at, model, provider: 'openai' })
  }
  const turns = b.done()
  if (b.orphans) bump(skipped, 'result with no call', b.orphans)
  if (!turns.length) return undefined
  return {
    id,
    title: sessionTitle(str(conv.title), turns),
    ...(isoTime(conv.create_time) ? { createdAt: isoTime(conv.create_time) } : {}),
    ...(isoTime(conv.update_time) ? { updatedAt: isoTime(conv.update_time) } : {}),
    ...(str(conv.default_model_slug) ? { model: str(conv.default_model_slug) } : {}),
    ...(system.length ? { system: system.join('\n\n') } : {}),
    turns,
  }
}
