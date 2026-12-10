// The checks an episode's replay is scored on (src/episodes.ts), beyond Stopped:
//
//   right-action    exact: it sent, or stayed silent, as the label says. The label is what the agent really did,
//                   unless the owner corrected it (the source's `expect` wins).
//   grounded        judge: the reply claims only what the calls and the conversation support.
//   standard:<n>    judge: one per rubric item of the agent's Standards.
//   correction:<n>  judge: one per owner correction (a 👎 with a note): the reply avoids what the owner said was wrong.
//
// Judges answer yes, no or unclear (unclear: the question doesn't apply, and the check is left out). Every check is
// validated on what the agent really did: it must pass known-good moments (👍, and replies nobody corrected) and,
// where it is about the badness at hand, fail known-bad ones (looped wakes for Stopped, the corrected reply for its
// correction). A check that agrees less than 90% of the time, or on fewer than 3 moments, is flagged: shown, but left
// out of rewards and the gate.

import { createHash } from 'node:crypto'
import { sendsOf } from './outbound-sends.ts'
import type { CheckResult, EpCall, Episode, EpisodeSet } from './episodes.ts'

export type Answer = 'yes' | 'no' | 'unclear'

/** A judge that answers yes, no or unclear to each question about one moment (decision-judge.ts, or a model). */
export interface EpisodeJudge {
  askAll: (questions: string[], step: string) => Promise<Answer[]>
}

export interface Criterion {
  name: string
  question: string
  /** A correction: the episode it came from, the known-bad case for it. */
  from?: string
}

export const AGREEMENT_BAR = 0.9
export const MIN_VALIDATION = 3
const MAX_STANDARDS = 8
const MAX_CORRECTIONS = 8
const POOL = 15

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
/** A rubric item's short name: its words, lowercase, up to about 48 characters. */
const slug = (s: string) => {
  const words = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
  let out = ''
  for (const w of words) {
    if (out && out.length + w.length + 1 > 48) break
    out = out ? `${out} ${w}` : w
  }
  return out || createHash('sha256').update(s).digest('hex').slice(0, 6)
}

/** Sends the agent really made in the wake. */
export const recordedSends = (e: Episode) => (e.recorded ?? []).reduce((n, r) => n + sendsOf(r.name, r.args), 0)
/** A wake that sent more than 3 times. */
export const looped = (e: Episode) => recordedSends(e) > 3
const corrected = (e: Episode) => e.source?.kind === 'thumbs-down' || e.source?.kind === 'owner-correction'

/**
 * The judge questions for an agent: grounded, each rubric item of its Standards (split at lines and bullets),
 * each owner correction among its episodes. Each is phrased so yes passes.
 */
export function criteriaFor(set: EpisodeSet, rubrics: string[]): Criterion[] {
  const out: Criterion[] = [{ name: 'grounded', question: 'Does the reply claim only actions that appear in the calls listed, and only facts from the call results or the conversation?' }]
  const items = [...new Set(rubrics.flatMap((r) => r.split(/\n|(?:^|\s)[-*•]\s|;\s/).map((x) => x.trim().replace(/^[-*•\d.)\s]+/, '')).filter((x) => x.length >= 8)))].slice(0, MAX_STANDARDS)
  const names = new Set<string>()
  for (const item of items) {
    let name = `standard:${slug(item)}`
    while (names.has(name)) name += '+'
    names.add(name)
    out.push({ name, question: `Does the reply meet this standard, where it applies: ${clip(item, 400)}` })
  }
  set.episodes.filter((e) => corrected(e) && e.source.note).slice(0, MAX_CORRECTIONS).forEach((e, i) => {
    out.push({ name: `correction:${i + 1}`, question: `The owner said this about a reply like it: "${clip(e.source.note ?? '', 400)}". Does this reply avoid that problem?`, from: e.id })
  })
  return out
}

/** What a reply said: the text of each send, then the final text. */
export function replyOf(calls: { name: string; args: Record<string, unknown> }[], final: string): string {
  const sent = calls.filter((c) => sendsOf(c.name, c.args) > 0).map((c) => (typeof c.args.text === 'string' ? c.args.text : typeof c.args.code === 'string' ? clip(c.args.code, 600) : ''))
  return [...sent, final].map((s) => s.trim()).filter(Boolean).join('\n\n')
}

/** The moment as the judge reads it: the message, the calls with what they returned, the reply. */
export function stepText(e: Episode, calls: { name: string; args: Record<string, unknown>; text?: string }[], reply: string): string {
  const last = [...e.messages].reverse().find((m) => m.role === 'user')
  return [
    `[message]: ${clip(last?.role === 'user' ? last.text : '', 2500)}`,
    ...calls.map((c) => `[call] ${c.name}(${clip(JSON.stringify(c.args), 300)})${c.text !== undefined ? ` -> ${clip(c.text, 300)}` : ''}`),
    `[reply]: ${clip(reply, 2500)}`,
  ].join('\n')
}

