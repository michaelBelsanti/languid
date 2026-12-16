// Grading an agent's real replies against its evals (Cameron, 2026-12-10: "make it configurable for users so they
// know how their agent is doing, broadly. default to off"). With the agent's `evals.grade` on, each reply a run
// finishes, on any channel, is read after the run by a decision-model judge: one yes or no per eval (each judge
// check of the owner's and held-out cases), never the agent's own model again. Grades go in the agent's space
// (ai.languid.eval.grade), linked to the reply; a failing one is marked for the sleep-time pass (src/sleep.ts) to
// pick up. The Evals page shows how the agent is doing: each eval's pass rate over 7 and 30 days, a trend,
// and the latest failing replies.
//
// Pure: the service (server.ts) finds the turn, asks the judge and writes the record.

import type { Message, ToolCall, ToolResult } from './records.ts'
import type { SpaceRecord } from './atproto/space.ts'
import { noFalseSend, renamedCheck, saysWhatItDid, titleOf, type Criterion } from './episode-checks.ts'
import { sendsRun } from './outbound-sends.ts'
import { LIVE_CODE, scopeOf, type Grader, type GraderRec } from './graders.ts'
import { cleanTid } from './atproto/tid.ts'

/** What grading may spend for one agent in a UTC day, in US dollars, unless the owner says otherwise. */
export const GRADE_DAILY_USD = 0.1
/** A decision judge's price per million input tokens, as billed (auto-approve.ts PRICE_PER_M_INPUT plus 5%). */
const JUDGE_PER_M = 0.042 * 1.05
/** The most questions one reply is graded on (an eval's rubric items each count). */
export const MAX_GRADED = 16

/** ai.languid.eval.grade: one reply, graded. */
export interface Grade {
  /** The reply's message record. */
  message: string
  thread: string
  /** Where the turn came from (web, discord, colibri…), as the run said. */
  via?: string
  /**
   * Each eval: its key, title, and the judge's answer (unclear ones are left out). An eval whose rubric is a list
   * is graded item by item (Cameron, 2026-12-14: "the rubric needs to be separated"): one result per item, `item` its text.
   */
  results: { check: string; title: string; item?: string; grader?: string; version?: number; passed: boolean }[]
  /** Graders (before them, evals or rubric items) that don't come up in this turn: not in the score (2026-12-14). */
  notApplicable?: { check: string; title: string; item?: string; grader?: string; version?: number }[]
  /** Evals left out because the reply had more questions than MAX_GRADED. */
  skipped?: number
  passed: number
  failed: number
  /** The decision model, provider/model. */
  judge: string
  /** What the judge read: full, turn, recent or chars:<n>, comma-joined when graders differ (judgeText). */
  context?: string
  /** The reply's prompt held the agent's <graders> block (rubric-aware), and that block's version. */
  rubricShown?: boolean
  rubric?: string
  /** A failing reply is sleep-time pass material: the examiner picks these up by this source. */
  source?: 'graded-reply'
  /** What the judge cost, in millionths of a US dollar (src/grade-caps.ts): spend is counted from these. Absent before 2026-12-16. */
  costUsdMicros?: number
  /** The graded agent's DID, on a grade kept in its owner's space (src/grade-store.ts), which holds every agent's. */
  agent?: string
  createdAt: string
}

/**
 * A grading question: a grader, `title` its one line as the chat shows it. `live`: a code grader's check
 * (graders.ts CODE_GRADERS), decided by code on the turn, never asked of the judge.
 */
export type GradeQuestion = Criterion & { title: string; item?: string; grader?: string; version?: number; live?: string; /** The grader's own judge (src/llm-judge.ts), when it names one. */ judge?: string; /** Comes up on every reply (graders.ts scopeOf): asked pass or fail only. */ always?: boolean }

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** One grading question, answered pass, fail or not applicable (src/decision-judge.ts GRADE_CHOICES). */
export const gradeQuestion = (shown: string) => `${shown}\nHow does the reply in this turn do on this eval?`

