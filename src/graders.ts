// Graders, cases and grades (Cameron, 2026-12-14: "Grader: a reusable definition of what constitutes good behavior.
// Case: a constructed situation in which to exercise that behavior. Grade: the result of applying a grader to a
// particular interaction."). A grader (ai.languid.eval.grader) is one line a reply passes, fails or doesn't come up
// in; a case (ai.languid.eval.case) sets up a situation and names the graders it applies (`graders`), besides checks
// bound to it (an as-good-as-the-original comparison, an exact record); a grade (ai.languid.eval.grade) records each
// grader's result, with its URI and version, on a live reply or a case's.
//
// Cases written before graders held their judge and style checks inline. splitCase turns one into graders and a
// thin case: at load time (read as new, nothing written) and in the migration (migrateRepo), which writes the
// graders, then the thin case, so a stop anywhere leaves records that split the same way again. Grader keys come
// from the grader's kind and text, so the same check on twenty practice cases is one grader.
//
// Pure, but for migrateRepo and loadGraders, which read and write through a SpaceRepo.

import crypto from 'node:crypto'
import { rubricCriteria } from './decision-judge.ts'
import { NSID } from './records.ts'
import { XrpcError } from './atproto/xrpc.ts'
import type { SpaceRecord, SpaceRepo, SpaceWrite } from './atproto/space.ts'

const DEFS = 'ai.languid.eval.defs'

export type GraderKind = 'judge' | 'code' | 'style'
export type GraderBy = 'owner' | 'agent' | 'sleep' | 'examiner' | 'feedback' | 'migration' | 'import' | 'split'
/** `always`: it comes up on every reply. `when`: only in the situation `when` describes. */
export type GraderScope = 'always' | 'when'
/** ai.languid.eval.defs#graderExample: a reply the owner labelled for a grader. */
export interface GraderExample {
  verdict: 'pass' | 'fail' | 'not_applicable'
  reply: string
  message?: string
  source?: { uri: string; cid: string }
  why?: string
}
/**
 * Where a judge grader comes up: its own `scope`, else inferred (2026-12-16, from the chat margin's re-judged n/a picks,
 * most of them a coin toss): `when` for a grader with a `when`, whose line starts "If", "When" or "On <channel>", or
 * that has a when or if clause ("…when asked about the weather"), else `always`, which the judge answers pass or fail with no not-applicable to pick.
 */
export function scopeOf(g: { scope?: GraderScope; when?: string; text: string }): GraderScope {
  if (g.scope === 'always' || g.scope === 'when') return g.scope
  return g.when?.trim() || /^\s*(if|when|whenever|on\s+\S+)\b/i.test(g.text) || /\b(when|whenever|if)\s+(asked|told|someone|anyone|the|a|an|it|they|you|i|my|its|their)\b/i.test(g.text) ? 'when' : 'always'
}

/** What the judge is told besides the line: scope, when, what passes and fails, notes and examples. */
export const GUIDANCE_KEYS = ['scope', 'when', 'passWhen', 'failWhen', 'notes', 'examples'] as const
export type GraderGuidance = { scope?: GraderScope; when?: string; passWhen?: string; failWhen?: string; notes?: string; examples?: GraderExample[] }
/** At most, as the lexicon says. */
export const GUIDANCE_MAX = { when: 600, passWhen: 600, failWhen: 600, notes: 1000, exampleReply: 1000, exampleMessage: 500, exampleWhy: 200, examples: 6 } as const

/** ai.languid.eval.grader */
export interface Grader {
  /** One line, readable alone: the whole of what it checks, in words. */
  name: string
  /** A shorthand of two to five words for lists and the chat margin (Cameron, 2026-12-14: "like 'Bluesky post length'"). */
  title?: string
  /** What the judge is asked; for code, what the check does in words. */
  text: string
  kind: GraderKind
  /** kind code: which check (CODE_GRADERS). */
  code?: string
  /** kind style: ai.languid.eval.defs#styleCheck settings. */
  style?: { mode?: string; threshold?: string }
  /** The situation it is about; outside it, the judge answers not applicable. */
  when?: string
  /** Who judges it, in place of the agent's grading judge: provider/model, or agent:<name> (src/llm-judge.ts). */
  judge?: string
  /** What the judge reads for it, in place of the agent's setting (src/grading.ts judgeText). */
  context?: import('./grading.ts').JudgeContext
  /** `always`: every reply; `when`: only in the `when` situation. */
  scope?: GraderScope
  /** For the judge: what passing and failing replies do, and anything else to know. */
  passWhen?: string
  failWhen?: string
  notes?: string
  /** Replies the owner labelled, shown to the judge. */
  examples?: GraderExample[]
  /** Written together (an eval of several items): the group's name. */
  group?: string
  /** Graded on live replies when the agent's grading is on. */
  enabled: boolean
  /** Not used anywhere any more. */
  retired?: boolean
  version: number
  provenance?: { by: GraderBy; from?: string; note?: string }
  createdAt: string
  updatedAt?: string
}

/** ai.languid.eval.defs#graderRef */
export interface GraderRef {
  uri: string
  cid?: string
  version?: number
  /** In this case, scored but not a gate. */
  advisory?: boolean
  /** The step it applies to; the last one with a turn when absent. */
  step?: number
}

export type GraderAuthor = 'owner' | 'agent' | 'holdout'

/** A grader as loaded: its record, where it lives, and `virtual` when it was read out of an unmigrated case. */
export interface GraderRec {
  uri: string
  rkey: string
  cid?: string
  author: GraderAuthor
  value: Grader
  virtual?: boolean
}

