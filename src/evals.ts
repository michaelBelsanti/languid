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
import { SpaceRepo, type SpaceRecord } from './atproto/space.ts'
import type { Session } from './atproto/xrpc.ts'
import { runScript } from './codemode.ts'
import { Harness } from './harness.ts'
import { agentSession, installationAuthority, openAgentSpace, type Authority } from './manager.ts'
import { METHODS } from './methods.ts'
import type { Policy } from './policy.ts'
import { NSID } from './records.ts'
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
    if (v === null || typeof v !== 'object' || !(k in v)) return undefined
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

  for (let i = 0; i < c.steps.length; i++) {
    const step = c.steps[i]
    const skip = (reason: string) => (step.checks ?? []).forEach((k) => checks.push({ id: k.id, step: i, ...(k.advisory ? { advisory: true } : {}), verdict: 'skipped', reason }))
    if (stopped) {
      skip(status === 'completed' ? 'an earlier gate failed' : `the trial ended: ${status}`)
      continue
    }
    if (!thread || step.thread === 'new') thread = (await h.newThread(`eval step ${i + 1}`)).rkey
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
  return { status, ...(error ? { error: show(error, 4000) } : {}), ...verdictOf(status, checks, weights), ...(configCid ? { configCid } : {}), checks, usage }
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

/**
 * Fork the agent into a new space under the same owner, with the same members. Nothing else is
 * created: no account, no DID. Computers aren't copied, so the trial can't reach a real one.
 */
export async function openTrial(authority: Authority, entry: AgentEntry, session: Session, key: string): Promise<Trial> {
  const space = await openAgentSpace(authority, `${entry.name}.eval.${key}`, [entry.owner, entry.agent.did])
  const close = async () => {
    // The agent's records go first (as the agent), then the space and the authority's repo in it.
    await session.call('com.atproto.space.clearRecords', { body: { space, repo: entry.agent.did } }).catch(() => {})
    await authority.call('com.atproto.space.deleteSpace', { body: { space } })
  }
  try {
    const from = new SpaceRepo(session, entry.space)
    const to = new SpaceRepo(session, space)
    for (const c of FORKED) for (const r of await from.list(c)) await to.put(c, r.rkey, r.value as Record<string, unknown>)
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

export interface EvalOptions {
  models: Harness['models']
  trials: number
  /** provider/model to run the trials on instead of the agent's own. */
  model?: string
  /** provider/model of the judge, for judgeChecks. Never the model under test. */
  judge?: string
  untrustedScripts?: boolean
  /** Called after each trial. */
  onTrial?: (c: SpaceRecord<EvalCase>, trial: number, outcome: TrialOutcome) => void
}

export const splitModel = (spec: string) => {
  const i = spec.indexOf('/')
  if (i <= 0) throw new Error(`model must be provider/model: ${spec}`)
  return { provider: spec.slice(0, i), model: spec.slice(i + 1) }
}

/** The agent's eval cases, from its space; all of them, or those with the given rkeys. */
export async function agentCases(repo: SpaceRepo, only: string[] = []): Promise<SpaceRecord<EvalCase>[]> {
  const all = await repo.list<EvalCase>(NSID.evalCase)
  const missing = only.filter((k) => !all.some((c) => c.rkey === k))
  if (missing.length) throw new Error(`no case ${missing.join(', ')}; the agent has: ${all.map((c) => c.rkey).join(', ') || 'none'}`)
  return only.length ? all.filter((c) => only.includes(c.rkey)) : all
}

/**
 * Run the agent's cases, each trial in a fork of the agent, and record it all in the agent's space:
 * a run record (written first, as `running`) and a result per trial, failures included.
 */
export async function evalAgent(state: State, entry: AgentEntry, cases: SpaceRecord<EvalCase>[], opts: EvalOptions) {
  if (!cases.length) throw new Error('no cases to run; add some with: languid eval add <agent> <case.json | dir>')
  if (!state.owner || entry.owner !== state.owner.did) throw new Error(`${entry.name} belongs to another owner; evals run only for this installation owner's agents for now`)
  if (opts.judge && opts.judge === opts.model) throw new Error('the judge must not be the model under test')
  const authority = await installationAuthority(state)
  const session = await agentSession(state, entry)
  const home = new SpaceRepo(session, entry.space)
  const config = (await home.list(NSID.agentConfig))[0]
  if (!config) throw new Error(`${entry.name} has no config record`)
  const ownModel = `${(config.value as any).provider}/${(config.value as any).model}`
  const model = opts.model ?? ownModel
  const { provider, model: id } = splitModel(model)
  if (!opts.models.getModel(provider as any, id)) throw new Error(`unknown model ${model}`)
  let judge: Model<any> | undefined
  if (opts.judge) {
    const j = splitModel(opts.judge)
    judge = opts.models.getModel(j.provider as any, j.model)
    if (!judge) throw new Error(`unknown judge model ${opts.judge}`)
    if (opts.judge === model) throw new Error('the judge must not be the model under test')
  }

  const target = {
    harness: 'languid',
    version: harnessVersion(),
    model,
    toolsSha256: toolsSha256(),
    config: { $type: `${DEFS}#spaceRef`, uri: config.uri, cid: config.cid },
    ...(opts.judge ? { judge: opts.judge } : {}),
  }
  const run: Record<string, any> = {
    target,
    cases: cases.map((c) => ({ $type: `${DEFS}#spaceRef`, uri: c.uri, cid: c.cid })),
    trials: opts.trials,
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  const runRef = await home.create(NSID.evalRun, run)
  const runKey = runRef.uri.split('/').pop()!
  const verdicts: boolean[][] = []
  const results: { uri: string; value: any }[] = []
  try {
    for (const c of cases) {
      const mine: boolean[] = []
      verdicts.push(mine)
      for (let trial = 1; trial <= opts.trials; trial++) {
        let outcome: TrialOutcome
        let t: Trial | undefined
        try {
          t = await openTrial(authority, entry, session, `${runKey}-${c.rkey}-${trial}`)
          const h = new Harness(state, t.entry, session, opts.models, { approve: async () => false })
          await h.load()
          if (model !== ownModel) await h.setModel(provider, id)
          outcome = await runTrial(h, c.value, { judge, untrustedScripts: opts.untrustedScripts })
        } catch (e: any) {
          outcome = { status: 'error', error: show(e?.message ?? String(e), 4000), passed: false, checks: [], usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 } }
        } finally {
          await t?.close().catch((e) => console.error(`couldn't delete the trial space ${t!.entry.space}: ${e?.message ?? e}`))
        }
        mine.push(outcome.passed)
        const value = { run: runRef.uri, trial, case: { $type: `${DEFS}#spaceRef`, uri: c.uri, cid: c.cid }, ...outcome, createdAt: new Date().toISOString() }
        const ref = await home.create(NSID.evalResult, value)
        results.push({ uri: ref.uri, value })
        opts.onTrial?.(c, trial, outcome)
      }
    }
    run.status = 'completed'
  } catch (e: any) {
    run.status = 'error'
    run.error = show(e?.message ?? String(e), 4000)
  }
  run.summary = summarize(verdicts, opts.trials)
  run.finishedAt = new Date().toISOString()
  await home.put(NSID.evalRun, runKey, run)
  return { uri: runRef.uri, run, results }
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
    try {
      lex.assertValidRecord(NSID.evalCase, value)
    } catch (e: any) {
      throw new Error(`${f}: not a valid ${NSID.evalCase}: ${e.message}`)
    }
    const ids = value.steps.flatMap((st: Step) => (st.checks ?? []).map((k) => k.id))
    if (new Set(ids).size !== ids.length) throw new Error(`${f}: check ids must be unique`)
    return { rkey, value }
  })
}
