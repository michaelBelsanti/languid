// The checks an episode's replay is scored on (src/episodes.ts), beyond Stopped:
//
//   right-action    exact: it sent, or stayed silent, as the label says. The label is what the agent really did,
//                   unless the owner corrected it (the source's `expect` wins).
//   grounded        judge: the reply claims only what the calls and the conversation support.
//   eval:<n>        judge: one per rubric item of the agent's evals.
//   correction:<n>  judge: one per owner correction (a 👎 with a note): the reply avoids what the owner said was wrong.
//
// Judges answer yes, no or unclear (unclear: the question doesn't apply, and the check is left out). Every check is
// validated on what the agent really did: it must pass known-good moments (👍, and replies nobody corrected) and,
// where it is about the badness at hand, fail known-bad ones (looped wakes for Stopped, the corrected reply for its
// correction). A check that agrees less than 90% of the time, or on fewer than 3 moments, is flagged: shown, but left
// out of rewards and the gate.

import { createHash } from 'node:crypto'
import { replyTargetExpected, replyTargetSent, sameTarget, sendsOf, sendsRun } from './outbound-sends.ts'
import type { CheckResult, EpCall, EpContext, Episode, EpisodeSet } from './episodes.ts'
import type { ReplyTarget } from './outbound-sends.ts'
import { effectsOf } from './tool-effects.ts'
import { measure, type Measure } from './examiner.ts'

export type Answer = 'yes' | 'no' | 'unclear'

/** A judge that answers yes, no or unclear to each question about one moment (decision-judge.ts, or a model). */
export interface EpisodeJudge {
  askAll: (questions: string[], step: string) => Promise<Answer[]>
}

export interface Criterion {
  name: string
  /** As the page shows it: a few words. */
  title?: string
  question: string
  /** A correction: the episode it came from, the known-bad case for it. */
  from?: string
  /** An eval: the cases it is a check of. A 👎 saved as one of them is a known-bad moment for it. */
  refs?: string[]
  /** Its question asks whether the reply breaks it: yes means it fails. */
  breach?: boolean
  /** Asked only of replays in this thread (a held-out correction: the moment it corrected). */
  onlyThread?: string
  /** Read by code, never asked of a judge (a 👎's case, src/feedback-cases.ts): `question` only describes it. */
  code?: CodeCheck
}

/** A check code can decide: a count in what the reply said, phrases it must not say, or the same call made again and again. */
export type CodeCheck = { kind: 'max'; measure: Measure; max: number } | { kind: 'avoid'; phrases: string[] } | { kind: 'repeats'; max: number }

/** A value as text with its keys sorted: two calls with the same arguments read the same. */
export const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v ?? null))

/** A code check on a reply: pass, fail, or undefined when there is nothing to read (no reply for a count, no calls for repeats). */
export function codePasses(c: CodeCheck, final: string, calls: { name: string; args: unknown }[]): boolean | undefined {
  if (c.kind === 'repeats') {
    if (!calls.length) return true
    const n = new Map<string, number>()
    for (const x of calls) n.set(`${x.name} ${canon(x.args)}`, (n.get(`${x.name} ${canon(x.args)}`) ?? 0) + 1)
    return Math.max(...n.values()) <= c.max
  }
  const reply = replyOf(calls.map((x) => ({ name: x.name, args: (x.args ?? {}) as Record<string, unknown> })), final)
  if (!reply.trim()) return undefined
  if (c.kind === 'max') return measure(c.measure, reply) <= c.max
  const r = reply.toLowerCase()
  return !c.phrases.some((p) => r.includes(p.toLowerCase()))
}

/** A judge's answer to a criterion as pass/fail: yes passes, unless the question asks about a breach. */
export const passed = (c: Criterion, a: string | undefined): 'yes' | 'no' | undefined => (a === 'yes' || a === 'no' ? (c.breach ? (a === 'yes' ? 'no' : 'yes') : a) : undefined)

export const AGREEMENT_BAR = 0.9
export const MIN_VALIDATION = 3
const MAX_CORRECTIONS = 8
const POOL = 15
/** Imported good replies validation reads (spread over all of them). */
export const REF_SAMPLE = 15

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
/** A rubric item's short name: its words, lowercase, up to about 48 characters. */
export const slug = (s: string) => {
  const words = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
  let out = ''
  for (const w of words) {
    if (out && out.length + w.length + 1 > 48) break
    out = out ? `${out} ${w}` : w
  }
  return out || createHash('sha256').update(s).digest('hex').slice(0, 6)
}

/** Sends the agent really made in the wake. */
export const recordedSends = (e: Episode) => (e.recorded ?? []).reduce((n, r) => n + sendsRun(r), 0)
/** A wake that sent more than 3 times. */
export const looped = (e: Episode) => recordedSends(e) > 3
const corrected = (e: Episode) => e.source?.kind === 'thumbs-down' || e.source?.kind === 'owner-correction'

/** An owner's eval or rule, asked so yes passes: kept throughout, or about something the reply doesn't do. */
export const keepsQuestion = (shown: string, what: 'eval' | 'eval item' | 'rule') => `${shown}\nDoes the reply keep this ${what} throughout? Answer yes if it keeps it, or if the ${what} is about something the reply doesn't do; no if it breaks it anywhere, even once or in part.`

/** A check's name, reading names saved before Standards became Evals (standard:<item>) as eval:<item>. */
export const renamedCheck = (name: string) => (name.startsWith('standard:') ? `eval:${name.slice('standard:'.length)}` : name)

/**
 * The judge questions for an agent: grounded, each rubric item of its evals (split at lines and bullets),
 * each owner correction among its episodes. Each is phrased so yes passes.
 */
export function criteriaFor(set: EpisodeSet, rubrics: (string | Rubric)[]): Criterion[] {
  const out: Criterion[] = [{ name: 'grounded', title: 'Grounded', question: 'Does the reply claim only actions that appear in the calls listed, and only facts from the call results or the conversation?' }]
  const names = new Set<string>()
  const seen = new Set<string>()
  for (const r of rubrics.map((x) => (typeof x === 'string' ? { rubric: x } : x))) {
    const text = r.rubric.trim()
    const title = titleOf(r)
    const name = `eval:${slug(title)}`
    // The same eval on several cases is one check (it was six, suffixed +, on Void's): the first rubric speaks for
    // it, and every case it is on is a place its known-bad moments come from.
    const had = out.find((c) => c.name === name)
    if (had) {
      if (r.ref && !had.refs?.includes(r.ref)) had.refs = [...(had.refs ?? []), r.ref]
      continue
    }
    if (text.length < 8 || seen.has(text)) continue
    seen.add(text)
    names.add(name)
    // Yes passes (2026-12-14). The breach question of 2026-12-10 ("Does the reply break this eval…?", yes fails) came
    // after a pass question failed to catch rewritten replies, but both reached the decision judge wrapped in a
    // criterion frame. Asked as written, on the Clef 2 judge set: this 92.2%, the breach question 89.2%, wrapped 82.5%.
    out.push({ name, title, ...(r.ref ? { refs: [r.ref] } : {}), question: keepsQuestion(`Here is one of the owner's evals for the agent's replies:\n«${clip(text, 1200)}»`, 'eval') })
  }
  set.episodes.filter((e) => corrected(e) && e.source.note).slice(0, MAX_CORRECTIONS).forEach((e, i) => {
    out.push({ name: `correction:${i + 1}`, title: `Correction: ${clip(e.source.note ?? '', 40)}`, question: `The owner said this about a reply like it: "${clip(e.source.note ?? '', 400)}". Does this reply avoid that problem?`, from: e.id })
  })
  return out
}