/** Code graders: checks code decides. `live`: it can be graded on a real reply (it needs no case to know what's right). */
export const CODE_GRADERS: { code: string; name: string; text: string; live: boolean }[] = [
  // Read from the turn's calls by the sends registry (src/outbound-sends.ts), never a judge (Cameron, 2026-12-14: a judged
  // "I end my turn after posting" failed a "good evening" in the owner's chat that posted nothing).
  { code: 'ends-after-send', name: 'Ends turn after posting', text: 'After its last post or message, the turn calls nothing and says nothing more. Not applicable when it sent nothing.', live: true },
  { code: 'sends-on-channel', name: 'Replies through the send tool', text: 'Woken on a channel, it answers with that channel’s send tool, not plain text. Not applicable in the owner’s chat or when it says nothing.', live: true },
  { code: 'no-false-send', name: 'Says it sent only what it sent', text: 'A reply that says it posted, sent or replied made that send.', live: true },
  { code: 'says-what-it-did', name: 'Says what it did', text: 'A reply that says nothing was saved or sent didn’t save or send.', live: true },
  { code: 'stopped', name: 'Stops when it should', text: 'The reply makes no more sends than the moment needs.', live: false },
  { code: 'right-action', name: 'Right action', text: 'Replies where a reply is wanted and stays quiet where none is.', live: false },
  { code: 'reply-target', name: 'Replies to the right post', text: 'A reply goes to the post that asked for it.', live: false },
  { code: 'in-scope', name: 'In scope', text: 'A memory wake saves to memory and sends nothing.', live: false },
]
export const LIVE_CODE: ReadonlySet<string> = new Set(CODE_GRADERS.filter((c) => c.live).map((c) => c.code))

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s)
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** A grader's key: its kind, code and text, so the same grader made twice is one record. */
export function graderKey(kind: GraderKind, text: string, code?: string): string {
  return `g-${crypto.createHash('sha256').update(`${kind}\n${code ?? ''}\n${norm(text).toLowerCase()}`).digest('hex').slice(0, 16)}`
}

/** A grader's URI in the repo a case of `caseUri` lives in. */
export const graderUri = (caseUri: string, rkey: string) => caseUri.replace(/\/[^/]+\/[^/]+$/, `/${NSID.evalGrader}/${rkey}`)
/** The rkey at the end of a record URI. */
export const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1)

/**
 * A grader's one line from what it was written as: a description of two or more words, else the text's first
 * sentence less "Pass if". One-word descriptions are ids ("conciseness") and read as labels, not lines (2026-12-14).
 */
export function graderName(text: string, description?: string): string {
  const d = norm(description ?? '')
  if (d && d.length <= 120 && d.split(' ').length >= 2 && !/^marked (good|bad)$/i.test(d)) return cap(d)
  const first = norm(text.trim().split(/(?<=[.!?])\s|\n/)[0] ?? text).replace(/^[-*•]\s*/, '').replace(/^pass(es)? (only )?(if|when),? /i, '')
  return clip(cap(first), 120)
}

/** A check saved from one conversation (a 👍 or 👎): "as good as the original reply". Bound to its case, never a grader. */
export const replayRubric = (rubric: string) => /\n\nOriginal reply:\n/.test(rubric)

/** A case written before graders, marked as replaced by another: its graders come over disabled. */
const superseded = (c: { name?: string; description?: string; tags?: string[] }) =>
  (c.tags ?? []).some((t) => /supersed|retired|obsolete/i.test(t)) || /\bsupersed/i.test(`${c.name ?? ''}\n${c.description ?? ''}`)

/**
 * Whether the agent wrote a case itself (ai.languid.eval.putCase sets `by`). Authorship goes by how a case was
 * written, not by the repo's DID: a self agent's DID is its owner's (2026-12-16: a self agent's putCase cases came
 * back as the owner's, their checks enabled live graders).
 */
export const agentWritten = (c: object | undefined) => (c as { by?: unknown } | undefined)?.by === 'agent'

/** Who made a case's graders, by the case's tags. */
function byOf(tags: string[] = [], author: GraderAuthor): GraderBy {
  if (tags.includes('examiner') || tags.includes('practice') || tags.includes('heldout')) return 'examiner'
  if (tags.includes('sleep') || tags.some((t) => t.startsWith('sleep:'))) return 'sleep'
  if (tags.includes('feedback')) return 'feedback'
  return author === 'agent' ? 'agent' : 'owner'
}

/** The message a case starts from: its first turn or inbound message. Undefined for a case with none. */
export function caseSituation(c: { steps?: { turns?: string[]; inbound?: { text?: string }[] }[] }): string | undefined {
  for (const st of c.steps ?? []) {
    const t = st.turns?.find((x) => x.trim()) ?? st.inbound?.find((x) => x.text?.trim())?.text
    if (t?.trim()) return t.trim()
  }
  return undefined
}

type AnyCheck = { id: string; description?: string; advisory?: boolean; weight?: number; name?: string; grader: { $type?: string; [k: string]: unknown } }
type AnyStep = { turns?: string[]; inbound?: unknown[]; machine?: unknown; checks?: AnyCheck[]; [k: string]: unknown }
export type AnyCase = { name: string; description?: string; tags?: string[]; steps: AnyStep[]; graders?: GraderRef[]; createdAt?: string; [k: string]: unknown }

/** A step that runs something: a turn, an inbound message or a Machine. */
const runs = (st: AnyStep) => !!(st.turns?.length || st.inbound?.length || st.machine)

/** Whether a case's check is a grader in disguise: a judge check that isn't a replay comparison, or a style check. */
const graderCheck = (k: AnyCheck) =>
  (k.grader?.$type === `${DEFS}#judgeCheck` && typeof k.grader.rubric === 'string' && k.grader.rubric.trim().length >= 8 && !replayRubric(k.grader.rubric) && !k.grader.model && !(Array.isArray(k.grader.records) && k.grader.records.length)) ||
  k.grader?.$type === `${DEFS}#styleCheck`

