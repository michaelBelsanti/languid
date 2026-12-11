// A 👎 becomes a training case (Cameron, 2026-12-11: "a 👎 becomes a training case", for any agent). Soon after an owner
// marks a reply bad (with or without a note), a durable job (server.ts caseFromFeedback, train-jobs kind `feedback`)
// turns the moment into a case kept in the agent's holdout space as an episode set of its own (key feedback-<message>):
//
//   held out   the 👎 moment itself, replayed and scored at every evaluation, never trained on;
//   checks     exact ones from what the agent did (an identical call made again and again: `repeats`), code ones from
//              the owner's words (a count, phrases to avoid), and a judge question where code can't decide. Each is kept
//              only if it fails the 👎'd reply and passes a fixed one; validation then holds it to 90% on known-good and
//              known-bad moments (episode-checks.ts validateChecks), like every other check;
//   training   practice messages in the same conversation (the examiner's, modelled on the owner's own messages): as
//              episodes to replay in training, and, where a fixed reply was written and passed the checks, as SFT
//              examples (the history dataset takes them) and preference pairs (fixed over a reply broken on purpose).
//
// The model calls are injected (Ask, Judge), so the tests run without a model.

import { createHash } from 'node:crypto'
import type { Atif } from './atif-chat.ts'
import { toChat, type ChatMessage } from './atif-chat.ts'
import type { AtifTrajectory } from './atif.ts'
import { canon, codePasses, personaOf, rewritePrompt, stepText, type CodeCheck, type Criterion, type EpisodeJudge, passed } from './episode-checks.ts'
import type { EpContext, Episode, EpisodeSet } from './episodes.ts'
import { episodesFrom } from './episodes.ts'
import { CRITERIA_SYSTEM, jsonIn, parseCriteria, type Criterion as ExamCriterion } from './examiner.ts'
import { sendsOf } from './outbound-sends.ts'

/** The most one 👎's case may spend on model calls (the judge's yes/no answers aside). */
export const CASE_COST_CAP = 0.5
/** Practice messages written per case. */
export const PRACTICE = 4
/** An identical call (same tool, same arguments) made more often than this in one wake is a loop. */
export const MAX_REPEATS = 2

/** One check of a case, and how it did on the 👎'd reply and the fixed one. */
export interface CaseCheck {
  name: string
  title: string
  kind: 'exact' | 'code' | 'judge'
  /** Failed the 👎'd reply / passed the fixed one. */
  bad?: boolean
  fixed?: boolean
  kept: boolean
  why: string
}

/** A 👎 as a case: where it came from, its checks, and what it gives training. Kept in its episode set's blob. */
export interface FeedbackCase {
  /** The saved 👎 (an ai.languid.eval.case in the holdout space): its key and URI. */
  case: string
  uri: string
  thread: string
  /** The 👎'd reply's message record key. */
  message: string
  /** The owner's note, or what the examiner read as wrong when there was none (`inferred`). */
  note: string
  inferred?: boolean
  /** When the owner marked it. */
  markedAt?: string
  /** Found by the nightly sleep pass (src/sleep.ts) in the owner's reactions, not a 👎: the pass's key. */
  pass?: string
  /** The held-out episode (the 👎 moment). */
  heldOut: string
  checks: CaseCheck[]
  /** The kept checks as the gate asks them (episode-checks.ts Criterion). */
  criteria: Criterion[]
  /** Existing exact checks the 👎'd moment already fails (stopped, no-false-send...): they gate it already. */
  caughtBy: string[]
  /** The 👎'd reply fixed (what the checks were tried on). Never trained on: it answers the held-out moment. */
  fixed: string
  /** Practice: a message in the same conversation, its episode, and a fixed reply where one passed the checks. */
  practice: { episode: string; message: string; reply?: string; rejected?: string }[]
  costUsd: number
  createdAt: string
}

/** A case's practice examples, in the trainer's format, carried in the set's blob. */
export interface CaseExample {
  messages: ChatMessage[]
  tools: unknown[]
  thread: string
  case: string
}

/** A feedback episode set: the usual set, with its case and its training examples. */
export type FeedbackSet = EpisodeSet

