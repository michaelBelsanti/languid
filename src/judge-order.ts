// Order stability for judges: ask the same questions about the same step again with the questions (and, for grading,
// the answer choices) in another order, and count how often a verdict flips. A judge whose verdict depends on where a
// criterion sits in the list, or whether "pass" is offered first or last, is measuring position, not the reply. Small
// decision models are known to lean on the first or last option; this measures it per judge and per question.
//
// Pure: `ask` is the judge (a DecisionJudge's askAll or grade). Used by check validation (src/episode-checks.ts, every
// judged check's validation probes a few moments) and `ai.languid.eval.checkOrder` (a grader's recent replies).

import { GRADE_CHOICES, type GradeAnswer } from './decision-judge.ts'

/** A verdict is clear when it's one of these: unclear answers are counted apart, never as flips. */
const CLEAR = new Set(['yes', 'no', 'pass', 'fail', 'na'])

/** More than this share of comparisons flipping, and the judge is order-unstable for that question (or overall). */
export const ORDER_FLIP_BAR = 0.1
/** Fewer comparisons than this, and a rate says nothing: not flagged. */
export const ORDER_MIN_COMPARED = 4

/** A seeded shuffle (mulberry32), so a probe is the same every time it's run on the same input. */
export function shuffled<T>(xs: readonly T[], seed: number): T[] {
  let a = seed >>> 0
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/**
 * The orders a probe asks in, after the original: reversed first (the strongest test of a first-or-last lean), then
 * seeded shuffles. Each is a permutation of indexes; one that equals an earlier one is skipped.
 */
export function ordersFor(n: number, rounds: number, seed = 1): number[][] {
  const id = Array.from({ length: n }, (_, i) => i)
  const out: number[][] = []
  const seen = new Set([id.join(',')])
  const add = (p: number[]) => {
    const k = p.join(',')
    if (!seen.has(k)) (seen.add(k), out.push(p))
  }
  add([...id].reverse())
  for (let r = 0; out.length < rounds && r < rounds * 4; r++) add(shuffled(id, seed + r))
  return out.slice(0, rounds)
}

/** The grading choices in another order: same keys and words, the first offered last. */
export function choicesInOrder(order: number[]): Record<keyof typeof GRADE_CHOICES, string> {
  const entries = Object.entries(GRADE_CHOICES) as [keyof typeof GRADE_CHOICES, string][]
  return Object.fromEntries(order.map((i) => entries[i]!)) as Record<keyof typeof GRADE_CHOICES, string>
}

export interface OrderProbe {
  /** What the judge reads. */
  step: string
  /** The questions, in their own order. */
  questions: string[]
  /** For reports: which moment or reply. */
  label?: string
}

/** One reordered ask: the questions in `order` (indexes into the probe's questions), and the choices in `choices` if any. */
export type OrderedAsk = (questions: string[], step: string, o: { choices?: number[] }) => Promise<string[]>

export interface QuestionOrder {
  question: string
  compared: number
  flips: number
  /** The first flip, for the report: the answer in the original order and in the order that changed it. */
  example?: { label?: string; was: string; now: string; order: number[] }
}

export interface OrderReport {
  /** Requests made, the originals included. */
  asked: number
  /** Answers compared with the original's (both clear). */
  compared: number
  flips: number
  /** Answers left out because one side was unclear. */
  unclear: number
  /** flips / compared, 0 when nothing was compared. */
  rate: number
  byQuestion: QuestionOrder[]
  /** More than ORDER_FLIP_BAR of at least ORDER_MIN_COMPARED comparisons flipped, overall or for one question. */
  unstable: boolean
  /** Whether choices were reordered too (grading), or only questions. */
  choices: boolean
}

/**
 * Ask each probe in its own order, then `rounds` more times in other orders (questions reordered; with `choices`, the
 * grading choices too, each round a different order), and compare each question's answer with the original's.
 * A failed request leaves its answers unclear, counted apart. A probe with one question is reordered only by choices.
 */
export async function probeOrder(ask: OrderedAsk, probes: OrderProbe[], o: { rounds?: number; choices?: boolean; seed?: number } = {}): Promise<OrderReport> {
  const rounds = o.rounds ?? 2
  const nChoices = Object.keys(GRADE_CHOICES).length
  const byText = new Map<string, QuestionOrder>()
  const of = (q: string) => byText.get(q) ?? byText.set(q, { question: q, compared: 0, flips: 0 }).get(q)!
  let asked = 0
  let unclear = 0
  const safe = async (qs: string[], step: string, choices?: number[]) => {
    asked++
    return ask(qs, step, choices ? { choices } : {}).catch(() => qs.map(() => 'unclear'))
  }
  for (const [n, p] of probes.entries()) {
    if (!p.questions.length) continue
    const base = await safe(p.questions, p.step)
    const qOrders = p.questions.length > 1 ? ordersFor(p.questions.length, rounds, (o.seed ?? 1) + n * 31) : []
    const cOrders = o.choices ? ordersFor(nChoices, rounds, (o.seed ?? 1) + n * 31 + 7) : []
    const total = Math.max(qOrders.length, cOrders.length)
    for (let r = 0; r < total; r++) {
      const order = qOrders[r] ?? p.questions.map((_, i) => i)
      const choices = cOrders[r]
      const got = await safe(order.map((i) => p.questions[i]!), p.step, choices)
      order.forEach((qi, k) => {
        const was = base[qi]
        const now = got[k]
        if (!was || !now || !CLEAR.has(was) || !CLEAR.has(now)) return void unclear++
        const s = of(p.questions[qi]!)
        s.compared++
        if (was !== now) {
          s.flips++
          s.example ??= { ...(p.label ? { label: p.label } : {}), was, now, order }
        }
      })
    }
  }
  const byQuestion = [...byText.values()].sort((a, b) => b.flips / (b.compared || 1) - a.flips / (a.compared || 1))
  const compared = byQuestion.reduce((n, q) => n + q.compared, 0)
  const flips = byQuestion.reduce((n, q) => n + q.flips, 0)
  const rate = compared ? flips / compared : 0
  const unstable = (compared >= ORDER_MIN_COMPARED && rate > ORDER_FLIP_BAR) || byQuestion.some((q) => q.compared >= ORDER_MIN_COMPARED && q.flips / q.compared > ORDER_FLIP_BAR)
  return { asked, compared, flips, unclear, rate, byQuestion, unstable, choices: !!o.choices }
}

/** A grading judge (DecisionJudge.grade) as an OrderedAsk: choices reordered by index into GRADE_CHOICES. */
export const gradeAsk =
  (grade: (questions: string[], step: string, o?: { maxChars?: number; choices?: Record<keyof typeof GRADE_CHOICES, string> }) => Promise<GradeAnswer[]>, maxChars?: number): OrderedAsk =>
  (questions, step, o) =>
    grade(questions, step, { ...(maxChars ? { maxChars } : {}), ...(o.choices ? { choices: choicesInOrder(o.choices) } : {}) })

/** A yes/no judge (DecisionJudge.askAll, EpisodeJudge.askAll) as an OrderedAsk: only the questions can be reordered. */
export const yesNoAsk =
  (askAll: (questions: string[], step: string) => Promise<string[]>): OrderedAsk =>
  (questions, step) =>
    askAll(questions, step)

/** One line for a report: "3 of 40 answers flipped (8%) …". */
export function orderLine(r: OrderReport): string {
  if (!r.compared) return `nothing compared (${r.unclear} unclear answers)`
  const pct = Math.round(r.rate * 100)
  const worst = r.byQuestion.find((q) => q.flips)
  return `${r.flips} of ${r.compared} answers flipped (${pct}%) when the ${r.choices ? 'questions and choices were' : 'questions were'} reordered${r.unstable ? ': order-unstable' : ''}${worst ? `; most: “${worst.question.length > 80 ? `${worst.question.slice(0, 79)}…` : worst.question}” ${worst.flips} of ${worst.compared}` : ''}`
}