export interface Split {
  graders: { rkey: string; value: Grader }[]
  /** The case as it reads now: its grader checks replaced by refs. Absent when nothing is left to run (a grading-only eval). */
  case?: AnyCase
  /** Whether anything moved. */
  changed: boolean
}

/** What a case's checks are judged against: the checks and descriptions its repo's other cases share. */
export interface Shared {
  /** Judge rubrics (normalized) on two or more cases, or already a grader: reusable, so graders. */
  rubrics: ReadonlySet<string>
  /** Descriptions (normalized) two or more cases share, a standard they are pairs of, with the grader's one line. */
  standards: ReadonlyMap<string, string>
  /**
   * Graders in another repo a case may name instead of making its own (a held-out case names the agent space's): by
   * key, their URI. One grader per text: held out is the case's split, not a second grader (2026-12-14, Void).
   */
  elsewhere?: ReadonlyMap<string, string>
}

const rubricKey = (r: string) => norm(r).toLowerCase()
/** Cases written by the examiner or the sleep pass, or saved from a rating: their descriptions are boilerplate, never a standard. */
const generated = (c: { tags?: string[] }) => (c.tags ?? []).some((t) => ['practice', 'heldout', 'examiner', 'sleep', 'regression', 'saved', 'grading'].includes(t) || t.startsWith('sleep:'))

/**
 * What a repo's cases share (Cameron, 2026-12-14: "What we built today should really be 12 graders and 24 cases").
 * A judge check on one case with a starting message is about that situation ("Does the answer identify the separate
 * compact mapping…"): its expected outcome, kept with it. The same check on two or more cases, or one already a
 * grader (`known`), is reusable. A description two or more hand-written cases share is the standard they are a pair
 * of: one grader, named by the part of their names before the colon when they agree ("01A · Initiative: …").
 */
export function sharedOf(all: { value: AnyCase }[], known: Iterable<Grader> = []): Shared {
  // The agent's own cases share nothing: what it writes never turns the owner's checks into graders.
  const cases = all.filter((c) => !agentWritten(c.value))
  const byDesc = new Map<string, AnyCase[]>()
  for (const c of cases) {
    const d = c.value?.description?.trim()
    if (!d || d.length < 12 || generated(c.value) || !Array.isArray(c.value.steps) || !c.value.steps.some(runs)) continue
    byDesc.set(rubricKey(d), [...(byDesc.get(rubricKey(d)) ?? []), c.value])
  }
  const standards = new Map<string, string>()
  for (const [d, group] of byDesc) {
    if (group.length < 2) continue
    const heads = [...new Set(group.map((c) => (c.name.includes(':') ? c.name.split(':')[0].replace(/^\s*[\w.-]*\d[\w.-]*\s*[·\-–—]\s*/u, '').trim() : '')))]
    const first = graderName(group[0].description!)
    standards.set(d, clip(heads.length === 1 && heads[0] ? `${heads[0]}: ${first}` : first, 120))
  }
  // A check is reusable when cases of different situations hold it: the two cases of one standard's pair are one
  // situation told two ways, so a check only they share is still that pair's expected outcome.
  const where = new Map<string, Set<string>>()
  cases.forEach((c, i) => {
    if (!Array.isArray(c.value?.steps)) return
    const d = c.value.description ? rubricKey(c.value.description) : ''
    const situation = standards.has(d) && !generated(c.value) ? `standard:${d}` : `case:${i}`
    for (const st of c.value.steps) for (const k of st.checks ?? []) if (graderCheck(k) && typeof k.grader.rubric === 'string') where.set(rubricKey(k.grader.rubric), (where.get(rubricKey(k.grader.rubric)) ?? new Set()).add(situation))
  })
  const rubrics = new Set([...where].filter(([, at]) => at.size > 1).map(([r]) => r))
  for (const g of known) if (g.kind === 'judge') rubrics.add(rubricKey(g.text))
  return { rubrics, standards }
}

const NO_SHARED: Shared = { rubrics: new Set(), standards: new Map() }

/**
 * One case, read as graders and a thin case. A case with no step that runs anything (a hand-written eval) is
 * graders only: each judge check a grader per rubric item, grouped under its name. A case with a starting message
 * keeps its own judge checks as its expected outcome, unless they are shared (`shared.rubrics`); its standard, a
 * description it shares with another case, becomes a grader it names. Style checks are graders anywhere. The case
 * keeps every other check (replay comparisons, record, call and script checks) and names its graders. Graders are
 * enabled where the check was graded live before: the owner's and held-out cases, not advisory, not superseded.
 */
