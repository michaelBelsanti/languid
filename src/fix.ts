// Fixes from checks (docs/evals.md#fixes): once the examiner or the sleep-time pass has checks for a
// lesson, the cheapest fix is tried first: a few lines in the agent's instructions. The service runs the
// agent as it is and with the new lines on the lesson's held-out test cases and a regression suite, and
// proposes the edit in the owner's Inbox only when it beats the current instructions by more than the
// noise and breaks nothing the suite covers. Approving applies it; it can be undone in one go.
//
// Model calls are injected (Ask), so the tests run without a model.

import { jsonIn, type Ask } from './examiner.ts'

/** An instruction fix, as the ai.languid.eval.fix record keeps it. */
export interface Fix {
  /** The cases the checks came from (a 👎's key, or a sleep pass's item). */
  sources: string[]
  checks: { id: string; description: string }[]
  kind: 'append' | 'revert'
  /** The lines added (append) or taken out (revert). */
  lines: string[]
  before: string
  after: string
  baselineRun?: string
  candidateRun?: string
  scores?: Scores
  status: 'testing' | 'proposed' | 'applied' | 'declined' | 'rejected' | 'failed' | 'reverted'
  why?: string
  request?: string
  /** The instructions history record the applied fix wrote. */
  version?: string
  costUsdMicros?: number
  createdAt: string
}

export interface Arm {
  /** Held-out trials that passed, of those that ran. */
  heldout: { passed: number; trials: number }
  /** Regression trials that passed, of those that ran. */
  regression: { passed: number; trials: number }
}
export interface Scores {
  before: Arm
  after: Arm
  /** The noise margin in thousandths (records take no floats). */
  marginPermille: number
}

const DRAFT_SYSTEM = `You write the smallest edit to an AI agent's instructions that makes its replies meet some checks. Answer with 1 to 3 short lines to add, each a plain rule in the imperative ("Ask at most one question per reply."), no headings or bullets, nothing the instructions already say. Prefer concrete limits taken from the checks.
Answer with JSON only: {"lines": ["...", ...]}`

/** Lines to add to `instructions` so replies meet `checks`, as a model drafts them; empty if it has none. */
export async function draftLines(ask: Ask, instructions: string, checks: { id: string; description: string }[]): Promise<string[]> {
  const user = `Checks the replies must meet:\n${checks.map((c) => `- ${c.description}`).join('\n')}\n\nThe agent's instructions now:\n${instructions.slice(0, 12_000)}`
  const raw = (jsonIn(await ask(DRAFT_SYSTEM, user)) as { lines?: unknown }).lines
  const lines = (Array.isArray(raw) ? raw : []).filter((l): l is string => typeof l === 'string').map((l) => l.replace(/^[-*•]\s*/, '').replace(/\s+/g, ' ').trim()).filter((l) => l.length > 3 && l.length <= 300)
  return [...new Set(lines)].filter((l) => !present(instructions, l)).slice(0, 3)
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
/** Whether the instructions already hold the line (ignoring case and spacing). */
export const present = (instructions: string, line: string) => norm(instructions).includes(norm(line))

/** The instructions with lines added at the end, after a blank line. */
export function appendLines(instructions: string, lines: string[]): string {
  const add = lines.filter((l) => !present(instructions, l))
  if (!add.length) return instructions
  return `${instructions.replace(/\s+$/, '')}\n\n${add.join('\n')}`
}

/** The instructions without the lines a fix added (for a revert); other text is left alone. */
export function removeLines(instructions: string, lines: string[]): string {
  const drop = new Set(lines.map(norm))
  return instructions
    .split('\n')
    .filter((l) => !drop.has(norm(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s+$/, '')
}

const rate = (x: { passed: number; trials: number }) => (x.trials ? x.passed / x.trials : 0)

/**
 * The noise margin for two pass rates over n trials each: about 1.64 standard errors of their
 * difference (one-sided, 95%), and never under ten points.
 */
export function noiseMargin(a: { passed: number; trials: number }, b: { passed: number; trials: number }): number {
  const pa = rate(a)
  const pb = rate(b)
  const se = Math.sqrt((a.trials ? (pa * (1 - pa)) / a.trials : 0.25) + (b.trials ? (pb * (1 - pb)) / b.trials : 0.25))
  return Math.max(0.1, 1.64 * se)
}

/** Whether the candidate earns a proposal: held-out better by more than the noise, regression no worse. */
export function verdict(before: Arm, after: Arm): { propose: boolean; why: string; margin: number } {
  const margin = noiseMargin(before.heldout, after.heldout)
  const gain = rate(after.heldout) - rate(before.heldout)
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const held = `held-out ${pct(rate(before.heldout))} → ${pct(rate(after.heldout))}`
  const reg = `regression ${before.regression.passed}/${before.regression.trials} → ${after.regression.passed}/${after.regression.trials}`
  if (!before.heldout.trials || !after.heldout.trials) return { propose: false, why: 'no held-out trials ran', margin }
  if (gain <= margin) return { propose: false, why: `${held}, within the noise (${pct(margin)})`, margin }
  if (rate(after.regression) < rate(before.regression)) return { propose: false, why: `${held}, but ${reg}`, margin }
  return { propose: true, why: `${held}, ${reg}`, margin }
}

/** Tally an eval run's results into an arm: trials of held-out cases and of the rest. Errored trials don't count. */
export function tally(results: { case: { uri: string }; passed: boolean; status: string }[], heldout: Set<string>): Arm {
  const arm: Arm = { heldout: { passed: 0, trials: 0 }, regression: { passed: 0, trials: 0 } }
  for (const r of results) {
    if (r.status === 'error') continue
    const side = heldout.has(r.case.uri) ? arm.heldout : arm.regression
    side.trials++
    if (r.passed) side.passed++
  }
  return arm
}

type Trial = { case: { uri: string }; passed: boolean; status: string; transcript?: { role: string; text: string }[] }

/** One held-out test that failed before the fix and passes with it: the agent's last reply each time, clipped. */
export function example(before: Trial[], after: Trial[], heldout: Set<string>, max = 280): { before: string; after: string } | undefined {
  const reply = (t: Trial) => (t.transcript ?? []).filter((e) => e.role === 'assistant' && e.text.trim()).at(-1)?.text.trim()
  const clipTo = (s: string) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
  for (const a of after) {
    if (!heldout.has(a.case.uri) || !a.passed) continue
    const b = before.find((x) => x.case.uri === a.case.uri && !x.passed && x.status === 'completed')
    const was = b && reply(b)
    const now = reply(a)
    if (was && now) return { before: clipTo(was), after: clipTo(now) }
  }
  return undefined
}

/** A fix already made for these sources that's still in play (proposed or applied): don't propose it again. */
export function standing<T extends { value: Pick<Fix, 'sources' | 'status' | 'kind'> }>(fixes: T[], sources: string[]): T | undefined {
  const want = new Set(sources)
  return fixes.find((f) => f.value.kind === 'append' && (f.value.status === 'proposed' || f.value.status === 'applied') && f.value.sources.some((s) => want.has(s)))
}