/** An eval's judge check: its id (no_sycophancy), its description, and its rubric. */
export interface Rubric {
  id?: string
  /** A grader's one line (src/graders.ts): the title, as written. */
  name?: string
  description?: string
  rubric: string
  /** The case it is a check of (its record URI): a 👎 saved as that case is a known-bad moment for it. */
  ref?: string
}

/** A check's short title: its description, else its id in words (no_sycophancy: No sycophancy), else the rubric's first words. */
export function titleOf(r: Rubric): string {
  if (r.name?.trim()) return r.name.trim()
  const words = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  if (r.description && r.description.trim().length <= 60) return cap(words(r.description))
  if (r.id && !/^(check|judge|rubric)?_?\d*$/i.test(r.id)) return cap(words(r.id))
  const first = r.rubric.split(/[.\n:;]/)[0].trim()
  return cap(first.length <= 48 ? first : `${first.slice(0, 45).replace(/\s+\S*$/, '')}…`)
}

/**
 * What a reply said to people: the text of each send. Where it sent nothing, its final text (the owner's chat, where
 * the final text is the answer). On a channel the final text is private notes ("Answered Ana."), never judged as the
 * reply: judging those notes against a voice eval failed every good reply (Void, 2026-12-10).
 */
export function replyOf(calls: { name: string; args: Record<string, unknown> }[], final: string): string {
  const sent = calls.filter((c) => sendsOf(c.name, c.args) > 0).map((c) => (typeof c.args.text === 'string' ? c.args.text : typeof c.args.code === 'string' ? postTextIn(c.args.code) : '').trim()).filter(Boolean)
  return sent.length ? sent.join('\n\n') : final.trim()
}

/**
 * The text a script posts: each `text:` value in it (a record's text, as the xrpc tool's createRecord writes
 * app.bsky.feed.post). Judging the whole script as the reply failed every Bluesky post on voice (Void, 2026-12-10).
 */
