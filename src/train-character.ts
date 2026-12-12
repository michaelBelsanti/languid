// Training data for a base model (Inkling 2 Mini Base): an agent's history as text-only conversations, the
// "character" format. A base model on Tinker renders the role colon format (`System: …\n\nUser: …\n\nAssistant: …`,
// tml-renderers Inkling2RoleColon), which takes text only: no tool calls, no tool results, no reasoning.
//
// So each turn keeps what the agent said to people and folds what it did into the context before it:
//   - the words of each send (a post's text, a message's text: src/episode-checks.ts replyOf) are the reply; with no
//     send, the final text is (the owner's chat, where the final text is the answer). On a channel the final text is
//     private notes and never the reply.
//   - every other call, with its result, becomes a System note before the reply ("You looked something up …"), so the
//     model learns to say "I found X" only with the finding in front of it (the step-50 lesson in
//     docs/requests/fine-tuning-on-languid.md: text-only training taught claims of actions never taken).
//   - thinking is dropped.
// Text that would read as a new turn ("\n\nUser:") is broken up, since the format doesn't escape it.

import type { ChatMessage } from './atif-chat.ts'
import { postTextIn } from './episode-checks.ts'
import { sendsOf } from './outbound-sends.ts'
import type { SftExample } from './train-dataset.ts'

/** Most characters of a call's arguments, and of its result, in a note. */
export const NOTE_ARGS = 300
export const NOTE_RESULT = 800

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Breaks up a line that would start a turn of its own in the role colon format. */
export const unturn = (s: string) => s.replace(/(\n\n|^)(System|User|Assistant):/g, '$1$2 :')

const argsOf = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** What one send said: its `text`, or the text a script posts. */
const sentText = (args: Record<string, unknown>) => (typeof args.text === 'string' ? args.text : typeof args.code === 'string' ? postTextIn(args.code) : '').trim()

/** A conversation in OpenAI's shape as text-only messages: system, user, System notes and the agent's words. */
export function characterMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  const calls = new Map<string, { name: string; args: string }>()
  let notes: string[] = []
  let sent: string[] = []
  let last = ''
  let open = false
  const flush = () => {
    if (open) {
      if (notes.length) out.push({ role: 'system', content: unturn(`What you did before you answered:\n${notes.map((n) => `- ${n}`).join('\n')}`) })
      const reply = (sent.length ? sent.join('\n\n') : last).trim()
      if (reply) out.push({ role: 'assistant', content: unturn(reply) })
    }
    notes = []
    sent = []
    last = ''
    open = false
  }
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'user') {
      flush()
      if (m.content?.trim()) out.push({ role: m.role, content: unturn(m.content) })
    } else if (m.role === 'assistant') {
      open = true
      if (m.content?.trim()) last = m.content
      for (const c of m.tool_calls ?? []) {
        const args = argsOf(c.function.arguments)
        if (sendsOf(c.function.name, args) > 0) {
          const t = sentText(args)
          if (t) sent.push(t)
        } else calls.set(c.id, { name: c.function.name, args: c.function.arguments || '{}' })
      }
    } else if (m.role === 'tool') {
      const c = m.tool_call_id ? calls.get(m.tool_call_id) : undefined
      if (c) notes.push(`${c.name}(${clip(c.args, NOTE_ARGS)}) returned: ${clip((m.content ?? '').trim() || '(nothing)', NOTE_RESULT)}`)
    }
  }
  flush()
  return out
}

/** An example in the character format, or undefined when the agent said nothing in it. Its tools are dropped. */
export function characterExample(e: SftExample): SftExample | undefined {
  const messages = characterMessages(e.messages)
  return messages.some((m) => m.role === 'assistant') ? { ...e, messages, tools: [] } : undefined
}