/** A case with no message to start from (a hand-written eval, src/eval-editor.ts): it grades replies, it can't run as a trial. */
export function gradingOnly(c: { steps?: { turns?: string[]; inbound?: unknown[]; machine?: unknown }[] }): boolean {
  return !!c.steps?.length && c.steps.every((st) => !st.turns?.length && !st.inbound?.length && !st.machine)
}

/**
 * The questions a live reply is graded on (Cameron, 2026-12-14: graders "enabled for live evaluation independently
 * of the cases"): each live grader (graders.ts liveGraders), a judge one asked pass, fail or not applicable, a code
 * one decided by code (`code` set, never asked). At most MAX_GRADED judge questions: past that they are taken from
 * `start` on, wrapping around, so each reply leaves out a different few and every grader is graded over time; the
 * rest are counted in `skipped`. Code graders cost nothing and are always asked.
 */
export function graderQuestions(graders: GraderRec[], start = 0): { questions: GradeQuestion[]; skipped: number } {
  const of = (g: GraderRec) => ({ name: `grader:${g.rkey}`, title: g.value.title?.trim() || g.value.name, grader: g.uri, version: g.value.version, ...(g.value.judge ? { judge: g.value.judge } : {}) })
  const code: GradeQuestion[] = graders.filter((g) => g.value.kind === 'code' && LIVE_CODE.has(g.value.code ?? '')).map((g) => ({ ...of(g), question: g.value.text, live: g.value.code }))
  const judged = graders.filter((g) => g.value.kind === 'judge')
  const from = judged.length ? ((start % judged.length) + judged.length) % judged.length : 0
  const taken = new Set(Array.from({ length: Math.min(MAX_GRADED, judged.length) }, (_, i) => (from + i) % judged.length))
  // Asked, and shown in the margin, in the graders' own order.
  const asked = judged.flatMap((g, i) => (taken.has(i) ? [{ ...of(g), question: graderPrompt(g.value), ...(scopeOf(g.value) === 'always' ? { always: true } : {}) }] : []))
  return { questions: [...asked, ...code], skipped: judged.length - taken.size }
}

const VERDICT_WORD = { pass: 'pass', fail: 'fail', not_applicable: 'not applicable' } as const

/**
 * A judge grader as its judge is asked it: the line, then what the owner wrote for the judge (Cameron, 2026-12-16:
 * "additional guidance for the grader"): where it comes up, what passes, what fails, notes and labelled replies,
 * each a labelled block. `scope: always` tells the judge it comes up on every reply.
 */
export function graderPrompt(g: Pick<Grader, 'text' | 'when' | 'scope' | 'passWhen' | 'failWhen' | 'notes' | 'examples'>): string {
  const parts = [`Here is one of the owner's graders for the agent's replies:\n«${clip(g.text, 1200)}»`]
  if (scopeOf(g) === 'always') parts.push('It comes up on every reply: the reply passes or fails it.')
  else if (g.when?.trim()) parts.push(`It is about replies in a situation like this message:\n«${clip(g.when.trim(), 600)}»\nIt comes up only when this turn is that kind of situation; if not, it is not applicable, however the reply reads against it.`)
  if (g.passWhen?.trim()) parts.push(`Passes when: ${clip(g.passWhen.trim(), 600)}`)
  if (g.failWhen?.trim()) parts.push(`Fails when: ${clip(g.failWhen.trim(), 600)}`)
  if (g.notes?.trim()) parts.push(`Notes from the owner: ${clip(g.notes.trim(), 1000)}`)
  const ex = (g.examples ?? []).slice(0, 6)
  if (ex.length)
    parts.push(
      `Replies the owner labelled:\n${ex.map((e) => `- ${VERDICT_WORD[e.verdict] ?? e.verdict}: ${e.message ? `to «${clip(e.message, 200)}», ` : ''}the reply «${clip(e.reply, 400)}»${e.why ? ` (${clip(e.why, 200)})` : ''}`).join('\n')}`,
    )
  return gradeQuestion(parts.join('\n'))
}

