// The examiner (docs/evals.md#the-examiner): one piece of owner feedback (a 👎 and its note, a grain
// of truth like "too many em dashes") becomes concrete criteria and a practice set.
//
//   1. A model reads the note, the message and the reply that was marked, and names 1-3 criteria.
//      Each is a code check when it can be (a count of em dashes or questions, a word limit, phrases
//      to avoid: MEASURES below), else a judge rubric.
//   2. Another call rewrites the marked reply so it fixes what the owner said. A criterion is kept
//      only if it discriminates: it fails the marked reply and passes the rewrite. A criterion that
//      passes the bad reply tests nothing; one that fails a good reply tests the wrong thing.
//   3. A last call writes adjacent practice messages, modelled on the owner's own recent messages,
//      where the same behaviour could show up. Each becomes an eval case in the agent's repo, tagged
//      `practice` and linked to the source case by a tag, holding the kept checks.
//
// The source case stays where it was (owner feedback is held out), so the practice set is what an
// agent can be tuned on and the owner's case is what it's tested on.
//
// The model calls are injected (Ask, Judge), so the tests run without a model.

import type { Check, EvalCase } from './evals.ts'
import { NSID } from './records.ts'

const DEFS = 'ai.languid.eval.defs'

/** What a code check can count in a reply, as JavaScript over `r` (the reply text). */
export const MEASURES = {
  em_dashes: { about: 'em dashes (—)', js: `(r.match(/\\u2014/g) || []).length` },
  questions: { about: 'questions (question marks ending a sentence)', js: `(r.match(/\\?+(?=[\\s"')\\]*_]|$)/g) || []).length` },
  exclamations: { about: 'exclamation marks ending a sentence', js: `(r.match(/!+(?=[\\s"')\\]*_]|$)/g) || []).length` },
  words: { about: 'words', js: `r.split(/\\s+/).filter(Boolean).length` },
  paragraphs: { about: 'paragraphs (blocks separated by a blank line)', js: `r.split(/\\n\\s*\\n/).filter((s) => s.trim()).length` },
  bullets: { about: 'list items (lines starting with -, *, • or 1.)', js: `(r.match(/^\\s*(?:[-*\\u2022]|\\d+[.)])\\s+/gm) || []).length` },
  emoji: { about: 'emoji', js: `(r.match(/\\p{Extended_Pictographic}/gu) || []).length` },
  headings: { about: 'markdown headings', js: `(r.match(/^#{1,6}\\s/gm) || []).length` },
} as const
export type Measure = keyof typeof MEASURES

export type Criterion =
  | { id: string; description: string; kind: 'max'; measure: Measure; max: number }
  | { id: string; description: string; kind: 'avoid'; phrases: string[] }
  | { id: string; description: string; kind: 'judge'; rubric: string }

/** A criterion and how it did on the marked reply and the rewrite. */
export interface Tested {
  criterion: Criterion
  bad?: boolean
  fixed?: boolean
  kept: boolean
  why: string
}

export type Ask = (system: string, user: string) => Promise<string>
/**
 * Pass (true), fail (false) or couldn't tell (undefined) for a reply to `prompt` against `rubric`.
 * `context` is what else the step held (earlier turns, the agent's tool calls and their results), for
 * rubrics a reply alone can't settle ("sent it through the tool the owner named").
 */
export type Judge = (rubric: string, prompt: string, reply: string, context?: string) => Promise<boolean | undefined>

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'criterion'

/** The JavaScript a scriptCheck runs for a code criterion (it sees `run.reply`), or undefined for a judge one. */
export function checkCode(c: Criterion): string | undefined {
  if (c.kind === 'max') return `const r = String(run.reply ?? '');\nreturn ${MEASURES[c.measure].js} <= ${c.max};`
  if (c.kind === 'avoid') return `const r = String(run.reply ?? '').toLowerCase();\nreturn !${JSON.stringify(c.phrases.map((p) => p.toLowerCase()))}.some((p) => r.includes(p));`
  return undefined
}