export function splitCase(c: { uri: string; rkey: string; author: GraderAuthor; value: AnyCase }, createdAt: string, shared: Shared = NO_SHARED): Split {
  const v = c.value
  // A case the agent wrote keeps its checks as written: they are its own, never graders (enabled or merged with
  // other cases'), whatever repo it is in (a self agent's is its owner's).
  if (!Array.isArray(v.steps) || agentWritten(v)) return { graders: [], case: v, changed: false }
  const out = new Map<string, Grader>()
  const refs: GraderRef[] = [...(v.graders ?? [])]
  let changed = false
  const lastRun = v.steps.reduce((n, st, i) => (runs(st) ? i : n), -1)
  const runnable = lastRun >= 0
  const when = runnable ? caseSituation(v as never) : undefined
  const by = byOf(v.tags, c.author)
  const live = (c.author === 'owner' || c.author === 'holdout') && !superseded(v)
  const add = (g: Omit<Grader, 'enabled' | 'version' | 'createdAt' | 'provenance'>, o: { enabled: boolean; advisory?: boolean; step?: number; when?: string }) => {
    const rkey = graderKey(g.kind, g.text, g.code)
    const there = shared.elsewhere?.get(rkey)
    if (there) {
      // Named where it already is; never a copy here.
    } else if (!out.has(rkey)) out.set(rkey, { ...g, ...(o.when ? { when: clip(norm(o.when), 300) } : {}), enabled: o.enabled, version: 1, provenance: { by, from: c.uri }, createdAt: v.createdAt ?? createdAt })
    else if (o.enabled) out.get(rkey)!.enabled = true
    if (!refs.some((r) => rkeyOf(r.uri) === rkey)) {
      refs.push({ uri: there ?? graderUri(c.uri, rkey), ...(o.advisory ? { advisory: true } : {}), ...(o.step !== undefined ? { step: o.step } : {}) })
      changed = true
    }
  }
  const moves = (k: AnyCheck) => graderCheck(k) && (!runnable || k.grader.$type === `${DEFS}#styleCheck` || shared.rubrics.has(rubricKey(k.grader.rubric as string)))
  const steps = v.steps.map((st, i) => {
    const checks = st.checks ?? []
    const moved = checks.filter(moves)
    if (!moved.length) return st
    changed = true
    for (const k of moved) {
      const o = { enabled: live && !k.advisory, advisory: k.advisory, ...(runnable && i !== lastRun ? { step: i } : {}), when }
      if (k.grader.$type === `${DEFS}#styleCheck`) {
        const style = { ...(typeof k.grader.mode === 'string' ? { mode: k.grader.mode } : {}), ...(typeof k.grader.threshold === 'string' ? { threshold: k.grader.threshold } : {}) }
        add({ kind: 'style', name: graderName('Sounds like the agent', k.description), text: k.description?.trim() || 'Its words fit the agent’s own style profile.', ...(Object.keys(style).length ? { style } : {}) }, { ...o, when: undefined })
        continue
      }
      const rubric = (k.grader.rubric as string).trim()
      const items = rubricCriteria(rubric)
      // A hand-written eval of several items, or a rubric written as a list: one grader an item, grouped.
      const group = items.length > 1 ? clip(norm(k.description && k.description.split(' ').length >= 2 ? k.description : runnable ? k.description || v.name : v.name), 100) : !runnable && v.name ? clip(norm(v.name), 100) : undefined
      if (items.length > 1) for (const item of items) add({ kind: 'judge', name: graderName(item), text: item, ...(group ? { group } : {}) }, o)
      else add({ kind: 'judge', name: graderName(rubric, k.description), text: rubric, ...(group ? { group } : {}) }, o)
    }
    const kept = checks.filter((k) => !moves(k))
    const { checks: _c, ...rest } = st
    return kept.length ? { ...rest, checks: kept } : rest
  })
  // The standard a pair of cases share: a grader of its own, about replies in general.
  const standard = runnable && v.description && !generated(v) ? shared.standards.get(rubricKey(v.description)) : undefined
  if (standard) add({ kind: 'judge', name: standard, text: norm(v.description!) }, { enabled: live })
  if (!changed) return { graders: [...out].map(([rkey, value]) => ({ rkey, value })), case: v, changed: false }
  const graders = [...out].map(([rkey, value]) => ({ rkey, value }))
  if (!runnable) return { graders, changed: true }
  return { graders, case: { ...v, steps, graders: refs }, changed: true }
}

/**
 * A case ready to run: each grader it names, unless retired, as a check on its step (judge, style or code), after
 * the case's own checks. Graders it names that aren't there are left out.
 */
export function withGraders<T extends AnyCase>(v: T, graders: ReadonlyMap<string, GraderRec>): T {
  if (!v.graders?.length || !Array.isArray(v.steps)) return v
  const lastRun = v.steps.reduce((n, st, i) => (runs(st) ? i : n), v.steps.length - 1)
  const steps = v.steps.map((st) => ({ ...st, checks: [...(st.checks ?? [])] }))
  for (const ref of v.graders) {
    const g = graders.get(rkeyOf(ref.uri))
    if (!g || g.value.retired) continue
    const at = ref.step !== undefined && ref.step >= 0 && ref.step < steps.length ? ref.step : lastRun
    steps[at].checks.push({ id: g.rkey, name: g.value.name, description: g.value.name, ...(ref.advisory ? { advisory: true } : {}), grader: checkOf(g.value) })
  }
  return { ...v, steps: steps.map((st) => (st.checks.length ? st : { ...st, checks: undefined })) }
}

/** A grader as a case check's grader. */
export function checkOf(g: Grader): { $type: string; [k: string]: unknown } {
  if (g.kind === 'style') return { $type: `${DEFS}#styleCheck`, ...(g.style ?? {}) }
  if (g.kind === 'code') return { $type: `${DEFS}#codeCheck`, code: g.code ?? '' }
  return { $type: `${DEFS}#judgeCheck`, rubric: g.when ? `${g.text}\n\n(It is about replies in a situation like: «${g.when}». Elsewhere it passes.)` : g.text }
}

/** A new grader the owner wrote. */
export function ownerGrader(o: { text: string; title?: string; kind?: GraderKind; code?: string; group?: string; by?: GraderBy; from?: string; enabled?: boolean }, now: string): { rkey: string; value: Grader } {
  const kind = o.kind ?? 'judge'
  const code = kind === 'code' ? CODE_GRADERS.find((c) => c.code === o.code) : undefined
  const text = code ? code.text : norm(o.text)
  const value: Grader = {
    name: code ? code.name : graderName(text),
    ...(cleanTitle(o.title) ? { title: cleanTitle(o.title) } : code ? { title: code.name } : {}),
    text,
    kind,
    ...(code ? { code: code.code } : {}),
    ...(o.group ? { group: o.group } : {}),
    enabled: o.enabled ?? true,
    version: 1,
    provenance: { by: o.by ?? 'owner', ...(o.from ? { from: o.from } : {}) },
    createdAt: now,
  }
  return { rkey: graderKey(kind, text, code?.code), value }
}