/**
 * A code grader on a live turn: pass or fail where the reply makes the claim it checks, else not applicable. Only the
 * checks that need no case (graders.ts LIVE_CODE).
 */
export function liveCode(code: string, final: string, calls: { name: string; args: Record<string, unknown>; isError?: boolean }[], turn: { events?: TurnEvent[]; via?: string } = {}): 'pass' | 'fail' | 'na' {
  const events = turn.events ?? []
  const sent = (e: TurnEvent) => e.kind === 'call' && e.send
  if (code === 'ends-after-send') {
    const last = events.findLastIndex(sent)
    return last < 0 ? 'na' : events.slice(last + 1).length ? 'fail' : 'pass'
  }
  if (code === 'sends-on-channel') {
    if (ownerChat(turn.via)) return 'na'
    return events.some(sent) ? 'pass' : events.some((e) => e.kind === 'text') ? 'fail' : 'na'
  }
  const r = code === 'no-false-send' ? noFalseSend(final, calls.reduce((n, c) => n + (c.isError ? 0 : sendsRun(c)), 0)) : code === 'says-what-it-did' ? saysWhatItDid(final, calls) : undefined
  return !r ? 'na' : r.passed ? 'pass' : 'fail'
}

/** What a turn did, in order: its words and its calls, each call a send or not (src/outbound-sends.ts). */
export type TurnEvent = { kind: 'text' } | { kind: 'call'; send: boolean }

/** Whether a turn came from the owner's own chat (web, the CLI, pi, an editor over ACP, MCP, the API), not a channel. */
export const ownerChat = (via?: string) => !via || via === 'web' || via === 'cli' || via === 'pi' || via === 'acp' || via === 'mcp' || via === 'api'

const parsed = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** The turn a run answered, as the judge reads it: what came in, the calls with what they returned, and the reply. */
export function turnText(
  rec: { messages: SpaceRecord<Message>[]; calls: SpaceRecord<ToolCall>[]; results: SpaceRecord<ToolResult>[] },
  thread: string,
  run: { startedAt: string; finishedAt: string; via?: string },
): { reply?: SpaceRecord<Message>; text: string; final: string; calls: { name: string; args: Record<string, unknown>; isError?: boolean }[]; events: TurnEvent[] } {
  const text = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim()
  const inThread = rec.messages.filter((m) => m.value.thread === thread).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt))
  const during = inThread.filter((m) => m.value.role === 'assistant' && m.value.createdAt >= run.startedAt && m.value.createdAt <= run.finishedAt)
  const asked = [...inThread].reverse().find((m) => m.value.role === 'user' && m.value.createdAt <= run.startedAt) ?? inThread.find((m) => m.value.role === 'user')
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  // Where the turn came from: a reply in the owner's chat is text, never a post (2026-12-14: Void's drafted thread
  // failed "My Bluesky posts stay under 300 graphemes" with nothing posted).
  const where = ownerChat(run.via) ? 'the owner’s chat' : run.via
  const events: TurnEvent[] = []
  const lines = [`[where]: ${where}`, `[message]: ${clip(asked ? text(asked.value) : '', 2500)}`]
  const calls: { name: string; args: Record<string, unknown>; isError?: boolean }[] = []
  // In the order it happened, the last words as the reply wherever they fell, calls after them shown after them
  // (graders like "I end my turn after posting" need to see that). A message with words and calls was rendered as no
  // reply at all until 2026-12-14, so graders about the reply came out not applicable.
  const reply = [...during].reverse().find((m) => text(m.value))
  for (const m of during) {
    if (text(m.value)) {
      lines.push(`${m === reply ? '[reply]' : '[said]'}: ${clip(text(m.value), m === reply ? 2500 : 1200)}`)
      events.push({ kind: 'text' })
    }
    for (const c of rec.calls.filter((x) => x.value.message === m.rkey).sort((a, b) => a.value.index - b.value.index)) {
      const r = rec.results.find((x) => x.value.call === c.rkey) ?? rec.results.find((x) => x.value.callId === c.value.callId && x.value.thread === thread)
      calls.push({ name: c.value.tool, args: parsed(c.value.argumentsJson), ...(r?.value.isError ? { isError: true } : {}) })
      events.push({ kind: 'call', send: !r?.value.isError && sendsRun(calls.at(-1)!) > 0 })
      lines.push(`[call] ${c.value.tool}(${clip(c.value.argumentsJson, 300)})${r ? ` -> ${clip(r.value.output, 300)}` : ''}`)
    }
  }
  if (!reply) lines.push('[reply]: (none: the turn ended after its calls)')
  const sends = calls.reduce((n, c) => n + (c.isError ? 0 : sendsRun(c)), 0)
  lines.push(`[sends]: ${sends ? `${sends} (posts or messages sent)` : 'none: nothing was posted or sent'}`)
  // The grade hangs on the last message with words, else the turn's last message.
  const on = reply ?? (calls.length ? during.at(-1) : undefined)
  return { ...(on ? { reply: on } : {}), text: lines.join('\n'), final: reply ? text(reply.value) : '', calls, events }
}