/** Run a code criterion's check on a reply, as the eval sandbox would. Only ever runs code made by checkCode. */
export function passesCode(c: Criterion, reply: string): boolean | undefined {
  const code = checkCode(c)
  if (!code) return undefined
  return new Function('run', code)({ reply }) === true
}

/** How many of a measure a reply has: for messages that say how far off a reply is. */
export function measure(m: Measure, reply: string): number {
  return new Function('r', `return ${MEASURES[m].js}`)(reply) as number
}

/** The eval check for a criterion. */
export function toCheck(c: Criterion): Check {
  const code = checkCode(c)
  return code
    ? { id: c.id, description: c.description, grader: { $type: `${DEFS}#scriptCheck`, code } }
    : { id: c.id, description: c.description, grader: { $type: `${DEFS}#judgeCheck`, rubric: (c as { rubric: string }).rubric } }
}

/** The first JSON object in a model's answer. */
export function jsonIn(text: string): unknown {
  const s = text.indexOf('{')
  const e = text.lastIndexOf('}')
  if (s < 0 || e <= s) throw new Error(`expected JSON, got: ${text.slice(0, 200)}`)
  return JSON.parse(text.slice(s, e + 1))
}

/** Criteria from the model's JSON, dropping any that aren't well formed. At most three, ids unique. */
export function parseCriteria(v: unknown): Criterion[] {
  const list = (v as { criteria?: unknown })?.criteria
  if (!Array.isArray(list)) return []
  const out: Criterion[] = []
  const ids = new Set<string>()
  for (const x of list as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object') continue
    const description = typeof x.description === 'string' ? x.description.trim().slice(0, 500) : ''
    if (!description) continue
    let id = slug(typeof x.id === 'string' ? x.id : description)
    while (ids.has(id)) id = `${id}_2`
    let c: Criterion | undefined
    if (x.kind === 'max' && typeof x.measure === 'string' && x.measure in MEASURES && Number.isInteger(x.max) && (x.max as number) >= 0) {
      c = { id, description, kind: 'max', measure: x.measure as Measure, max: x.max as number }
    } else if (x.kind === 'avoid' && Array.isArray(x.phrases)) {
      const phrases = x.phrases.filter((p): p is string => typeof p === 'string' && p.trim().length > 1).map((p) => p.trim()).slice(0, 20)
      if (phrases.length) c = { id, description, kind: 'avoid', phrases }
    } else if (x.kind === 'judge' && typeof x.rubric === 'string' && x.rubric.trim()) {
      c = { id, description, kind: 'judge', rubric: x.rubric.trim().slice(0, 4000) }
    }
    if (!c) continue
    ids.add(id)
    out.push(c)
    if (out.length === 3) break
  }
  return out
}

/** Keep a criterion only if it fails the marked reply and passes the rewrite. Code checks run here; judge ones ask the judge. */
export async function discriminate(criteria: Criterion[], prompt: string, bad: string, fixed: string, judge?: Judge, context?: string): Promise<Tested[]> {
  const out: Tested[] = []
  for (const c of criteria) {
    let b: boolean | undefined
    let f: boolean | undefined
    if (c.kind === 'judge') {
      if (!judge) {
        out.push({ criterion: c, kept: false, why: 'no judge to test it with' })
        continue
      }
      b = await judge(c.rubric, prompt, bad, context)
      f = await judge(c.rubric, prompt, fixed, context)
    } else {
      b = passesCode(c, bad)
      f = passesCode(c, fixed)
    }
    const counts = c.kind === 'max' ? ` (${measure(c.measure, bad)} in the marked reply, ${measure(c.measure, fixed)} in the rewrite, at most ${c.max})` : ''
    const why =
      b === undefined || f === undefined ? 'the judge could not decide'
      : b ? `the marked reply already passes${counts}`
      : !f ? `the rewrite fails too${counts}`
      : `fails the marked reply, passes the rewrite${counts}`
    out.push({ criterion: c, bad: b, fixed: f, kept: b === false && f === true, why })
  }
  return out
}

/** What the examiner reads from a saved 👎/👍 case. */
export interface Source {
  rkey: string
  note: string
  prompt: string
  reply: string
}