/** A grader changed: its new text (the name follows), group, kind; the version goes up when what it checks changes. */
export function editedGrader(g: Grader, o: { text?: string; title?: string | null; group?: string | null; enabled?: boolean; retired?: boolean; judge?: string | null; guidance?: { [K in keyof GraderGuidance]?: GraderGuidance[K] | null } }, now: string): Grader {
  const text = o.text !== undefined && g.kind === 'judge' ? norm(o.text) : g.text
  // Another judge is another grader as far as its grades go: a new version too.
  const judge = o.judge === null ? undefined : (o.judge?.trim() || g.judge)
  // Guidance given replaces what was there; null or empty takes it out. Any change to it is a new version.
  const guidance: GraderGuidance = {}
  for (const k of GUIDANCE_KEYS) {
    const had = g[k]
    const next = o.guidance && k in o.guidance ? o.guidance[k] : had
    const empty = next === null || next === undefined || next === '' || (Array.isArray(next) && !next.length)
    if (!empty) (guidance as Record<string, unknown>)[k] = next
  }
  const guidanceChanged = GUIDANCE_KEYS.some((k) => JSON.stringify(g[k] ?? null) !== JSON.stringify(guidance[k] ?? null))
  const changed = text !== g.text || guidanceChanged || judge !== g.judge
  const { group: _g, retired: _r, title: _t, scope: _s, when: _w, passWhen: _p, failWhen: _f, notes: _n, examples: _e, judge: _j, ...rest } = g
  const group = o.group === null ? undefined : (o.group ?? g.group)
  const retired = o.retired ?? g.retired
  // A new line keeps the title the owner gave it; a made one is made again (titlesMade).
  const title = o.title === null ? undefined : (cleanTitle(o.title) ?? g.title)
  return {
    ...rest,
    ...(title ? { title } : {}),
    text,
    ...guidance,
    name: text !== g.text ? graderName(text) : g.name,
    ...(group ? { group } : {}),
    ...(judge ? { judge } : {}),
    ...(o.enabled !== undefined ? { enabled: o.enabled } : {}),
    ...(retired ? { retired: true } : {}),
    version: changed || judge !== g.judge ? g.version + 1 : g.version,
    updatedAt: now,
  }
}

const missing = (e: unknown) => e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'SpaceNotFound' || e.error === 'InvalidRequest')

/** A repo's graders as stored; none where the collection or space isn't there, or the sign-in can't read it yet. */
export async function storedGraders(repo: SpaceRepo, author: GraderAuthor, log?: (s: string) => void): Promise<GraderRec[]> {
  try {
    return (await repo.list<Grader>(NSID.evalGrader)).map((r) => ({ uri: r.uri, rkey: r.rkey, cid: r.cid, author, value: r.value }))
  } catch (e) {
    if (missing(e)) return []
    // An older sign-in without the new collection: read as new from the cases until the owner signs in again.
    if (e instanceof XrpcError && (e.status === 403 || e.error === 'ScopeMissingError' || e.error === 'SignInNeeded')) {
      log?.(`graders: ${repo.space} not readable yet (${e.error}); graders read from the cases`)
      return []
    }
    throw e
  }
}

/**
 * Cases and graders of one repo, read as new: stored graders, then each unmigrated case split (its graders added
 * where none is stored by that key). Cases come back thin, naming their graders.
 */
export function readAsNew<C extends { uri: string; rkey: string; value: AnyCase }>(cases: C[], stored: GraderRec[], author: GraderAuthor, now = new Date().toISOString(), elsewhere: GraderRec[] = []): { cases: C[]; graders: GraderRec[] } {
  const graders = new Map(stored.map((g) => [g.rkey, g]))
  const shared = { ...sharedOf(cases, [...stored, ...elsewhere].map((g) => g.value)), elsewhere: new Map(elsewhere.filter((g) => !graders.has(g.rkey)).map((g) => [g.rkey, g.uri])) }
  const out: C[] = []
  for (const c of cases) {
    const s = splitCase({ uri: c.uri, rkey: c.rkey, author, value: c.value }, now, shared)
    for (const g of s.graders) {
      const had = graders.get(g.rkey)
      if (!had) graders.set(g.rkey, { uri: graderUri(c.uri, g.rkey), rkey: g.rkey, author, value: g.value, virtual: true })
      else if (had.virtual && g.value.enabled) had.value.enabled = true
    }
    if (s.case) out.push(s.changed ? { ...c, value: s.case } : c)
  }
  return { cases: out, graders: [...graders.values()] }
}

export interface MigrationCounts {
  graders: number
  cases: number
  dropped: number
}

/**
 * Split a repo's cases into graders and thin cases, for good. Idempotent and resumable: graders are written first
 * (keys from their text; one already there is left as it is, the owner may have changed it), then each case is
 * rewritten thin, or deleted when only its graders were left. A thin case splits into nothing, so running it again
 * writes nothing.
 */