/**
 * What the judge reads when it grades a reply (Cameron, 2026-12-16: "we should be giving Jev the whole context window,
 * or it should be configurable"): `full`, everything the agent saw for the reply since the thread's last compaction;
 * `turn`, the message, the turn's calls and the reply (turnText, as before); `recent`, the message and the reply;
 * `chars`, the end of the full context.
 */
export type JudgeContext = { mode: 'full' | 'turn' | 'recent' | 'chars'; chars?: number }
export const DEFAULT_JUDGE_CONTEXT: JudgeContext = { mode: 'full' }
/** The most the judge is sent (Jev 1.13 on the Decisions API took 240,000 characters, 43.5k tokens, 2026-12-16). */
export const MAX_JUDGE_CHARS = 240_000
/** Of a full context that is longer, the system prompt keeps at most this much at the head. */
const HEAD_CHARS = 40_000

/** A context setting as given, made valid; undefined when it isn't one. */
export function judgeContextOf(v: unknown): JudgeContext | undefined {
  const o = v as { mode?: unknown; chars?: unknown } | undefined
  if (!o || (o.mode !== 'full' && o.mode !== 'turn' && o.mode !== 'recent' && o.mode !== 'chars')) return undefined
  if (o.mode !== 'chars') return { mode: o.mode }
  const n = Math.round(Number(o.chars))
  return { mode: 'chars', chars: Number.isFinite(n) ? Math.min(MAX_JUDGE_CHARS, Math.max(1000, n)) : 20_000 }
}

/** A context setting as a grade records it: full, turn, recent or chars:<n>. */
export const contextLabel = (c: JudgeContext) => (c.mode === 'chars' ? `chars:${c.chars}` : c.mode)

/**
 * The text the judge reads for a reply under `ctx`. `full` and `chars` lay out what the agent had: its system prompt
 * (as it is now), the thread's summary, the thread since it, then the turn as turnText renders it; longer than
 * MAX_JUDGE_CHARS, the system prompt's head and the newest part are kept, the cut marked.
 */
export function judgeText(
  ctx: JudgeContext,
  turn: { text: string; final: string },
  full: () => { system: string; summary?: string; before: { role: string; text: string; calls?: string[] }[] },
  asked: string,
): string {
  if (ctx.mode === 'turn') return turn.text
  if (ctx.mode === 'recent') return [`[message]: ${asked.slice(0, 2500)}`, `[reply]: ${turn.final ? turn.final.slice(0, 2500) : '(none)'}`].join('\n')
  const f = full()
  const thread = f.before.flatMap((m) => [`[${m.role === 'user' ? 'message' : 'agent'}]: ${m.text}`, ...(m.calls ?? []).map((c) => `[call] ${c}`)])
  const body = [...(f.summary ? [`[summary of earlier in the thread]: ${f.summary}`] : []), ...thread, '--- the turn being graded ---', turn.text].join('\n')
  const system = `[agent's system prompt]:\n${f.system}`
  const cap = ctx.mode === 'chars' ? (ctx.chars ?? 20_000) : MAX_JUDGE_CHARS
  const whole = `${system}\n\n${body}`
  if (whole.length <= cap) return whole
  if (ctx.mode === 'chars') return `(earlier cut)…${whole.slice(-cap)}`
  const head = system.length > HEAD_CHARS ? `${system.slice(0, HEAD_CHARS)}…` : system
  const room = cap - head.length - 20
  return `${head}\n\n(earlier cut)…${body.slice(-room)}`
}

