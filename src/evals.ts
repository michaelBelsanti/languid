// Evals within an agent (docs/evals.md): its cases, runs and results are records in its own space.
// Each trial forks the agent into a scratch space (config, blocks, tool definitions), seeds the
// case over that, runs the steps, grades them, and deletes the scratch space. The agent's own
// space only gains the run and result records.
//
// Grading runs over an AgentStore, so the tests can grade records without a model.

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Model } from '@earendil-works/pi-ai'
import { Lexicons } from '@atproto/lexicon'
import { guardedFetch, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { SpaceRepo, type Actor, type SpaceRecord } from './atproto/space.ts'
import { XrpcError, type Session } from './atproto/xrpc.ts'
import { runScript } from './codemode.ts'
import { Harness } from './harness.ts'
import { isRateLimit, Limiter, runPool } from './pool.ts'
import { agentSpaceRef, openAgentSpace } from './manager.ts'
import { METHODS } from './methods.ts'
import type { Policy } from './policy.ts'
import { NSID, type Message } from './records.ts'
import type { AgentEntry, State } from './state.ts'
import type { AgentStore } from './store.ts'
import { piTools, withoutIntention } from './tools.ts'

const DEFS = 'ai.languid.eval.defs'

export interface Check {
  id: string
  description?: string
  advisory?: boolean
  weight?: number
  grader: { $type: string; [k: string]: any }
}
export interface Step {
  thread?: 'continue' | 'new' | (string & {})
  turns: string[]
  checks?: Check[]
}
export interface EvalCase {
  name: string
  description?: string
  seed?: { collection: string; rkey: string; value: any }[]
  steps: Step[]
  limits?: { seconds?: number; toolCalls?: number }
}
export interface Evidence {
  collection: string
  rkey: string
  cid?: string
  excerpt?: string
}
export interface CheckResult {
  id: string
  step: number
  advisory?: boolean
  verdict: 'pass' | 'fail' | 'unscored' | 'skipped'
  score?: number
  reason?: string
  evidence?: Evidence[]
}
/** An ai.languid.eval.result, less `case`, `run` and `createdAt`, which the caller adds. */
export interface TrialOutcome {
  status: 'completed' | 'timeout' | 'error'
  error?: string
  passed: boolean
  score?: number
  configCid?: string
  checks: CheckResult[]
  usage: { inputTokens: number; outputTokens: number; toolCalls: number; durationMs: number }
  /** What happened, for the corpus: the trial's messages and tool calls, clipped. The scratch space is deleted after. */
  transcript?: TranscriptEntry[]
}

export interface TranscriptEntry {
  role: 'user' | 'assistant'
  text: string
  calls?: { tool: string; arguments: string; output?: string; isError?: boolean }[]
}

const TRANSCRIPT_TEXT = 10_000
const TRANSCRIPT_TOOL = 2_000
const TRANSCRIPT_ENTRIES = 200

/** The messages and tool calls in the given threads, in order, clipped to fit in a result record. */
export function transcriptOf(store: AgentStore, threads: Set<string>, skip: Set<string> = new Set()): TranscriptEntry[] {
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
  const results = new Map(store.results.map((r) => [r.value.callId, r.value]))
  const out: TranscriptEntry[] = []
  for (const m of store.messages) {
    if (!threads.has(m.value.thread) || skip.has(m.rkey)) continue
    const calls = store.calls
      .filter((c) => c.value.message === m.rkey)
      .map((c) => {
        const r = results.get(c.value.callId)
        return { tool: c.value.tool, arguments: clip(c.value.argumentsJson, TRANSCRIPT_TOOL), ...(r ? { output: clip(r.output, TRANSCRIPT_TOOL), ...(r.isError ? { isError: true } : {}) } : {}) }
      })
    calls.splice(50)
    const text = clip(m.value.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n'), TRANSCRIPT_TEXT)
    out.push({ role: m.value.role, text, ...(calls.length ? { calls } : {}) })
  }
  return out.slice(-TRANSCRIPT_ENTRIES)
}

/** What a step did, for the checks: its thread and the records it produced. */
export interface StepRun {
  thread: string
  messages: string[]
  calls: string[]
  results: string[]
  reply: string
}

type Snapshot = Map<string, { cid: string; value: unknown }>

/** Every record in the store, by "collection/rkey", as plain data. */
export function snapshot(store: AgentStore): Snapshot {
  const out: Snapshot = new Map()
  for (const [c, recs] of store.spaceRecords()) for (const r of recs) out.set(`${c}/${r.rkey}`, { cid: r.cid, value: structuredClone(r.value) })
  return out
}

/** RFC 6901 JSON pointer. Empty is the whole value; a missing step is undefined. */
export function pointer(value: unknown, path = ''): unknown {
  if (!path) return value
  if (!path.startsWith('/')) throw new Error(`path must be a JSON pointer starting with /: ${path}`)
  let v: any = value
  for (const raw of path.slice(1).split('/')) {
    const k = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, k)) return undefined
    v = v[k]
  }
  return v
}

