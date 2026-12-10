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
import { criteriaFor, renamedCheck, titleOf, type Criterion, type Rubric } from './episode-checks.ts'

/** What grading may spend for one agent in a UTC day, in US dollars, unless the owner says otherwise. */
export const GRADE_DAILY_USD = 0.1
/** A decision judge's price per million input tokens, as billed (auto-approve.ts PRICE_PER_M_INPUT plus 5%). */
const JUDGE_PER_M = 0.042 * 1.05
/** The most evals one reply is graded on. */
export const MAX_GRADED = 12

/** ai.languid.eval.grade: one reply, graded. */
export interface Grade {
  /** The reply's message record. */
  message: string
  thread: string
  /** Where the turn came from (web, discord, colibri…), as the run said. */
  via?: string
  /** Each eval: its key, title, and the judge's answer (unclear ones are left out). */
  results: { check: string; title: string; passed: boolean }[]
  passed: number
  failed: number
  /** The decision model, provider/model. */
  judge: string
  /** A failing reply is sleep-time pass material: the examiner picks these up by this source. */
  source?: 'graded-reply'
  createdAt: string
}

/** The evals a reply is graded on: each judge check of the agent's evals, one question each. */
export function gradeQuestions(rubrics: Rubric[]): Criterion[] {
  return criteriaFor({ contexts: {}, episodes: [] }, rubrics)
    .filter((c) => c.name.startsWith('eval:'))
    .slice(0, MAX_GRADED)
}

/** The turn a run answered, as the judge reads it: what came in, the calls with what they returned, and the reply. */
export function turnText(
  rec: { messages: SpaceRecord<Message>[]; calls: SpaceRecord<ToolCall>[]; results: SpaceRecord<ToolResult>[] },
  thread: string,
  run: { startedAt: string; finishedAt: string },
): { reply?: SpaceRecord<Message>; text: string } {
  const text = (m: Message) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim()
  const inThread = rec.messages.filter((m) => m.value.thread === thread).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt))
  const during = inThread.filter((m) => m.value.role === 'assistant' && m.value.createdAt >= run.startedAt && m.value.createdAt <= run.finishedAt)
  const reply = [...during].reverse().find((m) => text(m.value))
  const asked = [...inThread].reverse().find((m) => m.value.role === 'user' && m.value.createdAt <= run.startedAt) ?? inThread.find((m) => m.value.role === 'user')
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  const lines = [`[message]: ${clip(asked ? text(asked.value) : '', 2500)}`]
  for (const m of during) {
    for (const c of rec.calls.filter((x) => x.value.message === m.rkey).sort((a, b) => a.value.index - b.value.index)) {
      const r = rec.results.find((x) => x.value.call === c.rkey) ?? rec.results.find((x) => x.value.callId === c.value.callId && x.value.thread === thread)
      lines.push(`[call] ${c.value.tool}(${clip(c.value.argumentsJson, 300)})${r ? ` -> ${clip(r.value.output, 300)}` : ''}`)
    }
  }
  lines.push(`[reply]: ${clip(reply ? text(reply.value) : '', 2500)}`)
  return { ...(reply ? { reply } : {}), text: lines.join('\n') }
}

/** What one grade costs at the judge's price: the turn and the questions, as input tokens. */
export const gradeCost = (turn: string, questions: Criterion[]) => (Math.ceil((turn.length + questions.reduce((n, q) => n + q.question.length, 0)) / 4) * JUDGE_PER_M) / 1e6

/** What grading would cost a day: the agent's replies a day over the last week, at about this turn's price. */
export function costPerDay(repliesLastWeek: number, questions: Criterion[], cap = GRADE_DAILY_USD): number {
  const perReply = gradeCost('x'.repeat(4000), questions)
  return Math.min(cap, (repliesLastWeek / 7) * perReply)
}

/** A TID for a moment, for listing records from then on (the clock bits zero). */
export function tidAt(ms: number): string {
  const S32 = '234567abcdefghijklmnopqrstuvwxyz'
  let n = BigInt(Math.max(0, ms)) * 1000n << 10n
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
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
export function summarize(grades: Grade[], now = Date.now()): GradingSummary {
  const DAY = 86_400_000
  const today = Math.floor(now / DAY)
  const recent = grades.filter((g) => now - Date.parse(g.createdAt) <= 30 * DAY)
  const by = new Map<string, EvalTrend>()
  for (const g of recent) {
    const age = today - Math.floor(Date.parse(g.createdAt) / DAY)
    for (const res of g.results) {
      const r = { ...res, check: renamedCheck(res.check) }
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
    .map((g) => ({ message: g.message, thread: g.thread, at: g.createdAt, failed: g.results.filter((r) => !r.passed).map((r) => r.title) }))
  return {
    replies: { week: recent.filter((g) => now - Date.parse(g.createdAt) <= 7 * DAY).length, month: recent.length },
    evals: [...by.values()].sort((a, b) => a.title.localeCompare(b.title)),
    failing,
  }
}

export { titleOf }