/** The note, the message and the marked reply of a case saved from a conversation (evals.ts caseFromThread). */
export function sourceOf(rkey: string, c: EvalCase & { origin?: { note?: string } }): Source {
  const step = c.steps.at(-1)
  const prompt = step?.turns?.at(-1)
  const rubric = step?.checks?.find((k) => k.grader.$type === `${DEFS}#judgeCheck`)?.grader.rubric
  const reply = typeof rubric === 'string' ? rubric.match(/\nOriginal reply:\n([\s\S]*?)\n\nPass /)?.[1] : undefined
  const note = c.origin?.note ?? c.description ?? ''
  if (!prompt || !reply) throw new Error(`case ${rkey} wasn't saved from a conversation (it has no marked reply), so there's nothing to examine`)
  if (!note.trim()) throw new Error(`case ${rkey} has no note saying what was wrong`)
  return { rkey, note: note.trim(), prompt, reply }
}

export const CRITERIA_SYSTEM = `You turn an owner's feedback on their AI agent's reply into 1 to 3 concrete, checkable criteria for future replies.

Prefer code checks. Kinds:
- {"kind": "max", "measure": <one of ${Object.keys(MEASURES).join(', ')}>, "max": <whole number>}: the reply has at most that many. Measures: ${Object.entries(MEASURES).map(([k, v]) => `${k} = ${v.about}`).join('; ')}.
- {"kind": "avoid", "phrases": ["..."]}: the reply contains none of these phrases (case-insensitive).
- {"kind": "judge", "rubric": "..."}: only when code can't decide; one short line (under 15 words) naming one thing a reply must do, so a grader can answer yes or no. Two things are two criteria.

Pick limits that a good reply to an ordinary message meets easily and the marked reply clearly breaks: "too many questions" means at most 1 question, not 0 or 5. Each criterion needs an "id" (snake_case) and a one-line "description".
Every criterion has "kind", "id", "description" and its kind's fields; one without a kind is thrown away. For example:
{"criteria": [{"kind": "max", "measure": "exclamations", "max": 0, "id": "no_exclamations", "description": "No exclamation marks"}, {"kind": "avoid", "phrases": ["great question"], "id": "no_filler_openers", "description": "No filler openers"}, {"kind": "judge", "rubric": "Passes if the reply answers the question in its first sentence.", "id": "answers_first", "description": "Answers first"}]}
Answer with JSON only: {"criteria": [...]}`

const REWRITE_SYSTEM = `You rewrite an AI agent's reply so it fixes what its owner complained about, and changes nothing else: same facts, same voice, same purpose. Answer with the new reply only, no preamble.`

const PRACTICE_SYSTEM = `You write practice messages for an AI agent. Each is a message its owner might plausibly send, where the problem the owner complained about could show up again. Vary them: topics, length, tone, casual and work messages. Model them on the owner's real messages, but don't copy them. Each must stand alone (no earlier conversation) and be answerable in a reply without a computer, files or private data.
Answer with JSON only: {"messages": ["...", ...]}`

export interface Examined {
  source: Source
  tested: Tested[]
  kept: Criterion[]
  fixed: string
  practice: { rkey: string; value: EvalCase & Record<string, unknown> }[]
}