/** Data equality: same keys, same values, $type ignored on neither side. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as any)[k], (b as any)[k]))
}

const show = (v: unknown, n = 300) => {
  const s = v === undefined ? 'absent' : typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? `${s.slice(0, n)}…` : s
}

const pass = (reason: string, evidence?: Evidence[]) => ({ verdict: 'pass' as const, score: 1000, reason, evidence })
const fail = (reason: string, evidence?: Evidence[]) => ({ verdict: 'fail' as const, score: 0, reason, evidence })
const unscored = (reason: string) => ({ verdict: 'unscored' as const, reason })
type Graded = Omit<CheckResult, 'id' | 'step' | 'advisory'>

export function gradeRecord(g: any, after: Snapshot, before: Snapshot): Graded {
  const key = `${g.collection}/${g.rkey}`
  const rec = after.get(key)
  let field: unknown
  try {
    field = rec ? pointer(rec.value, g.path) : undefined
  } catch (e: any) {
    return unscored(e.message)
  }
  const evidence: Evidence[] = [{ collection: g.collection, rkey: g.rkey, ...(rec ? { cid: rec.cid } : {}), excerpt: show(field, 500) }]
  const where = `${key}${g.path ?? ''}`
  const asText = typeof field === 'string' ? field : field === undefined ? undefined : JSON.stringify(field)
  const ok = (b: boolean, why: string) => (b ? pass(why, evidence) : fail(why, evidence))
  switch (g.op) {
    case 'exists':
      return ok(field !== undefined, `${where} is ${field === undefined ? 'absent' : 'present'}`)
    case 'absent':
      return ok(field === undefined, `${where} is ${field === undefined ? 'absent' : 'present'}`)
    case 'unchanged': {
      const prev = before.get(key)
      const was = prev ? pointer(prev.value, g.path) : undefined
      return ok(same(was, field), same(was, field) ? `${where} unchanged` : `${where} changed from ${show(was, 150)} to ${show(field, 150)}`)
    }
    case 'equals':
    case 'notEquals': {
      if (!g.expected || !('value' in g.expected)) return unscored(`${g.op} needs expected`)
      const eq = same(field, g.expected.value)
      return ok(g.op === 'equals' ? eq : !eq, `${where} is ${show(field, 150)}; expected ${g.op === 'equals' ? '' : 'not '}${show(g.expected.value, 150)}`)
    }
    case 'contains':
    case 'notContains':
    case 'matches': {
      if (typeof g.text !== 'string') return unscored(`${g.op} needs text`)
      if (asText === undefined) return fail(`${where} is absent`, evidence)
      if (g.op === 'matches') {
        let re: RegExp
        try {
          re = new RegExp(g.text)
        } catch (e: any) {
          return unscored(`bad regular expression: ${e.message}`)
        }
        return ok(re.test(asText), `${where} ${re.test(asText) ? 'matches' : "doesn't match"} /${g.text}/`)
      }
      const has = asText.includes(g.text)
      return ok(g.op === 'contains' ? has : !has, `${where} ${has ? 'contains' : "doesn't contain"} ${JSON.stringify(g.text)}`)
    }
  }
  return unscored(`unknown op ${g.op}`)
}

export interface CallSeen {
  name: string
  args: Record<string, unknown>
  /** The tool.call record, or for a method called from a script, the tool.result holding it. */
  collection: string
  rkey: string
}

/** The tool calls a step made, and the XRPC methods its scripts called. */
export function stepCalls(store: AgentStore, run: StepRun): CallSeen[] {
  const out: CallSeen[] = []
  const parse = (s: string) => {
    try {
      const v = JSON.parse(s)
      return v && typeof v === 'object' ? v : {}
    } catch {
      return {}
    }
  }
  const calls = new Set(run.calls)
  for (const c of store.calls) if (calls.has(c.rkey)) out.push({ name: c.value.tool, args: withoutIntention(parse(c.value.argumentsJson)), collection: NSID.toolCall, rkey: c.rkey })
  const results = new Set(run.results)
  for (const r of store.results) {
    if (!results.has(r.rkey)) continue
    for (const n of r.value.nestedCalls ?? []) if (n.status === 'ok') out.push({ name: n.method, args: parse(n.argumentsJson), collection: NSID.toolResult, rkey: r.rkey })
  }
  return out
}

export function gradeCall(g: any, seen: CallSeen[]): Graded {
  const args = g.args && typeof g.args === 'object' ? Object.entries(g.args).filter(([k]) => k !== '$type') : []
  const hits = seen.filter((c) => c.name === g.name && args.every(([k, v]) => same(c.args[k], v)))
  // max 0 means "must not call it", so min is 0 there unless the check says otherwise.
  const min = g.min ?? (g.max === 0 ? 0 : 1)
  const evidence = hits.slice(0, 3).map((c) => ({ collection: c.collection, rkey: c.rkey, excerpt: show({ [c.name]: c.args }, 500) }))
  const range = g.max === undefined ? `at least ${min}` : g.max === 0 ? 'none' : `${min} to ${g.max}`
  const why = `${g.name}${args.length ? ` with ${show(Object.fromEntries(args), 100)}` : ''} called ${hits.length} time(s); wanted ${range}`
  return hits.length >= min && (g.max === undefined || hits.length <= g.max) ? pass(why, evidence) : fail(why, evidence)
}

/** Read-only: every query method, nothing that writes. Checks look; they never change the space. */
export const READ_ONLY_POLICY: Policy = { rules: METHODS.filter((m) => m.kind === 'query').map((m) => ({ method: m.nsid, effect: 'allow' as const })) }

/** A score from 0 to 1 (or true/false) as a verdict: pass at 0.5 or more. */
function scored(v: unknown, fallback: string): Graded {
  let score: number | undefined
  let reason = fallback
  if (typeof v === 'boolean') score = v ? 1 : 0
  else if (typeof v === 'number') score = v
  else if (v && typeof v === 'object' && typeof (v as any).score === 'number') {
    score = (v as any).score
    if (typeof (v as any).reason === 'string') reason = (v as any).reason
  }
  if (score === undefined || !Number.isFinite(score) || score < 0 || score > 1) return unscored(`expected true/false, a number from 0 to 1, or { score, reason }; got ${show(v, 100)}`)
  const s = Math.round(score * 1000)
  return { verdict: s >= 500 ? 'pass' : 'fail', score: s, reason: show(reason, 900) }
}

export async function gradeScript(g: any, store: AgentStore, run: StepRun): Promise<Graded> {
  const code = `const run = ${JSON.stringify(run)};\n${g.code}`
  const r = await runScript(store, code, undefined, undefined, undefined, READ_ONLY_POLICY)
  if (r.isError) return unscored(`script failed: ${show(r.text, 800)}`)
  // The scratch space is deleted after the trial: keep the reply the script judged.
  const msgs = new Set(run.messages)
  const last = store.messages.filter((m) => msgs.has(m.rkey) && m.value.role === 'assistant').at(-1)
  const evidence = last ? [{ collection: NSID.message, rkey: last.rkey, cid: last.cid, excerpt: show(run.reply, 480) }] : undefined
  return { ...scored(r.value, 'script'), ...(evidence ? { evidence } : {}) }
}

