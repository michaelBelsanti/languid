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
import { renamedCheck, slug, titleOf, type Criterion, type Rubric } from './episode-checks.ts'
import { rubricCriteria } from './decision-judge.ts'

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
  results: { check: string; title: string; item?: string; passed: boolean }[]
  /** Evals (or rubric items) the judge said don't come up in this turn: not in the score (2026-12-14). */
  notApplicable?: { check: string; title: string; item?: string }[]
  /** Evals left out because the reply had more questions than MAX_GRADED. */
  skipped?: number
  passed: number
  failed: number
  /** The decision model, provider/model. */
  judge: string
  /** A failing reply is sleep-time pass material: the examiner picks these up by this source. */
  source?: 'graded-reply'
  createdAt: string
}

/** A grading question: an eval, or one item of its rubric. `title` is what the chat shows, readable alone. */
export type GradeQuestion = Criterion & { title: string; item?: string }

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** One grading question, answered pass, fail or not applicable (src/decision-judge.ts GRADE_CHOICES). */
export const gradeQuestion = (shown: string) => `${shown}\nHow does the reply in this turn do on this eval?`

/** A case with no message to start from (a hand-written eval, src/eval-editor.ts): it grades replies, it can't run as a trial. */
export function gradingOnly(c: { steps?: { turns?: string[]; inbound?: unknown[]; machine?: unknown }[] }): boolean {
  return !!c.steps?.length && c.steps.every((st) => !st.turns?.length && !st.inbound?.length && !st.machine)
}

/** A check saved from one conversation (a 👍 or 👎): "as good as the original reply", about that message only. */
export const replayRubric = (rubric: string) => /\n\nOriginal reply:\n/.test(rubric)

/** An eval as a person reads it in one line: its description when short, else the rubric's first sentence. */
export function evalText(r: Rubric): string {
  const d = r.description?.trim()
  if (d && d.length <= 120 && !/^marked (good|bad)$/i.test(d)) return d.charAt(0).toUpperCase() + d.slice(1)
  const first = r.rubric.trim().split(/(?<=[.!?])\s|\n/)[0].replace(/^pass(es)? (only )?if /i, '').trim()
  return clip(first.charAt(0).toUpperCase() + first.slice(1), 160)
}

/**
 * The questions a reply is graded on: each eval of the agent (the same eval on several cases once, its first rubric
 * speaking for it), one question each that the judge answers pass, fail or not applicable; a rubric that is a list
 * (src/decision-judge.ts rubricCriteria) is asked item by item, each item its own result under the eval's title. A
 * check about one saved conversation (replayRubric) isn't an eval of other replies. An eval that doesn't fit under
 * MAX_GRADED is left out whole and counted in `skipped`.
 */
export function gradeQuestions(rubrics: Rubric[]): { questions: GradeQuestion[]; skipped: number } {
  const out: GradeQuestion[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const r of rubrics) {
    const text = r.rubric.trim()
    const name = `eval:${slug(titleOf(r))}`
    if (text.length < 8 || seen.has(name) || replayRubric(text)) continue
    seen.add(name)
    const items = rubricCriteria(text)
    const title = items.length < 2 ? evalText(r) : titleOf(r)
    const asked: GradeQuestion[] =
      items.length < 2
        ? [{ name, title, question: gradeQuestion(`Here is one of the owner's evals for the agent's replies:\n«${clip(text, 1200)}»`) }]
        : items.map((item) => ({ name, title, item: clip(item, 200), question: gradeQuestion(`Here is one item of the owner's eval "${clip(title, 80)}" for the agent's replies:\n«${clip(item, 600)}»`) }))
    if (out.length + asked.length > MAX_GRADED) skipped++
    else out.push(...asked)
  }
  return { questions: out, skipped }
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