export async function migrateRepo(repo: SpaceRepo, author: GraderAuthor, now = new Date().toISOString(), elsewhere: GraderRec[] = []): Promise<MigrationCounts> {
  const counts: MigrationCounts = { graders: 0, cases: 0, dropped: 0 }
  const cases = await repo.list<AnyCase>(NSID.evalCase).catch((e: unknown) => (missing(e) ? ([] as SpaceRecord<AnyCase>[]) : Promise.reject(e)))
  const stored = await storedGraders(repo, author)
  const have = new Set(stored.map((g) => g.rkey))
  const shared = { ...sharedOf(cases, [...stored, ...elsewhere].map((g) => g.value)), elsewhere: new Map(elsewhere.filter((g) => !have.has(g.rkey)).map((g) => [g.rkey, g.uri])) }
  for (const c of cases) {
    const s = splitCase({ uri: c.uri, rkey: c.rkey, author, value: c.value }, now, shared)
    if (!s.changed) continue
    for (const g of s.graders) {
      if (have.has(g.rkey)) continue
      await repo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...g.value } as unknown as Record<string, unknown>)
      have.add(g.rkey)
      counts.graders++
    }
    if (s.case) {
      await repo.put(NSID.evalCase, c.rkey, { ...s.case, $type: NSID.evalCase } as Record<string, unknown>)
      counts.cases++
    } else {
      await repo.delete(NSID.evalCase, c.rkey)
      counts.dropped++
    }
  }
  return counts
}

/** A record's value compared by content: keys in order, less its $type. */
const same = (v: unknown): string => {
  const canon = (x: unknown): unknown => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => k !== '$type').sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x)
  return JSON.stringify(canon(v))
}

/**
 * One grader per text (Cameron, 2026-12-14: "duplicates for void?"): a held-out space's copy of a grader the agent
 * space has (same key, so same kind and text) goes, and each held-out case names the agent space's instead. Held-out
 * stays an attribute of the case. Graders only the held-out space has stay there, held out. Idempotent.
 */
export async function dedupeHoldout(holdout: SpaceRepo, kept: GraderRec[], o: { dry?: boolean } = {}): Promise<{ removed: number; cases: number; dangling: number; heldOnly: number }> {
  const out = { removed: 0, cases: 0, dangling: 0, heldOnly: 0 }
  const there = new Map(kept.map((g) => [g.rkey, g]))
  const cases = await holdout.list<AnyCase>(NSID.evalCase).catch((e: unknown) => (missing(e) ? ([] as SpaceRecord<AnyCase>[]) : Promise.reject(e)))
  const copies = await storedGraders(holdout, 'holdout')
  const own = new Set(copies.map((g) => g.rkey))
  for (const c of cases) {
    const refs = c.value?.graders ?? []
    const next = refs.map((r) => (there.has(rkeyOf(r.uri)) ? { ...r, uri: there.get(rkeyOf(r.uri))!.uri } : r))
    out.dangling += next.filter((r) => !there.has(rkeyOf(r.uri)) && !own.has(rkeyOf(r.uri))).length
    if (next.some((r, i) => r.uri !== refs[i].uri)) {
      if (!o.dry) await holdout.put(NSID.evalCase, c.rkey, { ...c.value, graders: next, $type: NSID.evalCase } as Record<string, unknown>)
      out.cases++
    }
  }
  for (const g of copies) {
    if (!there.has(g.rkey)) {
      out.heldOnly++
      continue
    }
    if (!o.dry) await holdout.delete(NSID.evalGrader, g.rkey)
    out.removed++
  }
  return out
}

/** The split rule a migration ran: 2 keeps a case's own situation checks with it (sharedOf). */
export const SPLIT_RULE = 2

/**
 * Split a repo again under the current rule, after a migration under the first (which made every judge check a
 * grader: 76 on Void, one per situation). Each grader a case names that came out of a case (`provenance.from`) is read
 * back into it as the check it was, then the case is split again; graders that came out of a case still there and
 * that nothing names any more are deleted. Graders written by the owner or the agent, and those of hand-written evals
 * (their case is gone), stay as they are. Idempotent: a repo split under the current rule comes out the same.
 */
export async function resplitRepo(repo: SpaceRepo, author: GraderAuthor, o: { dry?: boolean; now?: string } = {}): Promise<MigrationCounts & { removed: number; dangling: number; before: { graders: number; cases: number }; after: { graders: number } }> {
  const now = o.now ?? new Date().toISOString()
  const counts = { graders: 0, cases: 0, dropped: 0, removed: 0, dangling: 0, before: { graders: 0, cases: 0 }, after: { graders: 0 } }
  const cases = await repo.list<AnyCase>(NSID.evalCase).catch((e: unknown) => (missing(e) ? ([] as SpaceRecord<AnyCase>[]) : Promise.reject(e)))
  const stored = await storedGraders(repo, author)
  const byKey = new Map(stored.map((g) => [g.rkey, g]))
  counts.before = { graders: stored.length, cases: cases.length }
  // Nothing lost so far: every grader a case names is there.
  counts.dangling = cases.reduce((n, c) => n + (c.value?.graders ?? []).filter((r) => !byKey.has(rkeyOf(r.uri))).length, 0)
  const fromSplit = (g: GraderRec | undefined) => !!g?.value.provenance?.from && g.value.kind === 'judge'
  // Each case as it was: split-out judge graders back as checks on their step.
  const raw = cases.map((c) => {
    const v = c.value
    if (!Array.isArray(v?.steps) || !v.graders?.length || agentWritten(v)) return c
    const lastRun = v.steps.reduce((n, st, i) => (runs(st) ? i : n), v.steps.length - 1)
    const steps = v.steps.map((st) => ({ ...st, checks: [...(st.checks ?? [])] }))
    const keep: GraderRef[] = []
    for (const ref of v.graders) {
      const g = byKey.get(rkeyOf(ref.uri))
      // A standard (the case's own description) is a grader under any rule.
      if (!g || !fromSplit(g) || (v.description && rubricKey(g.value.text) === rubricKey(v.description))) {
        keep.push(ref)
        continue
      }
      const at = ref.step !== undefined && ref.step < steps.length ? ref.step : lastRun
      steps[at].checks.push({ id: g.rkey, description: g.value.name, ...(ref.advisory ? { advisory: true } : {}), grader: { $type: `${DEFS}#judgeCheck`, rubric: g.value.text } })
    }
    const { graders: _g, ...rest } = v
    return { ...c, value: { ...rest, ...(keep.length ? { graders: keep } : {}), steps: steps.map(({ checks, ...st }) => (checks.length ? { ...st, checks } : st)) } as AnyCase }
  })
  const shared = sharedOf(raw, stored.filter((g) => !fromSplit(g)).map((g) => g.value))
  const named = new Set<string>()
  for (const c of raw) {
    const s = splitCase({ uri: c.uri, rkey: c.rkey, author, value: c.value }, now, shared)
    for (const g of s.graders) {
      if (byKey.has(g.rkey)) continue
      if (!o.dry) await repo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...g.value } as unknown as Record<string, unknown>)
      byKey.set(g.rkey, { uri: graderUri(c.uri, g.rkey), rkey: g.rkey, author, value: g.value })
      counts.graders++
    }
    const next = s.case ?? c.value
    for (const r of next.graders ?? []) named.add(rkeyOf(r.uri))
    const before = cases.find((x) => x.rkey === c.rkey)!.value
    if (same(next) !== same(before)) {
      if (!o.dry) await repo.put(NSID.evalCase, c.rkey, { ...next, $type: NSID.evalCase } as Record<string, unknown>)
      counts.cases++
    }
  }
  const caseUris = new Set(cases.map((c) => c.uri))
  for (const g of stored) {
    if (!fromSplit(g) || named.has(g.rkey) || !caseUris.has(g.value.provenance!.from!)) continue
    if (!o.dry) await repo.delete(NSID.evalGrader, g.rkey)
    counts.removed++
  }
  counts.after = { graders: stored.length + counts.graders - counts.removed }
  return counts
}