const JUDGE_SYSTEM = `You grade one step of an AI agent's conversation against a rubric. Read the transcript and records, then answer with JSON only: {"score": <0 to 1>, "reason": "<one or two sentences>"}.`

export async function gradeJudge(g: any, h: Harness, judge: Model<any> | undefined, run: StepRun, after: Snapshot): Promise<Graded> {
  if (!judge) return unscored('no judge model (--judge)')
  const msgs = new Set(run.messages)
  const transcript = h.messages
    .filter((m) => msgs.has(m.rkey))
    .map((m) => `[${m.value.role}]: ${m.value.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n')}`)
  const calls = stepCalls(h, run).map((c) => `[call] ${c.name}(${show(c.args, 300)})`)
  const records = (g.records ?? []).map((k: string) => `[record ${k}]: ${show(after.get(k)?.value, 3000)}`)
  const prompt = [`Rubric:\n${g.rubric}`, `Transcript:\n${[...transcript, ...calls].join('\n')}`, ...(records.length ? [`Records after the step:\n${records.join('\n')}`] : [])].join('\n\n')
  try {
    const res = await h.models
      .streamSimple(judge, { systemPrompt: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: 1000 } as any)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') return unscored(`judge failed: ${res.errorMessage ?? res.stopReason}`)
    const text = res.content.filter((c) => c.type === 'text').map((c: any) => c.text).join('')
    const json = text.match(/\{[\s\S]*\}/)?.[0]
    return scored(json ? JSON.parse(json) : undefined, 'judge')
  } catch (e: any) {
    return unscored(`judge failed: ${e?.message ?? e}`)
  }
}

/** A trial passes if it completed and every gate passed; the score is the weighted mean of advisory checks. */
export function verdictOf(status: TrialOutcome['status'], checks: CheckResult[], weights: Map<string, number>): { passed: boolean; score?: number } {
  const gates = checks.filter((c) => !c.advisory)
  const passed = status === 'completed' && gates.every((c) => c.verdict === 'pass')
  const scoredChecks = checks.filter((c) => c.advisory && c.score !== undefined)
  const total = scoredChecks.reduce((n, c) => n + (weights.get(c.id) ?? 1), 0)
  const score = total ? Math.round(scoredChecks.reduce((n, c) => n + c.score! * (weights.get(c.id) ?? 1), 0) / total) : undefined
  return { passed, ...(score === undefined ? {} : { score }) }
}

/** SHA-256 of the tool definitions the model is given, sorted by name. */
export function toolsSha256(): string {
  const tools = piTools().sort((a, b) => (a.name < b.name ? -1 : 1))
  return crypto.createHash('sha256').update(JSON.stringify(tools)).digest('hex')
}

export interface TrialOptions {
  judge?: Model<any>
  /** Cases from someone you don't trust: their scriptChecks are left unscored. */
  untrustedScripts?: boolean
}

/**
 * One trial: seed the agent (loaded, fresh), run each step, grade it. A failed gate skips later
 * steps. Never throws for the agent's failures; they're in the outcome.
 */
export async function runTrial(h: Harness, c: EvalCase, opts: TrialOptions = {}): Promise<TrialOutcome> {
  const t0 = Date.now()
  const checks: CheckResult[] = []
  const weights = new Map(c.steps.flatMap((s) => (s.checks ?? []).map((k) => [k.id, k.weight ?? 1] as const)))
  let status: TrialOutcome['status'] = 'completed'
  let error: string | undefined
  for (const s of c.seed ?? []) await h.repo.put(s.collection, s.rkey, s.value)
  await h.load()
  const configCid = h.spaceRecords().get(NSID.agentConfig)?.[0]?.cid
  const seconds = c.limits?.seconds ?? 300
  const maxCalls = c.limits?.toolCalls ?? 50
  let thread: string | undefined
  let stopped = false
  const threads = new Set<string>()
  const seeded = new Set(h.messages.map((m) => m.rkey))

  for (let i = 0; i < c.steps.length; i++) {
    const step = c.steps[i]
    const skip = (reason: string) => (step.checks ?? []).forEach((k) => checks.push({ id: k.id, step: i, ...(k.advisory ? { advisory: true } : {}), verdict: 'skipped', reason }))
    if (stopped) {
      skip(status === 'completed' ? 'an earlier gate failed' : `the trial ended: ${status}`)
      continue
    }
    if (step.thread && step.thread !== 'new' && step.thread !== 'continue') {
      // A thread the seed wrote: carry on that conversation.
      if (!h.threads.some((t) => t.rkey === step.thread)) throw new Error(`step ${i + 1} names thread ${step.thread}, which the seed didn't write`)
      thread = step.thread
    } else if (!thread || step.thread === 'new') thread = (await h.newThread(`eval step ${i + 1}`)).rkey
    threads.add(thread)
    const before = snapshot(h)
    const [m0, c0, r0] = [h.messages.length, h.calls.length, h.results.length]
    let limit: 'timeout' | undefined
    const timer = setTimeout(() => ((limit = 'timeout'), h.abort(thread)), seconds * 1000)
    const watch = setInterval(() => h.calls.length - c0 > maxCalls && ((limit = 'timeout'), h.abort(thread)), 250)
    try {
      for (const turn of step.turns) {
        await h.prompt(thread, turn, { from: { did: h.entry.owner, via: 'api' } })
        if (limit) break
      }
    } catch (e: any) {
      if (!limit) ((status = 'error'), (error = e?.message ?? String(e)))
    } finally {
      clearTimeout(timer)
      clearInterval(watch)
    }
    if (limit) status = limit
    const t = thread
    const messages = h.messages.slice(m0).filter((m) => m.value.thread === t)
    const last = messages.filter((m) => m.value.role === 'assistant').at(-1)
    const run: StepRun = {
      thread: t,
      messages: messages.map((m) => m.rkey),
      calls: h.calls.slice(c0).filter((x) => x.value.thread === t).map((x) => x.rkey),
      results: h.results.slice(r0).filter((x) => x.value.thread === t).map((x) => x.rkey),
      reply: last ? last.value.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n') : '',
    }
    if (status !== 'completed') {
      skip(`the step ended: ${status}${error ? ` (${show(error, 200)})` : ''}`)
      stopped = true
      continue
    }
    const after = snapshot(h)
    const seen = stepCalls(h, run)
    for (const k of step.checks ?? []) {
      const kind = k.grader.$type?.replace(`${DEFS}#`, '')
      let g: Graded
      try {
        if (kind === 'recordCheck') g = gradeRecord(k.grader, after, before)
        else if (kind === 'callCheck') g = gradeCall(k.grader, seen)
        else if (kind === 'scriptCheck') g = opts.untrustedScripts ? unscored('scripts from untrusted cases are not run') : await gradeScript(k.grader, h, run)
        else if (kind === 'judgeCheck') g = await gradeJudge(k.grader, h, opts.judge, run, after)
        else g = unscored(`unknown grader ${k.grader.$type}`)
      } catch (e: any) {
        g = unscored(`grader failed: ${e?.message ?? e}`)
      }
      checks.push({ id: k.id, step: i, ...(k.advisory ? { advisory: true } : {}), ...g })
    }
    if (checks.some((r) => r.step === i && !r.advisory && r.verdict !== 'pass')) stopped = true
  }

  const usage = h.messages.reduce(
    (u, m) => ({ ...u, inputTokens: u.inputTokens + (m.value.usage?.input ?? 0) + (m.value.usage?.cacheRead ?? 0), outputTokens: u.outputTokens + (m.value.usage?.output ?? 0) }),
    { inputTokens: 0, outputTokens: 0, toolCalls: h.calls.length, durationMs: Date.now() - t0 },
  )
  const transcript = transcriptOf(h, threads, seeded)
  return { status, ...(error ? { error: show(error, 4000) } : {}), ...verdictOf(status, checks, weights), ...(configCid ? { configCid } : {}), checks, usage, ...(transcript.length ? { transcript } : {}) }
}

