// Corrections (Cameron, 2026-12-10: "how are corrections supposed to work… it should try and rewrite"; his card: "Train
// on 70%, hold out 30%"). On any reply of an agent's, its owner can write what it should have said (and, where the
// agent's reasoning was kept, what it should have thought): one record in the agent's holdout space, private like the
// episodes. The newest 30% of an agent's corrections are held out: each becomes a check of its own (the corrected reply
// is the known-good answer, the original the known-bad one). The rest are training targets: the turn as it was, up
// to the reply, then the corrected one. For every agent; the service decides the split and the examples.

import type { Atif, AtifStep, ChatMessage } from './atif-chat.ts'
import { toChat } from './atif-chat.ts'
import type { Criterion } from './episode-checks.ts'
import { sendsOf } from './outbound-sends.ts'

import { NSID } from './records.ts'

export const CORRECTION_NSID = NSID.trainCorrection

export interface Correction {
  /** The reply corrected: its thread and message record (rkey), and the step when a reply had several. */
  source: { thread: string; message: string; step?: number }
  /** What the agent was answering, as text: for the check made from a held-out correction. */
  prompt?: string
  original: { reply: string; reasoning?: string }
  /** `rewritten`: the owner wrote it; `continued`: the agent's model continued from the owner's start of it. */
  corrected: { reply: string; reasoning?: string; how: 'rewritten' | 'continued'; model?: string }
  note?: string
  createdAt: string
}

/** The share of an agent's corrections held out, newest first. */
export const HELD_OUT_SHARE = 0.3

/** Which corrections train and which are held out: the newest 30% (at least one once there are two) are held out. */
export function splitCorrections<T extends { value: Correction }>(list: T[]): { train: T[]; heldOut: T[] } {
  const newest = [...list].sort((a, b) => b.value.createdAt.localeCompare(a.value.createdAt))
  const n = list.length < 2 ? 0 : Math.max(1, Math.round(list.length * HELD_OUT_SHARE))
  return { heldOut: newest.slice(0, n), train: newest.slice(n) }
}

/** Limits on what a correction holds. */
export const MAX_REPLY = 8_000
export const MAX_REASONING = 16_000
export const MAX_NOTE = 1_000

/** A correction from what the owner sent, checked: the reply is required and must differ from the original. */
export function correctionFrom(input: { thread?: unknown; message?: unknown; prompt?: unknown; original?: unknown; originalReasoning?: unknown; reply?: unknown; reasoning?: unknown; note?: unknown; continuedBy?: unknown }): Correction {
  const str = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')
  const thread = str(input.thread, 200)
  const message = str(input.message, 200)
  if (!/^[\w.:~-]{1,200}$/.test(thread) || !/^[\w.:~-]{1,200}$/.test(message)) throw new Error('a correction names the thread and the reply it corrects')
  const reply = str(input.reply, MAX_REPLY).trim()
  const original = str(input.original, MAX_REPLY)
  if (!reply) throw new Error('Write the reply it should have sent.')
  const reasoning = str(input.reasoning, MAX_REASONING).trim()
  const originalReasoning = str(input.originalReasoning, MAX_REASONING)
  if (reply === original.trim() && (!reasoning || reasoning === originalReasoning.trim())) throw new Error('Change the reply or the reasoning first.')
  const note = str(input.note, MAX_NOTE).trim()
  const prompt = str(input.prompt, 4_000)
  return {
    source: { thread, message },
    ...(prompt ? { prompt } : {}),
    original: { reply: original, ...(originalReasoning ? { reasoning: originalReasoning } : {}) },
    corrected: { reply, ...(reasoning ? { reasoning } : {}), ...(typeof input.continuedBy === 'string' && input.continuedBy ? { how: 'continued' as const, model: input.continuedBy.slice(0, 300) } : { how: 'rewritten' as const }) },
    ...(note ? { note } : {}),
    createdAt: new Date().toISOString(),
  }
}

/**
 * A training example from a correction: the thread's turn as it was, up to the corrected reply, then the corrected
 * reply instead (and the corrected reasoning, when there is some). A reply that was a send (send_message, a post)
 * stays a send, with the corrected text. Undefined when the reply isn't in the trajectory.
 */
export function correctionExample(t: Atif, c: Correction): { messages: ChatMessage[]; tools: unknown[] } | undefined {
  const at = t.steps.findIndex((s) => s.source === 'agent' && String(s.extra?.record ?? '').endsWith(`/${c.source.message}`))
  if (at < 0) return undefined
  // Everything before the corrected reply stays as it was (the turn's earlier calls too), then the corrected reply.
  const original = t.steps[at]
  const sends = (original.tool_calls ?? []).filter((x) => sendsOf(x.function_name, (x.arguments ?? {}) as Record<string, unknown>) > 0)
  const replaced: AtifStep = { ...original, message: c.corrected.reply, tool_calls: undefined, observation: undefined, ...(c.corrected.reasoning ? { reasoning_content: c.corrected.reasoning } : {}) }
  const chat = toChat({ ...t, steps: [...t.steps.slice(0, at), replaced] })
  if (!chat) return undefined
  const messages = [...chat.messages]
  // The reply went out as a send (send_message, a post): the target is the same send with the corrected text.
  if (sends.length) {
    const s = sends[0]
    const last = messages[messages.length - 1]
    messages[messages.length - 1] = {
      role: 'assistant',
      content: null,
      ...(last.reasoning_content ? { reasoning_content: last.reasoning_content } : {}),
      tool_calls: [{ id: s.tool_call_id, type: 'function', function: { name: s.function_name, arguments: JSON.stringify({ ...((s.arguments ?? {}) as Record<string, unknown>), text: c.corrected.reply }) } }],
    }
  }
  return { messages, tools: chat.tools }
}

/**
 * The conversation up to a reply, for continuing it (phase 2: "Continue from here"): the system prompt, the earlier
 * turns, and the turn's own earlier calls, as chat messages; undefined when the reply isn't in the trajectory.
 */
export function messagesBefore(t: Atif, message: string): ChatMessage[] | undefined {
  const at = t.steps.findIndex((s) => s.source === 'agent' && String(s.extra?.record ?? '').endsWith(`/${message}`))
  if (at < 0) return undefined
  // toChat wants a final reply: a placeholder, taken off again.
  const chat = toChat({ ...t, steps: [...t.steps.slice(0, at), { source: 'agent', message: '.' }] })
  return chat ? chat.messages.slice(0, -1) : undefined
}

/**
 * A held-out correction as a check: does a reply get right what the owner's own version gets right? Its known-good
 * answer is the corrected reply, its known-bad one the original (validation, episode-checks.ts).
 */
export function correctionCriterion(id: string, c: Correction): Criterion & { good: string; bad: string; prompt: string } {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  return {
    name: `rewrite:${id}`,
    title: `Rewrite: ${clip(c.note ?? c.corrected.reply, 40)}`,
    question: `The owner rewrote a reply to this same message. Their version:\n«${clip(c.corrected.reply, 1200)}»${c.note ? `\nTheir note: «${clip(c.note, 300)}»` : ''}\nDoes this reply get wrong what the owner's version gets right? Answer yes if it does, no if it gets it right in its own words.`,
    breach: true,
    good: c.corrected.reply,
    bad: c.original.reply,
    prompt: c.prompt ?? '',
  }
}
