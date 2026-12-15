// Prompts from Blip's own traces for sampling Inkling: the owner's messages where Blip answered a person
// (not a wake-up, not a guest), as eval cases. The first experiment kept to Inkling's outputs (no longer a rule: docs/decisions.md), so a case's
// history (its seed) holds only the owner's messages and Inkling's replies: a thread's first message
// has none, and a later message is used only when every earlier reply in its thread is Inkling's.
//
//   node scripts/blip-ft/contexts.ts <traces dir> <out.json> [max]
// Then: node scripts/blip-ft/call.ts blip putCases "$(cat out.json)"

import fs from 'node:fs'
import path from 'node:path'
import { toCheck } from '../../src/examiner.ts'
import { dropped } from '../../src/dropped.ts'

const OWNER = 'did:plc:3jw2qiqupgaw4rnnmknv44y2'
const HUMAN_VIA = new Set(['pi', 'web', 'discord', 'telegram', 'cli', 'cameron.stream'])
const INKLING = /inkling-2-small/i
const HISTORY = 6
// About 4 characters a token: keep a case's history well under 16k tokens.
const HISTORY_CHARS = 24_000

interface Step { source: string; message?: string; timestamp?: string; model_name?: string; extra?: Record<string, unknown> }
interface Traj { session_id: string; steps: Step[]; extra?: { thread?: { title?: string; created_at?: string } } }

export function read(dir: string): Traj[] {
  const out: Traj[] = []
  for (const l of fs.readFileSync(path.join(dir, 'blip.atif.jsonl'), 'utf8').split('\n')) if (l.trim()) out.push(JSON.parse(l))
  for (const f of fs.readdirSync(path.join(dir, 'one'))) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, 'one', f), 'utf8')))
    } catch (e) {
      dropped('A partial export: skip it', e)
    }
  }
  return [...new Map(out.map((t) => [t.session_id, t])).values()]
}

/** A message worth sampling on: a person's question or request, not a paste, log or one-word ack. */
export const usable = (text: string) => text.length >= 15 && text.length <= 1500 && !/^(```|\s*[[{<]|Traceback|error:)/i.test(text) && /[a-z]{3}/i.test(text)

export function contexts(trajs: Traj[], max: number) {
  const checks = [
    toCheck({ id: 'limit_questions', description: 'Ask at most one question in a reply.', kind: 'max', measure: 'questions', max: 1 }),
    toCheck({ id: 'limit_em_dashes', description: 'Use at most one em dash per reply.', kind: 'max', measure: 'em_dashes', max: 1 }),
  ]
  const cases: { rkey: string; value: Record<string, unknown> }[] = []
  for (const t of trajs) {
    const turns: { role: 'user' | 'assistant'; text: string; rkey: string; inkling: boolean; createdAt: string }[] = []
    for (const s of t.steps) {
      const rkey = String(s.extra?.record ?? '').split('/').pop() ?? ''
      if (s.source === 'user') {
        if (s.extra?.wakeup || s.extra?.author !== OWNER || !HUMAN_VIA.has(String(s.extra?.via))) {
          turns.push({ role: 'user', text: '', rkey, inkling: false, createdAt: s.timestamp ?? '' }) // breaks the run: not a person's turn
          continue
        }
        turns.push({ role: 'user', text: s.message ?? '', rkey, inkling: true, createdAt: s.timestamp ?? '' })
      } else if (s.source === 'agent' && s.message?.trim()) {
        turns.push({ role: 'assistant', text: s.message, rkey, inkling: INKLING.test(s.model_name ?? ''), createdAt: s.timestamp ?? '' })
      }
    }
    turns.forEach((u, i) => {
      if (u.role !== 'user' || !u.text || !usable(u.text)) return
      const before = turns.slice(0, i)
      // Every earlier turn must be the owner's or Inkling's, or the history would carry another model's words.
      if (before.some((x) => !x.inkling || !x.text)) return
      let history = before.slice(-HISTORY)
      while (history.reduce((n, x) => n + x.text.length, 0) > HISTORY_CHARS) history = history.slice(1)
      const seed = history.length
        ? [
            { collection: 'ai.languid.conversation.thread', rkey: t.session_id, value: { $type: 'ai.languid.conversation.thread', title: t.extra?.thread?.title ?? 'Conversation', createdAt: t.extra?.thread?.created_at ?? u.createdAt } },
            ...history.map((x) => ({ collection: 'ai.languid.conversation.message', rkey: x.rkey, value: { $type: 'ai.languid.conversation.message', thread: t.session_id, role: x.role, author: x.role === 'user' ? OWNER : 'did:plc:sczeba5b72ukzwhtjew5tzlz', parts: [{ type: 'text', text: x.text.slice(0, 4000) }], createdAt: x.createdAt } })),
          ]
        : undefined
      cases.push({
        rkey: `ctx-${u.rkey}`,
        value: {
          name: `Context: ${u.text.replace(/\s+/g, ' ').slice(0, 80)}`,
          description: 'A message of the owner’s from Blip’s traces, for sampling Inkling (fine-tuning data). Its history holds only the owner and Inkling.',
          tags: ['trace-context', 'blip-ft'],
          ...(seed ? { seed } : {}),
          steps: [{ ...(seed ? { thread: t.session_id } : {}), turns: [u.text], checks }],
          limits: { seconds: 180, toolCalls: 15 },
          createdAt: new Date().toISOString(),
        },
      })
    })
  }
  // Newest first, deduped by text.
  const seen = new Set<string>()
  return cases
    .sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
    .filter((c) => {
      const k = ((c.value.steps as { turns: string[] }[])[0].turns[0]).toLowerCase().replace(/\W+/g, ' ').trim()
      return !seen.has(k) && (seen.add(k), true)
    })
    .slice(0, max)
}

if (import.meta.main) {
  const [dir, out, max] = process.argv.slice(2)
  const list = contexts(read(dir), Number(max ?? 60))
  fs.writeFileSync(out, JSON.stringify(list))
  console.log(`${list.length} contexts (${list.filter((c) => c.value.seed).length} with history)`)
}