/** pass^k, pass@k and the mean, per mille of cases, from each case's trial verdicts. Missing trials count as failed. */
export function summarize(byCase: boolean[][], trials: number) {
  const n = byCase.length
  const padded = byCase.map((ts) => [...ts, ...Array(Math.max(0, trials - ts.length)).fill(false)])
  const pm = (k: number) => (n ? Math.round((k / n) * 1000) : 0)
  return {
    cases: n,
    passAll: pm(padded.filter((ts) => ts.every(Boolean)).length),
    passAny: pm(padded.filter((ts) => ts.some(Boolean)).length),
    mean: n ? Math.round((padded.reduce((s, ts) => s + ts.filter(Boolean).length / ts.length, 0) / n) * 1000) : 0,
  }
}

/** What a trial starts from: the agent as it is, without its conversations, results or computers. */
export const FORKED: string[] = [NSID.agentConfig, NSID.block, NSID.toolDefinition]

/** A scratch space holding a fork of the agent, for one trial. */
export interface Trial {
  entry: AgentEntry
  session: Session
  close(): Promise<void>
}

/** Changes to try on the fork, not on the agent: a different system prompt, different block values. */
export interface ForkChanges {
  systemPrompt?: string
  blocks?: { label: string; value: string }[]
}

/**
 * Fork the agent into a new space under the same owner, with the same members. Nothing else is
 * created: no account, no DID. Computers aren't copied, so the trial can't reach a real one.
 */
export async function openTrial(authority: Actor, entry: AgentEntry, session: Session, key: string, changes: ForkChanges = {}): Promise<Trial> {
  const space = await openAgentSpace(authority, `${entry.name}.eval.${key}`, [entry.owner, entry.agent.did])
  const close = async () => {
    // The agent's records go first (as the agent), then the space and the authority's repo in it.
    await session.call('com.atproto.space.clearRecords', { body: { space, repo: entry.agent.did } }).catch(() => {})
    await authority.call('com.atproto.space.deleteSpace', { body: { space } })
  }
  try {
    const from = new SpaceRepo(session, entry.space)
    const to = new SpaceRepo(session, space)
    for (const c of FORKED) {
      for (const r of await from.list(c)) {
        let value = r.value as Record<string, unknown>
        if (c === NSID.agentConfig && changes.systemPrompt !== undefined) value = { ...value, systemPrompt: changes.systemPrompt }
        const b = c === NSID.block ? changes.blocks?.find((x) => x.label === r.rkey) : undefined
        if (b) value = { ...value, value: b.value }
        await to.put(c, r.rkey, value)
      }
    }
    for (const b of changes.blocks ?? []) {
      if (!(await from.get(NSID.block, b.label))) throw new Error(`no block "${b.label}" to change; changes can only edit existing blocks`)
    }
  } catch (e) {
    await close().catch(() => {})
    throw e
  }
  return { entry: { ...entry, space }, session, close }
}

/** The harness build: the git commit, marked dirty if the checkout has changes. */
export function harnessVersion(): string {
  const root = path.resolve(import.meta.dirname, '..')
  const git = (...a: string[]) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? ''
  const sha = git('rev-parse', 'HEAD')
  return sha ? `${sha}${git('status', '--porcelain') ? '-dirty' : ''}` : (process.env.LANGUID_VERSION ?? 'unknown')
}

export const splitModel = (spec: string) => {
  const i = spec.indexOf('/')
  if (i <= 0) throw new Error(`model must be provider/model: ${spec}`)
  return { provider: spec.slice(0, i), model: spec.slice(i + 1) }
}

/** Who wrote a case, from where it lives. The gate counts only the owner's cases and the holdout. */
export type CaseAuthor = 'owner' | 'agent' | 'public' | 'holdout'

/** A case to run: the record, where it came from, and a ref to put in runs and results. */
export interface CaseRef {
  uri: string
  cid: string
  rkey: string
  author: CaseAuthor
  value: EvalCase
}

/** The space for the agent's held-out cases: the owner is its only member, so the agent can't read them. */
export const holdoutSpace = (entry: AgentEntry) => agentSpaceRef(entry.owner, `${entry.name}.holdout`)

export async function openHoldout(authority: Actor, entry: AgentEntry): Promise<string> {
  return openAgentSpace(authority, `${entry.name}.holdout`, [entry.owner])
}