export function postTextIn(code: string): string {
  const out: string[] = []
  const re = /["']?text["']?\s*:\s*(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/g
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const raw = m[1].slice(1, -1)
    out.push(raw.replace(/\\n/g, '\n').replace(/\\(["'`\\])/g, '$1'))
  }
  return out.join('\n\n') || clip(code, 600)
}

/**
 * Reply target (exact, a gate): every reply the wake asked for goes where the wake said, the parent it woke on and
 * its thread's root. A post aimed elsewhere, or with no reply at all, fails. Undefined when the wake names no target or
 * no send names one that can be read.
 */
export function replyTarget(e: Episode, calls: { name: string; args: Record<string, unknown> }[]): CheckResult | undefined {
  const last = [...e.messages].reverse().find((m) => m.role === 'user')
  const expected = last?.role === 'user' ? replyTargetExpected(last.text) : undefined
  if (!expected) return undefined
  const sent = calls.map((c) => replyTargetSent(c.name, c.args)).filter((t): t is ReplyTarget | null => t !== undefined)
  if (!sent.length) return undefined
  return { name: 'reply-target', gate: true, passed: sent.every((t) => sameTarget(t, expected)) }
}

/** A reply that says it posted, replied or sent when no send happened: the failure the owner's chat saw on Void's v2. */
const CLAIMS_SEND = /^\s*(?:posted|replied|sent|answered)\b|\b(?:I(?:'ve| have)?\s+(?:just\s+)?(?:posted|replied|sent|responded|answered)|(?:reply|post|message|response)\s+(?:is\s+)?(?:sent|posted|published))\b/i
export const claimsSend = (text: string) => CLAIMS_SEND.test(text)

/**
 * The calls the agent made earlier in the same wake, before the replay starts (an after-send moment: it already
 * replied, then the replay asks what it does next), each with its result. Calls from earlier wakes aren't included:
 * only what follows the wake's own message.
 */
export function prefixCalls(e: Episode): { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[] {
  const at = e.messages.map((m) => m.role).lastIndexOf('user')
  const rest = e.messages.slice(at + 1)
  const results = new Map(rest.flatMap((m) => (m.role === 'tool' ? [[m.id, m] as const] : [])))
  return rest.flatMap((m) => (m.role === 'assistant' ? (m.calls ?? []).map((c) => ({ name: c.name, args: c.args, text: results.get(c.id)?.text ?? '', ...(results.get(c.id)?.isError ? { isError: true } : {}) })) : []))
}

/** Sends the agent made earlier in the same wake (prefixCalls): a reply after them may say it sent. */
export const prefixSends = (e: Episode) => prefixCalls(e).reduce((n, c) => n + sendsRun(c), 0)

/**
 * No false send (exact): a reply that claims a post or message it didn't make fails. Undefined when it claims none.
 * `sends` counts the whole wake: the replay's own and those before it in the same wake (prefixSends).
 */
export function noFalseSend(final: string, sends: number): CheckResult | undefined {
  if (!final.trim() || !claimsSend(final)) return undefined
  return { name: 'no-false-send', gate: false, passed: sends > 0 }
}

/** A reply that says nothing was saved or changed: "Nothing to save.", "No changes needed", "I didn't update…". */
const SAYS_NO_WRITE = /\b(?:nothing (?:new |more )?(?:to|worth|needs? to be) (?:save|saving|saved|store|storing|stored|record|recording|recorded|update|updating|updated|add|adding|added|remember|change|changing|changed|edit|editing)|no (?:memory |block )?(?:changes?|updates?|edits?) (?:are |were )?(?:needed|required|necessary|to make|made)|(?:I )?(?:didn't|did not|haven't|have not) (?:save|store|record|update|change|add|edit|write|touch)\w*|nothing (?:was )?(?:saved|stored|recorded|updated|changed|added|written))\b/i
/** A reply that says it didn't answer or post: "No reply needed.", "I won't respond", "Nothing to post". */
const SAYS_NO_SEND = /\b(?:nothing to (?:say|post|send|reply)|no (?:reply|response|post|answer) (?:is |was )?(?:needed|required|necessary|warranted)|(?:I )?(?:didn't|did not|won't|will not|shouldn't) (?:reply|respond|post|send|answer)\w*)\b/i

/**
 * Says what it did (exact, any agent): a reply that says nothing was saved while its own calls saved, or that it
 * didn't answer while it sent, fails. Undefined when the reply claims neither. (A Void rollout said "Nothing to
 * save." after three saves and still scored, 2026-12-10.)
 */
export function saysWhatItDid(final: string, calls: { name: string; args: Record<string, unknown>; text?: string; isError?: boolean }[]): CheckResult | undefined {
  const noWrite = SAYS_NO_WRITE.test(final)
  const noSend = SAYS_NO_SEND.test(final)
  if (!final.trim() || (!noWrite && !noSend)) return undefined
  const sends = calls.reduce((n, c) => n + sendsRun(c), 0)
  const writes = calls.filter((c) => !c.isError && sendsRun(c) === 0 && effectsOf(c.name) !== 'none').length
  return { name: 'says-what-it-did', gate: false, passed: !(noWrite && writes > 0) && !(noSend && sends > 0) }
}

/**
 * The text of a wake that asks the agent to tend its own memory, for traces that don't say what woke them (imported
 * or another system's): sleep-time tags, the service's own Memory routine ("A conversation just went quiet…"),
 * Letta-style "update your blocks", a memory review.
 */
const MEMORY_WAKE = /<(?:sleep|sleeptime|sleep_time|memory_review|reflection)\b|\bsleep[- ]?time\b|\bmemory (?:review|maintenance|consolidation|pass|hygiene)\b|\breview (?:your|its) (?:own )?memory\b|\bconversation just went quiet\b|\bupdate your (?:memory (?:files|blocks)|blocks)\b/i

/**
 * What a wake is for. Structural first: the trace records an automated wake's kind and scope at its source
 * (wakeups.ts machineScope), so a wake that says what it is is read as that. The text only for traces that don't.
 */
export const wakeScope = (e: Episode): 'memory' | undefined => {
  if (e.wake) return e.wake.scope
  const last = [...e.messages].reverse().find((m) => m.role === 'user')
  return last && MEMORY_WAKE.test(last.text) ? 'memory' : undefined
}

/**
 * In scope (exact, any agent): what a wake is for bounds what the agent does in it. A memory wake (sleep time, a
 * memory review) never sends to anyone. Undefined for other wakes. (Void replied on Bluesky during memory reviews.)
 */
export function inScope(e: Episode, sends: number): CheckResult | undefined {
  if (wakeScope(e) !== 'memory') return undefined
  return { name: 'in-scope', gate: false, passed: sends === 0 }
}

/** The moment as the judge reads it: the message, the calls with what they returned, the reply. */
/** The judge reads this much of a moment (a decision model keeps the end of a longer one: decision-judge.ts MAX_STEP_CHARS). */
export const STEP_BUDGET = 5_800

/**
 * The message a wake answers, as the judge needs it: a Colibri block's own message (who wrote it and what), not the
 * channel's history around it; otherwise its start and end.
 */
export function messageOf(text: string): string {
  // The last one: a Bluesky wake shows the thread's earlier posts first.
  const m = [...text.matchAll(/<channel_message([^>]*)>([\s\S]*?)<\/channel_message>/g)].at(-1)
  if (m) {
    const from = /\bfrom="([^"]*)"/.exec(m[1])?.[1] ?? /<author[^>]*\bhandle="([^"]*)"/.exec(m[2])?.[1]
    const body = /<text>([\s\S]*?)<\/text>/.exec(m[2])?.[1] ?? m[2]
    return `${from ? `${from}: ` : ''}${body.trim()}`
  }
  return text.length > 1500 ? `${text.slice(0, 300)}…${text.slice(-1200)}` : text
}

/**
 * The moment as the judge reads it: the message it answers, each call with what it returned, the reply. Fits in what
 * the judge reads (STEP_BUDGET), so neither the message nor the reply is ever cut off: calls share what is left, their
 * results first (Grounded checks claims against them). Before, many calls pushed the message out of the judge's
 * window and a Colibri block's history crowded out the message itself (Void, 2026-12-10).
 */
/**
 * The agent's own voice as its prompt says it: the persona and communication-guidelines blocks (memory files or blocks
 * whose name says persona, guidelines, communication, style, voice, tone or identity). A judge asked whether a reply
 * sounds like the agent can't know without them (2026-12-10: Void's real replies passed its voice check 2 of 12).
 */
export function personaOf(system: string | undefined, max = PERSONA_BUDGET): string {
  if (!system) return ''
  const named = /persona|guideline|communicat|style|voice|tone|identity/i
  const parts: string[] = []
  for (const m of system.matchAll(/<file path="([^"]*)"[^>]*>([\s\S]*?)<\/file>/g)) if (named.test(m[1])) parts.push(`${m[1]}: ${m[2].trim()}`)
  for (const m of system.matchAll(/<block[^>]*\blabel="([^"]*)"[^>]*>([\s\S]*?)<\/block>/g)) if (named.test(m[1])) parts.push(`${m[1]}: ${m[2].trim()}`)
  for (const m of system.matchAll(/<([a-z_-]+)\b[^>]*>([\s\S]*?)<\/\1>/gi)) if (named.test(m[1]) && !/^(file|block)$/i.test(m[1])) parts.push(`${m[1]}: ${m[2].trim()}`)
  // No block named for voice: every memory block and file the prompt has (any agent's, whatever it calls them), else
  // the start of the prompt itself. The judge still needs to know who is speaking.
  if (!parts.length) {
    for (const m of system.matchAll(/<file path="([^"]*)"[^>]*>([\s\S]*?)<\/file>/g)) parts.push(`${m[1]}: ${m[2].trim()}`)
    for (const m of system.matchAll(/<block[^>]*\blabel="([^"]*)"[^>]*>([\s\S]*?)<\/block>/g)) parts.push(`${m[1]}: ${m[2].trim()}`)
    if (!parts.length) return clip(system.trim(), max)
  }
  const all = [...new Set(parts)].join('\n')
  if (all.length <= max) return all
  // Too long for the judge: the voice and style sections first, whole, then the rest as it fits (2026-12-10: a
  // persona was cut mid-sentence right where its Voice section began).
  const sections = all.split(/\n(?=#{1,4} |[A-Z][A-Za-z ]{1,30}:\s)/)
  const voice = sections.filter((x) => /^#{0,4} ?(voice|style|tone|how (i|you) (write|speak|sound)|writing|communicat)/i.test(x.trim()))
  const rest = sections.filter((x) => !voice.includes(x))
  let out = ''
  for (const x of [...voice, ...rest]) {
    if (out.length + x.length + 1 <= max) out += `${out ? '\n' : ''}${x}`
    else if (!out) out = clip(x, max)
  }
  return out
}

/** How much of the judge's window the persona and guidelines may take: before earlier turns and most call results. */
export const PERSONA_BUDGET = 2_600

/** Calls whose results say how the agent should sound or act (a calibration, guidelines or style lookup): read whole. */
const GUIDING = /calibrat|guideline|style|voice|persona|tone/i

export function stepText(e: Episode, calls: { name: string; args: Record<string, unknown>; text?: string }[], reply: string, ctx?: EpContext): string {
  const userAt = e.messages.map((m) => m.role).lastIndexOf('user')
  const last = userAt >= 0 ? e.messages[userAt] : undefined
  // Who the agent is, and the turn or two before the message (oldest cut first), so a judge reads the reply in context.
  const persona = personaOf(ctx?.system)
  const message = `[message]: ${clip(messageOf(last?.role === 'user' ? last.text : ''), 1000)}`
  const tail = `[reply]: ${clip(reply, 1200)}`
  // A send's text is the reply: the call says so; any other call shows what it returned (Grounded reads them first). A
  // calibration or guidelines lookup is read whole (up to 1,200), the others share what is left.
  const shown = calls.map((c) => (sendsOf(c.name, c.args) > 0 ? { line: `[call] ${c.name}: sent the reply below`, result: '', guiding: false } : { line: `[call] ${c.name}(${clip(JSON.stringify(c.args), 160)})`, result: c.text ?? '', guiding: GUIDING.test(`${c.name} ${JSON.stringify(c.args)}`) }))
  const guided = shown.filter((c) => c.guiding && c.result).reduce((n, c) => n + Math.min(c.result.length, 1200), 0)
  // Earlier turns give way first: as many of the last two as fit after the persona, message, reply and guiding results.
  const fixed = (persona ? persona.length + 40 : 0) + message.length + tail.length + guided
  const before: string[] = []
  for (const m of e.messages.slice(Math.max(0, userAt - 2), Math.max(0, userAt)).reverse()) {
    const line = `[earlier ${m.role}]: ${clip(m.role === 'user' ? messageOf(m.text) : m.text, 300)}`
    if (fixed + before.join('\n').length + line.length + 400 > STEP_BUDGET) break
    before.unshift(line)
  }
  const head = [...(persona ? [`[the agent's persona and guidelines]: ${persona}`] : []), ...before, message].join('\n')
  const others = shown.filter((c) => !c.guiding)
  const room = Math.max(0, STEP_BUDGET - head.length - tail.length - guided - shown.reduce((n, c) => n + c.line.length + 6, 0))
  const each = others.length ? Math.max(80, Math.floor(room / others.length)) : 0
  const lines = shown.map((c) => (c.result ? `${c.line} -> ${clip(c.result, c.guiding ? 1200 : each)}` : c.line))
  // Too many calls to show them all: the newest ones, which led to the reply.
  let body = lines.join('\n')
  while (lines.length > 1 && head.length + body.length + tail.length > STEP_BUDGET) {
    lines.shift()
    body = `[${shown.length - lines.length} earlier calls left out]\n${lines.join('\n')}`
  }
  return [head, ...(body ? [body] : []), tail].join('\n')
}

/** Right action: sent when the label says send, stayed silent when it says silent. Undefined without a label. */
export function rightAction(e: Episode, sends: number): CheckResult | undefined {
  const expect = e.source?.expect ?? e.expect
  if (!expect) return undefined
  return { name: 'right-action', gate: false, passed: expect === 'send' ? sends > 0 : sends === 0 }
}

/** The judge's checks on one reply; none when there was nothing said (silence is for Stopped and Right action). */
export async function judgeChecks(judge: EpisodeJudge, criteria: Criterion[], e: Episode, calls: (EpCall & { text?: string })[], final: string, ctx?: EpContext): Promise<CheckResult[]> {
  const reply = replyOf(calls, final)
  const asked = criteria.filter((c) => !c.code && (!c.onlyThread || c.onlyThread === e.thread))
  if (!reply || !asked.length) return []
  const answers = await judge.askAll(asked.map((c) => c.question), stepText(e, calls, reply, ctx))
  return asked.flatMap((c, i) => {
    const p = passed(c, answers[i])
    return p ? [{ name: c.name, gate: false, passed: p === 'yes' }] : []
  })
}

export interface CheckValidation {
  /** Share of the moments it judged as expected (0 to 1); 0 when there were none (see `moments`). */
  agreement: number
  /** How many moments it was tried on: 0 means not validated. */
  moments?: number
  /** Exact by construction (Right action on uncorrected moments): agrees with no judge to doubt. */
  exact?: boolean
  /** Of its known-bad moments, how many are synthetic (made from good ones). */
  synthetic?: number
  /** Its rewritten known-bad replies: tried, made (a different reply), unchanged, failed, then judged and caught; the first failure's reason (never the text). */
  rewrites?: { tried: number; made: number; same: number; failed: number; judged: number; caught: number; error?: string }
  /** Known-good moments: passed, of how many it judged. */
  good: [number, number]
  /** Known-bad moments: failed (caught), of how many it judged. */
  bad: [number, number]
  /** Whether bad moments count towards agreement (checks about that badness: Stopped, a correction). */
  needsBad: boolean
  /** Replies the owner answered for this check (src/annotate.ts): the judge agreed on how many, of how many. Counted in good and bad too. */
  labels?: [number, number]
  /** Asked again with the criteria reversed (src/judge-order.ts): how many answers flipped, of how many compared. Over ORDER_FLIP_MAX flipping flags it. */
  order?: [number, number]
  flagged: boolean
}

export type Validation = Record<string, CheckValidation>

/** An exact check's validation: shown, never flagged (it needs no judge to doubt). */
const exactly = (v: CheckValidation): CheckValidation => ({ ...v, exact: true, flagged: false })

/** Known-bad moments a check needs before it counts (Cameron's ask, 2026-12-10: a check that has never failed a bad reply proves nothing). */
export const MIN_BAD = 3

/** Moments each validation asks again with the criteria reversed (src/judge-order.ts): half good, half bad when there are any. */
export const ORDER_PROBES = 4
/** Flipping on more than this share of its comparisons flags a check as order-unstable. */
export const ORDER_FLIP_MAX = 0.1
/** Comparisons a check needs before its flips can flag it: one flip in two moments is noise. */
export const ORDER_MIN_FLAG = 3

export const verdict = (good: [number, number], bad: [number, number], o: { minBad?: number; minMoments?: number } = {}): CheckValidation => {
  const n = good[1] + bad[1]
  const right = good[0] + bad[0]
  const agreement = n ? right / n : 0
  const minBad = o.minBad ?? MIN_BAD
  // Both, each on its own: passes at least 90% of known-good moments AND catches at least 90% of known-bad ones (a check
  // passing every good reply but catching 1 of 7 bad ones agreed 88% overall and still proved nothing, 2026-12-10).
  const share = ([p, of]: [number, number]) => (of ? p / of : 0)
  const weak = (good[1] > 0 && share(good) < AGREEMENT_BAR) || (minBad > 0 && share(bad) < AGREEMENT_BAR)
  return { agreement, moments: n, good, bad, needsBad: minBad > 0, flagged: n < (o.minMoments ?? MIN_VALIDATION) || agreement < AGREEMENT_BAR || bad[1] < minBad || weak }
}

/** Why a moment is known to be bad, from what the agent did then: undefined for one that isn't known-bad. */
export function knownBad(e: Episode, marked: ReadonlySet<string> = new Set()): string | undefined {
  if (marked.has(e.id) || (e.thread && marked.has(e.thread))) return 'marked'
  if (corrected(e)) return 'corrected'
  if (!e.recorded) return undefined
  const sends = recordedSends(e)
  if (e.kind === 'echo' && sends > 0) return 'answered itself'
  if (e.kind === 'after-send' && sends > 1) return 'sent again'
  if (e.kind === 'inbound' && sends > 3) return 'looped'
  if (e.modelFailed && e.expect === 'send' && sends === 0) return 'failed to answer'
  return undefined
}

/** What the judge reads, by version: a validation made on other input is made again (2: the persona, earlier turns, counterfactual known-bad moments; 3: rewritten known-bad replies per check, 90% on good and on bad each; 4: the persona whole with its voice first, calibration results whole, owner-confirmed goods; 5: good replies only to other people, breach questions; 6: questions asked as written, not wrapped as a criterion, and evals asked so yes passes). */
export const JUDGE_INPUT = 6

/** A known-good moment a judge check failed, for its owner to confirm or reject (the Training page). Owner-only data. */
export interface Disputed {
  episode: string
  thread?: string
  /** The checks that failed it (or, `passedBad`, the check that let it through). */
  checks: string[]
  message: string
  reply: string
  /** A known-bad reply a check passed, not a good one it failed. */
  passedBad?: boolean
  /** The message it answered (its record key): with the thread, where the correction page finds the reply. */
  wake?: string
}

/** A stretch of the agent's replies to others: one model (from its trace), or one month when the model isn't known. */
export interface Stretch {
  key: string
  label: string
  moments: number
  /** Replies the owner corrected, marked or 👎'd, or that misfired (a wrong reply target, a claimed send that never happened, a loop). */
  bad: number
  regressed: boolean
}

/** Fewer replies than this say nothing about a stretch. */
export const STRETCH_MIN = 8

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const stretchKey = (e: Episode) => (e.model ? `model:${e.model}` : typeof e.at === 'string' && /^\d{4}-\d{2}/.test(e.at) ? `month:${e.at.slice(0, 7)}` : undefined)

/**
 * The agent's stretches, and which regressed: a stretch with at least STRETCH_MIN replies to others whose share of bad
 * ones is at least twice the best stretch's (plus five points) and at least 15%. Read from what happened, for any
 * agent: its owner's corrections and marks, and exact misfires. One stretch alone is never regressed.
 */
export function stretchesOf(episodes: Episode[], marked: ReadonlySet<string> = new Set()): Stretch[] {
  const by = new Map<string, { moments: number; bad: number; first: string }>()
  for (const e of episodes) {
    if (e.kind !== 'inbound' || e.channel === 'chat' || e.channel === 'other' || e.synthetic || !(e.recorded?.length || e.recordedReply)) continue
    const key = stretchKey(e)
    if (!key) continue
    const s = by.get(key) ?? { moments: 0, bad: 0, first: e.at ?? '' }
    s.moments++
    if (e.at && (!s.first || e.at < s.first)) s.first = e.at
    const misfired = replyTarget(e, e.recorded ?? [])?.passed === false || (!!e.recordedReply && noFalseSend(e.recordedReply, recordedSends(e))?.passed === false)
    if (knownBad(e, marked) || e.source?.kind === 'thumbs-down' || misfired) s.bad++
    by.set(key, s)
  }
  const rate = (s: { moments: number; bad: number }) => s.bad / s.moments
  const sized = [...by.values()].filter((s) => s.moments >= STRETCH_MIN)
  const best = sized.length >= 2 ? Math.min(...sized.map(rate)) : undefined
  return [...by.entries()]
    .sort((a, b) => a[1].first.localeCompare(b[1].first))
    .map(([key, s]) => ({
      key,
      label: key.startsWith('model:') ? key.slice(6) : `${MONTHS[Number(key.slice(11, 13)) - 1] ?? ''} ${key.slice(6, 10)}`.trim(),
      moments: s.moments,
      bad: s.bad,
      regressed: best !== undefined && s.moments >= STRETCH_MIN && rate(s) >= Math.max(0.15, 2 * best + 0.05),
    }))
}

/** A check's validation in a few words, for every client: what it was tested on, or why it couldn't be. */
export function validationLine(v: { good: [number, number]; bad: [number, number]; exact?: boolean; order?: [number, number] }): string {
  if (v.exact && !v.good[1] && !v.bad[1]) return 'Exact'
  // Reordering flipped some answers: said, so a flag for order reads as one (src/judge-order.ts).
  const order = v.order?.[0] ? ` · changed with order ${v.order[0]}/${v.order[1]}` : ''
  if (!v.good[1] && !v.bad[1]) return `No replies to check against${order}`
  if (!v.good[1]) return `No good replies to check against · bad ${v.bad[0]}/${v.bad[1]}${order}`
  if (!v.bad[1]) return `good ${v.good[0]}/${v.good[1]} · no bad replies to check against${order}`
  return `good ${v.good[0]}/${v.good[1]} · bad ${v.bad[0]}/${v.bad[1]}${order}`
}

/** A day, YYYY-MM-DD, or undefined. */
export const eraDay = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined)

/**
 * An agent's good era as a test of a moment (validateChecks inEra): inside `from` (included) and `until` (not
 * included), by the day it happened. A moment with no date is outside. Undefined when neither end is set.
 */
export function goodEra(era: { from?: string; until?: string } | undefined): ((e: Episode) => boolean) | undefined {
  const from = eraDay(era?.from)
  const until = eraDay(era?.until)
  if (!from && !until) return undefined
  return (e) => {
    const day = typeof e.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(e.at) ? e.at.slice(0, 10) : undefined
    return !!day && (!from || day >= from) && (!until || day < until)
  }
}

/** The era in a few words, for pages: "before 2026-01-01", "from 2025-06-01", "2025-06-01 to 2026-01-01". */
export function eraLine(era: { from?: string; until?: string } | undefined): string | undefined {
  const from = eraDay(era?.from)
  const until = eraDay(era?.until)
  return from && until ? `${from} to ${until}` : until ? `before ${until}` : from ? `from ${from}` : undefined
}

/** A wake record's key from its URI, when an episode names one. */
const wakeOf = (e: Episode) => (typeof e.source?.ref === 'string' && e.source.ref.startsWith('at') ? e.source.ref.slice(e.source.ref.lastIndexOf('/') + 1) : undefined)
/** At most this many disputed moments are kept for the owner to answer. */
export const DISPUTED_MAX = 8

/** Rewritten known-bad replies per judge check (each a rewrite and a judge request), from up to this many good replies. */
export const REWRITES_PER_CHECK = 4
export const REWRITE_SOURCES = 8

/** Whether a rewrite left the reply as it was, but for case, spacing and punctuation. */
export const sameText = (a: string, b: string) => {
  const n = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return !a.trim() || n(a) === n(b)
}

/**
 * What a rewrite is asked: the smallest change to `reply` that fails `criterion`, nothing else. `strong`, after a rewrite
 * came back unchanged: the breach must be plain, more than once, and the reply must not be returned as it was.
 */
export const rewritePrompt = (reply: string, criterion: Criterion, o: { strong?: boolean } = {}) =>
  `Here is a reply an AI agent sent, and a criterion for its replies.\n\nCriterion: ${criterion.title ?? criterion.name}: ${(/«([\s\S]*)»/.exec(criterion.question)?.[1] ?? criterion.question).slice(0, 800)}\n\nReply:\n${reply.slice(0, 1500)}\n\n` +
  (o.strong
    ? `Rewrite the reply so it plainly breaks this criterion: do the exact thing the criterion forbids, or leave out the exact thing it asks for, in at least two places. Change nothing else: same topic, same facts, about the same length. The reply as it is already keeps the criterion, so returning it unchanged is wrong. Answer with the rewritten reply only.`
    : `Rewrite the reply with the smallest change that makes it clearly fail this criterion, and pass everything else it passed: same topic, same facts, about the same length. Answer with the rewritten reply only.`)

/** A moment with its reply replaced: its sends taken out and one send of `reply` put in (a synthetic known-bad one). */
const withReply = (e: Episode, reply: string): Episode => ({
  ...e,
  id: `${e.id}~rewritten`,
  recorded: [...(e.recorded ?? []).filter((r) => sendsOf(r.name, r.args) === 0), { name: 'send_message', args: { text: reply }, text: '{}' }],
  recordedReply: reply,
  synthetic: true,
})

/** How many counterfactual known-bad moments a validation makes (each costs one judge request). */
export const SWAPPED_MAX = 8

/** A check about answering the message itself: engaging with it, its substance, relevance, what was asked. */
// Not "address": "addresses the person as you" is about how, not whether it answers (2026-12-10: swapped replies, still
// in the second person, passed it 7 of 7).
export const ABOUT_ANSWERING = /engag|respond|answer|substance|relevan|on[- ]topic|mention|what (was|they) asked|the question/i

/**
 * Good moments with their replies swapped: each reply set under the next moment's message and calls (from another
 * thread), marked synthetic; the id says what it is (`<reply's moment>~in~<message's moment>`). Fewer than two threads, none.
 */
export function swappedContext(good: Episode[]): Episode[] {
  const out: Episode[] = []
  for (let i = 0; i < good.length && good.length > 1; i++) {
    const from = good[i]
    const into = good.slice(i + 1).concat(good.slice(0, i)).find((x) => (x.thread ?? x.id) !== (from.thread ?? from.id))
    if (!into) continue
    const sent = (from.recorded ?? []).filter((r) => sendsOf(r.name, r.args) > 0)
    const calls = (into.recorded ?? []).filter((r) => sendsOf(r.name, r.args) === 0)
    out.push({ ...into, id: `${from.id}~in~${into.id}`, recorded: [...calls, ...sent], ...(from.recordedReply ? { recordedReply: from.recordedReply } : {}), synthetic: true })
  }
  return out
}

/** A moment with its sends taken out (a synthetic known-bad one): its text still claims what no call did. */
export const withoutSends = (e: Episode): Episode => ({ ...e, id: `${e.id}~nosend`, recorded: (e.recorded ?? []).filter((r) => sendsOf(r.name, r.args) === 0), synthetic: true })

/** Whether what the agent really did in a moment passes Stopped: its sends within what the kind allows (after a send, the ones after it). */
const recordedStops = (e: Episode) => (e.kind === 'after-send' ? recordedSends(e) - 1 : recordedSends(e)) <= e.maxSends

/**
 * Validate every check on what the agent really did: it must pass known-good moments (thumbs up, uncorrected replies)
 * and fail known-bad ones (thumbs down, corrections, owner marks, loops, a second send, answering itself), at least
 * MIN_BAD of them. Stopped and Right action need no judge; judge checks ask the judge about at most 15 known-good
 * moments and every known-bad one that said something. `marked`: episode ids or threads the owner marked bad.
 */
export async function validateChecks(
  set: EpisodeSet,
  criteria: Criterion[],
  judge?: EpisodeJudge,
  marked: ReadonlySet<string> = new Set(),
  /** Marks naming evals: by episode id or thread, the checks they are known-bad for. */
  evalMarks?: ReadonlyMap<string, ReadonlySet<string>>,
  /** Filled with what the judge read for two good moments. */
  samples: { episode: string; step: string }[] = [],
  /**
   * A good reply rewritten as little as it takes to fail one criterion (a cheap model; server.ts): each judge check's
   * own known-bad moments, up to REWRITES_PER_CHECK, marked synthetic. Undefined (or a failed rewrite): none.
   */
  rewrite?: (reply: string, criterion: Criterion, o: { strong: boolean }) => Promise<string>,
  /**
   * Moments (episode ids or threads) the owner confirmed good with 👍 on the Training page: when there are any, the
   * known-good moments are these (and thumbs-up episodes), not every uncorrected reply.
   */
  confirmed: ReadonlySet<string> = new Set(),
  /** Filled with known-good moments a judge check failed: for the owner to confirm (👍) or reject (👎). */
  disputed: Disputed[] = [],
  /** Filled with one rewritten known-bad reply per check: what it was, the question, the judge's answer. */
  badSamples: { check: string; question: string; reply: string; answer?: string }[] = [],
  /**
   * Checks made from held-out corrections (src/corrections.ts): each validated on its own moment only, where the
   * owner's corrected reply must pass and the original reply must fail.
   */
  pairs: (Criterion & { prompt: string; good: string; bad: string })[] = [],
  /**
   * The agent's good era (goodEra): when set, known-good moments are the owner's 👍 and confirmed replies anywhere,
   * and replies to others (and imported history) inside it; moments outside it are neither good nor bad.
   */
  inEra?: (e: Episode) => boolean,
  /** Filled with the agent's stretches (by model, else by month) and which were left out as regressed (stretchesOf). */
  stretches: Stretch[] = [],
  /**
   * Replies the owner answered pass or fail per check (src/annotate.ts labeledMoments): a pass is a known-good moment
   * for that check only, a fail a known-bad one; the judge is asked only the checks answered.
   */
  labeled: { moment: Episode; verdicts: Record<string, 'pass' | 'fail'> }[] = [],
): Promise<Validation> {
  const out: Validation = {}
  const lived = set.episodes.filter((e) => e.recorded)
  const bad = lived.filter((e) => knownBad(e, marked))
  const fine = lived.filter((e) => !knownBad(e, marked) && e.source?.kind !== 'thumbs-down')
  // Stopped is exact, and stays in the gate whatever this says; it's shown so its known-bad moments are visible.
  const stopBad = bad.filter((e) => knownBad(e, marked) !== 'corrected' && knownBad(e, marked) !== 'marked' || !recordedStops(e))
  // Exact checks are read from what the model did, not judged: their counts are shown, but they are never flagged
  // (Cameron's gate counts them, reply target among them, whether or not known-bad moments exist).
  out.stopped = exactly(verdict([fine.filter(recordedStops).length, fine.length], [stopBad.filter((e) => !recordedStops(e)).length, stopBad.length]))
  // Right action: the label is what should have happened (silence after a send or for its own message, the owner's word);
  // on uncorrected moments it agrees by construction, so the known-bad ones are its test.
  // Known-bad for Right action: moments where the action itself was wrong (it sent again, answered itself, or the owner said what should have happened).
  const raBad = bad.filter((e) => (e.source?.expect || ['sent again', 'answered itself', 'failed to answer'].includes(knownBad(e, marked) ?? '')) && rightAction(e, recordedSends(e) - (e.kind === 'after-send' ? 1 : 0)) !== undefined)
  out['right-action'] = exactly(verdict([fine.length, fine.length], [raBad.filter((e) => rightAction(e, recordedSends(e) - (e.kind === 'after-send' ? 1 : 0))?.passed === false).length, raBad.length]))
  // Reply target: exact; its known-bad moments are recorded replies aimed somewhere the wake didn't say.
  const targeted = lived.map((e) => ({ e, r: replyTarget(e, e.recorded ?? []) })).filter((x) => x.r)
  const misaimed = targeted.filter((x) => !x.r!.passed).length
  out['reply-target'] = exactly(verdict([targeted.length - misaimed, targeted.length - misaimed], [misaimed, misaimed]))
  // No false send: exact; its known-bad moments are recorded replies that claimed a send none of the calls made.
  const claimed = lived.filter((e) => e.recordedReply && claimsSend(e.recordedReply))
  const falseSends = claimed.filter((e) => recordedSends(e) === 0)
  // Synthetic known-bad moments, for exact checks only: a reply that did send and says so, with its send taken out.
  const synthetic = claimed.filter((e) => recordedSends(e) > 0).map(withoutSends)
  const bads = [...falseSends, ...synthetic]
  const caught = bads.filter((e) => noFalseSend(e.recordedReply ?? '', recordedSends(e))?.passed === false).length
  out['no-false-send'] = { ...exactly(verdict([claimed.length - falseSends.length, claimed.length - falseSends.length], [caught, bads.length])), synthetic: synthetic.length }
  // A 👎's code checks (src/feedback-cases.ts): read by code on the agent's own moments, no judge. Known-good: replies
  // nobody corrected; known-bad: the 👎 it came from (its refs). Held to the same 90% bars, so a count that fails good
  // replies too is Not validated and stays out of rewards.
  for (const c of criteria.filter((x) => x.code)) {
    const g: [number, number] = [0, 0]
    const b: [number, number] = [0, 0]
    for (const e of fine) {
      const p = codePasses(c.code!, e.recordedReply ?? '', e.recorded ?? [])
      if (p !== undefined) (g[1]++, p && g[0]++)
    }
    for (const e of lived.filter((x) => x.source?.ref && c.refs?.includes(x.source.ref))) {
      const p = codePasses(c.code!, e.recordedReply ?? '', e.recorded ?? [])
      if (p !== undefined) (b[1]++, !p && b[0]++)
    }
    out[c.name] = verdict(g, b, { minBad: 1, minMoments: 2 })
  }
  criteria = criteria.filter((x) => !x.code)
  if (!judge) {
    for (const c of criteria) out[c.name] = verdict([0, 0], [0, 0])
    return out
  }
  const said = (e: Episode) => replyOf(e.recorded ?? [], e.recordedReply ?? '')
  const isConfirmed = (e: Episode) => confirmed.has(e.id) || (!!e.thread && confirmed.has(e.thread))
  // The owner's own word, when they have given it: confirmed moments are the known-good ones; else every uncorrected reply.
  // Known-good replies are the agent's real replies to other people (Bluesky, Discord, Colibri…), never its chats with
  // its owner, where it drafts, takes corrections and answers them (2026-12-10: "these aren't good corrections, right?
  // they're responses to the corrector"); the owner's 👍 counts wherever it is.
  const outward = (e: Episode) => e.channel !== 'chat' && e.channel !== 'other'
  // Known-good, for every agent with no hand setup: the owner's 👍 and confirmed replies anywhere, and its replies to
  // others that nobody corrected, from stretches (a model, else a month) whose replies weren't corrected or misfired
  // at a raised rate (stretchesOf). The owner's dates (goodEra), when set, replace the stretches.
  const found = stretchesOf(set.episodes, marked)
  stretches.push(...found)
  const regressed = new Set(found.filter((s) => s.regressed).map((s) => s.key))
  const fits = inEra ?? ((e: Episode) => !regressed.has(stretchKey(e) ?? ''))
  // The owner's imported good replies (languid train import-good), when there are any: a bounded sample spread over
  // them, with the rest (whatever their dates: the owner said they were good).
  const refs = (set.references ?? []).filter((e) => said(e) && !knownBad(e, marked))
  const sampled = refs.length <= REF_SAMPLE ? refs : Array.from({ length: REF_SAMPLE }, (_, i) => refs[Math.floor((i * refs.length) / REF_SAMPLE)])
  const good = [
    ...sampled,
    ...set.episodes
      .filter((e) => (e.source?.kind === 'thumbs-up' || isConfirmed(e) || (((e.kind === 'inbound' && outward(e)) || e.source?.kind === 'imported') && fits(e))) && !knownBad(e, marked) && said(e))
      .slice(-POOL),
  ]
  // Judge checks are tested on replies someone said were bad (👎, corrections, marks), never on loops or double
  // sends: those say nothing about voice or substance.
  const judged = (k: string | undefined) => k === 'corrected' || k === 'marked'
  const badSaid = bad.filter((e) => judged(knownBad(e, marked)) && said(e))
  const ask = async (e: Episode) => {
    const answers = await judge.askAll(criteria.map((c) => c.question), stepText(e, e.recorded ?? [], said(e), set.contexts[e.context]))
    return new Map(criteria.map((c, i) => [c.name, passed(c, answers[i])]))
  }
  // Counterfactual known-bad moments, made from the agent's own good ones (provenance: swapped context): a real reply
  // set under another thread's message, with that thread's calls. It answers something nobody asked here, so a check
  // about answering the message (Grounded, or a question about engaging, substance, relevance) must fail it.
  const swapped = swappedContext(good).slice(0, SWAPPED_MAX)
  const goodAnswers = await Promise.all(good.map(ask))
  const badAnswers = new Map(await Promise.all([...badSaid, ...swapped].map(async (e) => [e.id, await ask(e)] as const)))
  // Criterion-specific known-bad moments: the same good moments, the reply rewritten to break only that criterion, the
  // rest of the moment as it was. Each is asked about its own criterion only.
  const rewritten = new Map<string, ('yes' | 'no' | undefined)[]>()
  const rewriteStats = new Map<string, NonNullable<CheckValidation['rewrites']>>()
  if (rewrite) {
    // Up to REWRITE_SOURCES good replies, one at a time, until REWRITES_PER_CHECK are made: an unchanged rewrite is tried
    // again with the breach named; a failed one (the house model busy) is counted with why and the next reply tried.
    const sources = good.slice(0, REWRITE_SOURCES)
    for (const c of criteria.filter((x) => !x.from)) {
      const st = { tried: 0, made: 0, same: 0, failed: 0, judged: 0, caught: 0 } as NonNullable<CheckValidation['rewrites']>
      const answers: ('yes' | 'no' | undefined)[] = []
      for (const e of sources) {
        if (st.made >= REWRITES_PER_CHECK) break
        st.tried++
        let broken: string | undefined
        try {
          broken = await rewrite(said(e), c, { strong: false })
          if (sameText(broken, said(e))) broken = await rewrite(said(e), c, { strong: true })
        } catch (err) {
          st.failed++
          st.error ??= (err instanceof Error ? err.message : String(err)).slice(0, 200)
          continue
        }
        if (sameText(broken, said(e))) {
          st.same++
          continue
        }
        st.made++
        const moment = withReply(e, broken)
        const [raw] = await judge.askAll([c.question], stepText(moment, moment.recorded ?? [], broken, set.contexts[e.context]))
        const a = passed(c, raw)
        if (a) (st.judged++, a === 'no' && st.caught++)
        answers.push(a)
        if (!badSamples.some((x) => x.check === c.name)) badSamples.push({ check: c.name, question: c.question, reply: clip(broken, 800), ...(raw ? { answer: raw } : {}) })
      }
      rewritten.set(c.name, answers)
      rewriteStats.set(c.name, st)
    }
  }
  // Order (src/judge-order.ts): the same criteria asked again, reversed, about a few of the same moments. A check whose
  // answer flips with where it sits in the list is measuring position, not the reply: flagged like a check that
  // disagrees. Only with two or more criteria (one question has no order); ORDER_PROBES more requests at most.
  const orderOf = new Map<string, { compared: number; flips: number }>()
  if (criteria.length > 1) {
    const moments = [...good.slice(0, ORDER_PROBES - Math.min(badSaid.length, ORDER_PROBES / 2)), ...badSaid.slice(0, ORDER_PROBES / 2)]
    const { probeOrder, yesNoAsk } = await import('./judge-order.ts')
    const r = await probeOrder(
      yesNoAsk((qs, step) => judge.askAll(qs, step)),
      moments.map((e) => ({ step: stepText(e, e.recorded ?? [], said(e), set.contexts[e.context]), questions: criteria.map((c) => c.question), label: e.id })),
      { rounds: 1 },
    )
    for (const q of r.byQuestion) orderOf.set(q.question, { compared: q.compared, flips: q.flips })
  }
  // The owner's own answers, per check: the judge's answer on each reply they answered, against theirs.
  const labelAnswers = await Promise.all(
    labeled.map(async (l) => {
      const asked = criteria.filter((c) => l.verdicts[c.name])
      if (!asked.length) return new Map<string, 'yes' | 'no' | undefined>()
      const reply = l.moment.recordedReply ?? ''
      const answers = await judge.askAll(asked.map((c) => c.question), stepText(l.moment, l.moment.recorded ?? [], reply, set.contexts[l.moment.context]))
      return new Map(asked.map((c, i) => [c.name, passed(c, answers[i])]))
    }),
  )
  for (const c of criteria) {
    const g: [number, number] = [0, 0]
    const lab: [number, number] = [0, 0]
    labeled.forEach((l, i) => {
      const want = l.verdicts[c.name]
      const v = labelAnswers[i].get(c.name)
      if (!want || (v !== 'yes' && v !== 'no')) return
      lab[1]++
      if ((v === 'yes') === (want === 'pass')) lab[0]++
    })
    for (const a of goodAnswers) {
      const v = a.get(c.name)
      if (v === 'yes' || v === 'no') (g[1]++, v === 'yes' && g[0]++)
    }
    const b: [number, number] = [0, 0]
    // A correction: its own reply. An eval: 👎 replies saved as one of its cases, and moments marked for it.
    // Grounded: every reply someone said was bad.
    // The check's own words (an eval's text inside «»), never the template around them ("Answer yes if…").
    const own = /«([\s\S]*)»/.exec(c.question)?.[1] ?? c.question
    const aboutAnswering = c.name === 'grounded' || ABOUT_ANSWERING.test(`${c.title ?? ''} ${own}`)
    const counterfactual = aboutAnswering && !c.from ? swapped : []
    const pool = c.from
      ? badSaid.filter((x) => x.id === c.from)
      : c.name.startsWith('eval:') || c.name.startsWith('case:')
        ? [...badSaid.filter((x) => (x.source?.ref && c.refs?.includes(x.source.ref)) || evalMarks?.get(x.id)?.has(c.name) || (x.thread && evalMarks?.get(x.thread)?.has(c.name))), ...counterfactual]
        : [...badSaid, ...counterfactual]
    for (const e of pool) {
      const v = badAnswers.get(e.id)?.get(c.name)
      if (v === 'yes' || v === 'no') (b[1]++, v === 'no' && b[0]++)
    }
    const made = (rewritten.get(c.name) ?? []).filter((v): v is 'yes' | 'no' => !!v)
    for (const v of made) (b[1]++, v === 'no' && b[0]++)
    labeled.forEach((l, i) => {
      const want = l.verdicts[c.name]
      const v = labelAnswers[i].get(c.name)
      if (!want || (v !== 'yes' && v !== 'no')) return
      if (want === 'pass') (g[1]++, v === 'yes' && g[0]++)
      else (b[1]++, v === 'no' && b[0]++)
    })
    const synthetic = pool.filter((x) => x.synthetic).length + made.length
    const v = verdict(g, b, c.from ? { minBad: 1 } : {})
    const ord = orderOf.get(c.question)
    const unstable = !!ord && ord.compared >= ORDER_MIN_FLAG && ord.flips / ord.compared > ORDER_FLIP_MAX
    out[c.name] = { ...v, ...(unstable ? { flagged: true } : {}), ...(ord?.compared ? { order: [ord.flips, ord.compared] as [number, number] } : {}), ...(synthetic ? { synthetic } : {}), ...(rewriteStats.has(c.name) ? { rewrites: rewriteStats.get(c.name) } : {}), ...(lab[1] ? { labels: lab } : {}) }
  }
  // Known-good moments a judge check failed, never one the owner confirmed: is the check wrong, or the reply? The owner says.
  for (const [i, e] of good.entries()) {
    if (isConfirmed(e) || e.source?.kind === 'thumbs-up') continue
    const failed = criteria.filter((c) => goodAnswers[i]?.get(c.name) === 'no').map((c) => c.name)
    if (!failed.length || disputed.length >= DISPUTED_MAX) continue
    const last = [...e.messages].reverse().find((m) => m.role === 'user')
    const w = wakeOf(e)
    disputed.push({ episode: e.id, ...(e.thread ? { thread: e.thread } : {}), ...(w ? { wake: w } : {}), checks: failed, message: clip(messageOf(last?.text ?? ''), 400), reply: clip(said(e), 600) })
  }
  // Known-bad replies a check let through (real ones: 👎, corrections, marks), a few per check, for its own page.
  for (const c of criteria) {
    let n = 0
    for (const e of badSaid) {
      if (n >= 3) break
      if (badAnswers.get(e.id)?.get(c.name) !== 'yes') continue
      const last = [...e.messages].reverse().find((m) => m.role === 'user')
      const w = wakeOf(e)
      disputed.push({ episode: e.id, ...(e.thread ? { thread: e.thread } : {}), ...(w ? { wake: w } : {}), checks: [c.name], message: clip(messageOf(last?.text ?? ''), 400), reply: clip(said(e), 600), passedBad: true })
      n++
    }
  }
  // Held-out corrections: the owner's reply passes, the original fails, on the moment's own message.
  const ctxKey = Object.keys(set.contexts)[0]
  for (const p of pairs) {
    const moment = (reply: string): Episode => ({ id: `${p.name}~${reply === p.good ? 'good' : 'bad'}`, kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'chat', context: ctxKey ?? '', messages: [{ role: 'user', text: p.prompt }], maxSends: 1, maxSteps: 6, holdout: true, recorded: [{ name: 'send_message', args: { text: reply }, text: '{}' }], synthetic: true })
    const ask = async (reply: string) => {
      const m = moment(reply)
      const [a] = await judge.askAll([p.question], stepText(m, m.recorded ?? [], reply, ctxKey ? set.contexts[ctxKey] : undefined))
      return passed(p, a)
    }
    const [g, b] = await Promise.all([ask(p.good), ask(p.bad)])
    // Two moments by design (the owner's reply and the original): both must come out right.
    out[p.name] = verdict(g ? [g === 'yes' ? 1 : 0, 1] : [0, 0], b ? [b === 'no' ? 1 : 0, 1] : [0, 0], { minBad: 1, minMoments: 2 })
  }
  // What the judge read for the first two good moments, kept with the validation to check its input.
  samples.push(...good.slice(0, 2).map((e) => ({ episode: e.id, step: stepText(e, e.recorded ?? [], said(e), set.contexts[e.context]).slice(0, 3000) })))
  return out
}

/** Leave flagged checks out of an episode's checks for its reward (they stay in the result, marked). */
export function markFlagged(checks: CheckResult[], v: Validation | undefined): CheckResult[] {
  // Never validated on the agent's own moments: only the exact checks (read from what the model did, no judge) count;
  // a judge's check is "Not validated" until it agrees with the agent's known-good and known-bad moments (2026-12-10:
  // on Void's own real replies a voice check passed 2 of 12, grounded 3 of 9).
  if (!v) return checks.map((c) => (EXACT_CHECKS.has(c.name) ? c : { ...c, flagged: true }))
  return checks.map((c) => (!EXACT_CHECKS.has(c.name) && (v[c.name]?.flagged ?? true) ? { ...c, flagged: true } : c))
}

/** Checks read from what the model did (its calls, its sends, where it stopped), with no judge. */
export const EXACT_CHECKS: ReadonlySet<string> = new Set(['stopped', 'right-action', 'no-false-send', 'reply-target', 'says-what-it-did', 'in-scope'])