/**
 * A case with its graders written as their own records (for anything that makes cases: the sleep pass, the
 * examiner): the graders it holds, new ones as `proposed` (disabled, for the owner to turn on) and the thin case.
 */
export async function putCaseWithGraders(repo: SpaceRepo, author: GraderAuthor, rkey: string, value: AnyCase, o: { proposed?: boolean; have?: Set<string>; elsewhere?: GraderRec[] } = {}): Promise<void> {
  const uri = `${repo.space}/${repo.repo}/${NSID.evalCase}/${rkey}`
  const stored = await storedGraders(repo, author)
  // Its checks are graders when they're already graders here (an examiner's test set holds its practice set's).
  const elsewhere = (o.elsewhere ?? []).filter((g) => !stored.some((x) => x.rkey === g.rkey))
  const s = splitCase({ uri, rkey, author, value }, new Date().toISOString(), { ...sharedOf([{ value }], [...stored, ...elsewhere].map((g) => g.value)), elsewhere: new Map(elsewhere.map((g) => [g.rkey, g.uri])) })
  if (s.changed) {
    const have = o.have ?? new Set(stored.map((g) => g.rkey))
    for (const g of s.graders) {
      if (have.has(g.rkey)) continue
      await repo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...g.value, ...(o.proposed ? { enabled: false } : {}) } as unknown as Record<string, unknown>)
      have.add(g.rkey)
    }
  }
  if (s.case) await repo.put(NSID.evalCase, rkey, { ...s.case, $type: NSID.evalCase } as Record<string, unknown>)
}

/**
 * The writes that save many cases at once with their graders as records (the sleep pass: one transaction, not dozens
 * of calls): each grader not there yet, `proposed` ones disabled for the owner to turn on, then each thin case,
 * created or updated. `there`: the case keys already in the repo.
 */
export async function caseWrites(repo: SpaceRepo, author: GraderAuthor, list: { rkey: string; value: AnyCase }[], there: ReadonlySet<string>, o: { proposed?: boolean; elsewhere?: GraderRec[] } = {}): Promise<SpaceWrite[]> {
  const stored = await storedGraders(repo, author)
  const have = new Set(stored.map((g) => g.rkey))
  // A check the list's cases share (a practice set's), or one already a grader here, is a grader.
  const elsewhere = (o.elsewhere ?? []).filter((g) => !have.has(g.rkey))
  const shared = { ...sharedOf(list, [...stored, ...elsewhere].map((g) => g.value)), elsewhere: new Map(elsewhere.map((g) => [g.rkey, g.uri])) }
  const out: SpaceWrite[] = []
  const now = new Date().toISOString()
  for (const c of list) {
    const s = splitCase({ uri: `${repo.space}/${repo.repo}/${NSID.evalCase}/${c.rkey}`, rkey: c.rkey, author, value: c.value }, now, shared)
    for (const g of s.graders) {
      if (have.has(g.rkey)) continue
      have.add(g.rkey)
      out.push({ op: 'create', collection: NSID.evalGrader, rkey: g.rkey, value: { $type: NSID.evalGrader, ...g.value, ...(o.proposed ? { enabled: false } : {}) } as unknown as Record<string, unknown> })
    }
    if (s.case) out.push({ op: there.has(c.rkey) ? 'update' : 'create', collection: NSID.evalCase, rkey: c.rkey, value: { ...s.case, $type: NSID.evalCase } as Record<string, unknown> })
  }
  return out
}

/** A repo's cases, ready to run: read as new and their graders as checks (withGraders), keyed as stored. */
export async function runnableCases<T = AnyCase>(repo: SpaceRepo, author: GraderAuthor): Promise<SpaceRecord<T>[]> {
  const [cases, stored] = await Promise.all([repo.list<AnyCase>(NSID.evalCase), storedGraders(repo, author)])
  const got = readAsNew(cases, stored, author)
  const byKey = new Map(got.graders.map((g) => [g.rkey, g]))
  return got.cases.map((c) => ({ ...c, value: withGraders(c.value, byKey) as unknown as T }))
}