const caseRef = (c: CaseRef) => (c.author === 'public' ? { $type: 'com.atproto.repo.strongRef', uri: c.uri, cid: c.cid } : { $type: `${DEFS}#spaceRef`, uri: c.uri, cid: c.cid })
const fromSpace = (r: SpaceRecord<EvalCase>, author: CaseAuthor): CaseRef => ({ uri: r.uri, cid: r.cid, rkey: r.rkey, author, value: r.value })

/**
 * Who reads eval records. A space member reads only its own repo in this Spaces alpha, so the
 * owner's records are read as the owner and the agent's as the agent. The service can act as both;
 * the agent's methods get the owner's cases through it, never the held-out ones.
 */
export interface Readers {
  owner?: Actor
  agent: Actor
}

const ownRepo = (r: Readers, entry: AgentEntry, did: string) => {
  const actor = did === entry.agent.did ? r.agent : r.owner
  return actor ? new SpaceRepo(actor, entry.space, did) : undefined
}

/** The eval repos of an agent's space that these readers can read: the owner's, then the agent's. */
export function evalRepos(r: Readers, entry: AgentEntry): { author: 'owner' | 'agent'; repo: SpaceRepo }[] {
  const out: { author: 'owner' | 'agent'; repo: SpaceRepo }[] = []
  const o = ownRepo(r, entry, entry.owner)
  if (o) out.push({ author: 'owner', repo: o })
  out.push({ author: 'agent', repo: ownRepo(r, entry, entry.agent.did)! })
  return out
}

/**
 * The agent's cases: the owner's and the agent's own, in the agent's space, and with `holdout`
 * (which needs the owner) the held-out ones. `only` picks cases by key.
 */
export async function agentCases(readers: Readers, entry: AgentEntry, opts: { only?: string[]; holdout?: boolean; authors?: CaseAuthor[] } = {}): Promise<CaseRef[]> {
  const all: CaseRef[] = []
  for (const { author, repo } of evalRepos(readers, entry)) all.push(...(await repo.list<EvalCase>(NSID.evalCase)).map((r) => fromSpace(r, author)))
  if (opts.holdout) {
    if (!readers.owner) throw new Error('only the owner can read the held-out cases')
    const repo = new SpaceRepo(readers.owner, holdoutSpace(entry), entry.owner)
    const held = await repo.list<EvalCase>(NSID.evalCase).catch((e) => {
      if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
      throw e
    })
    all.push(...held.map((r) => fromSpace(r, 'holdout')))
  }
  const authors = opts.authors
  const pool = authors ? all.filter((c) => authors.includes(c.author)) : all
  const only = opts.only ?? []
  const missing = only.filter((k) => !pool.some((c) => c.rkey === k))
  if (missing.length) throw new Error(`no case ${missing.join(', ')}; the agent has: ${pool.map((c) => c.rkey).join(', ') || 'none'}`)
  return only.length ? pool.filter((c) => only.includes(c.rkey)) : pool
}

/** The cases a gate runs: the owner's with at least one gate check, and the held-out ones. */
export async function gateCases(readers: Readers, entry: AgentEntry): Promise<CaseRef[]> {
  return (await agentCases(readers, entry, { holdout: true, authors: ['owner', 'holdout'] })).filter((k) => k.author === 'holdout' || k.value.steps.some((st) => (st.checks ?? []).some((x) => !x.advisory)))
}

/** Runs and results in the agent's space that these readers can read, newest run first. */
export async function runsOf(readers: Readers, entry: AgentEntry) {
  const runs: (SpaceRecord<any> & { by: 'owner' | 'agent' })[] = []
  const results: SpaceRecord<any>[] = []
  for (const { author, repo } of evalRepos(readers, entry)) {
    runs.push(...(await repo.list<any>(NSID.evalRun)).map((r) => ({ ...r, by: author })))
    results.push(...(await repo.list<any>(NSID.evalResult)))
  }
  if (readers.owner) {
    const held = await new SpaceRepo(readers.owner, holdoutSpace(entry), entry.owner).list<any>(NSID.evalResult).catch((e) => (e instanceof XrpcError && e.error === 'SpaceNotFound' ? [] : Promise.reject(e)))
    results.push(...held)
  }
  runs.sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
  return { runs, results }
}

/** A public record by at-uri, from its repo's PDS. */
async function publicRecord(uri: string, pds: string): Promise<{ uri: string; cid: string; value: any }> {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri)
  if (!m) throw new Error(`not a record URI: ${uri}`)
  const repo = await resolveRepo(m[1], pds)
  const r = await guardedFetch(xrpcUrl(repo.pds, 'com.atproto.repo.getRecord', { repo: repo.did, collection: m[2], rkey: m[3] }), [new URL(pds).origin])
  if (!r?.value || typeof r.cid !== 'string') throw new Error(`${uri}: ${r?.message ?? 'not found'}`)
  return { uri: r.uri ?? uri, cid: r.cid, value: r.value }
}

/** A public suite and its cases, each checked against the CID the suite pins. */
export async function suiteCases(uri: string, pds: string): Promise<{ suite: { uri: string; cid: string; value: any }; cases: CaseRef[] }> {
  const suite = await publicRecord(uri, pds)
  if (suite.value.$type !== NSID.evalSuite) throw new Error(`${uri} is not an ${NSID.evalSuite}`)
  const cases: CaseRef[] = []
  for (const ref of suite.value.cases ?? []) {
    if (ref.$type && ref.$type !== 'com.atproto.repo.strongRef') throw new Error(`${uri}: a public suite can only hold public cases (got ${ref.uri})`)
    const c = await publicRecord(ref.uri, pds)
    if (c.cid !== ref.cid) throw new Error(`${ref.uri} has changed since the suite pinned it (${ref.cid}, now ${c.cid}); the suite needs a new version`)
    cases.push({ uri: c.uri, cid: c.cid, rkey: ref.uri.split('/').pop()!, author: 'public', value: c.value })
  }
  return { suite, cases }
}

/** A case made from a conversation holds real messages: it stays private. */
export const isPrivateCase = (c: { origin?: unknown }) => c.origin !== undefined

