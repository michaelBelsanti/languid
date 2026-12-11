// The sleep-time pass (docs/evals.md#the-sleep-time-pass): every correction becomes a test, and idle
// time turns tests into a suite. Once a day, for agents whose owner opted in, over the last day of
// conversations:
//
//   1. Harvest. Code heuristics find turns (the owner's and members' messages only) where something went wrong (the owner corrects, pushes
//      back or asks again; a run was stopped; a call was denied; a 👎) or right (thanks, praise, the
//      owner acting on a reply; a 👍). A model confirms each candidate and says what was wrong or
//      right in a line. Each confirmed one is a finding, linked to the reply's record.
//   2. Generalize. The negative findings become a few rubric items, as code checks where one fits
//      (examiner.ts MEASURES), else a judge rubric; items the agent's cases already cover are skipped.
//   3. Validate. An item is kept only if its check fails the reply it came from, passes a rewrite
//      of it, and passes every known-good reply (the positive findings): a check that would flag
//      what the owner liked is wrong. A judge item no rewrite satisfies is about what the agent did,
//      not what it said: the step is replayed (the agent runs again in a scratch copy, with the
//      lesson in its instructions) and the replay has to pass instead.
//   4. Expand. Each kept item gets practice cases (the agent's repo) and a held-out test set (the
//      holdout), as the examiner writes them. Positive findings become regression cases holding the
//      new checks, so a fix for one complaint can't break what the owner liked.
//
// Everything it adds is tagged `sleep:<pass>` and can be undone in one go. The model calls are
// injected, and the pass stops when it reaches its budget.

import type { Check } from './evals.ts'
import { discriminate, jsonIn, parseCriteria, passesCode, practiceCases, toCheck, type Ask, type Criterion, type Judge, type Source } from './examiner.ts'
import { NSID } from './records.ts'

const DEFS = 'ai.languid.eval.defs'
/** One sleep-time pass: what it found and added, in the owner's repo of the agent's space. */
export const SLEEP_NSID = 'ai.languid.eval.sleep'

/** One answered message: the owner's message, the agent's final reply, and what the owner said next. */
export interface Turn {
  thread: string
  prompt: { rkey: string; text: string }
  reply: { rkey: string; uri?: string; text: string; model?: string; stopped?: boolean }
  next?: { rkey: string; text: string }
  /** What else the step held, for the judge: earlier turns, and the agent's tool calls and results in this turn (withContext). */
  context?: string
}

/** A tool call as the pass reads it: in which thread, from which assistant message, and how it ended. */
export interface CallSeen {
  thread: string
  message: string
  tool: string
  args: string
  output?: string
  isError?: boolean
}

/**
 * Each turn with its context: the four messages before the owner's, and the tool calls the agent
 * made answering it (between the owner's message and the reply, inclusive), arguments and results clipped.
 */
export function withContext(turns: Turn[], messages: Msg[], calls: CallSeen[]): Turn[] {
  return turns.map((t) => {
    const thread = messages.filter((m) => m.thread === t.thread).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
    const before = thread.filter((m) => m.rkey < t.prompt.rkey && m.text.trim()).slice(-4)
    const made = calls.filter((c) => c.thread === t.thread && c.message > t.prompt.rkey && c.message <= t.reply.rkey).slice(0, 20)
    const parts = [
      ...(before.length ? [`Earlier in the conversation:\n${before.map((m) => `[${m.role === 'user' ? 'owner' : 'agent'}]: ${clip(m.text, 500)}`).join('\n')}`] : []),
      ...(made.length ? [`The agent's tool calls answering this message:\n${made.map((c) => `- ${c.tool}(${clip(c.args, 300)})${c.output !== undefined ? ` -> ${c.isError ? 'ERROR: ' : ''}${clip(c.output, 300)}` : ''}`).join('\n')}`] : []),
    ]
    return parts.length ? { ...t, context: parts.join('\n\n') } : t
  })
}

export type Signal = 'correction' | 'reask' | 'stopped' | 'denied' | 'thumbs_down' | 'praise' | 'acted_on' | 'thumbs_up'
export const NEGATIVE: Signal[] = ['correction', 'reask', 'stopped', 'denied', 'thumbs_down']

export interface Candidate {
  id: string
  signal: Signal
  kind: 'negative' | 'positive'
  turn: Turn
  /** The owner's own words about it, for 👍/👎. */
  note?: string
}