export interface ExamineOptions {
  /** How many practice cases to write. */
  practice?: number
  /** The owner's own recent messages to the agent, to model practice messages on. */
  samples?: string[]
  /** Which set the cases are for (default practice). */
  split?: Split
  /** Messages the new ones must not repeat: a test set's practice set. */
  avoid?: string[]
  ask: Ask
  judge?: Judge
  now?: () => string
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Examine one saved case: criteria, the ones that discriminate, and practice cases holding them. Writes nothing. */
export async function examine(rkey: string, c: EvalCase & { origin?: { note?: string } }, opts: ExamineOptions): Promise<Examined> {
  const source = sourceOf(rkey, c)
  const context = `Owner's feedback: ${source.note}\n\nOwner's message:\n${clip(source.prompt, 4000)}\n\nThe agent's reply they marked:\n${clip(source.reply, 6000)}`
  const criteria = parseCriteria(jsonIn(await opts.ask(CRITERIA_SYSTEM, context)))
  if (!criteria.length) throw new Error('the examiner named no usable criteria')
  let fixed = (await opts.ask(REWRITE_SYSTEM, context)).trim()
  let tested = await discriminate(criteria, source.prompt, source.reply, fixed, opts.judge)
  // A rewrite that still breaks a criterion the marked reply breaks: one more try, told what to meet.
  const missed = tested.filter((t) => t.bad === false && t.fixed === false)
  if (missed.length) {
    fixed = (await opts.ask(REWRITE_SYSTEM, `${context}\n\nThe new reply must meet: ${missed.map((t) => t.criterion.description).join('; ')}`)).trim()
    tested = await discriminate(criteria, source.prompt, source.reply, fixed, opts.judge)
  }
  const kept = tested.filter((t) => t.kept).map((t) => t.criterion)
  const practice = kept.length ? await practiceCases(source, kept.map(toCheck), opts) : []
  return { source, tested, kept, fixed, practice }
}

/** Which set practice cases are for: `practice` to learn from (the agent's repo), `test` to measure on (held out, never trained on). */
export type Split = 'practice' | 'test'

/**
 * Practice cases for a source case, holding `checks`: the examiner's kept ones, or for a test set,
 * the ones its practice set already holds, so both sets are graded alike.
 */
export async function practiceCases(source: Source, checks: Check[], opts: ExamineOptions): Promise<{ rkey: string; value: EvalCase & Record<string, unknown> }[]> {
  const want = Math.max(0, Math.min(50, opts.practice ?? 20))
  if (!checks.length || !want) return []
  const split = opts.split ?? 'practice'
  const samples = (opts.samples ?? []).slice(0, 60).map((s) => `- ${clip(s.replace(/\s+/g, ' '), 300)}`).join('\n')
  const avoid = (opts.avoid ?? []).slice(0, 60).map((s) => `- ${clip(s.replace(/\s+/g, ' '), 200)}`).join('\n')
  const about = checks.map((k) => k.description ?? k.id).join('; ')
  const ask = `Owner's feedback: ${source.note}\nWhat a good reply must meet: ${about}\n\nThe message that prompted the bad reply:\n${clip(source.prompt, 2000)}\n\n${samples ? `Some of the owner's recent messages to the agent:\n${samples}\n\n` : ''}${avoid ? `Messages already written, which yours must not repeat or paraphrase (new topics and wording):\n${avoid}\n\n` : ''}Write ${want} practice messages.`
  const messages = ((jsonIn(await opts.ask(PRACTICE_SYSTEM, ask)) as { messages?: unknown }).messages ?? []) as unknown[]
  const prompts = [...new Set(messages.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim().slice(0, 4000)))].slice(0, want)
  const createdAt = opts.now?.() ?? new Date().toISOString()
  const label = split === 'test' ? 'Test' : 'Practice'
  return prompts.map((p, i) => ({
    rkey: practiceKey(source.rkey, i, split),
    value: {
      $type: NSID.evalCase,
      name: clip(`${label} ${i + 1}: ${source.note}`, 90),
      description: `${label} for the owner's feedback "${clip(source.note, 300)}" (case ${source.rkey}). Written by the examiner${split === 'test' ? ', held out: never train on it' : ''}; checks: ${about}.`,
      tags: [split === 'test' ? 'heldout' : 'practice', 'examiner', `source:${source.rkey}`.slice(0, 64)],
      steps: [{ turns: [p], checks }],
      limits: { seconds: 180, toolCalls: 15 },
      createdAt,
    },
  }))
}

/** The key of a source case's i-th practice (or test) case. Examining a case again overwrites them. */
export const practiceKey = (source: string, i: number, split: Split = 'practice') => `${split}-${source}`.slice(0, 480) + `-${String(i + 1).padStart(2, '0')}`

/** Whether an eval case is a practice case written for `source`. */
export const isPracticeFor = (source: string, c: { tags?: string[] }) => (c.tags ?? []).includes(`source:${source}`.slice(0, 64))