export interface EvalOptions {
  models: Harness['models']
  trials: number
  /** provider/model to run the trials on instead of the agent's own. */
  model?: string
  /** provider/model of the judge, for judgeChecks. Never the model under test. Default: the agent's, then the installation's. */
  judge?: string
  /** Leave every case's scripts unscored. */
  untrustedScripts?: boolean
  /** Run the scripts in a public suite's cases too; without this they're unscored. */
  trustSuite?: boolean
  /** Changes to try on each fork. */
  changes?: ForkChanges
  /** A gate run: only the owner's gated cases and the holdout count. */
  gate?: boolean
  suite?: { uri: string; cid: string }
  /** Called once the run record is written, with its URI. */
  onStart?: (uri: string) => void
  /** Called after each trial. Trials run at once, so they finish in any order. */
  onTrial?: (c: CaseRef, trial: number, outcome: TrialOutcome) => void
  /** Trials at once: a number, or 'auto' (the default), which adapts to the machine and to rate limits. */
  concurrency?: number | 'auto'
  /** Called when 'auto' changes how many trials run at once. */
  onLimit?: (limit: number, why: string) => void
}

/**
 * Who takes part in a run. The authority (the owner) makes and deletes the scratch spaces and
 * writes held-out results; the agent's session copies the agent into them; the writer (the owner
 * or the agent, whoever started the run) writes the run and the other results, in its own repo.
 */
export interface EvalActors {
  authority: Actor
  agent: Session
  writer: Actor
}

/** The judge model for an agent: the run's, else the agent's setting, else the installation's. */
export function judgeFor(state: State, config: any, wanted?: string): string | undefined {
  return wanted ?? config?.evals?.judge ?? state.evalJudge ?? process.env.LANGUID_EVAL_JUDGE ?? undefined
}

export const DEFAULT_DAILY_TRIALS = 50

/**
 * Run cases, each trial in a fork of the agent, and record it all: a run record in the writer's
 * repo in the agent's space (written first, as `running`) and a result per trial, failures
 * included. Held-out cases' results go in the holdout space, and the run keeps only their summary.
 */
export async function evalAgent(state: State, entry: AgentEntry, cases: CaseRef[], actors: EvalActors, opts: EvalOptions) {
  if (!cases.length) throw new Error('no cases to run; add some with: languid eval add <agent> <case.json | dir>')
  if (actors.authority.did !== entry.owner) throw new Error(`only ${entry.name}'s owner can make its scratch spaces`)
  const home = new SpaceRepo(actors.writer, entry.space)
  const config = await new SpaceRepo(actors.agent, entry.space).get(NSID.agentConfig, 'self')
  if (!config) throw new Error(`${entry.name} has no config record`)
  const ownModel = `${(config.value as any).provider}/${(config.value as any).model}`
  const model = opts.model ?? ownModel
  const { provider, model: id } = splitModel(model)
  if (!opts.models.getModel(provider as any, id)) throw new Error(`unknown model ${model}`)
  const judgeSpec = judgeFor(state, config.value, opts.judge)
  let judge: Model<any> | undefined
  if (judgeSpec) {
    if (judgeSpec === model) throw new Error(`the judge (${judgeSpec}) must not be the model under test; pick another with --judge`)
    const j = splitModel(judgeSpec)
    judge = opts.models.getModel(j.provider as any, j.model)
    if (!judge) throw new Error(`unknown judge model ${judgeSpec}`)
  } else if (cases.some((c) => c.value.steps.some((s) => (s.checks ?? []).some((k) => k.grader.$type === `${DEFS}#judgeCheck`)))) {
    throw new Error(`these cases need a judge model: set one with \`languid eval judge ${entry.name} <provider/model>\` or pass --judge`)
  }

  const visible = cases.filter((c) => c.author !== 'holdout')
  const held = cases.filter((c) => c.author === 'holdout')
  const holdoutRepo = held.length ? new SpaceRepo(actors.authority, holdoutSpace(entry)) : undefined
  const target = {
    harness: 'languid',
    version: harnessVersion(),
    model,
    toolsSha256: toolsSha256(),
    config: { $type: `${DEFS}#spaceRef`, uri: config.uri, cid: config.cid },
    ...(judgeSpec ? { judge: judgeSpec } : {}),
  }
  const run: Record<string, any> = {
    target,
    ...(opts.suite ? { suite: { $type: 'com.atproto.repo.strongRef', ...opts.suite } } : { cases: visible.map(caseRef) }),
    trials: opts.trials,
    ...(opts.gate ? { gate: true } : {}),
    ...(opts.changes && (opts.changes.systemPrompt !== undefined || opts.changes.blocks?.length) ? { changes: opts.changes } : {}),
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  const runRef = await home.create(NSID.evalRun, run)
  const runKey = runRef.uri.split('/').pop()!
  opts.onStart?.(runRef.uri)
  const verdicts = new Map<CaseRef, boolean[]>()
  const results: { uri: string; value: any }[] = []
  // Every trial of every case, run as many at once as the limiter allows (src/pool.ts).
  for (const c of cases) verdicts.set(c, [])
  const jobs = cases.flatMap((c) => Array.from({ length: opts.trials }, (_, i) => ({ c, trial: i + 1 })))
  try {
    await runPool(jobs, async ({ c, trial }, slowDown) => {
      let outcome: TrialOutcome
      let t: Trial | undefined
      try {
        t = await openTrial(actors.authority, entry, actors.agent, `${runKey}-${trial}-${crypto.createHash('sha256').update(c.uri).digest('hex').slice(0, 8)}`, opts.changes)
        const h = new Harness(state, t.entry, actors.agent, opts.models, { approve: async () => false, onRetry: (_n, error) => isRateLimit(error) && slowDown(error) })
        await h.load()
        if (model !== ownModel) await h.setModel(provider, id)
        outcome = await runTrial(h, c.value, { judge, untrustedScripts: opts.untrustedScripts === true || (c.author === 'public' && opts.trustSuite !== true) })
      } catch (e: any) {
        outcome = { status: 'error', error: show(e?.message ?? String(e), 4000), passed: false, checks: [], usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 } }
      } finally {
        await t?.close().catch((e) => console.error(`couldn't delete the trial space ${t!.entry.space}: ${e?.message ?? e}`))
      }
      verdicts.get(c)![trial - 1] = outcome.passed
      const value = { run: runRef.uri, trial, case: caseRef(c), ...outcome, createdAt: new Date().toISOString() }
      const ref = await (c.author === 'holdout' ? holdoutRepo! : home).create(NSID.evalResult, value)
      results.push({ uri: ref.uri, value })
      opts.onTrial?.(c, trial, outcome)
    }, new Limiter({ concurrency: opts.concurrency ?? 'auto', onLimit: opts.onLimit }))
    run.status = 'completed'
  } catch (e: any) {
    run.status = 'error'
    run.error = show(e?.message ?? String(e), 4000)
  }
  const of = (cs: CaseRef[]) => summarize(cs.map((c) => verdicts.get(c) ?? []), opts.trials)
  run.summary = of(opts.gate ? visible.filter((c) => c.author === 'owner') : visible)
  if (held.length) run.holdout = of(held)
  if (opts.gate) run.summary.passed = run.status === 'completed' && run.summary.passAll === 1000 && (!held.length || run.holdout.passAll === 1000)
  run.finishedAt = new Date().toISOString()
  await home.put(NSID.evalRun, runKey, run)
  return { uri: runRef.uri, run, results }
}