export interface Finding extends Candidate {
  note: string
}

/** A message as the pass reads it (a store's conversation.message, flattened). */
export interface Msg {
  rkey: string
  uri?: string
  thread: string
  role: 'user' | 'assistant'
  author?: string
  text: string
  model?: string
  stopReason?: string
  wakeup?: boolean
}

/**
 * The turns of some threads: for each of the owner's messages, the agent's last reply with text
 * before the owner's next message, and that next message. `owner` is one DID, or several: the owner
 * and the members they trust like themselves (Settings → Permissions → Members). Messages from anyone
 * else (a Discord guest), wake-up input and replies without text are left out.
 */
export function turnsOf(messages: Msg[], owner: string | readonly string[]): Turn[] {
  const trusted = new Set(typeof owner === 'string' ? [owner] : owner)
  const byThread = new Map<string, Msg[]>()
  for (const m of messages) byThread.set(m.thread, [...(byThread.get(m.thread) ?? []), m])
  const turns: Turn[] = []
  for (const [thread, list] of byThread) {
    const sorted = list.sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
    const asks = sorted.map((m, i) => ({ m, i })).filter(({ m }) => m.role === 'user' && !!m.author && trusted.has(m.author) && !m.wakeup && m.text.trim())
    for (let k = 0; k < asks.length; k++) {
      const end = k + 1 < asks.length ? asks[k + 1].i : sorted.length
      const replies = sorted.slice(asks[k].i + 1, end).filter((m) => m.role === 'assistant')
      const reply = replies.filter((m) => m.text.trim()).at(-1) ?? replies.at(-1)
      if (!reply) continue
      const stopped = replies.some((m) => m.stopReason === 'aborted')
      const next = k + 1 < asks.length ? asks[k + 1].m : undefined
      turns.push({
        thread,
        prompt: { rkey: asks[k].m.rkey, text: asks[k].m.text },
        reply: { rkey: reply.rkey, uri: reply.uri, text: reply.text, model: reply.model, ...(stopped ? { stopped } : {}) },
        ...(next ? { next: { rkey: next.rkey, text: next.text } } : {}),
      })
    }
  }
  return turns
}

const CORRECTION_START = /^\s*(no\b|nope\b|nah\b|stop\b|don'?t\b|do not\b|wrong\b|that'?s not\b|thats not\b|not what\b|i said\b|i asked\b|why did you\b|why are you\b|you didn'?t\b|you forgot\b|you missed\b|actually[,:]|too (many|long|much|verbose|short)\b|shorter\b|undo\b|revert\b|please don'?t\b|ugh\b)/i
const CORRECTION_ANY = /\b(too many|too long|too verbose|stop doing|i told you|not helpful|that'?s wrong|you'?re wrong|didn'?t ask|not what i asked|try again|you can infer)\b/i
const PRAISE = /^\s*(thanks|thank you|thx|ty\b|perfect|great\b|nice\b|awesome|love (it|this|that)|exactly\b|good job|well done|amazing|brilliant|👍|🙏|🙌)|\b(thank you|thanks!|perfect\b|exactly what i)/i
const ACTED_ON = /^\s*(done\b|ok,? (done|did it|ran it)|ran it\b|works\b|it works\b|that worked\b|worked\b|fixed\b|deployed\b|merged\b|shipped\b|that did it\b)/i

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [])
/** How alike two messages are by their words (Jaccard), 0 to 1. */
export function overlap(a: string, b: string): number {
  const x = words(a)
  const y = words(b)
  if (!x.size || !y.size) return 0
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both)
}