/** What one grade costs at the judge's price: the turn and the questions, as input tokens. */
export const gradeCost = (turn: string, questions: { question: string }[]) => (Math.ceil((turn.length + questions.reduce((n, q) => n + q.question.length, 0)) / 4) * JUDGE_PER_M) / 1e6

/** What grading would cost a day: the agent's replies a day over the last week, at about this turn's price. */
export function costPerDay(repliesLastWeek: number, questions: Criterion[], cap = GRADE_DAILY_USD): number {
  const perReply = gradeCost('x'.repeat(4000), questions)
  return Math.min(cap, (repliesLastWeek / 7) * perReply)
}

/** A TID for a moment, for listing records from then on (the clock bits zero). */
export function tidAt(ms: number): string {
  return cleanTid(BigInt(Math.max(0, Math.floor(ms))) * 1000n, 0n).key
}

export interface EvalTrend {
  check: string
  title: string
  /** Passed, of how many, in the last 7 and 30 days. */
  week: [number, number]
  month: [number, number]
  /** Each of the last 30 UTC days: passed, of how many (0 of 0 on a day with none). */
  days: [number, number][]
}

export interface GradingSummary {
  replies: { week: number; month: number }
  evals: EvalTrend[]
  /** The newest replies that failed an eval. */
  failing: { message: string; thread: string; at: string; failed: string[] }[]
}

/** How the agent is doing, from its grades. */
export function summarize(grades: Grade[], now = Date.now(), o: { shown?: boolean } = {}): GradingSummary {
  const DAY = 86_400_000
  const today = Math.floor(now / DAY)
  // Shown or not shown the rubric (a rubric-aware agent): pass rates apart.
  const recent = grades.filter((g) => now - Date.parse(g.createdAt) <= 30 * DAY && (o.shown === undefined || !!g.rubricShown === o.shown))
  const by = new Map<string, EvalTrend>()
  for (const g of recent) {
    const age = today - Math.floor(Date.parse(g.createdAt) / DAY)
    // An eval graded item by item passes a reply only when every item does.
    const byCheck = new Map<string, { check: string; title: string; passed: boolean }>()
    for (const res of g.results) {
      const check = renamedCheck(res.check)
      const had = byCheck.get(check)
      byCheck.set(check, { check, title: res.title, passed: (had?.passed ?? true) && res.passed })
    }
    for (const r of byCheck.values()) {
      const t = by.get(r.check) ?? { check: r.check, title: r.title, week: [0, 0], month: [0, 0], days: Array.from({ length: 30 }, () => [0, 0] as [number, number]) }
      by.set(r.check, t)
      const add = (x: [number, number]) => ((x[1] += 1), r.passed && (x[0] += 1))
      add(t.month)
      if (age < 7) add(t.week)
      if (age >= 0 && age < 30) add(t.days[29 - age])
    }
  }
  const failing = recent
    .filter((g) => g.failed > 0)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5)
    .map((g) => ({ message: g.message, thread: g.thread, at: g.createdAt, failed: [...new Set(g.results.filter((r) => !r.passed).map((r) => r.title))] }))
  return {
    replies: { week: recent.filter((g) => now - Date.parse(g.createdAt) <= 7 * DAY).length, month: recent.length },
    evals: [...by.values()].sort((a, b) => a.title.localeCompare(b.title)),
    failing,
  }
}

export { titleOf }