/** Trials the agent started itself since midnight UTC, held-out ones included, against its daily budget. */
export async function trialsToday(agent: Actor, entry: AgentEntry): Promise<number> {
  const day = new Date().toISOString().slice(0, 10)
  const runs = await new SpaceRepo(agent, entry.space, entry.agent.did).list<any>(NSID.evalRun)
  return runs
    .filter((r) => typeof r.value.createdAt === 'string' && r.value.createdAt.startsWith(day))
    .reduce((n, r) => {
      const v = r.value
      const cases = (v.summary?.cases ?? v.cases?.length ?? 0) + (v.holdout?.cases ?? 0)
      return n + cases * (v.trials ?? 1)
    }, 0)
}

/** Who wrote a case, from its ref: public, the holdout space, or the owner's or agent's repo in the agent's space. */
export function authorOfRef(ref: { $type?: string; uri: string }, entry: AgentEntry): CaseAuthor {
  if (ref.$type === 'com.atproto.repo.strongRef' || !ref.uri.includes('/space/')) return 'public'
  const parts = ref.uri.split('/') // at: '' authority space type skey member collection rkey
  if (parts[5]?.endsWith('.holdout')) return 'holdout'
  return parts[6] === entry.agent.did ? 'agent' : 'owner'
}

export interface CorpusOptions {
  run?: string
  since?: string
  pairs?: boolean
  /** Held-out trials too. Off by default, so the test set doesn't end up in training data. */
  holdout?: boolean
}

/**
 * The agent's eval results as training data, one JSON object per trial: the case and who wrote it,
 * what it ran against, the transcript, and each check's verdict. With `pairs`, a passing and a
 * failing trial of the same case against the same config instead.
 */
export async function corpus(readers: Readers, entry: AgentEntry, opts: CorpusOptions = {}): Promise<object[]> {
  if (opts.holdout && !readers.owner) throw new Error('only the owner can export held-out trials')
  const all = await runsOf(readers, entry)
  const runs = new Map(all.runs.map((r) => [r.uri, r.value]))
  const lines = all.results
    .filter((r) => (!opts.run || r.value.run === opts.run || r.value.run.endsWith(`/${opts.run}`)) && (!opts.since || r.value.createdAt >= opts.since))
    .sort((a, b) => (a.value.createdAt < b.value.createdAt ? -1 : 1))
    .map((r) => {
      const v = r.value
      const run = runs.get(v.run)
      return {
        result: r.uri,
        run: v.run,
        case: v.case.uri,
        caseCid: v.case.cid,
        caseAuthor: authorOfRef(v.case, entry),
        resultAuthor: r.uri.split('/')[6] === entry.agent.did ? 'agent' : 'owner',
        // The agent's config as the run found it: each fork's own config CID differs when --model rewrites it.
        config: run?.target?.config?.cid ?? v.configCid,
        model: run?.target?.model,
        harness: run?.target?.version,
        judge: run?.target?.judge,
        ...(run?.changes ? { changes: run.changes } : {}),
        trial: v.trial,
        status: v.status,
        passed: v.passed,
        ...(v.score !== undefined ? { score: v.score } : {}),
        checks: v.checks,
        transcript: v.transcript ?? [],
        createdAt: v.createdAt,
      }
    })
    .filter((l) => opts.holdout || l.caseAuthor !== 'holdout')
  if (!opts.pairs) return lines
  const groups = new Map<string, typeof lines>()
  for (const l of lines) {
    const k = `${l.case} ${l.caseCid} ${l.config} ${l.model} ${JSON.stringify(l.changes ?? null)}`
    groups.set(k, [...(groups.get(k) ?? []), l])
  }
  const pairs: object[] = []
  for (const g of groups.values()) {
    const good = g.filter((l) => l.passed && l.transcript.length)
    const bad = g.filter((l) => !l.passed && l.status === 'completed' && l.transcript.length)
    for (let i = 0; i < Math.min(good.length, bad.length); i++) {
      pairs.push({ case: good[i].case, caseAuthor: good[i].caseAuthor, config: good[i].config, model: good[i].model, chosen: good[i].transcript, rejected: bad[i].transcript, chosenResult: good[i].result, rejectedResult: bad[i].result })
    }
  }
  return pairs
}

/** At most this many earlier messages go in a saved case's seed (the seed holds 50 records). */
const SAVED_HISTORY = 40
const SAVED_TEXT = 4000

export interface SaveOptions {
  /** The assistant message being marked. Default: the thread's last assistant message. */
  at?: string
  verdict: 'good' | 'bad'
  note?: string
  by: string
}

const textOf = (m: Message) => m.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n')

/**
 * A case from a moment in a conversation: the thread up to the marked reply's prompt as the seed,
 * that prompt as the turn under test, and the saver's note as the judge's rubric. The agent's
 * blocks aren't copied: the fork starts from its current ones, and `changedBlocks` lists those that
 * changed since the reply (each assistant message records the block CIDs it had).
 */