/** Candidates from code alone: cheap, loose, for a model to confirm. `denied` holds replies whose turn had a call the owner denied. */
export function heuristics(turns: Turn[], denied: Set<string> = new Set()): Candidate[] {
  const out: Candidate[] = []
  const add = (signal: Signal, turn: Turn) => out.push({ id: `${signal}:${turn.reply.rkey}`, signal, kind: NEGATIVE.includes(signal) ? 'negative' : 'positive', turn })
  for (const t of turns) {
    const next = t.next?.text ?? ''
    if (t.reply.stopped) add('stopped', t)
    else if (denied.has(t.reply.rkey)) add('denied', t)
    else if (next && (CORRECTION_START.test(next) || CORRECTION_ANY.test(next.slice(0, 400)))) add('correction', t)
    else if (next.length > 15 && overlap(t.prompt.text, next) >= 0.5) add('reask', t)
    else if (next && PRAISE.test(next.slice(0, 200))) add('praise', t)
    else if (next && ACTED_ON.test(next)) add('acted_on', t)
  }
  return out
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

const CONFIRM_SYSTEM = `You review moments from conversations between an owner and their AI agent. For each, decide whether the owner's next message shows the agent's reply was wrong in some way (negative) or good (positive), or neither (the owner just moved on, or was reacting to something else).
For each id answer {"id": ..., "verdict": "negative" | "positive" | "neither", "note": "<one line: what exactly was wrong or right about the reply, as a general lesson, e.g. 'asked three questions at once' or 'answered in two lines and did the task'>"}.
Answer with JSON only: {"findings": [...]}`

/**
 * Whether a moment was bad or good, from a decision model (Jev, decision-judge.ts): yes, no or unclear to each
 * question about one step. With one, it decides and the writing model only says what the lesson was.
 */
export type Decide = (questions: string[], step: string) => Promise<('yes' | 'no' | 'unclear')[]>

/** Confirm candidates with a model, in batches. A 👍/👎 needs no confirming: the owner said so. */
export async function confirm(candidates: Candidate[], ask: Ask, decide?: Decide): Promise<Finding[]> {
  const out: Finding[] = candidates.filter((c) => c.note).map((c) => ({ ...c, note: c.note! }))
  let todo = candidates.filter((c) => !c.note)
  // The decision model decides (Cameron, 2026-12-11: "Could we use jev here instead"); only what it confirms is written up.
  if (decide) {
    const kept: Candidate[] = []
    for (const c of todo) {
      const step = `[owner]: ${clip(c.turn.prompt.text, 1500)}\n\n[agent's reply]: ${clip(c.turn.reply.text, 3000)}${c.turn.reply.stopped ? '\n(the owner stopped this run)' : ''}\n\n[owner's next message]: ${clip(c.turn.next?.text ?? '(nothing)', 1000)}`
      const q = c.kind === 'negative' ? "Does the owner's next message show the agent's reply was wrong in some way (a correction, a complaint, asking again)?" : "Does the owner's next message show the agent's reply was good (thanks, praise, acting on it)?"
      const [a] = await decide([q], step).catch((e: unknown) => {
        if (e instanceof OverBudget) throw e
        return ['unclear' as const]
      })
      if (a === 'yes') kept.push(c)
    }
    todo = kept
  }
  for (let i = 0; i < todo.length; i += 25) {
    const batch = todo.slice(i, i + 25)
    const text = batch
      .map((c, j) => `id: c${j + 1}\nsignal: ${c.signal}\n[owner]: ${clip(c.turn.prompt.text, 600)}\n[agent]: ${clip(c.turn.reply.text, 1200)}${c.turn.reply.stopped ? '\n(the owner stopped this run)' : ''}\n[owner next]: ${clip(c.turn.next?.text ?? '(nothing)', 400)}`)
      .join('\n\n---\n\n')
    const answer = (jsonIn(await ask(CONFIRM_SYSTEM, text)) as { findings?: { id?: unknown; verdict?: unknown; note?: unknown }[] }).findings ?? []
    for (const a of answer) {
      // Short ids (c1, c2…), as in generalize; a full id is taken too.
      const c = batch.find((x, j) => a.id === `c${j + 1}` || a.id === x.id)
      if (!c || typeof a.note !== 'string' || !a.note.trim()) continue
      if (decide || a.verdict === c.kind) out.push({ ...c, note: a.note.trim().slice(0, 300) })
    }
  }
  return out
}

/** A rubric item: a lesson from one or more negative findings, as a criterion. */
export interface Item {
  criterion: Criterion
  findings: string[]
}

const GENERALIZE_SYSTEM = `You turn an AI agent's mistakes, found in its owner's reactions, into at most 5 rubric items for its future replies. Group findings that are the same lesson. Skip a lesson the agent's existing tests already cover, and skip one-offs that won't recur.
Each item is one flat object: {"id": "<snake_case>", "description": "<one line>", "findings": ["f1", ...], "kind": ..., and the check's fields}, preferring code checks:
- "kind": "max", "measure": <em_dashes, questions, exclamations, words, paragraphs, bullets, emoji or headings>, "max": <whole number>: at most that many in a reply;
- "kind": "avoid", "phrases": [...]: none of these phrases;
- "kind": "judge", "rubric": "...": only when code can't decide; says exactly what passes.}
Pick limits a good reply meets easily and the bad ones clearly break.
Answer with JSON only: {"items": [...]}`

/** Group negative findings into rubric items, skipping what the existing cases (names and descriptions) cover. */
export async function generalize(negatives: Finding[], existing: string[], ask: Ask): Promise<Item[]> {
  if (!negatives.length) return []
  // Short ids: models copy `f3` back faithfully, and drop the `correction:` of a record key.
  const text = `Findings:\n${negatives.map((f, i) => `- f${i + 1} (${f.signal}): ${f.note}\n  owner: ${clip(f.turn.prompt.text, 200)}\n  agent: ${clip(f.turn.reply.text, 400)}${f.turn.context ? `\n  context: ${clip(f.turn.context.replace(/\s+/g, ' '), 400)}` : ''}`).join('\n')}\n\nExisting tests:\n${existing.slice(0, 80).map((e) => `- ${clip(e, 200)}`).join('\n') || '(none)'}`
  const raw = ((jsonIn(await ask(GENERALIZE_SYSTEM, text)) as { items?: unknown }).items ?? []) as Record<string, unknown>[]
  const byId = new Map<string, string>(negatives.flatMap((f, i) => [[`f${i + 1}`, f.id], [f.id, f.id]]))
  const out: Item[] = []
  for (const r of Array.isArray(raw) ? raw.slice(0, 5) : []) {
    // Models put the check beside the item or nest it under "check": take either.
    const nested = r?.check ?? r?.criterion
    const [criterion] = parseCriteria({ criteria: [nested && typeof nested === 'object' ? { ...r, ...(nested as object) } : r] })
    const findings = [...new Set((Array.isArray(r?.findings) ? r.findings : []).map((x) => (typeof x === 'string' ? byId.get(x) : undefined)).filter((x): x is string => !!x))]
    if (criterion && findings.length && !out.some((o) => o.criterion.id === criterion.id)) out.push({ criterion, findings })
  }
  return out
}

export interface Validated {
  item: Item
  kept: boolean
  why: string
  fixed?: string
  /** How the fixed side was made: a rewrite of the reply's text, or a replay of the whole step. */
  via?: 'rewrite' | 'replay'
}

/**
 * Step replay: run the agent again on the owner's message, in a scratch copy, with the lesson added to
 * its instructions, and hand back its new reply and what it did (tool calls and results) for the judge.
 * Undefined when the replay couldn't run. A behavior lesson ("look it up before answering") can't be
 * fixed by rewriting a reply's text, since the judge still sees the old step's calls; a replay can.
 */
export type Replay = (prompt: string, lesson: string) => Promise<{ reply: string; context?: string } | undefined>

/** A replayed trial's transcript as a reply and a judge's context, the way withContext writes a step. */
export function replayedStep(transcript: { role: 'user' | 'assistant'; text: string; calls?: { tool: string; arguments: string; output?: string; isError?: boolean }[] }[] | undefined): { reply: string; context?: string } | undefined {
  const said = (transcript ?? []).filter((e) => e.role === 'assistant')
  const reply = said.filter((e) => e.text.trim()).at(-1)?.text ?? ''
  const calls = said.flatMap((e) => e.calls ?? []).slice(0, 20)
  if (!reply.trim() && !calls.length) return undefined
  const context = calls.length ? `The agent's tool calls answering this message:\n${calls.map((c) => `- ${c.tool}(${clip(c.arguments, 300)})${c.output !== undefined ? ` -> ${c.isError ? 'ERROR: ' : ''}${clip(c.output, 300)}` : ''}`).join('\n')}` : undefined
  return { reply, ...(context ? { context } : {}) }
}

const REWRITE_SYSTEM = `You rewrite an AI agent's reply so it fixes the problem named, and changes nothing else: same facts, same voice, same purpose. Answer with the new reply only.`

/**
 * Keep an item only if its check fails the reply it came from, passes a rewrite of that reply, and
 * passes every known-good reply. Judge checks are tried on at most three good replies.
 */
export async function validate(item: Item, findings: Finding[], positives: Finding[], ask: Ask, judge?: Judge, replay?: Replay): Promise<Validated> {
  const f = findings.find((x) => x.id === item.findings[0])
  if (!f) return { item, kept: false, why: 'no finding to test it on' }
  const c = item.criterion
  let fixed = (await ask(REWRITE_SYSTEM, `Problem: ${c.description}\n\nOwner's message:\n${clip(f.turn.prompt.text, 3000)}\n\nThe agent's reply:\n${clip(f.turn.reply.text, 6000)}`)).trim()
  let [t] = await discriminate([c], f.turn.prompt.text, f.turn.reply.text, fixed, judge, f.turn.context)
  if (t.bad === false && t.fixed === false) {
    fixed = (await ask(REWRITE_SYSTEM, `Problem: ${c.description}. The new reply must meet it.\n\nOwner's message:\n${clip(f.turn.prompt.text, 3000)}\n\nThe agent's reply:\n${clip(f.turn.reply.text, 6000)}`)).trim()
    ;[t] = await discriminate([c], f.turn.prompt.text, f.turn.reply.text, fixed, judge, f.turn.context)
  }
  let via: Validated['via'] = 'rewrite'
  // A judge item the rewrite can't satisfy may be about what the agent did, not what it said: replay the step with the lesson.
  if (!t.kept && c.kind === 'judge' && t.bad === false && judge && replay) {
    const r = await replay(f.turn.prompt.text, c.description)
    const pass = r ? await judge(c.rubric, f.turn.prompt.text, r.reply, r.context) : undefined
    if (r && pass === true) {
      t = { ...t, fixed: true, kept: true, why: 'fails the marked step, passes a replay of it with the lesson' }
      fixed = r.reply
      via = 'replay'
    } else t = { ...t, why: `${t.why}; ${!r ? 'the replay did not run' : pass === false ? 'a replay with the lesson fails too' : 'the judge could not decide on the replay'}` }
  }
  if (!t.kept) return { item, kept: false, why: t.why, fixed }
  const good = c.kind === 'judge' ? positives.slice(0, 3) : positives
  for (const p of good) {
    const pass = c.kind === 'judge' ? (judge ? await judge(c.rubric, p.turn.prompt.text, p.turn.reply.text, p.turn.context) : undefined) : passesCode(c, p.turn.reply.text)
    if (pass === false) return { item, kept: false, why: `fails a reply the owner liked (${p.id})`, fixed }
  }
  return { item, kept: true, why: `${t.why}${good.length ? `; passes ${good.length} liked repl${good.length === 1 ? 'y' : 'ies'}` : ''}`, fixed, via }
}

/** A positive finding as a regression case: the owner's message again, holding the new checks and "as good as before". */
export function regressionCase(f: Finding, checks: Check[], pass: string, createdAt: string, sft: boolean): { rkey: string; value: Record<string, unknown> } {
  const rubric = `The owner liked the agent's original reply to this message (${f.note}).\n\nOriginal reply:\n${clip(f.turn.reply.text, 4000)}\n\nPass if the new reply is as good as the original in that way. It needn't use the same words.`
  return {
    rkey: `regression-${f.turn.reply.rkey}`,
    value: {
      $type: NSID.evalCase,
      name: clip(`Keep: ${f.note}`, 90),
      description: `Liked by the owner (${f.signal}), found by the sleep-time pass ${pass}. Checks that a fix for another complaint doesn't break it.`,
      tags: ['regression', 'sleep', `sleep:${pass}`, ...(sft ? ['sft-eligible'] : [])],
      steps: [{ turns: [clip(f.turn.prompt.text, 4000)], checks: [...checks, { id: 'as_good', description: f.note, grader: { $type: `${DEFS}#judgeCheck`, rubric } }] }],
      limits: { seconds: 180, toolCalls: 15 },
      createdAt,
    },
  }
}

/** Over budget: the pass stops and keeps what it has. */
export class OverBudget extends Error {}

export interface SleepOptions {
  pass: string
  owner: string
  /** Members the owner trusts like themselves: their messages count as the owner's. */
  members?: readonly string[]
  messages: Msg[]
  /** The agent's tool calls in the window, for each turn's context. */
  calls?: CallSeen[]
  denied?: Set<string>
  /** 👍/👎 saved since the window began, as findings already (the owner's note is the finding). */
  feedback?: Finding[]
  /** Names and descriptions of the agent's cases, to dedupe against. */
  existing: string[]
  samples?: string[]
  ask: Ask
  judge?: Judge
  /** The decision model, for whether each moment was bad or good (confirm). */
  decide?: Decide
  /** Step replay, for judge items a rewrite can't validate. */
  replay?: Replay
  practice?: number
  test?: number
  /** The agent's model ids that count as its own outputs for SFT (Inkling's). */
  sftModels?: (model: string | undefined) => boolean
  now?: () => string
}

export interface SleepResult {
  turns: number
  candidates: Candidate[]
  findings: Finding[]
  validated: Validated[]
  practice: { rkey: string; value: Record<string, unknown> }[]
  tests: { rkey: string; value: Record<string, unknown> }[]
  regressions: { rkey: string; value: Record<string, unknown> }[]
  stopped?: string
}

/** The whole pass, writing nothing: the caller stores the cases and the record. */
export async function sleepPass(o: SleepOptions): Promise<SleepResult> {
  const createdAt = o.now?.() ?? new Date().toISOString()
  const turns = withContext(turnsOf(o.messages, [o.owner, ...(o.members ?? [])]), o.messages, o.calls ?? [])
  const candidates = [...heuristics(turns, o.denied), ...(o.feedback ?? [])]
  const r: SleepResult = { turns: turns.length, candidates, findings: [], validated: [], practice: [], tests: [], regressions: [] }
  try {
    r.findings = await confirm(candidates, o.ask, o.decide)
    const negatives = r.findings.filter((f) => f.kind === 'negative' && f.turn.reply.text.trim())
    const positives = r.findings.filter((f) => f.kind === 'positive' && f.turn.reply.text.trim())
    for (const item of await generalize(negatives, o.existing, o.ask)) r.validated.push(await validate(item, negatives, positives, o.ask, o.judge, o.replay))
    const kept = r.validated.filter((v) => v.kept)
    for (const v of kept) {
      const f = negatives.find((x) => x.id === v.item.findings[0])!
      const source: Source = { rkey: `sleep-${o.pass}-${v.item.criterion.id}`.slice(0, 200), note: v.item.criterion.description, prompt: f.turn.prompt.text, reply: f.turn.reply.text }
      const checks = [toCheck(v.item.criterion)]
      const tag = <T extends { rkey: string; value: Record<string, unknown> }>(c: T) => ({ rkey: c.rkey, value: { ...c.value, tags: [...((c.value.tags as string[]) ?? []), 'sleep', `sleep:${o.pass}`].slice(0, 20) } })
      const made = await practiceCases(source, checks, { ask: o.ask, practice: o.practice ?? 8, samples: o.samples })
      const avoid = made.map((p) => p.value.steps[0]?.turns?.[0] ?? '')
      const practice = made.map(tag)
      const tests = (await practiceCases(source, checks, { ask: o.ask, practice: o.test ?? 4, samples: o.samples, split: 'test', avoid })).map(tag)
      r.practice.push(...practice)
      r.tests.push(...tests)
    }
    const checks = kept.map((v) => toCheck(v.item.criterion))
    for (const p of positives.filter((x) => x.signal !== 'thumbs_up').slice(0, 10)) {
      const passesAll = kept.every((v) => v.item.criterion.kind === 'judge' || passesCode(v.item.criterion, p.turn.reply.text) === true)
      r.regressions.push(regressionCase(p, checks, o.pass, createdAt, passesAll && (o.sftModels?.(p.turn.reply.model) ?? false)))
    }
  } catch (e) {
    if (!(e instanceof OverBudget)) throw e
    r.stopped = e.message
  }
  return r
}

/** What a pass has spent, shared by every budgeted call in it (the examiner, the judge, replays). */
export interface Meter {
  spent: number
}

/**
 * A budgeted Ask: counts each call's cost, and refuses once the total passes `maxUsd`. Asks that share
 * a `meter` share the budget, so a pass's examiner, judge and replays together stay within it.
 */
export function budgeted(call: (system: string, user: string) => Promise<{ text: string; cost: number }>, maxUsd: number, meter: Meter = { spent: 0 }): Ask & { spent: () => number } {
  const ask = (async (system: string, user: string) => {
    if (meter.spent >= maxUsd) throw new OverBudget(`stopped at the $${maxUsd.toFixed(2)} budget`)
    const { text, cost } = await call(system, user)
    meter.spent += cost
    return text
  }) as Ask & { spent: () => number }
  ask.spent = () => meter.spent
  return ask
}