export const setKey = (message: string) => `feedback-${message}`.slice(0, 500)
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16)
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'check'

/** The most times one identical call (tool and arguments) was made. */
export function maxRepeats(calls: { name: string; args: unknown }[]): number {
  const n = new Map<string, number>()
  for (const c of calls) {
    const k = `${c.name} ${canon(c.args)}`
    n.set(k, (n.get(k) ?? 0) + 1)
  }
  return Math.max(0, ...n.values())
}

/** The calls with every identical repeat taken out: what the fixed moment did. */
export const withoutRepeats = <T extends { name: string; args: unknown }>(calls: T[]): T[] => {
  const seen = new Set<string>()
  return calls.filter((c) => {
    const k = `${c.name} ${canon(c.args)}`
    return seen.has(k) ? false : (seen.add(k), true)
  })
}

/** The 👎'd trajectory with the mark on its reply, as an export of a case in the agent's own space would carry it. */
export function marked(t: AtifTrajectory, message: string, mark: { uri: string; note?: string }): AtifTrajectory {
  let found = false
  const steps = t.steps.map((s) => {
    if (s.source !== 'agent' || !String(s.extra?.record ?? '').endsWith(`/${message}`)) return s
    found = true
    const extra = (s.extra ?? {}) as Record<string, unknown>
    const outcome = (extra.outcome ?? {}) as Record<string, unknown>
    return { ...s, extra: { ...extra, outcome: { ...outcome, saved_as_eval: [{ record: mark.uri, verdict: 'bad', ...(mark.note ? { note: mark.note } : {}) }] } } }
  })
  if (!found) throw new Error(`the marked reply (${message}) isn't in the thread's trace`)
  return { ...t, steps }
}

/** The held-out 👎 moment of a thread: the inbound episode carrying the mark. */
export function heldOutOf(t: AtifTrajectory, thread: string, message: string, mark: { uri: string; note?: string }): { contexts: Record<string, EpContext>; episode: Episode } {
  const got = episodesFrom(marked(t, message, mark), { thread })
  const episode = got.episodes.find((e) => e.kind === 'inbound' && e.source.kind === 'thumbs-down' && e.source.ref === mark.uri)
  if (!episode) throw new Error('the marked reply answers no message, so there is no moment to hold out')
  return { contexts: { [episode.context]: got.contexts[episode.context] }, episode: { ...episode, holdout: true } }
}

/** An examiner criterion as the gate asks it: code where it can be, else a judge question about the breach. */
export function asCriterion(c: ExamCriterion, message: string): Criterion {
  const name = `case:${message.slice(-13)}:${slug(c.id)}`
  if (c.kind === 'max') return { name, title: clip(c.description, 60), question: c.description, code: { kind: 'max', measure: c.measure, max: c.max } }
  if (c.kind === 'avoid') return { name, title: clip(c.description, 60), question: c.description, code: { kind: 'avoid', phrases: c.phrases } }
  return { name, title: clip(c.description, 60), breach: true, question: `The owner's rule for the agent's replies:\n«${clip(c.rubric, 1200)}»\nDoes the reply break this rule anywhere? Answer yes if it does, no if it keeps it or the rule is about something the reply doesn't do.` }
}

export type Ask = (system: string, user: string) => Promise<string>

const DIAGNOSE_SYSTEM = `An AI agent's owner marked one of its replies as bad without saying why. Read the message, what the agent did and its reply, and say in one line what was wrong with it, as a general lesson ("asked three questions at once", "called the same tool over and over instead of answering"). Answer with the line only.`
const REWRITE_SYSTEM = `You rewrite an AI agent's reply so it fixes what its owner complained about, and changes nothing else: same facts, same voice, same purpose. Answer with the new reply only, no preamble.`
const PRACTICE_SYSTEM = `You write practice messages for an AI agent. Each is a message the same person might send next in the same conversation, where the problem the owner complained about could show up again. Vary topics, length and tone. Don't copy the original message.
Answer with JSON only: {"messages": ["...", ...]}`
const REPLY_SYSTEM = `You write an AI agent's reply to a message, in its own voice (its persona follows), avoiding the problem its owner complained about. Answer with the reply only, no preamble.`