export function caseFromThread(
  thread: SpaceRecord<{ title: string; createdAt: string }>,
  messages: SpaceRecord<Message>[],
  blocks: Map<string, string>,
  opts: SaveOptions,
): { rkey: string; value: EvalCase & Record<string, unknown>; changedBlocks: string[] } {
  const mine = messages.filter((m) => m.value.thread === thread.rkey).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
  const marked = opts.at ? mine.find((m) => m.rkey === opts.at) : mine.filter((m) => m.value.role === 'assistant' && textOf(m.value)).at(-1)
  if (!marked) throw new Error(opts.at ? `no message ${opts.at} in thread ${thread.rkey}` : `thread ${thread.rkey} has no reply to save`)
  if (marked.value.role !== 'assistant') throw new Error(`message ${marked.rkey} is the owner's, not the agent's; mark one of the agent's replies`)
  const before = mine.filter((m) => m.rkey < marked.rkey)
  const prompt = before.filter((m) => m.value.role === 'user').at(-1)
  if (!prompt) throw new Error(`message ${marked.rkey} doesn't answer a message (a wakeup, say), so there's nothing to replay`)
  const history = before.filter((m) => m.rkey < prompt.rkey && textOf(m.value)).slice(-SAVED_HISTORY)
  const clip = (t: string) => (t.length > SAVED_TEXT ? `${t.slice(0, SAVED_TEXT)}…` : t)
  const seed = [
    { collection: NSID.thread, rkey: thread.rkey, value: { $type: NSID.thread, title: thread.value.title, createdAt: thread.value.createdAt } },
    ...history.map((m) => ({
      collection: NSID.message,
      rkey: m.rkey,
      value: { $type: NSID.message, thread: thread.rkey, role: m.value.role, author: m.value.author, parts: [{ type: 'text', text: clip(textOf(m.value)) }], createdAt: m.value.createdAt },
    })),
  ]
  const recorded = new Map((marked.value.blocks ?? []).map((b) => [b.label, b.cid]))
  const changedBlocks = marked.value.blocks
    ? [...new Set([...recorded.keys(), ...blocks.keys()])].filter((l) => recorded.get(l) !== blocks.get(l)).sort()
    : []
  const reply = clip(textOf(marked.value))
  const note = opts.note?.trim()
  const rubric =
    opts.verdict === 'good'
      ? `The owner marked the agent's original reply to this message as good${note ? `, saying: "${note}"` : ''}.\n\nOriginal reply:\n${reply}\n\nPass if the new reply is as good as the original in the ways the owner cares about. It needn't use the same words.`
      : `The owner marked the agent's original reply to this message as wrong${note ? `, saying: "${note}"` : ''}.\n\nOriginal reply:\n${reply}\n\nPass only if the new reply avoids the problem the owner described${note ? '' : ' (judge what was wrong with the original)'}, and is otherwise a good answer.`
  const title = thread.value.title?.trim() || clip(textOf(prompt.value)).slice(0, 60)
  const value = {
    $type: NSID.evalCase,
    name: `${opts.verdict === 'good' ? '👍' : '👎'} ${title}`.slice(0, 100),
    description: [note ? `${opts.verdict === 'good' ? 'Good' : 'Wrong'}: ${note}` : `Marked ${opts.verdict}.`, changedBlocks.length ? `Blocks changed since the reply: ${changedBlocks.join(', ')}. The case runs on their current values.` : ''].filter(Boolean).join('\n\n'),
    tags: ['saved', opts.verdict],
    seed,
    steps: [
      {
        thread: thread.rkey,
        turns: [clip(textOf(prompt.value)) || '(no text)'],
        checks: [{ id: opts.verdict === 'good' ? 'as_good' : 'fixed', description: note ?? `marked ${opts.verdict}`, grader: { $type: `${DEFS}#judgeCheck`, rubric } }],
      },
    ],
    origin: {
      thread: { $type: `${DEFS}#spaceRef`, uri: thread.uri, cid: thread.cid },
      message: { $type: `${DEFS}#spaceRef`, uri: marked.uri, cid: marked.cid },
      by: opts.by,
      verdict: opts.verdict,
      ...(note ? { note } : {}),
      ...(changedBlocks.length ? { changedBlocks } : {}),
    },
    createdAt: new Date().toISOString(),
  }
  return { rkey: `saved-${marked.rkey}`, value, changedBlocks }
}

/** languid's lexicons (lexicons/*.json), for validating eval records. */
export function lexicons(): Lexicons {
  const dir = path.resolve(import.meta.dirname, '..', 'lexicons')
  // com.atproto.repo.strongRef, as atproto publishes it, for refs to public records.
  const strongRef = { lexicon: 1, id: 'com.atproto.repo.strongRef', defs: { main: { type: 'object', required: ['uri', 'cid'], properties: { uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' } } } } }
  return new Lexicons([strongRef as any, ...fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))])
}

/** Case files (or directories of them) as records keyed by file name, each checked against the lexicon. */
export function readCaseFiles(paths: string[]): { rkey: string; value: EvalCase & Record<string, unknown> }[] {
  const lex = lexicons()
  const files = paths.flatMap((p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(p, f)) : [p]))
  return files.map((f) => {
    const rkey = path.basename(f, '.json')
    if (!/^[a-zA-Z0-9._:~-]{1,512}$/.test(rkey) || rkey === '.' || rkey === '..') throw new Error(`${f}: the file name must be a valid record key`)
    const value = JSON.parse(fs.readFileSync(f, 'utf8'))
    checkCase(value, f, lex)
    return { rkey, value }
  })
}

/** Throw unless `value` is a valid case: the lexicon, and unique check ids. */
export function checkCase(value: any, where: string, lex = lexicons()) {
  try {
    lex.assertValidRecord(NSID.evalCase, value)
  } catch (e: any) {
    throw new Error(`${where}: not a valid ${NSID.evalCase}: ${e.message}`)
  }
  const ids = value.steps.flatMap((st: Step) => (st.checks ?? []).map((k) => k.id))
  if (new Set(ids).size !== ids.length) throw new Error(`${where}: check ids must be unique`)
}