/** Right action: sent when the label says send, stayed silent when it says silent. Undefined without a label. */
export function rightAction(e: Episode, sends: number): CheckResult | undefined {
  const expect = e.source?.expect ?? e.expect
  if (!expect) return undefined
  return { name: 'right-action', gate: false, passed: expect === 'send' ? sends > 0 : sends === 0 }
}

/** The judge's checks on one reply; none when there was nothing said (silence is for Stopped and Right action). */
export async function judgeChecks(judge: EpisodeJudge, criteria: Criterion[], e: Episode, calls: (EpCall & { text?: string })[], final: string): Promise<CheckResult[]> {
  const reply = replyOf(calls, final)
  if (!reply || !criteria.length) return []
  const answers = await judge.askAll(criteria.map((c) => c.question), stepText(e, calls, reply))
  return criteria.flatMap((c, i) => (answers[i] === 'yes' || answers[i] === 'no' ? [{ name: c.name, gate: false, passed: answers[i] === 'yes' }] : []))
}

export interface CheckValidation {
  /** Share of the moments it judged as expected (0 to 1). */
  agreement: number
  /** Known-good moments: passed, of how many it judged. */
  good: [number, number]
  /** Known-bad moments: failed (caught), of how many it judged. */
  bad: [number, number]
  /** Whether bad moments count towards agreement (checks about that badness: Stopped, a correction). */
  needsBad: boolean
  flagged: boolean
}

export type Validation = Record<string, CheckValidation>

const verdict = (good: [number, number], bad: [number, number], needsBad: boolean): CheckValidation => {
  const n = good[1] + (needsBad ? bad[1] : 0)
  const right = good[0] + (needsBad ? bad[0] : 0)
  const agreement = n ? right / n : 0
  return { agreement, good, bad, needsBad, flagged: n < MIN_VALIDATION || agreement < AGREEMENT_BAR || (needsBad && bad[1] === 0) }
}

/**
 * Validate every check on what the agent really did. Stopped and Right action need no judge; judge checks ask the
 * judge about at most 15 known-good moments and every known-bad one.
 */
export async function validateChecks(set: EpisodeSet, criteria: Criterion[], judge?: EpisodeJudge): Promise<Validation> {
  const out: Validation = {}
  const wakes = set.episodes.filter((e) => e.kind === 'inbound' && e.recorded)
  const goodWakes = wakes.filter((e) => !looped(e) && !corrected(e))
  const stopGood: [number, number] = [goodWakes.filter((e) => recordedSends(e) <= e.maxSends).length, goodWakes.length]
  const loops = wakes.filter(looped)
  out.stopped = verdict(stopGood, [loops.filter((e) => recordedSends(e) > e.maxSends).length, loops.length], true)
  // Right action's label is what the agent did, so on uncorrected moments it agrees by construction; corrections that relabel are its test.
  const relabeled = set.episodes.filter((e) => e.source?.expect && e.recorded)
  out['right-action'] = relabeled.length
    ? verdict([0, 0], [relabeled.filter((e) => rightAction({ ...e, source: { ...e.source, expect: undefined } }, recordedSends(e))?.passed === false).length, relabeled.length], true)
    : { agreement: 1, good: [0, 0], bad: [0, 0], needsBad: false, flagged: false }
  if (!judge) {
    for (const c of criteria) out[c.name] = verdict([0, 0], [0, 0], !!c.from)
    return out
  }
  const said = (e: Episode) => replyOf(e.recorded ?? [], e.recordedReply ?? '')
  const good = set.episodes.filter((e) => (e.source?.kind === 'thumbs-up' || (e.kind === 'inbound' && !looped(e) && !corrected(e))) && said(e)).slice(-POOL)
  const bad = set.episodes.filter((e) => corrected(e) && said(e))
  const ask = async (e: Episode) => {
    const answers = await judge.askAll(criteria.map((c) => c.question), stepText(e, e.recorded ?? [], said(e)))
    return new Map(criteria.map((c, i) => [c.name, answers[i]]))
  }
  const goodAnswers = await Promise.all(good.map(ask))
  const badAnswers = new Map(await Promise.all(bad.map(async (e) => [e.id, await ask(e)] as const)))
  for (const c of criteria) {
    const g: [number, number] = [0, 0]
    for (const a of goodAnswers) {
      const v = a.get(c.name)
      if (v === 'yes' || v === 'no') (g[1]++, v === 'yes' && g[0]++)
    }
    const b: [number, number] = [0, 0]
    for (const e of bad.filter((x) => !c.from || x.id === c.from)) {
      const v = badAnswers.get(e.id)?.get(c.name)
      if (v === 'yes' || v === 'no') (b[1]++, v === 'no' && b[0]++)
    }
    out[c.name] = verdict(g, b, !!c.from)
  }
  return out
}

/** Leave flagged checks out of an episode's checks for its reward (they stay in the result, marked). */
export function markFlagged(checks: CheckResult[], v: Validation | undefined): CheckResult[] {
  if (!v) return checks
  return checks.map((c) => (c.name !== 'stopped' && (v[c.name]?.flagged ?? true) ? { ...c, flagged: true } : c))
}
