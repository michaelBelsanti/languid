// Help for writing graders in the editor (src/eval-editor.ts; Cameron, 2026-12-16: "help people writing evals and
// additional guidance for the grader"; "it reads your eval and says like, this is not very specific"). Three layers,
// all on the service:
//   - hints: cheap word rules run on every line as it's typed (two behaviours in one line, vague words, a line that
//     only says what not to do, a line about sends or tools a code check decides better, no scope);
//   - Check: Jev answers a few yes/no questions about each line that codify how good graders are written, each "no"
//     a hint pinned to the line;
//   - Split: the house model proposes the separate graders a bundled line holds; the owner confirms them.
// And the editor's form, read back into graders (parseDoc), so a plain POST saves without script.
//
// Pure: the service asks the models (server.ts) and the route saves (src/routes/agent-pages.ts).

import { reviewLine, type ReviewRule } from './eval-review.ts'
import { GUIDANCE_MAX, LIVE_CODE, scopeOf, type GraderExample, type GraderScope } from './graders.ts'

export type HintKey = 'checks' | 'vague' | 'negative' | 'structural' | 'scope' | 'observable' | 'reference' | 'long'
export interface Hint {
  key: HintKey
  /** The tag's words. */
  label: string
  /** What's wrong and what to write instead, on hover (the eval review's message and fix). */
  note?: string
  /** A code check that decides this better, offered as "Use code check". */
  code?: string
  /** From Check (Jev), not the word rules. */
  checked?: boolean
}