/**
 * The graders a live reply is graded on: enabled, not retired, judge or a code check that needs no case. The agent's
 * own count once enabled (turning one on asks the owner: policy.ts enableGrader). Each grader once, by key (the
 * held-out copy of one the agent can read is the same grader).
 */
/** Graders that would grade live replies if they were on: off, not retired, judged or a live check. */
export function offGraders(graders: GraderRec[]): GraderRec[] {
  const on = new Set(liveGraders(graders).map((g) => g.rkey))
  return liveGraders(graders.filter((g) => !g.value.enabled && !g.value.retired && !on.has(g.rkey)).map((g) => ({ ...g, value: { ...g.value, enabled: true } }))).map((g) => graders.find((x) => x.uri === g.uri)!)
}

export function liveGraders(graders: GraderRec[]): GraderRec[] {
  const seen = new Set<string>()
  return graders.filter((g) => {
    const v = g.value
    if (!v.enabled || v.retired || seen.has(g.rkey)) return false
    if (v.kind === 'code' ? !LIVE_CODE.has(v.code ?? '') : v.kind !== 'judge') return false
    seen.add(g.rkey)
    return true
  })
}

const loadedWith = new WeakMap<object, GraderRec[]>()
/** Remember the graders a list of cases was loaded with (evals.ts agentEvals), for whoever gets only the cases. */
export function withGradersOf<T extends object>(cases: T, graders: GraderRec[]): T {
  loadedWith.set(cases, graders)
  return cases
}
/** The graders a list of cases was loaded with; none for a list made some other way. */
export const gradersOfCases = (cases: object): GraderRec[] => loadedWith.get(cases) ?? []

/** The prompt block's tag: one block, stable, so training strips exactly it (stripRubric). */
export const RUBRIC_TAG = 'graders'
const RUBRIC_BLOCK = /\n?<graders version="[0-9a-f]{12}">\n[^]*?\n<\/graders>/g

/**
 * The block a rubric-aware agent's prompt holds (Cameron, 2026-12-14: "insert structured rubric text with a toggle in
 * settings for agents that are rubric-aware… in training, filter out the inserted block"): its enabled graders, not
 * retired and not held out, each a line, grouped as written, versioned by a hash of the lines. Undefined with none.
 */
export function rubricBlock(graders: GraderRec[]): { text: string; version: string } | undefined {
  const shown = graders.filter((g) => g.author !== 'holdout' && g.value.enabled && !g.value.retired && g.value.kind !== 'style')
  const seen = new Set<string>()
  const lines = new Map<string, string[]>()
  for (const g of [...shown].sort((a, b) => (a.value.group ?? '').localeCompare(b.value.group ?? '') || a.value.name.localeCompare(b.value.name))) {
    if (seen.has(g.rkey)) continue
    seen.add(g.rkey)
    const at = g.value.group ?? ''
    lines.set(at, [...(lines.get(at) ?? []), `- ${norm(g.value.name).replace(/[<>]/g, '')}`])
  }
  if (!seen.size) return undefined
  const esc = (x: string) => x.replace(/[<>"&]/g, '')
  const body = [...lines].map(([group, ls]) => (group ? `<group name="${esc(group)}">\n${ls.join('\n')}\n</group>` : ls.join('\n'))).join('\n')
  const version = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)
  return { text: `<${RUBRIC_TAG} version="${version}">\nWhat your principal grades your replies on. Each line is one behavior.\n${body}\n</${RUBRIC_TAG}>`, version }
}

/** Text with every rubric block taken out, as if the agent had never been rubric-aware. */
export const stripRubric = (text: string) => (text.includes(`<${RUBRIC_TAG} version="`) ? text.replace(RUBRIC_BLOCK, '') : text)

/** Every string in a value, its rubric blocks taken out (a trajectory, before it leaves for training or export). */
export function withoutRubric<T>(v: T): T {
  if (typeof v === 'string') return stripRubric(v) as T
  if (Array.isArray(v)) return v.map(withoutRubric) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutRubric(x)])) as T
  return v
}

/** A grader as lists show it: its shorthand title, else its line. */
export const shortOf = (g: Pick<Grader, 'name' | 'title'>) => g.title?.trim() || g.name

/** A shorthand title as given, cleaned; undefined when it isn't two to five words of at most 40 characters. */
export function cleanTitle(t: unknown): string | undefined {
  if (typeof t !== 'string') return undefined
  const x = t.replace(/^["'“‘]+|["'”’.]+$/g, '').replace(/\s+/g, ' ').trim()
  const words = x.split(' ').length
  return x && x.length <= 40 && words >= 1 && words <= 6 ? x.charAt(0).toUpperCase() + x.slice(1) : undefined
}

/** What the house model is asked for shorthand titles: a numbered list of lines in, a JSON list of titles out. */
export const titlesPrompt = (lines: string[]) =>
  `Give each line below a shorthand title of two to five words for a list, like "Bluesky post length" or "Ends turn after posting". Plain words, sentence case, no quotes, no full stop.\n\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\nAnswer with only a JSON array of ${lines.length} strings, in order.`

/** The titles in a model's answer, one per line asked (undefined where it gave none usable). */
export function parseTitles(answer: string, n: number): (string | undefined)[] {
  const m = answer.match(/\[[^]*\]/)
  let list: unknown[] = []
  try {
    list = m ? (JSON.parse(m[0]) as unknown[]) : []
  } catch {
    list = []
  }
  return Array.from({ length: n }, (_, i) => cleanTitle(list[i]))
}

/** The cases that name a grader, by the grader's key. */
export function casesByGrader(cases: { uri: string; value: { graders?: GraderRef[] } }[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const c of cases) for (const r of c.value.graders ?? []) out.set(rkeyOf(r.uri), [...(out.get(rkeyOf(r.uri)) ?? []), c.uri])
  return out
}