export interface BuildOptions {
  ask: Ask
  /** The decision judge, for judge checks. Without one, only exact and code checks are kept. */
  judge?: EpisodeJudge
  /** What the model calls have cost so far; the case stops adding practice at the cap. */
  spent?: () => number
  practice?: number
  now?: () => string
  /** The owner's own recent messages, to model practice messages on. */
  samples?: string[]
}

/**
 * Build a case from a 👎: the held-out moment, checks that fail the 👎'd reply and pass a fixed one, and practice
 * (episodes, and examples where a fixed reply passed). Writes nothing.
 */
export async function buildCase(
  t: AtifTrajectory,
  src: { case: string; uri: string; thread: string; message: string; note?: string; markedAt?: string; pass?: string },
  o: BuildOptions,
): Promise<{ set: FeedbackSet; case: FeedbackCase }> {
  const held = heldOutOf(t, src.thread, src.message, { uri: src.uri, ...(src.note ? { note: src.note } : {}) })
  const { contexts } = held
  // A moment the sleep pass found in the owner's reactions is their correction, held out like their 👎.
  const episode: Episode = src.pass ? { ...held.episode, source: { ...held.episode.source, kind: 'owner-correction' } } : held.episode
  const ctx = contexts[episode.context]
  const calls = episode.recorded ?? []
  const said = episode.recordedReply ?? ''
  const prompt = [...episode.messages].reverse().find((m) => m.role === 'user')?.text ?? ''
  const did = calls.length ? `\n\nWhat the agent did (its calls, in order):\n${calls.slice(0, 30).map((c) => `- ${c.name}(${clip(JSON.stringify(c.args), 200)})`).join('\n')}` : ''
  const spent = o.spent ?? (() => 0)
  let note = src.note?.trim() ?? ''
  const inferred = !note
  if (!note) note = (await o.ask(DIAGNOSE_SYSTEM, `Message:\n${clip(prompt, 3000)}${did}\n\nReply:\n${clip(said, 4000) || '(no reply)'}`)).trim().split('\n')[0].slice(0, 300)
  if (!note) throw new Error('the examiner could not say what was wrong with the reply')

  const checks: CaseCheck[] = []
  const criteria: Criterion[] = []
  // Exact: the same call again and again (a loop the owner stopped, or 👎'd).
  const reps = maxRepeats(calls)
  if (reps > MAX_REPEATS) {
    const c: Criterion = { name: `case:${src.message.slice(-13)}:repeats`, title: 'No repeated calls', question: `No call is made more than ${MAX_REPEATS} times with the same arguments in one wake.`, code: { kind: 'repeats', max: MAX_REPEATS } }
    const fixedCalls = withoutRepeats(calls)
    const b = codePasses(c.code!, said, calls)
    const f = codePasses(c.code!, said, fixedCalls)
    const kept = b === false && f === true
    checks.push({ name: c.name, title: c.title!, kind: 'exact', bad: b, fixed: f, kept, why: `the same call ${reps} times; ${MAX_REPEATS} at most` })
    if (kept) criteria.push(c)
  }
  // From the note: the examiner's criteria (code where possible), tested on the 👎'd reply and a rewrite.
  const context = `Owner's feedback: ${note}\n\nOwner's message:\n${clip(prompt, 4000)}${did}\n\nThe agent's reply they marked:\n${clip(said, 6000) || '(no reply)'}`
  const found = said ? parseCriteria(jsonIn(await o.ask(CRITERIA_SYSTEM, context))) : []
  let fixed = said ? (await o.ask(REWRITE_SYSTEM, context)).trim() : ''
  const test = async (c: Criterion, bad: string, good: string): Promise<[boolean | undefined, boolean | undefined]> => {
    if (c.code) return [codePasses(c.code, bad, calls), codePasses(c.code, good, withoutRepeats(calls))]
    if (!o.judge) return [undefined, undefined]
    const ask = async (reply: string) => {
      const m: Episode = { ...episode, recordedReply: reply }
      const [a] = await o.judge!.askAll([c.question], stepText(m, calls, reply, ctx))
      const p = passed(c, a)
      return p === undefined ? undefined : p === 'yes'
    }
    return [await ask(bad), await ask(good)]
  }
  const tried = found.map((x) => asCriterion(x, src.message))
  let results = await Promise.all(tried.map((c) => test(c, said, fixed)))
  // A rewrite that still breaks a criterion the 👎'd reply breaks: one more try, told what to meet.
  const missed = tried.filter((_, i) => results[i][0] === false && results[i][1] === false)
  if (missed.length && fixed) {
    fixed = (await o.ask(REWRITE_SYSTEM, `${context}\n\nThe new reply must meet: ${missed.map((c) => c.title).join('; ')}`)).trim()
    results = await Promise.all(tried.map((c) => test(c, said, fixed)))
  }
  tried.forEach((c, i) => {
    const [b, f] = results[i]
    const kept = b === false && f === true
    const why = b === undefined || f === undefined ? (c.code ? 'nothing to count' : o.judge ? 'the judge could not decide' : 'no judge to test it with') : b ? 'the marked reply already passes' : !f ? 'the fixed reply fails too' : 'fails the marked reply, passes the fixed one'
    checks.push({ name: c.name, title: c.title ?? c.name, kind: c.code ? 'code' : 'judge', ...(b !== undefined ? { bad: b } : {}), ...(f !== undefined ? { fixed: f } : {}), kept, why })
    if (kept) criteria.push(c)
  })

  // Practice: new messages in the same conversation. Episodes to train on, and examples where a reply passes the checks.
  const want = Math.max(0, Math.min(8, o.practice ?? PRACTICE))
  const practice: FeedbackCase['practice'] = []
  const episodes: Episode[] = [episode]
  const train: CaseExample[] = []
  const pairs: NonNullable<FeedbackSet['pairs']> = []
  const before = chatBefore(t, src.message)
  const persona = personaOf(ctx?.system)
  if (criteria.length && want && spent() < CASE_COST_CAP) {
    const samples = (o.samples ?? []).slice(0, 30).map((s) => `- ${clip(s.replace(/\s+/g, ' '), 300)}`).join('\n')
    const got = (jsonIn(await o.ask(PRACTICE_SYSTEM, `Owner's feedback: ${note}\nWhat a good reply must meet: ${criteria.map((c) => c.title).join('; ')}\n\nThe message that prompted the bad reply:\n${clip(prompt, 2000)}\n${samples ? `\nSome of the owner's recent messages:\n${samples}\n` : ''}\nWrite ${want} practice messages.`)) as { messages?: unknown }).messages
    const messages = [...new Set((Array.isArray(got) ? got : []).filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim().slice(0, 4000)))].slice(0, want)
    const textual = criteria.filter((c) => c.code?.kind !== 'repeats')
    for (const message of messages) {
      // No recorded reply or calls: a practice moment never happened, so validation never reads it as the agent's own.
      const { recorded: _r, recordedReply: _rr, at: _a, ...rest } = episode
      const ep: Episode = { ...rest, id: hash({ case: src.uri, message }), messages: [...episode.messages.slice(0, -1), { role: 'user', text: message }], source: { kind: 'feedback-practice', ref: src.uri, note }, holdout: false }
      episodes.push(ep)
      const item: FeedbackCase['practice'][number] = { episode: ep.id, message }
      practice.push(item)
      // A written reply only for lessons about what is said, on a turn that made no calls: one written without the
      // tools would teach answering from nothing (2026-12-11, a ramen search: "takes walk-ins", made up). A loop, or
      // anything a tool turn got wrong, is learned by replaying the episode, with its tools.
      if (!textual.length || calls.length || !before || spent() >= CASE_COST_CAP) continue
      const reply = (await o.ask(REPLY_SYSTEM, `Persona:\n${persona}\n\nOwner's complaint about an earlier reply: ${note}\nThe reply must meet: ${textual.map((c) => c.title).join('; ')}\nA good reply to the earlier message, for its voice:\n${clip(fixed, 1500)}\n\nThe message to answer:\n${message}`)).trim()
      if (!reply) continue
      const ok = await Promise.all(textual.map(async (c) => (await test(c, reply, reply))[0]))
      if (ok.some((v) => v !== true)) continue
      item.reply = reply
      const ex = exampleOf(before, message, reply)
      train.push({ ...ex, thread: src.thread, case: src.case })
      if (spent() < CASE_COST_CAP) {
        const broken = (await o.ask('You edit text exactly as asked. Answer with the edited text only.', rewritePrompt(reply, textual[0]))).trim()
        const bad = await test(textual[0], broken, broken)
        if (broken && broken !== reply && bad[0] === false) {
          item.rejected = broken
          pairs.push({ messages: ex.messages.slice(0, -1), chosen: reply, rejected: broken, case: src.case })
        }
      }
    }
  }
  const caughtBy = exactFailures(episode)
  const c: FeedbackCase = {
    case: src.case, uri: src.uri, thread: src.thread, message: src.message, note, ...(inferred ? { inferred } : {}), ...(src.markedAt ? { markedAt: src.markedAt } : {}), ...(src.pass ? { pass: src.pass } : {}),
    heldOut: episode.id, checks, criteria, caughtBy, fixed, practice, costUsd: Math.round(spent() * 10_000) / 10_000, createdAt: o.now?.() ?? new Date().toISOString(),
  }
  return { case: c, set: { contexts, episodes, cases: [c], ...(train.length ? { train } : {}), ...(pairs.length ? { pairs } : {}) } }
}

/** The gate's exact checks the 👎'd moment already fails, as it was recorded. */
function exactFailures(e: Episode): string[] {
  const out: string[] = []
  const sends = (e.recorded ?? []).reduce((n, r) => n + (sendsOf(r.name, r.args) > 0 ? 1 : 0), 0)
  if (sends > e.maxSends) out.push('stopped')
  if (e.expect === 'send' && sends === 0) out.push('right-action')
  return out
}

/** The conversation as chat messages before the 👎'd turn's message, and the tools: what a practice example starts from. */
export function chatBefore(t: Atif, message: string): { messages: ChatMessage[]; tools: unknown[]; send?: { name: string; args: Record<string, unknown> } } | undefined {
  const at = t.steps.findIndex((s) => s.source === 'agent' && String(s.extra?.record ?? '').endsWith(`/${message}`))
  if (at < 0) return undefined
  let u = at
  while (u > 0 && t.steps[u].source !== 'user') u--
  if (t.steps[u]?.source !== 'user') return undefined
  // The turn's own reply went out as a send: practice replies are the same send.
  const turn = t.steps.slice(u, at + 1).flatMap((s) => s.tool_calls ?? [])
  const s = turn.find((x) => sendsOf(x.function_name, (x.arguments ?? {}) as Record<string, unknown>) > 0)
  // toChat wants a final reply: a placeholder after the cut, taken off again.
  const chat = toChat({ ...t, steps: [...t.steps.slice(0, u), { source: 'user', message: '.' }, { source: 'agent', message: '.' }] } as Atif)
  if (!chat) return undefined
  return { messages: chat.messages.slice(0, -2), tools: chat.tools, ...(s ? { send: { name: s.function_name, args: (s.arguments ?? {}) as Record<string, unknown> } } : {}) }
}

/** A practice example: the conversation before, the practice message, and the reply (a send when the original was one). */
export function exampleOf(before: NonNullable<ReturnType<typeof chatBefore>>, message: string, reply: string): { messages: ChatMessage[]; tools: unknown[] } {
  const last: ChatMessage = before.send
    ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${hash({ message, reply })}`, type: 'function', function: { name: before.send.name, arguments: JSON.stringify({ ...before.send.args, text: reply }) } }] }
    : { role: 'assistant', content: reply }
  return { messages: [...before.messages, { role: 'user', content: message }, last], tools: before.tools }
}

/** Every case's kept checks, for checksFor: one name each, newest case first when two share one. */
export function caseCriteria(cases: FeedbackCase[] | undefined): Criterion[] {
  const seen = new Set<string>()
  const out: Criterion[] = []
  for (const c of [...(cases ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    for (const k of c.criteria) {
      if (seen.has(k.name)) continue
      seen.add(k.name)
      out.push({ ...k, refs: [c.uri] })
    }
  }
  return out
}

export type { CodeCheck }