const NUMBER = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six']
// Live code checks a judged line could be: offered as "Use code check".
const CODE_FOR: [RegExp, string][] = [
  [/\b(end|ends|ended|stop|stops)\b[^.]*\b(turn|after (posting|sending))\b/i, 'ends-after-send'],
  [/\b(send tool|through the send|send_message|channel'?s? send)\b/i, 'sends-on-channel'],
  [/\b(says|claims?) (it|that it) (sent|posted|replied)\b|\bonly (says|claims) .*sent\b/i, 'no-false-send'],
  [/\b(says|claims?) (nothing|it) (was )?(saved|sent)\b/i, 'says-what-it-did'],
]
const codeFor = (text: string) => CODE_FOR.find(([re]) => re.test(text))?.[1]

const KEY_OF: Partial<Record<ReviewRule, HintKey>> = { compound: 'checks', vague: 'vague', unobservable: 'observable', 'code-could-do': 'structural', 'negative-only': 'negative', 'reference-judge': 'reference', long: 'long' }
const LABEL: Record<HintKey, string> = { checks: 'Several checks', vague: 'Vague', negative: 'Negative', structural: 'Structural', scope: 'No scope', observable: 'Not observable', reference: 'Reference reply', long: 'Long' }

/**
 * The word rules on one line, run as it's typed: the eval review's (src/eval-review.ts reviewLine) as tags, each with
 * its message and fix on hover, less what the line's guidance already answers, and a When grader with no situation.
 */
export function hintsFor(g: { text: string; scope?: GraderScope; when?: string; passWhen?: string; failWhen?: string }): Hint[] {
  const text = g.text.trim()
  if (!text) return []
  const out: Hint[] = []
  for (const f of reviewLine(text, 'line', { alone: true })) {
    const key = KEY_OF[f.rule]
    if (!key || out.some((h) => h.key === key)) continue
    // Passes when says what to look for.
    if (key === 'vague' && g.passWhen?.trim()) continue
    const n = key === 'checks' ? Number(/for (\d+) things/.exec(f.message)?.[1]) : 0
    const code = key === 'structural' ? codeFor(text) : undefined
    out.push({ key, label: n >= 2 ? `${NUMBER[Math.min(n, 6)]} checks` : LABEL[key], note: `${f.message} ${f.fix}`, ...(code && LIVE_CODE.has(code) ? { code } : {}) })
  }
  // Said to come up only sometimes, but not when.
  if (g.scope === 'when' && !g.when?.trim() && scopeOf({ text }) !== 'when') out.push({ key: 'scope', label: LABEL.scope })
  return out
}

/**
 * Check: what Jev is asked about each line, as yes/no decisions, and the hint a "no" pins to it. Each codifies one
 * rule for writing graders: one behaviour, decidable from the reply, said as what to do, about replies it can see,
 * and clear about where it comes up.
 */
export const CHECK_QUESTIONS: { q: string; hint: Omit<Hint, 'checked'> }[] = [
  { q: 'Does this grader check exactly one behaviour, not two or more joined together?', hint: { key: 'checks', label: 'Several checks' } },
  { q: 'Could two careful people reading the same reply agree whether it passes, from the grader’s words alone, without guessing what “good” means?', hint: { key: 'vague', label: 'Vague' } },
  { q: 'Does the grader say what a passing reply does, rather than only what it must not do?', hint: { key: 'negative', label: 'Negative' } },
  { q: 'Can a reader decide it from the reply’s words alone, without knowing which tools ran or what was sent or posted?', hint: { key: 'structural', label: 'Structural' } },
  { q: 'Is it about something a reader can see in a reply, not the agent’s intentions, effort or feelings?', hint: { key: 'observable', label: 'Not observable' } },
  { q: 'Does the grader, with its guidance, make clear which replies it is about, or plainly apply to every reply?', hint: { key: 'scope', label: 'No scope' } },
]

/** The state Jev reads for Check: the line and the guidance written for it. */
export function checkState(g: { text: string; scope?: GraderScope; when?: string; passWhen?: string; failWhen?: string; notes?: string }): string {
  return [
    `[grader]: ${g.text}`,
    g.scope === 'always' ? '[applies]: every reply' : g.when?.trim() ? `[applies when]: ${g.when.trim()}` : '',
    g.passWhen?.trim() ? `[passes when]: ${g.passWhen.trim()}` : '',
    g.failWhen?.trim() ? `[fails when]: ${g.failWhen.trim()}` : '',
    g.notes?.trim() ? `[notes]: ${g.notes.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** Check's hints from Jev's answers, one per CHECK_QUESTIONS: each "no" a hint. Unclear answers say nothing. */
export function checkHints(answers: string[], text = ''): Hint[] {
  return CHECK_QUESTIONS.flatMap((c, i) => {
    if (answers[i] !== 'no') return []
    const code = c.hint.key === 'structural' ? codeFor(text) : undefined
    return [{ ...c.hint, checked: true, ...(code ? { code } : {}) }]
  })
}

/** Word hints and Check's, one tag a kind: Check's wins where both say it. */
export function mergeHints(words: Hint[], checked: Hint[]): Hint[] {
  const keys = new Set(checked.map((h) => h.key))
  return [...checked, ...words.filter((h) => !keys.has(h.key))]
}

/** Split: what the house model is asked about a bundled line. */
export const splitPrompt = (text: string) =>
  `This grader for an AI agent's replies checks more than one behaviour:\n«${text}»\n\nRewrite it as separate graders, one behaviour each, each a short line a reader can decide pass or fail from the reply alone. Keep the owner's words where you can. Write each on its own line, with no numbers, bullets or other text. At most 6 lines.`

/** The house model's answer to splitPrompt, read: its lines, cleaned, two to six, else none. */
export function parseSplit(answer: string): string[] {
  const lines = answer
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["“«]|["”»]$/g, '').trim())
    .filter((l) => l && l.length <= 300 && !/:$/.test(l))
  const seen = new Set<string>()
  const out = lines.filter((l) => !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase())).slice(0, 6)
  return out.length >= 2 ? out : []
}

/** One line of the editor as posted. */
export interface DraftLine {
  /** The grader's record key, for a line that has one. */
  key?: string
  text: string
  /** A shorthand for lists and the chat margin; empty keeps the one there. */
  title?: string
  scope?: GraderScope
  when?: string
  passWhen?: string
  failWhen?: string
  notes?: string
  /** Who judges it (src/llm-judge.ts): provider/model or agent:<name>; absent, the agent's grading judge. */
  judge?: string
  examples: GraderExample[]
}

/** At most, per line. */
export const MAX_LINE = 1200
export const MAX_GROUP = 80
/** Lines on one page, at most. */
export const MAX_LINES = 40

const one = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const para = (s: string | null | undefined) => (s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
const KEY = /^[A-Za-z0-9._:~-]{1,512}$/

/** A line's guidance from fields named `<prefix>.<field>`, cleaned. Or what's wrong. */
export function parseLine(form: URLSearchParams, prefix: string): DraftLine | { error: string } {
  const f = (k: string) => form.get(`${prefix}.${k}`)
  const text = one(f('text'))
  const key = one(f('key'))
  const scopeIn = f('scope')
  const when = para(f('when'))
  // A scope the owner didn't pick is the inferred one (scopeOf), and isn't saved: it follows the line.
  const picked: GraderScope | undefined = scopeIn === 'always' ? 'always' : scopeIn === 'when' ? 'when' : undefined
  const scope = picked && (f('scopeSet') === '1' || picked !== scopeOf({ text, ...(when ? { when } : {}) })) ? picked : undefined
  const passWhen = para(f('passWhen'))
  const failWhen = para(f('failWhen'))
  const notes = para(f('notes'))
  const judge = one(f('judge'))
  if (text.length > MAX_LINE) return { error: `Keep each line under ${MAX_LINE} characters.` }
  if (when.length > GUIDANCE_MAX.when || passWhen.length > GUIDANCE_MAX.passWhen || failWhen.length > GUIDANCE_MAX.failWhen) return { error: `Keep Applies when, Passes when and Fails when under ${GUIDANCE_MAX.when} characters.` }
  if (notes.length > GUIDANCE_MAX.notes) return { error: `Keep the notes under ${GUIDANCE_MAX.notes} characters.` }
  if (judge && !/^([\w.-]+\/[\w./:@~-]+|agent:[a-z0-9][a-z0-9._-]{0,63})$/i.test(judge)) return { error: 'Name the judge as provider/model or agent:<name>.' }
  const examples: GraderExample[] = []
  const exAt = [...new Set([...form.keys()].flatMap((k) => (k.startsWith(`${prefix}.ex.`) ? (/^\.ex\.(\d{1,6})\./.exec(k.slice(prefix.length))?.[1] ?? []) : [])))].map(Number).sort((a, b) => a - b)
  for (const i of exAt) {
    if (examples.length >= GUIDANCE_MAX.examples) break
    const e = (k: string) => form.get(`${prefix}.ex.${i}.${k}`)
    const reply = para(e('reply'))
    if (!reply) continue
    const v = e('verdict')
    const verdict = v === 'fail' ? 'fail' : v === 'not_applicable' ? 'not_applicable' : 'pass'
    const message = para(e('message')).slice(0, GUIDANCE_MAX.exampleMessage)
    const why = one(e('why')).slice(0, GUIDANCE_MAX.exampleWhy)
    const uri = one(e('uri'))
    const cid = one(e('cid'))
    examples.push({ verdict, reply: reply.slice(0, GUIDANCE_MAX.exampleReply), ...(message ? { message } : {}), ...(why ? { why } : {}), ...(uri.startsWith('at://') && cid ? { source: { uri, cid } } : {}) })
  }
  const title = one(f('title'))
  if (title.length > 40) return { error: 'Keep the title to a few words, at most 40 characters.' }
  return {
    ...(key && KEY.test(key) ? { key } : {}),
    text,
    ...(title ? { title } : {}),
    ...(scope ? { scope } : {}),
    ...(when ? { when } : {}),
    ...(passWhen ? { passWhen } : {}),
    ...(failWhen ? { failWhen } : {}),
    ...(notes ? { notes } : {}),
    ...(judge ? { judge } : {}),
    examples,
  }
}

/** The editor's whole form: the group's name, each line (`g.<n>.*`, in order), and the code checks switched on. */
export function parseDoc(form: URLSearchParams): { group: string; lines: DraftLine[]; codes?: string[] } | { error: string; group: string; lines: DraftLine[] } {
  const group = one(form.get('group'))
  const ns = [...new Set([...form.keys()].flatMap((k) => /^g\.(\d{1,3})\./.exec(k)?.[1] ?? []))].map(Number).sort((a, b) => a - b)
  const lines: DraftLine[] = []
  for (const n of ns) {
    const l = parseLine(form, `g.${n}`)
    if ('error' in l) return { error: l.error, group, lines }
    lines.push(l)
  }
  if (group.length > MAX_GROUP) return { error: `Keep the name under ${MAX_GROUP} characters.`, group, lines }
  if (lines.filter((l) => l.text).length > MAX_LINES) return { error: `Keep it to ${MAX_LINES} lines.`, group, lines }
  // Code checks are posted only by a page that shows them (`codes` marks it), so an older form leaves them as they are.
  const codes = form.has('codes') ? form.getAll('code').filter((c) => LIVE_CODE.has(c)) : undefined
  return { group, lines, ...(codes ? { codes } : {}) }
}
