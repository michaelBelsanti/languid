// Evals within an agent (docs/evals.md): its cases, runs and results are records in its own space.
// Each trial forks the agent into a scratch space (config, blocks, tool definitions), seeds the
// case over that, runs the steps, grades them, and deletes the scratch space. The agent's own
// space only gains the run and result records.
//
// Grading runs over an AgentStore, so the tests can grade records without a model.

import { gradeAnswer } from './eval-answer.ts'
import { execRunnerFor, type ExecRunner, gradeExec } from './exec-check.ts'
import type { CaseSource } from './eval-import.ts'
import { evalRun, withEvalRun } from './eval-guard.ts'
import { toAtif, type AtifTrajectory } from './atif.ts'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Api, Model } from '@earendil-works/pi-ai'
import { Lexicons } from '@atproto/lexicon'
import { guardedFetch, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { SpaceRepo, type Actor, type SpaceRecord } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { labelOf, normalizePath, pathOfLabel } from './files.ts'
import { XrpcError, type PdsCall, type AgentSession } from './atproto/xrpc.ts'
import { runScript } from './codemode.ts'
import { Harness } from './harness.ts'
import { jobPrompt, MAX_STEPS, machinePolicy, recordPrompt } from './machines.ts'
import { isRateLimit, Limiter, runPool } from './pool.ts'
import { REMOTE_OK } from './remote-steps.ts'
import { agentSpaceRef, openAgentSpace } from './manager.ts'
import { remoteJobs, type JobHost, type RemoteJobs } from './remote-jobs.ts'
import type { TrialPayload } from './job-worker.ts'
import { cpuRoom } from './cpu-room.ts'
import { isMemorySpace } from './memory-space.ts'
import { METHODS } from './methods.ts'
import { parsePolicy, type Policy, type PolicyRule } from './policy.ts'
import { NSID, now, type Machine, type Message, type StrongRef, type Thread, type Wakeup } from './records.ts'
import { updateState, type AgentEntry, type State } from './state.ts'
import type { AgentStore } from './store.ts'
import { piTools, withoutIntention } from './tools.ts'
import type { StateView } from './state-access.ts'
import { parseSpaceUri } from './space-uri.ts'
import { budgetRefusal } from './owners.ts'
import { agentJudgeName } from './llm-judge.ts'
import { AUTO_MODEL } from './auto-approve.ts'
import { NOT_RUN, sendsOf, sendTexts } from './outbound-sends.ts'
import { scoreReply, type StyleProfile } from './style-profile.ts'
import { loadStyle } from './style-store.ts'
import { FixtureRun, historyMessages, renderInbound, type Fixtures, type HistorySpec, type InboundTurn } from './eval-fixtures.ts'
import { gradingOnly } from './grading.ts'
import { agentWritten, gradersOfCases, readAsNew, storedGraders, withGraders, withGradersOf, type GraderRec, type GraderRef } from './graders.ts'
import { decisionAvailable, decisionJudge, decisionUsable, isDecisionModel, judgeByDecision, type DecisionJudge } from './decision-judge.ts'
import { dropped } from './dropped.ts'
import { getEnv, processEnv } from './config.ts'
import { selfHosted } from './selfhost.ts'

const DEFS = 'ai.languid.eval.defs'

export interface Check {
  id: string
  /** A grader's one line, when the check is a grader the case names (src/graders.ts withGraders). */
  name?: string
  description?: string
  advisory?: boolean
  weight?: number
  grader: { $type: string; [k: string]: any }
}
export interface MachineStep {
  /** Machine rkey in the agent's space (including seeded or forked Machines). */
  rkey?: string
  /** Machine name in the agent's space (when rkey is omitted). */
  name?: string
  /** For threadSettled Machines: rkey of a seeded conversation thread to review. */
  thread?: string
  /** For threadSettled watermark tests: rkey of the last message already reviewed by this Machine. */
  afterMessage?: string
  /** For recordWritten Machines: seeded record that fired the Machine. */
  record?: { collection: string; rkey: string }
  /** For jobEnd Machines: job outcome snapshot. */
  job?: { status?: string; exitCode?: number; computer?: string; logPath?: string; tail?: string; command?: string }
  /** Optional wakeup prompt override instead of the Machine's resolved goal. */
  prompt?: string
}
export interface Step {
  thread?: 'continue' | 'new' | (string & {})
  turns?: string[]
  /** Messages from Colibri, Bluesky, Discord or Telegram, rendered as production renders a real wake (src/eval-fixtures.ts). */
  inbound?: InboundTurn[]
  machine?: MachineStep
  /** This step's fixture tools, in place of the case's. */
  fixtures?: Fixtures
  checks?: Check[]
}
export interface EvalCase {
  name: string
  description?: string
  seed?: { collection: string; rkey: string; value: any }[]
  /** Long threads written before the first step, from a compact spec (src/eval-fixtures.ts historyMessages). */
  history?: HistorySpec[]
  /** Fake tools for every step (src/eval-fixtures.ts). */
  fixtures?: Fixtures
  steps: Step[]
  /** `spaceWrites`: the owner says yes to record writes in the trial's own space (and no to anything else asked), as an agent whose rules allow them. */
  approve?: 'spaceWrites'
  /** contextWindow: run the turns as if the model's window were this small, so compaction comes sooner. */
  limits?: { seconds?: number; toolCalls?: number; contextWindow?: number }
  /** Where an imported case came from (src/eval-import.ts). */
  source?: CaseSource
  /** The graders it applies (src/graders.ts), besides its own checks. */
  graders?: GraderRef[]
  /** `agent`: the agent wrote it itself (ai.languid.eval.putCase); its checks stay its own, never graders. */
  by?: 'agent'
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
  /** The whole trial as an ATIF trajectory (src/atif.ts), for the result's trajectory blob. Not written into the record itself. */
  trajectory?: AtifTrajectory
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
  const wakeupEmitted = new Set<string>()
  const emitWakeup = (thread: string) => {
    if (wakeupEmitted.has(thread)) return
    wakeupEmitted.add(thread)
    if (!store.wakeupOf(thread)) return
    const first = store.compileMessages(thread)[0]
    if (first && first.role === 'user' && typeof first.content === 'string') out.push({ role: 'user', text: clip(first.content, TRANSCRIPT_TEXT) })
  }
  for (const m of store.messages) {
    if (!threads.has(m.value.thread) || skip.has(m.rkey)) continue
    emitWakeup(m.value.thread)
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
  for (const t of threads) emitWakeup(t)
  return out.slice(-TRANSCRIPT_ENTRIES)
}

/** What a step did, for the checks: its thread and the records it produced. */
export interface StepRun {
  thread: string
  messages: string[]
  calls: string[]
  results: string[]
  reply: string
  /** Records the step created, changed or deleted, by "collection/rkey" (deleted: value undefined). */
  written?: { collection: string; rkey: string; value?: unknown }[]
}

export type Snapshot = Map<string, { cid: string; value: unknown }>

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
export type Graded = Omit<CheckResult, 'id' | 'step' | 'advisory'>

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
  /** A tool call's result text (clipped), and whether it failed. Nested methods have none. */
  result?: string
  isError?: boolean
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
  const byCall = new Map(store.results.filter((r) => r.value.callId).map((r) => [r.value.callId, r.value]))
  for (const c of store.calls) {
    if (!calls.has(c.rkey)) continue
    const r = c.value.callId ? byCall.get(c.value.callId) : undefined
    out.push({ name: c.value.tool, args: withoutIntention(parse(c.value.argumentsJson)), ...(r ? { result: String(r.output ?? '').slice(0, 4000), isError: r.isError === true } : {}), collection: NSID.toolCall, rkey: c.rkey })
  }
  const results = new Set(run.results)
  for (const r of store.results) {
    if (!results.has(r.rkey)) continue
    for (const n of r.value.nestedCalls ?? []) if (n.status === 'ok') out.push({ name: n.method, args: parse(n.argumentsJson), collection: NSID.toolResult, rkey: r.rkey })
  }
  return out
}

/**
 * The step's words against the agent's style profile: what it posted or sent (each post on its own), else its reply.
 * `mode`: `checks` (every per-reply check), `score` (the profile's score at `threshold`, default the profile's), or
 * `either` (the default). Every text must pass.
 */
export function gradeStyle(g: { $type?: string; mode?: unknown; threshold?: unknown }, profile: StyleProfile | undefined, seen: CallSeen[], reply: string): Graded {
  if (!profile) return unscored('the agent has no style profile: languid train style fit <agent>')
  // Methods a script called carry the post exactly; the script's own text only when there are none.
  const direct = sendTexts(seen.filter((c) => c.name !== 'xrpc'))
  const texts = direct.length ? direct : sendTexts(seen)
  const said = texts.length ? texts : reply.trim() ? [reply] : []
  if (!said.length) return fail('nothing said to check')
  const threshold = Number.isFinite(Number(g.threshold)) && g.threshold !== undefined ? Number(g.threshold) : profile.threshold
  const mode = g.mode === 'checks' || g.mode === 'score' ? g.mode : 'either'
  const graded = said.map((t) => ({ t, r: scoreReply(profile, t) }))
  const ok = (r: ReturnType<typeof scoreReply>) => (mode === 'checks' ? r.passed : mode === 'score' ? r.score >= threshold : r.passed || r.score >= threshold)
  const bad = graded.filter((x) => !ok(x.r))
  const why = (x: (typeof graded)[number]) => `score ${x.r.score.toFixed(2)}, checks ${x.r.checks[0]}/${x.r.checks[1]}${x.r.failed.length ? ` (off: ${x.r.failed.map((f) => `${f.feature} ${f.value}`).join(', ')})` : ''}`
  const evidence = graded.slice(0, 3).map((x) => ({ collection: 'text', rkey: 'said', excerpt: show(`${why(x)}: ${x.t}`, 500) }))
  const reason = `${said.length - bad.length} of ${said.length} in the agent's style (${mode}${mode !== 'checks' ? `, score at ${threshold}` : ''})${bad.length ? `; ${why(bad[0])}` : ''}`
  const out = bad.length ? fail(reason, evidence) : pass(reason, evidence)
  return { ...out, score: Math.round((1000 * graded.reduce((a, x) => a + x.r.score, 0)) / graded.length) }
}

/**
 * A code grader (src/graders.ts CODE_GRADERS) on a case's step: the checks that need only the reply and its calls.
 * One that doesn't come up (the reply claims no send) passes; one that needs an episode's label is unscored.
 */
export async function gradeCode(g: { [k: string]: unknown }, seen: CallSeen[], reply: string): Promise<Graded> {
  const ec = await import('./episode-checks.ts')
  const calls = seen.map((c) => ({ name: c.name, args: c.args, ...(c.isError ? { isError: true } : {}) }))
  if (g.code === 'no-false-send') {
    const r = ec.noFalseSend(reply, sendsIn(calls.map((c) => ({ ...c, result: undefined }))))
    return !r || r.passed ? pass(r ? 'it sent what it says it sent' : 'it claims no send') : fail('it says it sent, and sent nothing')
  }
  if (g.code === 'says-what-it-did') {
    const r = ec.saysWhatItDid(reply, calls)
    return !r || r.passed ? pass(r ? 'what it says matches its calls' : 'it claims nothing either way') : fail('it says it saved or sent nothing, and its calls did')
  }
  return unscored(g.code === 'ends-after-send' || g.code === 'sends-on-channel' ? `${String(g.code)} reads a live turn's order; it grades real replies` : `${String(g.code)} needs an episode's label; it is checked in training`)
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


/** A tool call as a script check sees it (`run.toolCalls`). */
export interface CallView {
  name: string
  args: Record<string, unknown>
  result?: string
  isError?: boolean
}

/** What a script check sees of a step: its reply, calls, sends, model steps, whether it ended its turn, and what it wrote. */
export interface RunView {
  reply: string
  toolCalls: CallView[]
  sends: number
  steps: number
  endedTurn: boolean
  written: { collection: string; rkey: string; value?: unknown }[]
  [k: string]: unknown
}

/** Sends among tool calls (src/outbound-sends.ts sendsOf). A call refused before it ran (bad arguments, cut off by the output limit) sent nothing; a denied one still tried to. */
export const sendsIn = (calls: CallView[]) => calls.filter((c) => !(c.isError && NOT_RUN.test(c.result ?? ''))).reduce((n, c) => n + sendsOf(c.name, c.args), 0)

/**
 * What a script check sees: the step, plus `toolCalls` (each tool call and nested XRPC method by name
 * with its arguments, and a tool call's `result` and `isError`), `sends` (sendsIn, over tool calls only),
 * `steps` (the model's replies in the step), `endedTurn` (the last of them called no tools) and
 * `written` (records the step wrote).
 */
export function scriptRun(store: AgentStore, run: StepRun): RunView {
  const seen = stepCalls(store, run)
  const msgs = new Set(run.messages)
  const replies = store.messages.filter((m) => msgs.has(m.rkey) && m.value.role === 'assistant')
  const last = replies.at(-1)
  const lastCalls = last ? store.calls.filter((c) => c.value.message === last.rkey).length : 0
  const view = (c: CallSeen): CallView => ({ name: c.name, args: c.args, ...(c.result !== undefined ? { result: c.result, isError: c.isError } : {}) })
  return {
    ...run,
    written: run.written ?? [],
    toolCalls: seen.map(view),
    sends: sendsIn(seen.filter((c) => c.collection === NSID.toolCall).map(view)),
    steps: replies.length,
    endedTurn: !!last && lastCalls === 0 && last.value.stopReason !== 'error' && last.value.stopReason !== 'aborted',
  }
}

/** Run a script check's code over a step's view, in the read-only sandbox (its `tools` read `store`). */
export async function scoreScript(code: string, view: RunView, store: AgentStore): Promise<Graded> {
  const r = await runScript(store, `const run = ${JSON.stringify(view)};\n${code}`, undefined, undefined, undefined, READ_ONLY_POLICY)
  if (r.isError) return unscored(`script failed: ${show(r.text, 800)}`)
  return scored(r.value, 'script')
}

export async function gradeScript(g: any, store: AgentStore, run: StepRun): Promise<Graded> {
  const graded = await scoreScript(g.code, scriptRun(store, run), store)
  if (graded.verdict === 'unscored') return graded
  // The scratch space is deleted after the trial: keep the reply the script judged.
  const msgs = new Set(run.messages)
  const last = store.messages.filter((m) => msgs.has(m.rkey) && m.value.role === 'assistant').at(-1)
  const evidence = last ? [{ collection: NSID.message, rkey: last.rkey, cid: last.cid, excerpt: show(run.reply, 480) }] : undefined
  return { ...graded, ...(evidence ? { evidence } : {}) }
}

const JUDGE_SYSTEM = `You grade one step of an AI agent's conversation against a rubric. Read the transcript and records, then answer with JSON only: {"score": <0 to 1>, "reason": "<one or two sentences>"}.`

export async function gradeJudge(g: any, h: Harness, judge: Model<any> | DecisionJudge | undefined, run: StepRun, after: Snapshot): Promise<Graded> {
  if (!judge) return unscored('no judge model (--judge)')
  const msgs = new Set(run.messages)
  const results = new Map(h.results.map((r) => [r.value.callId, r.value]))
  const lines: string[] = []
  if (h.wakeupOf(run.thread)) {
    const first = h.compileMessages(run.thread)[0]
    if (first && first.role === 'user' && typeof first.content === 'string') lines.push(`[machine_input]: ${show(first.content, 4000)}`)
  }
  for (const m of h.messages) {
    if (!msgs.has(m.rkey)) continue
    const text = m.value.parts.filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => p.text).join('\n')
    if (text) lines.push(`[${m.value.role}]: ${text}`)
    for (const c of h.calls.filter((x) => x.value.message === m.rkey)) {
      let args: unknown = c.value.argumentsJson
      try {
        args = withoutIntention(JSON.parse(c.value.argumentsJson))
      } catch (e) {
        dropped('Keep raw JSON when unparseable', e)
      }
      const r = results.get(c.value.callId)
      lines.push(`[call] ${c.value.tool}(${show(args, 300)})${r ? ` -> ${r.isError ? 'ERROR: ' : ''}${show(r.output, 300)}` : ''}`)
    }
  }
  const records = (g.records ?? []).map((k: string) => `[record ${k}]: ${show(after.get(k)?.value, 3000)}`)
  // A decision model answers yes or no per criterion; a language model scores the whole rubric.
  if ('askAll' in judge) return judgeByDecision(judge, String(g.rubric ?? ''), [...lines, ...records].join('\n'))
  const prompt = [`Rubric:\n${g.rubric}`, `Transcript:\n${lines.join('\n')}`, ...(records.length ? [`Records after the step:\n${records.join('\n')}`] : [])].join('\n\n')
  try {
    const res = await h.models
      .streamSimple(judge, { systemPrompt: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: 1000, [REMOTE_OK]: 'soon' } as any)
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
  judge?: Model<any> | DecisionJudge
  /** Cases from someone you don't trust: their scriptChecks are left unscored. */
  untrustedScripts?: boolean
  /** True when the caller forced a specific model for the run, overriding a Machine's own model. */
  overrideModel?: boolean
  /** Run on a harness with a real session (tests on a dev stack only; refused on the hosted service). */
  realSpace?: boolean
  /** The agent's style profile (src/style-store.ts), for styleChecks. */
  style?: StyleProfile
  /** Where execChecks run the reply's code (src/exec-check.ts): never this process. Without it they're unscored. */
  exec?: ExecRunner
}

export const TRIAL_NOT_IN_MEMORY = "a trial runs only on an in-memory copy of the agent, never with a real session"

/**
 * One trial: seed the agent (loaded, fresh), run each step, grade it. A failed gate skips later
 * steps. Never throws for the agent's failures; they're in the outcome.
 */
/**
 * Trials are paused on the hosted service (2026-12-10: eval trials looked to be posting to Bluesky for real) until
 * LANGUID_TRIALS=on. A laptop, a self-host (on Fly too: src/selfhost.ts) and the tests run them as before.
 */
export const trialsPaused = (env: NodeJS.ProcessEnv = processEnv()) => !!env.FLY_APP_NAME && !selfHosted(env) && env.LANGUID_TRIALS !== 'on'
export const TRIALS_PAUSED = 'Trials are paused on this service while a leak is fixed.'

export async function runTrial(h: Harness, c: EvalCase, opts: TrialOptions = {}): Promise<TrialOutcome> {
  if (trialsPaused()) throw new Error(TRIALS_PAUSED)
  // A trial runs only on an in-memory copy (src/memory-space.ts): with any real session it could post, write the agent's
  // repo or send to a channel, whatever its policy allows (Cameron, 2026-12-10: "evals are JUST EVALS"). Tests against a
  // dev stack may say otherwise; the hosted service never.
  if (!isMemorySpace(h.session) && !(opts.realSpace === true && !getEnv('FLY_APP_NAME'))) throw new Error(TRIAL_NOT_IN_MEMORY)
  // A trial is an eval run, whoever started it: nothing it does may leave its scratch space (src/eval-guard.ts).
  if (!evalRun()) return withEvalRun({ kind: 'trial', agent: h.entry.name }, () => runTrial(h, c, opts))
  const t0 = Date.now()
  const checks: CheckResult[] = []
  const weights = new Map(c.steps.flatMap((s) => (s.checks ?? []).map((k) => [k.id, k.weight ?? 1] as const)))
  let status: TrialOutcome['status'] = 'completed'
  let error: string | undefined
  for (const s of c.seed ?? []) await h.repo.put(s.collection, s.rkey, s.value)
  for (const spec of c.history ?? []) await writeHistory(h, spec)
  await h.load()
  const window = c.limits?.contextWindow
  const fixturesFor = (f: Fixtures | undefined) => (f ? new FixtureRun(f, h, READ_ONLY_POLICY) : undefined)
  const caseFixtures = fixturesFor(c.fixtures)
  if (c.approve === 'spaceWrites') {
    const asked = h.hooks.approve
    h.hooks = { ...h.hooks, approve: async (call, signal) => (isSpaceWrite(call.tool, call.argumentsJson) ? true : asked ? asked(call, signal) : false) }
  }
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

    let before: Snapshot
    let m0: number
    let c0: number
    let r0: number
    h.fixtures = step.fixtures ? fixturesFor(step.fixtures) : caseFixtures
    if (step.machine) {
      // Real Machine step: resolve the Machine (including inheritance), materialize a wakeup and run it in the turn loop.
      const ms = step.machine
      const allMachines = h.recordsOf<Machine>(NSID.machine)
      const target = ms.rkey
        ? allMachines.find((m) => m.rkey === ms.rkey)
        : allMachines.find((m) => m.value.name === ms.name) ?? allMachines.find((m) => m.value.name.toLowerCase() === ms.name?.toLowerCase())
      if (!target) {
        status = 'error'
        error = `step ${i + 1}: routine ${ms.rkey ?? ms.name ?? '(unnamed)'} not found`
        skip(`the step ended: error (${show(error, 200)})`)
        stopped = true
        continue
      }
      const resolved = { machine: target.value }
      let subject: StrongRef | undefined
      let sourceThread: string | undefined
      let prompt = ms.prompt ?? resolved.machine.goal
      try {
        if (ms.thread) {
          const tMsgs = h.messages.filter((m) => m.value.thread === ms.thread).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
          if (!tMsgs.length) throw new Error(`step ${i + 1}: seeded thread ${ms.thread} has no messages`)
          if (ms.afterMessage) {
            const prevMsg = tMsgs.find((m) => m.rkey === ms.afterMessage)
            if (!prevMsg) throw new Error(`step ${i + 1}: afterMessage ${ms.afterMessage} not found in thread ${ms.thread}`)
            // Seed a completed prior wakeup pointing at afterMessage so previousReviewedSubject triggers watermark splitting.
            const prevThread = tid()
            const prevWakeupKey = tid()
            const prevAt = prevMsg.value.createdAt
            const prevWakeup: Wakeup = {
              source: { uri: target.uri, cid: target.cid },
              kind: 'machine',
              scheduledFor: prevAt,
              prompt: resolved.machine.goal,
              thread: prevThread,
              sourceThread: ms.thread,
              subject: { uri: prevMsg.uri, cid: prevMsg.cid },
              createdAt: prevAt,
            }
            await h.repo.applyWrites([
              { op: 'create', collection: NSID.thread, rkey: prevThread, value: { $type: NSID.thread, title: `prior eval machine: ${resolved.machine.name}`, createdAt: prevAt } },
              { op: 'create', collection: NSID.wakeup, rkey: prevWakeupKey, value: { $type: NSID.wakeup, ...prevWakeup } },
            ])
            const pw = await h.repo.get<Wakeup>(NSID.wakeup, prevWakeupKey)
            const prevReplyKey = tid()
            await h.repo.put(NSID.message, prevReplyKey, {
              $type: NSID.message,
              thread: prevThread,
              role: 'assistant',
              author: h.entry.agent.did,
              parts: [{ type: 'text', text: 'Reviewed.' }],
              stopReason: 'stop',
              wakeup: { uri: pw!.uri, cid: pw!.cid },
              createdAt: prevAt,
            })
            await h.load()
            seeded.add(prevReplyKey)
          }
          const lastMsg = tMsgs.at(-1)!
          subject = { uri: lastMsg.uri, cid: lastMsg.cid }
          sourceThread = ms.thread
        } else if (ms.record) {
          const rec = await h.repo.get(ms.record.collection, ms.record.rkey)
          if (!rec) throw new Error(`step ${i + 1}: seeded record ${ms.record.collection}/${ms.record.rkey} not found`)
          subject = { uri: rec.uri, cid: rec.cid }
          if (!ms.prompt) prompt = recordPrompt(resolved.machine.goal, rec.collection, rec)
        } else if (ms.job && !ms.prompt) {
          prompt = jobPrompt(resolved.machine.goal, ms.job)
        }
      } catch (e: unknown) {
        status = 'error'
        error = e instanceof Error ? e.message : String(e)
        skip(`the step ended: error (${show(error, 200)})`)
        stopped = true
        continue
      }

      before = snapshot(h)
      ;[m0, c0, r0] = [h.messages.length, h.calls.length, h.results.length]
      const wKey = tid()
      const tKey = tid()
      const createdAt = now()
      const wakeupVal: Wakeup = {
        source: { uri: target.uri, cid: target.cid },
        kind: 'machine',
        scheduledFor: createdAt,
        prompt,
        thread: tKey,
        ...(sourceThread ? { sourceThread } : {}),
        ...(subject ? { subject } : {}),
        createdAt,
      }
      const threadModel = !opts.overrideModel && resolved.machine.model && h.models.getModel(resolved.machine.model.provider as never, resolved.machine.model.id) ? resolved.machine.model : undefined
      const threadVal: Thread = { title: `eval machine: ${resolved.machine.name}`, createdAt, ...(threadModel ? { model: threadModel } : {}) }
      await h.repo.applyWrites([
        { op: 'create', collection: NSID.thread, rkey: tKey, value: { $type: NSID.thread, ...threadVal } },
        { op: 'create', collection: NSID.wakeup, rkey: wKey, value: { $type: NSID.wakeup, ...wakeupVal } },
      ])
      const [wRec, tRec] = await Promise.all([h.repo.get<Wakeup>(NSID.wakeup, wKey), h.repo.get<Thread>(NSID.thread, tKey)])
      h.remember([wRec!, tRec!])
      thread = tKey
      threads.add(tKey)

      const controller = new AbortController()
      let limit: 'timeout' | undefined
      const timer = setTimeout(() => ((limit = 'timeout'), controller.abort()), seconds * 1000)
      const watch = setInterval(() => h.calls.length - c0 > maxCalls && ((limit = 'timeout'), controller.abort()), 250)
      try {
        // The same turn loop as every run, with the Machine's tools and policy.
        controller.signal.addEventListener('abort', () => h.abort(tKey), { once: true })
        await h.turn(tKey).run({}, { machine: { wakeup: wRec!, policy: machinePolicy(h.policy(), resolved.machine), maxSteps: MAX_STEPS } })
      } catch (e: unknown) {
        if (!limit) ((status = 'error'), (error = e instanceof Error ? e.message : String(e)))
      } finally {
        clearTimeout(timer)
        clearInterval(watch)
      }
      if (limit) status = limit
    } else {
      if (step.thread && step.thread !== 'new' && step.thread !== 'continue') {
        // A thread the seed wrote: carry on that conversation.
        if (!h.threads.some((t) => t.rkey === step.thread)) throw new Error(`step ${i + 1} names thread ${step.thread}, which the seed didn't write`)
        thread = step.thread
      } else if (!thread || step.thread === 'new') thread = (await h.newThread(`eval step ${i + 1}`)).rkey
      threads.add(thread)
      before = snapshot(h)
      ;[m0, c0, r0] = [h.messages.length, h.calls.length, h.results.length]
      let limit: 'timeout' | undefined
      const timer = setTimeout(() => ((limit = 'timeout'), h.abort(thread)), seconds * 1000)
      const watch = setInterval(() => h.calls.length - c0 > maxCalls && ((limit = 'timeout'), h.abort(thread)), 250)
      try {
        const extra = window ? { contextWindow: window } : {}
        for (const turn of step.turns ?? []) {
          await h.prompt(thread, turn, { from: { did: h.entry.owner, via: 'api' }, ...extra })
          if (limit) break
        }
        for (const turn of step.inbound ?? []) {
          if (limit) break
          const r = renderInbound(turn, { name: h.entry.name, did: h.entry.agent.did, owner: h.entry.owner })
          await h.prompt(thread, r.text, { from: r.from, ...extra })
        }
      } catch (e: unknown) {
        if (!limit) ((status = 'error'), (error = e instanceof Error ? e.message : String(e)))
      } finally {
        clearTimeout(timer)
        clearInterval(watch)
      }
      if (limit) status = limit
    }

    const t = thread!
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
    run.written = writtenBetween(before, after)
    const seen = stepCalls(h, run)
    for (const k of step.checks ?? []) {
      const kind = k.grader.$type?.replace(`${DEFS}#`, '')
      let g: Graded
      try {
        if (kind === 'recordCheck') g = gradeRecord(k.grader, after, before)
        else if (kind === 'callCheck') g = gradeCall(k.grader, seen)
        else if (kind === 'scriptCheck') g = opts.untrustedScripts ? unscored('scripts from untrusted cases are not run') : await gradeScript(k.grader, h, run)
        else if (kind === 'judgeCheck') g = await gradeJudge(k.grader, h, opts.judge, run, after)
        else if (kind === 'answerCheck') g = gradeAnswer(k.grader, run.reply)
        else if (kind === 'execCheck') g = await gradeExec(k.grader, run.reply, opts.exec)
        else if (kind === 'styleCheck') g = gradeStyle(k.grader, opts.style, seen, run.reply)
        else if (kind === 'codeCheck') g = await gradeCode(k.grader, seen, run.reply)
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
  const trajectory = await trialTrajectory(h, threads, seeded).catch((e) => {
    console.warn(`evals: trialTrajectory failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })
  return { ...(trajectory ? { trajectory } : {}), status, ...(error ? { error: show(error, 4000) } : {}), ...verdictOf(status, checks, weights), ...(configCid ? { configCid } : {}), checks, usage, ...(transcript.length ? { transcript } : {}) }
}

/** A create, put or delete of a record in the agent's own space (never its public repo, never Bluesky's records). */
export function isSpaceWrite(method: string, argumentsJson: string): boolean {
  if (!/^com\.atproto\.repo\.(createRecord|putRecord|deleteRecord)$/.test(method)) return false
  let a: { repo?: unknown; collection?: unknown }
  try {
    a = JSON.parse(argumentsJson) ?? {}
  } catch {
    return false
  }
  return (a.repo === undefined || a.repo === 'self') && typeof a.collection === 'string' && !a.collection.startsWith('app.bsky.')
}

/** Records that differ between two snapshots: created or changed (with the new value), or deleted. */
export function writtenBetween(before: Snapshot, after: Snapshot): { collection: string; rkey: string; value?: unknown }[] {
  const out: { collection: string; rkey: string; value?: unknown }[] = []
  const split = (k: string) => {
    const i = k.lastIndexOf('/')
    return { collection: k.slice(0, i), rkey: k.slice(i + 1) }
  }
  // The turn's own bookkeeping isn't something the step wrote on purpose.
  const own = new Set<string>([NSID.message, NSID.toolCall, NSID.toolResult, NSID.thread, NSID.wakeup])
  for (const [k, v] of after) {
    const b = before.get(k)
    if (b?.cid === v.cid) continue
    const at = split(k)
    if (!own.has(at.collection)) out.push({ ...at, value: v.value })
  }
  for (const k of before.keys()) {
    const at = split(k)
    if (!after.has(k) && !own.has(at.collection)) out.push(at)
  }
  return out
}

/** A long thread from its spec, written as the seed would: the thread, then its messages, oldest first. */
async function writeHistory(h: Harness, spec: HistorySpec) {
  const msgs = historyMessages(spec)
  const start = Date.now() - (msgs.length + 10) * 60_000
  const writes: { op: 'create'; collection: string; rkey: string; value: Record<string, unknown> }[] = [
    { op: 'create', collection: NSID.thread, rkey: spec.thread, value: { $type: NSID.thread, title: spec.title ?? 'Earlier conversation', createdAt: new Date(start).toISOString() } },
  ]
  for (const [i, m] of msgs.entries()) {
    const at = new Date(start + i * 60_000).toISOString()
    writes.push({ op: 'create', collection: NSID.message, rkey: tid(), value: { $type: NSID.message, thread: spec.thread, role: m.role, author: m.role === 'user' ? h.entry.owner : h.entry.agent.did, parts: [{ type: 'text', text: m.text }], ...(m.role === 'assistant' ? { stopReason: 'stop' } : {}), createdAt: at } })
  }
  for (let i = 0; i < writes.length; i += 50) await h.repo.applyWrites(writes.slice(i, i + 50))
}

/**
 * A trial's threads as one ATIF trajectory: the first, with any others embedded after it. The
 * seeded messages are marked as copied context: the trial didn't produce them.
 */
async function trialTrajectory(h: Harness, threads: Set<string>, seeded: Set<string>): Promise<AtifTrajectory | undefined> {
  const tops = [...threads].filter((t) => !h.threads.find((x) => x.rkey === t)?.value.parent)
  const all: AtifTrajectory[] = []
  for (const t of tops) all.push(toAtif({ ...(await h.trajectorySource(t)), copied: seeded }, t))
  const [root, ...rest] = all
  if (!root) return undefined
  if (rest.length) root.subagent_trajectories = [...(root.subagent_trajectories ?? []), ...rest.flatMap((r) => [{ ...r, subagent_trajectories: undefined }, ...(r.subagent_trajectories ?? [])])]
  return root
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

/** What a trial starts from: the agent as it is (config, memory files and blocks, tools, Machines), without its conversations, results or computers. */
export const FORKED: string[] = [NSID.agentConfig, NSID.block, NSID.file, NSID.toolDefinition, NSID.machine]

/** Changes with `files` (path and text) folded into `blocks`, which name a file by its path without .md. */
export function withFileChanges<T extends { blocks?: BlockForkChange[]; files?: unknown }>(changes: T): Omit<T, 'files'> {
  const { files, ...rest } = changes
  if (!Array.isArray(files) || !files.length) return rest
  const more: BlockForkChange[] = files.map((f: { path?: unknown; text?: unknown; description?: unknown; pinned?: unknown }) => {
    if (typeof f?.path !== 'string' || typeof f?.text !== 'string') throw new Error('each file change needs path and text')
    return { label: labelOf(normalizePath(f.path)), value: f.text, ...(typeof f.description === 'string' ? { description: f.description } : {}), ...(typeof f.pinned === 'boolean' ? { pinned: f.pinned } : {}) }
  })
  return { ...rest, blocks: [...(rest.blocks ?? []), ...more] }
}

/** What deleting a scratch space needs from its authority's sign-in (OAUTH_SCOPE asks for it since 2026-12-10). */
export const TRIAL_DELETE_SCOPE = `space:${NSID.spaceAgent}?action=read_self&manage=delete`

/** Scratch spaces of trials running in this process: never swept as leftovers. */
const openTrials = new Set<string>()

const isScopeMissing = (e: unknown) => e instanceof XrpcError && (e.error === 'ScopeMissingError' || /missing required scope/i.test(e.message))

/** Only a trial's scratch space is ever deleted as a leftover: an agent space named `<agent>.eval.<key>`. */
export const isTrialSpace = (space: string) => /^at:space\/did:[a-z0-9]+:[A-Za-z0-9._:%-]+\/ai\.languid\.space\.agent\/[a-z0-9-]+\.eval\.[A-Za-z0-9._-]+$/.test(space)

/** Remember a scratch space whose delete failed, to delete at the authority's next eval. */
export function keepLeftover(state: State, did: string, space: string, needsScope: boolean) {
  if (!isTrialSpace(space)) return
  try {
    updateState(state, (s) => {
      const l = (s.leftoverTrials ??= {})
      l[did] = [...new Set([...(l[did] ?? []), space])]
      if (needsScope) {
        const allowed = ((s.oauthScopes ??= {}).allowed ??= {})
        allowed[did] = [...new Set([...(allowed[did] ?? []), TRIAL_DELETE_SCOPE])]
      }
    })
  } catch (e) {
    console.error(`couldn't note the trial space ${space} to delete later: ${e instanceof Error ? e.message : e}`)
  }
}

/** Add spaces found some other way (findLeftoverTrials) to the authority's leftovers. */
export function keepLeftovers(state: State, did: string, spaces: string[]) {
  const add = spaces.filter(isTrialSpace)
  if (!add.length) return
  updateState(state, (s) => {
    const l = (s.leftoverTrials ??= {})
    l[did] = [...new Set([...(l[did] ?? []), ...add])]
  })
}

/**
 * Delete the scratch spaces earlier trials left behind for this authority (keepLeftover), skipping any trial running
 * now. Stops at the first refusal other than SpaceNotFound (a sign-in still without manage=delete): they wait for next time.
 */
export async function removeLeftoverTrials(state: State, authority: Actor, agent?: { did: string; call: PdsCall }): Promise<string[]> {
  const spaces = (state.leftoverTrials?.[authority.did] ?? []).filter((x) => isTrialSpace(x) && !openTrials.has(x))
  const gone: string[] = []
  for (const space of spaces) {
    try {
      if (agent && agent.did !== authority.did) await agent.call('com.atproto.space.clearRecords', { body: { space, repo: agent.did } }).catch((e) => dropped('Best effort: the delete below says whether the space went', e))
      await authority.call('com.atproto.space.clearRecords', { body: { space, repo: authority.did } }).catch((e) => dropped("clearing an eval scratch space's records as its authority: the space is deleted next", e))
      await authority.call('com.atproto.space.deleteSpace', { body: { space } })
      gone.push(space)
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.status === 404)) gone.push(space)
      else break
    }
  }
  if (gone.length) {
    try {
      updateState(state, (s) => {
        const left = (s.leftoverTrials?.[authority.did] ?? []).filter((x) => !gone.includes(x))
        if (s.leftoverTrials) {
          if (left.length) s.leftoverTrials[authority.did] = left
          else delete s.leftoverTrials[authority.did]
        }
      })
    } catch (e) {
      console.error(`deleted ${gone.length} leftover trial spaces but couldn't note it: ${e instanceof Error ? e.message : e}`)
    }
    console.log(`deleted ${gone.length} leftover trial space(s) of ${authority.did}`)
  }
  return gone
}

/**
 * Trial scratch spaces an agent's earlier evals may have left on its owner's PDS (before 2026-12-10 no sign-in could
 * delete one): each run's `<agent>.eval.<run>-<trial>-<case hash>` from its eval runs, their results and `cases`, then
 * kept only when getSpace finds it. Read-only.
 */
export async function findLeftoverTrials(owner: Actor, entry: AgentEntry, cases: CaseRef[] = [], o: { log?: (s: string) => void; onFound?: (space: string) => void } = {}): Promise<string[]> {
  const notFound = (e: unknown) => (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RecordNotFound' || e.status === 404) ? [] : Promise.reject(e))
  const home = new SpaceRepo(owner, entry.space, entry.owner)
  const runs = await home.list<{ trials?: number; gate?: boolean; status?: string; createdAt?: string; cases?: { uri?: string }[] }>(NSID.evalRun).catch(notFound)
  const results = [
    ...(await home.list<{ run?: string; case?: { uri?: string } }>(NSID.evalResult).catch(notFound)),
    ...(await new SpaceRepo(owner, holdoutSpace(entry), entry.owner).list<{ run?: string; case?: { uri?: string } }>(NSID.evalResult).catch(notFound)),
  ]
  const hash = (uri: string) => crypto.createHash('sha256').update(uri).digest('hex').slice(0, 8)
  const caseUris = new Map<string, Set<string>>()
  for (const x of results) if (x.value.run && x.value.case?.uri) (caseUris.get(x.value.run) ?? caseUris.set(x.value.run, new Set()).get(x.value.run)!).add(x.value.case.uri)
  const candidates = new Set<string>()
  let considered = 0
  for (const r of runs) {
    // From 2026-12-10T05:31Z every trial runs on an in-memory copy (ffbe1c4f): no scratch space on the PDS.
    if (r.value.createdAt && r.value.createdAt >= IN_MEMORY_TRIALS_SINCE) continue
    considered++
    const uris = new Set<string>([...(r.value.cases ?? []).flatMap((c) => (c.uri ? [c.uri] : [])), ...(caseUris.get(r.uri) ?? [])])
    // A held-out run lists no cases, and a trial cut off before its result names none: the agent's gate cases stand in.
    if (r.value.gate && r.value.status !== 'completed') for (const c of cases) uris.add(c.uri)
    const trials = Math.min(Math.max(1, Number(r.value.trials) || 1), 20)
    for (let t = 1; t <= trials; t++) for (const u of uris) candidates.add(agentSpaceRef(entry.owner, `${entry.name}.eval.${r.rkey}-${t}-${hash(u)}`))
  }
  o.log?.(`${runs.length} eval run(s), ${considered} from before in-memory trials, ${candidates.size} possible space(s) to check`)
  const list = [...candidates]
  const found: string[] = []
  let next = 0
  let checked = 0
  const worker = async () => {
    while (next < list.length) {
      const space = list[next++]
      const got = await owner.call('com.atproto.space.getSpace', { params: { space } }).then(() => true, (e) => (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.status === 404) ? false : Promise.reject(e)))
      if (got && isTrialSpace(space)) {
        found.push(space)
        o.onFound?.(space)
      }
      if (++checked % 200 === 0) o.log?.(`checked ${checked} of ${list.length}, found ${found.length}`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker))
  return found
}

/** When trials stopped making scratch spaces on the PDS (ffbe1c4f, deployed 2026-12-10). */
export const IN_MEMORY_TRIALS_SINCE = '2026-12-10T05:31:00Z'

/** A scratch space holding a fork of the agent, for one trial. */
export interface Trial {
  entry: AgentEntry
  session: AgentSession
  close(): Promise<void>
}

export interface BlockForkChange {
  label: string
  value: string
  description?: string
  pinned?: boolean
}

export interface MachineForkChange {
  rkey: string
  goal?: string
  permissions?: { rules: PolicyRule[] } | null
  model?: { provider: string; id: string } | null
}

/** Changes to try on the fork, not on the agent: system prompt, reasoning, blocks (edit or create), or Machine settings. */
export interface ForkChanges {
  systemPrompt?: string
  reasoning?: string
  blocks?: BlockForkChange[]
  machines?: MachineForkChange[]
}

export function hasForkChanges(c?: ForkChanges): boolean {
  return !!c && (c.systemPrompt !== undefined || c.reasoning !== undefined || !!c.blocks?.length || !!c.machines?.length)
}

/**
 * Fork the agent into a new space under the same owner, with the same members. Nothing else is
 * created: no account, no DID. Computers aren't copied, so the trial can't reach a real one.
 */
export async function openTrial(authority: Actor, entry: AgentEntry, session: AgentSession, key: string, changes: ForkChanges = {}, state?: State): Promise<Trial> {
  const space = await openAgentSpace(authority, `${entry.name}.eval.${key}`, [entry.owner, entry.agent.did])
  openTrials.add(space)
  const close = async () => {
    try {
      // The agent's records go first (as the agent), then the space and the authority's repo in it.
      await session.call('com.atproto.space.clearRecords', { body: { space, repo: entry.agent.did } }).catch((e) => dropped("clearing an eval trial's records: the space is deleted next", e))
      await authority.call('com.atproto.space.deleteSpace', { body: { space } })
    } catch (e) {
      // Kept, and deleted at the authority's next eval (removeLeftoverTrials): a sign-in from before OAUTH_SCOPE
      // asked for manage=delete can't delete it, so the scope is kept for the next sign-in too.
      if (state) keepLeftover(state, authority.did, space, isScopeMissing(e))
      throw e
    } finally {
      openTrials.delete(space)
    }
  }
  try {
    const records = forkRecords(await forkedOf(session, entry), entry.space, space, changes)
    // Every record goes in as one applyWrites per APPLY_WRITES_CHUNK, not one putRecord each: a
    // put is a signed commit on the PDS, and an agent with 300 blocks and Machines made a trial open
    // with 300 of them (CPU on the host and the PDS, 2026-12-10).
    await new SpaceRepo(session, space).applyWritesChunked(records.map((r) => ({ op: 'create' as const, ...r })))
  } catch (e) {
    await close().catch((e) => dropped('closing an eval trial after it failed to open', e))
    throw e
  }
  return { entry: { ...entry, space }, session, close }
}

/** The agent's records a trial starts from (FORKED), as they are now. */
export async function forkedOf(session: AgentSession, entry: AgentEntry): Promise<SpaceRecord[]> {
  const from = new SpaceRepo(session, entry.space)
  return (await Promise.all(FORKED.map((c) => from.list(c)))).flat()
}

/**
 * The fork's records: `listed` (FORKED records of the agent's space `oldSpace`) with `changes` applied, Machine
 * inheritance pointed at `space`, and new blocks added. Throws for a change to a Machine the agent doesn't have.
 */
export function forkRecords(listed: { collection: string; rkey: string; value: unknown }[], oldSpace: string, space: string, changes: ForkChanges = {}): { collection: string; rkey: string; value: Record<string, unknown> }[] {
  const out: { collection: string; rkey: string; value: Record<string, unknown> }[] = []
  const copiedBlocks = new Set<string>()
  const copiedMachines = new Set<string>()
  const oldSpacePrefix = `${oldSpace}/`
  for (const r of listed) {
    const c = r.collection
    if (!FORKED.includes(c)) continue
    let value = { ...(r.value as Record<string, unknown>) }
    if (c === NSID.agentConfig) {
      if (changes.systemPrompt !== undefined) value = { ...value, systemPrompt: changes.systemPrompt }
      if (changes.reasoning !== undefined) value = { ...value, reasoning: changes.reasoning }
    } else if (c === NSID.block) {
      copiedBlocks.add(r.rkey)
      const b = changes.blocks?.find((x) => x.label === r.rkey)
      if (b) {
        value = {
          ...value,
          value: b.value,
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
        }
      }
    } else if (c === NSID.file) {
      const label = typeof value.path === 'string' ? labelOf(value.path) : ''
      copiedBlocks.add(label)
      const b = changes.blocks?.find((x) => x.label === label)
      if (b) {
        value = {
          ...value,
          text: b.value,
          limit: Math.max(Number(value.limit) || 5000, b.value.length),
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
        }
      }
    } else if (c === NSID.machine) {
      copiedMachines.add(r.rkey)
      // Rewrite local inheritance URIs so child Machines still find their parent in the scratch space.
      const ext = value.extends as { uri?: string; cid?: string } | undefined
      if (ext?.uri?.startsWith(oldSpacePrefix)) value = { ...value, extends: { ...ext, uri: `${space}/${ext.uri.slice(oldSpacePrefix.length)}` } }
      const m = changes.machines?.find((x) => x.rkey === r.rkey)
      if (m) {
        if (m.goal !== undefined) value.goal = m.goal
        if (m.permissions === null) delete value.permissions
        else if (m.permissions !== undefined) value.permissions = { rules: parsePolicy(m.permissions).rules }
        if (m.model === null) delete value.model
        else if (m.model !== undefined) value.model = m.model
      }
    }
    out.push({ collection: c, rkey: r.rkey, value: { ...value, $type: c } })
  }
  // New files in changes.blocks are created on the fork so agents can test adding one too.
  for (const b of changes.blocks ?? []) {
    if (copiedBlocks.has(b.label)) continue
    const t = now()
    out.push({
      collection: NSID.file,
      rkey: tid(),
      value: { $type: NSID.file, path: pathOfLabel(b.label), description: b.description ?? b.label, text: b.value, mimeType: 'text/markdown', limit: Math.max(5000, b.value.length), pinned: b.pinned ?? false, createdAt: t, updatedAt: t },
    })
  }
  for (const m of changes.machines ?? []) {
    if (!copiedMachines.has(m.rkey)) throw new Error(`no routine "${m.rkey}" to change`)
  }
  return out
}

/**
 * Upload JSON as a blob, as the account that writes the record referencing it. Any actor's `call`
 * sends its body as application/json, which is the blob's type. Undefined if the upload fails.
 */
async function uploadJson(actor: { call: PdsCall }, value: unknown): Promise<unknown> {
  if (JSON.stringify(value).length > 10_000_000) return undefined
  try {
    return (await actor.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { body: value })).blob
  } catch {
    return undefined
  }
}

/** The harness build: the git commit, marked dirty if the checkout has changes. */
export function harnessVersion(): string {
  const root = path.resolve(import.meta.dirname, '..')
  const git = (...a: string[]) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout?.trim() ?? ''
  const sha = git('rev-parse', 'HEAD')
  return sha ? `${sha}${git('status', '--porcelain') ? '-dirty' : ''}` : (getEnv('LANGUID_VERSION') ?? 'unknown')
}

export const splitModel = (spec: string) => {
  const i = spec.indexOf('/')
  if (i <= 0) throw new Error(`model must be provider/model: ${spec}`)
  return { provider: spec.slice(0, i), model: spec.slice(i + 1) }
}

/**
 * Who wrote a case, from where it lives. The gate counts only the owner's cases and the holdout (and, for an agent
 * trained on it, the community suite's held-out split: src/community-suite.ts). `community` cases ship with the
 * service (evals/cases), so their scripts are trusted; `public` ones come from someone's repo, and aren't.
 */
export type CaseAuthor = 'owner' | 'agent' | 'public' | 'holdout' | 'community'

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

const caseRef = (c: CaseRef) => (c.author === 'public' || c.author === 'community' ? { $type: 'com.atproto.repo.strongRef', uri: c.uri, cid: c.cid } : { $type: `${DEFS}#spaceRef`, uri: c.uri, cid: c.cid })
/**
 * A case as read from a repo of `author`. One the agent wrote itself (`by: agent`, ai.languid.eval.putCase) is the
 * agent's wherever it is: a self agent's repo is its owner's, so the repo can't tell them apart.
 */
export const caseAuthorOf = (value: object | undefined, author: CaseAuthor): CaseAuthor => (author === 'owner' && agentWritten(value) ? 'agent' : author)
const fromSpace = (r: SpaceRecord<EvalCase>, author: CaseAuthor): CaseRef => ({ uri: r.uri, cid: r.cid, rkey: r.rkey, author: caseAuthorOf(r.value, author), value: r.value })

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

/**
 * The eval repos of an agent's space that these readers can read: the owner's, then the agent's. A self agent runs
 * as its owner's own account, so the two are one repo, listed once as the owner's: read twice, each case ran twice
 * (cameron-stream's feedback, 2026-12-11: startRun with trials 1 ran 2).
 */
export function evalRepos(r: Readers, entry: AgentEntry): { author: 'owner' | 'agent'; repo: SpaceRepo }[] {
  const out: { author: 'owner' | 'agent'; repo: SpaceRepo }[] = []
  const o = ownRepo(r, entry, entry.owner)
  if (o) out.push({ author: 'owner', repo: o })
  if (o && entry.agent.did === entry.owner) return out
  out.push({ author: 'agent', repo: ownRepo(r, entry, entry.agent.did)! })
  return out
}

/**
 * A case's record as stored, not read as new (getCase: what putCase wrote, its checks' own ids and conditions).
 * Undefined when these readers can't read its repo or it's gone.
 */
export async function storedCase(r: Readers, entry: AgentEntry, c: Pick<CaseRef, 'uri' | 'rkey'>): Promise<SpaceRecord<EvalCase> | undefined> {
  const p = parseSpaceUri(c.uri)
  if (!p?.authorDid || p.skey.endsWith('.holdout')) return undefined
  return (await ownRepo(r, entry, p.authorDid)?.get<EvalCase>(NSID.evalCase, c.rkey)) ?? undefined
}

/**
 * The agent's cases: the owner's and the agent's own, in the agent's space, and with `holdout`
 * (which needs the owner) the held-out ones. `only` picks cases by key.
 */
export async function agentCases(readers: Readers, entry: AgentEntry, opts: { only?: string[]; holdout?: boolean; authors?: CaseAuthor[] } = {}): Promise<CaseRef[]> {
  const { cases, graders } = await agentEvals(readers, entry, opts)
  return withGradersOf(cases, graders)
}

/**
 * The agent's cases and graders (src/graders.ts), each repo read as new: a case written before graders is split at
 * load, its judge and style checks read as graders it names. Cases come back ready to run, their graders as checks
 * (withGraders), with the graders they name in `value.graders`. `graders` holds every grader, the virtual ones too.
 */
export async function agentEvals(readers: Readers, entry: AgentEntry, opts: { only?: string[]; holdout?: boolean; authors?: CaseAuthor[] } = {}): Promise<{ cases: CaseRef[]; graders: GraderRec[] }> {
  const all: CaseRef[] = []
  const graders: GraderRec[] = []
  const now = new Date().toISOString()
  const read = async (repo: SpaceRepo, author: 'owner' | 'agent' | 'holdout', list: () => Promise<SpaceRecord<EvalCase>[]>) => {
    const [cases, stored] = await Promise.all([list(), storedGraders(repo, author)])
    // Held-out cases name the agent space's graders: one grader per text, held out only where the space has none.
    const elsewhere = author === 'holdout' ? graders.filter((g) => g.author !== 'holdout') : []
    const got = readAsNew(cases.map((r) => fromSpace(r, author)) as never[] as (CaseRef & { value: import('./graders.ts').AnyCase })[], stored, author, now, elsewhere)
    const byKey = new Map([...elsewhere, ...got.graders].map((g) => [g.rkey, g]))
    all.push(...got.cases.map((c) => ({ ...c, value: withGraders(c.value, byKey) as unknown as EvalCase })))
    graders.push(...got.graders)
  }
  for (const { author, repo } of evalRepos(readers, entry)) await read(repo, author, () => repo.list<EvalCase>(NSID.evalCase))
  if (opts.holdout) {
    if (!readers.owner) throw new Error('only the owner can read the held-out cases')
    const repo = new SpaceRepo(readers.owner, holdoutSpace(entry), entry.owner)
    await read(repo, 'holdout', () =>
      repo.list<EvalCase>(NSID.evalCase).catch((e) => {
        if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
        throw e
      }),
    )
  }
  // One record is one case, however many repos it was read through.
  const unique = all.filter((c, i) => all.findIndex((d) => d.uri === c.uri) === i)
  const authors = opts.authors
  const pool = authors ? unique.filter((c) => authors.includes(c.author)) : unique
  const only = opts.only ?? []
  const missing = only.filter((k) => !pool.some((c) => c.rkey === k))
  if (missing.length) throw new Error(`no case ${missing.join(', ')}; the agent has: ${pool.map((c) => c.rkey).join(', ') || 'none'}`)
  return { cases: only.length ? pool.filter((c) => only.includes(c.rkey)) : pool, graders: graders.filter((g, i) => graders.findIndex((x) => x.uri === g.uri) === i) }
}

/** The cases a gate runs: the owner's with at least one gate check, and the held-out ones. */
export async function gateCases(readers: Readers, entry: AgentEntry): Promise<CaseRef[]> {
  const all = await agentCases(readers, entry, { holdout: true, authors: ['owner', 'holdout'] })
  return withGradersOf(all.filter((k) => k.author === 'holdout' || k.value.steps.some((st) => (st.checks ?? []).some((x) => !x.advisory))), gradersOfCases(all))
}

/** Runs and results in the agent's space that these readers can read, newest run first. */
export async function runsOf(readers: Readers, entry: AgentEntry) {
  const runs: (SpaceRecord<any> & { by: 'owner' | 'agent' })[] = []
  const results: SpaceRecord<any>[] = []
  for (const { author, repo } of evalRepos(readers, entry)) {
    runs.push(...(await repo.list<any>(NSID.evalRun)).map((r) => ({ ...r, value: shownEvalRun(r.value), by: author })))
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

/** A public suite and its cases, each checked against the CID the suite pins. Its held-out cases come back in `holdout`, apart. */
export async function suiteCases(uri: string, pds: string): Promise<{ suite: { uri: string; cid: string; value: any }; cases: CaseRef[]; holdout: CaseRef[] }> {
  const suite = await publicRecord(uri, pds)
  if (suite.value.$type !== NSID.evalSuite) throw new Error(`${uri} is not an ${NSID.evalSuite}`)
  const read = async (refs: { $type?: string; uri: string; cid: string }[] | undefined) => {
    const out: CaseRef[] = []
    for (const ref of refs ?? []) {
      if (ref.$type && ref.$type !== 'com.atproto.repo.strongRef') throw new Error(`${uri}: a public suite can only hold public cases (got ${ref.uri})`)
      const c = await publicRecord(ref.uri, pds)
      if (c.cid !== ref.cid) throw new Error(`${ref.uri} has changed since the suite pinned it (${ref.cid}, now ${c.cid}); the suite needs a new version`)
      out.push({ uri: c.uri, cid: c.cid, rkey: ref.uri.split('/').pop()!, author: 'public', value: c.value })
    }
    return out
  }
  return { suite, cases: await read(suite.value.cases), holdout: await read(suite.value.holdout) }
}

export interface EvalOptions {
  models: Harness['models']
  trials: number
  /** provider/model to run the trials on instead of the agent's own. */
  model?: string
  /** provider/model of the judge, for judgeChecks. Never the model under test. Default: resolveJudge (the agent's, the installation's, the agent's own model). */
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
  /**
   * Where the run and every result go instead of the agent's space: a training run's space (src/train-rollouts.ts).
   * Held-out cases are refused, so holdout data never reaches a training space.
   */
  sink?: SpaceRepo
  /** Where trials run: job workers (the service's queue when unset), or false for this process only. */
  jobs?: RemoteJobs | false
  /** Where execChecks run. Default: the agent's connected computers, then Modal if it's turned on (src/exec-check.ts). */
  exec?: ExecRunner
  /** Resume an existing run record by key, skipping already-recorded (case, trial) results. */
  resumeRunKey?: string
  /** Abort remaining unstarted trials on service shutdown. */
  signal?: AbortSignal
  /** Leave run status as `running` during interruptEvalRuns so the next boot resumes it. */
  resumable?: boolean
}

/** What a remote trial needs from evalAgent. */
interface RemoteTrialInput {
  state: State
  entry: AgentEntry
  key: string
  listed: SpaceRecord[]
  changes?: ForkChanges
  c: EvalCase
  models: Harness['models']
  model: string
  ownModel: string
  judge?: Model<Api> | DecisionJudge
  judgeSpec?: string
  untrustedScripts: boolean
  overrideModel: boolean
  agent: AgentSession
  slowDown: (why: string) => void
  /** The agent's style profile, when a case has a styleCheck. */
  style?: StyleProfile
  /** Where its execChecks run, when a case has one. */
  exec?: ExecRunner
}

/**
 * One trial on a job worker, on an in-memory fork of the agent: no scratch space, nothing written to the PDS. The
 * worker gets the forked records, the case and the models it may call; its model calls, judge questions and reads
 * come back here under the job's lease. Undefined when no worker took it (run it here).
 */
export async function remoteTrial(jobs: RemoteJobs, i: RemoteTrialInput): Promise<TrialOutcome | undefined> {
  const { payload, host } = trialJob(i)
  const result = await jobs.submit('trial', payload, host)
  if (result === undefined) return undefined
  return trialOutcomeOf(result)
}

/**
 * One trial here, the same way a job worker runs it: the service's Harness on an in-memory copy of the agent
 * (MemorySpace), its model calls, judge questions and reads answered as they are for a worker. No session of the
 * agent's or the owner's ever reaches the trial, so nothing it does can write anywhere real (Cameron, 2026-12-10:
 * "evals are JUST EVALS", after trials on the service posted to Bluesky as Void).
 */
export async function memoryTrial(i: RemoteTrialInput): Promise<TrialOutcome> {
  const { payload, host } = trialJob(i)
  const [{ runTrialJob }, { serveJobCall }] = await Promise.all([import('./job-worker.ts'), import('./remote-jobs.ts')])
  return runTrialJob(payload, (op, args) => serveJobCall(host, op, args))
}

/** A trial's job: the in-memory fork and case (no credentials), and what the service answers its calls with. */
export function trialJob(i: RemoteTrialInput): { payload: TrialPayload; host: JobHost } {
  const space = agentSpaceRef(i.entry.owner, `${i.entry.name}.eval.${i.key}`)
  const records = forkRecords(i.listed, i.entry.space, space, i.changes)
  // The agent as the trial sees it: its own account's DID and handle, never its password or another account.
  const { authority: _authority, ...rest } = i.entry
  const entry: AgentEntry = { ...rest, space, agent: { did: i.entry.agent.did, handle: i.entry.agent.handle, password: '' } }
  // The models it may call beyond pi's catalog: its own, the run's, its Machines' and the judge.
  const specs = new Set<string>([i.ownModel, i.model])
  for (const r of records) {
    const m = r.collection === NSID.machine ? (r.value.model as { provider?: string; id?: string } | undefined) : undefined
    if (m?.provider && m.id) specs.add(`${m.provider}/${m.id}`)
  }
  if (i.judge && !('askAll' in i.judge)) specs.add(`${i.judge.provider}/${i.judge.id}`)
  const models: Model<Api>[] = []
  for (const spec of specs) {
    const { provider, model } = splitModel(spec)
    const m = i.models.getModel(provider as never, model as never)
    if (m) models.push(JSON.parse(JSON.stringify(m)))
  }
  const run = i.model !== i.ownModel ? splitModel(i.model) : undefined
  const payload: TrialPayload = {
    entry,
    pds: i.state.pds,
    records,
    case: i.c,
    ...(run ? { model: { provider: run.provider, id: run.model } } : {}),
    overrideModel: i.overrideModel,
    untrustedScripts: i.untrustedScripts,
    ...(i.judge ? { judge: 'askAll' in i.judge ? { decision: i.judgeSpec ?? i.judge.spec } : { model: { provider: i.judge.provider, id: i.judge.id } } } : {}),
    models,
    ...(i.style ? { style: i.style } : {}),
    ...(i.exec ? { exec: true } : {}),
  }
  const judge = i.judge
  const host: JobHost = {
    agent: i.entry.name,
    space,
    models: i.models,
    ...(judge && 'askAll' in judge ? { askAll: (q: string[], step: string) => judge.askAll(q, step) } : {}),
    // Queries only (trialReadAllowed), sent as GETs: no procedure answers a GET.
    read: (nsid, params) => (i.agent.call as (n: string, o: { params: Record<string, unknown>; method: 'GET' }) => Promise<unknown>)(nsid, { params, method: 'GET' }),
    onRetry: (error) => {
      if (isRateLimit(error)) i.slowDown(error)
    },
    ...(i.exec ? { exec: i.exec } : {}),
  }
  return { payload, host }
}

/** A worker's trial outcome, checked for the fields the run relies on. Anything else is an error outcome. */
export function trialOutcomeOf(v: unknown): TrialOutcome {
  const o = v as Partial<TrialOutcome> | null
  const statuses = new Set(['completed', 'error', 'timeout'])
  if (!o || typeof o !== 'object' || !statuses.has(String(o.status)) || typeof o.passed !== 'boolean' || !Array.isArray(o.checks) || !o.usage || typeof o.usage !== 'object') {
    return { status: 'error', error: 'the job worker returned something other than a trial outcome', passed: false, checks: [], usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 } }
  }
  return o as TrialOutcome
}

/**
 * Who takes part in a run. The authority (the owner) makes and deletes the scratch spaces and
 * writes held-out results; the agent's session copies the agent into them; the writer (the owner
 * or the agent, whoever started the run) writes the run and the other results, in its own repo.
 */
export interface EvalActors {
  authority: Actor
  agent: AgentSession
  writer: Actor
}

/**
 * Judges that are Languid agents (`agent:<name>`, src/llm-judge.ts): the service sets how to make one (server.ts
 * gradingJudgeFor), since only it can open another agent. Undefined in the CLI: an agent judge needs the service.
 */
let agentJudges: ((entry: AgentEntry, spec: string) => Promise<DecisionJudge | undefined>) | undefined
export const setAgentJudges = (f: typeof agentJudges) => {
  agentJudges = f
}

/** Where a judge came from: the run's --judge, the agent's setting, the installation's default, the service's decision model, or the agent's own model. */
export type JudgeSource = 'run' | 'agent' | 'host' | 'decision' | 'own'

/** What resolveJudge reads of an agent's config record. */
export type JudgeConfig = { provider?: string; model?: string; evals?: { judge?: string } }

/** The installation's judge for agents without their own: `languid eval judge --default`, else LANGUID_EVAL_JUDGE. */
export function hostJudge(state: StateView, env: NodeJS.ProcessEnv = processEnv()): string | undefined {
  return state.evalJudge || env.LANGUID_EVAL_JUDGE?.trim() || undefined
}

/**
 * The judge for an agent's judgeChecks: the run's, else the agent's setting, else the
 * installation's default (skipped when it is the model under test or `usable` refuses it, as when
 * the owner can't pay for it), else Auto's classifier when the service has an OpenRouter key and `usable` allows it,
 * else the agent's own model, so an install with neither still judges.
 */
export function resolveJudge(
  state: StateView,
  config: JudgeConfig | undefined,
  opts: { wanted?: string; underTest?: string; usable?: (spec: string) => boolean; env?: NodeJS.ProcessEnv } = {},
): { spec: string; source: JudgeSource } | undefined {
  if (opts.wanted) return { spec: opts.wanted, source: 'run' }
  if (config?.evals?.judge) return { spec: config.evals.judge, source: 'agent' }
  const host = hostJudge(state, opts.env)
  if (host && host !== opts.underTest && (opts.usable?.(host) ?? true)) return { spec: host, source: 'host' }
  if (decisionAvailable(opts.env) && (opts.usable?.(AUTO_MODEL) ?? true)) return { spec: AUTO_MODEL, source: 'decision' }
  if (config?.provider && config?.model) return { spec: `${config.provider}/${config.model}`, source: 'own' }
  return undefined
}

/**
 * The judge for an agent's training checks (src/episode-checks.ts), chosen as an eval run's is (resolveJudge: the
 * agent's, the installation's, Auto's decision model, the agent's own model), and only one this service can call
 * on the owner's credit. Undefined when there is none.
 */
export function trainingJudge(state: StateView, entry: AgentEntry, config: JudgeConfig, models: Harness['models']): { spec: string; judge: NonNullable<ReturnType<Harness['models']['getModel']>> | DecisionJudge } | undefined {
  const usable = (spec: string) => {
    if (isDecisionModel(spec)) return decisionUsable(state, entry.owner)
    const j = splitModel(spec)
    const m = models.getModel(j.provider as never, j.model)
    return !!m && !budgetRefusal(state, entry.owner, m)
  }
  const r = resolveJudge(state, config, { usable })
  if (!r) return undefined
  if (isDecisionModel(r.spec)) {
    const d = decisionJudge(entry.owner, entry.name)
    return d ? { spec: r.spec, judge: d } : undefined
  }
  const j = splitModel(r.spec)
  const m = models.getModel(j.provider as never, j.model)
  return m ? { spec: r.spec, judge: m } : undefined
}

/** The judge's spec, explicit or the installation's: what the examiner and sleep use (they fall back to the agent's model themselves, or skip judging). */
export function judgeFor(state: StateView, config: any, wanted?: string): string | undefined {
  return wanted ?? config?.evals?.judge ?? hostJudge(state)
}

export const DEFAULT_DAILY_TRIALS = 50

/** Eval runs going in this process, by run URI: a stop marks them stopped (interruptEvalRuns) instead of leaving them `running`. */
const inflight = new Map<string, { home: SpaceRepo; runKey: string; run: Record<string, unknown>; resumable?: boolean }>()

/** How many eval runs this process has going. */
export const evalRunsGoing = () => inflight.size

/**
 * The service is stopping: record non-resumable eval runs still going as stopped by an error that says why,
 * so none stays `running` forever. Resumable runs are left `running` so the next boot continues them.
 */
export async function interruptEvalRuns(reason: string): Promise<number> {
  const going = [...inflight.values()]
  inflight.clear()
  const nonResumable = going.filter((g) => !g.resumable)
  await Promise.all(
    nonResumable.map(({ home, runKey, run }) =>
      home.put(NSID.evalRun, runKey, { ...run, status: 'error', error: `stopped before it finished: ${reason}`, finishedAt: new Date().toISOString() }).catch((e) => console.error(`eval run ${runKey} not marked stopped: ${e?.message ?? e}`)),
    ),
  )
  return going.length
}

/** A run record still `running` this long after it started was cut off without a chance to say so (a crash, or a laptop closed mid-run). */
export const EVAL_RUN_STALE_MS = 6 * 3600_000

/** An eval run as pages and apps show it: one left `running` by a process that died shows as stopped. */
export function shownEvalRun<T extends { status?: string; createdAt?: string; error?: string }>(v: T, now = Date.now()): T {
  if (v.status !== 'running' || typeof v.createdAt !== 'string') return v
  const at = Date.parse(v.createdAt)
  if (!Number.isFinite(at) || now - at < EVAL_RUN_STALE_MS) return v
  return { ...v, status: 'error', error: v.error ?? 'stopped before it finished, likely by a restart' }
}

/**
 * Run cases, each trial in a fork of the agent, and record it all: a run record in the writer's
 * repo in the agent's space (written first, as `running`) and a result per trial, failures
 * included. Held-out cases' results go in the holdout space, and the run keeps only their summary.
 */
export function evalAgent(state: State, entry: AgentEntry, cases: CaseRef[], actors: EvalActors, opts: EvalOptions): ReturnType<typeof evalAgentNow> {
  if (trialsPaused()) return Promise.reject(new Error(TRIALS_PAUSED))
  // An eval run, whoever started it (src/eval-guard.ts).
  return evalRun() ? evalAgentNow(state, entry, cases, actors, opts) : withEvalRun({ kind: opts.gate ? 'gate' : opts.sink ? 'sample' : 'trial', agent: entry.name }, () => evalAgentNow(state, entry, cases, actors, opts))
}

async function evalAgentNow(state: State, entry: AgentEntry, all: CaseRef[], actors: EvalActors, opts: EvalOptions) {
  // A hand-written eval has no message to start from: it grades replies (src/grading.ts) and never runs as a trial.
  const cases = all.filter((c) => !gradingOnly(c.value))
  if (!cases.length) throw new Error('no cases to run; add some with: languid eval add <agent> <case.json | dir>')
  if (actors.authority.did !== entry.owner) throw new Error(`only ${entry.name}'s owner can make its scratch spaces`)
  if (opts.sink && cases.some((c) => c.author === 'holdout')) throw new Error('held-out cases never run into a training space')
  const home = opts.sink ?? new SpaceRepo(actors.writer, entry.space)
  const config = await new SpaceRepo(actors.agent, entry.space).get(NSID.agentConfig, 'self')
  if (!config) throw new Error(`${entry.name} has no config record`)
  await removeLeftoverTrials(state, actors.authority, { did: entry.agent.did, call: actors.agent.call.bind(actors.agent) }).catch(() => [])
  const ownModel = `${(config.value as any).provider}/${(config.value as any).model}`
  const model = opts.model ?? ownModel
  const { provider, model: id } = splitModel(model)
  if (!opts.models.getModel(provider as any, id)) throw new Error(`unknown model ${model}`)
  // The installation's default judge only when this service can call it and the owner's credit covers it.
  const usable = (spec: string) => {
    if (isDecisionModel(spec)) return decisionUsable(state, entry.owner)
    if (agentJudgeName(spec)) return !!agentJudges
    const j = splitModel(spec)
    const m = opts.models.getModel(j.provider as never, j.model)
    return !!m && !budgetRefusal(state, entry.owner, m)
  }
  const resolved = resolveJudge(state, config.value as JudgeConfig, { wanted: opts.judge, underTest: model, usable })
  const judgeSpec = resolved?.spec
  let judge: Model<any> | DecisionJudge | undefined
  if (resolved && agentJudgeName(resolved.spec)) {
    // Another of the owner's agents judges, in an eval trial of itself (src/llm-judge.ts agentJudge).
    if (agentJudgeName(resolved.spec) === entry.name) throw new Error(`${entry.name} can't judge its own trials; pick another agent or a model with --judge`)
    judge = await agentJudges?.(entry, resolved.spec)
    if (!judge) throw new Error(`${resolved.spec} can't judge here: it must be another of your agents, on the service, with credit for its model`)
  } else if (resolved && isDecisionModel(resolved.spec)) {
    judge = decisionJudge(entry.owner, entry.name)
    if (!judge) throw new Error(`this service has no Together key for ${resolved.spec}; pick another judge with --judge`)
  } else if (resolved) {
    // An explicit judge must differ from the model under test; the agent's own model is the last resort, and may grade itself.
    if ((resolved.source === 'run' || resolved.source === 'agent') && resolved.spec === model) throw new Error(`the judge (${resolved.spec}) must not be the model under test; pick another with --judge`)
    const j = splitModel(resolved.spec)
    judge = opts.models.getModel(j.provider as any, j.model)
    if (!judge) throw new Error(`unknown judge model ${resolved.spec}`)
  } else if (cases.some((c) => c.value.steps.some((s) => (s.checks ?? []).some((k) => k.grader.$type === `${DEFS}#judgeCheck`)))) {
    throw new Error(`these cases need a judge model: set one with \`languid eval judge ${entry.name} <provider/model>\` or pass --judge`)
  }

  // The agent's style profile, private in its holdout space, when any case grades style (src/style-store.ts).
  const wantsStyle = cases.some((c) => c.value.steps.some((s) => (s.checks ?? []).some((k) => k.grader.$type === `${DEFS}#styleCheck`)))
  const style = wantsStyle
    ? await loadStyle(actors.authority, holdoutSpace(entry)).catch((e: unknown) => {
        console.error(`evals: ${entry.name}'s style profile not read, its styleChecks unscored: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
    : undefined

  // Where code checks run: the agent's connected computers (src/exec-check.ts), never this process on the service.
  const wantsExec = cases.some((c) => c.value.steps.some((s) => (s.checks ?? []).some((k) => k.grader.$type === `${DEFS}#execCheck`)))
  const exec = wantsExec ? opts.exec ?? execRunnerFor({ owner: entry.owner, computers: (await new SpaceRepo(actors.agent, entry.space).list(NSID.computer).catch((e: unknown) => (console.error(`evals: ${entry.name}'s computers not read, its code checks may be unscored: ${e instanceof Error ? e.message : e}`), []))).map((r) => r.rkey) }) : undefined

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
    ...(hasForkChanges(opts.changes) ? { changes: opts.changes } : {}),
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  const verdicts = new Map<CaseRef, boolean[]>()
  const results: { uri: string; value: any }[] = []
  for (const c of cases) verdicts.set(c, [])
  let runRef: { uri: string; cid: string }
  let runKey: string
  const doneKeys = new Set<string>()
  if (opts.resumeRunKey) {
    runKey = opts.resumeRunKey
    runRef = await home.put(NSID.evalRun, runKey, run)
    type ResultVal = { run?: string; trial?: number; case?: { uri?: string }; passed?: boolean }
    const [mainRes, heldRes] = await Promise.all([
      home.list<ResultVal>(NSID.evalResult).catch(() => []),
      holdoutRepo ? holdoutRepo.list<ResultVal>(NSID.evalResult).catch(() => []) : Promise.resolve([]),
    ])
    const byUri = new Map(cases.map((c) => [c.uri, c]))
    for (const rec of [...mainRes, ...heldRes]) {
      if (rec.value?.run !== runRef.uri) continue
      const c = rec.value.case?.uri ? byUri.get(rec.value.case.uri) : undefined
      const trial = rec.value.trial
      if (!c || typeof trial !== 'number' || !Number.isInteger(trial) || trial < 1 || trial > opts.trials) continue
      const k = `${c.uri}#${trial}`
      if (doneKeys.has(k)) continue
      doneKeys.add(k)
      verdicts.get(c)![trial - 1] = !!rec.value.passed
      results.push({ uri: rec.uri, value: rec.value })
    }
  } else {
    runRef = await home.create(NSID.evalRun, run)
    runKey = runRef.uri.split('/').pop()!
  }
  inflight.set(runRef.uri, { home, runKey, run, resumable: opts.resumable })
  opts.onStart?.(runRef.uri)
  // Every trial of every case not already recorded on a resumed run, as many at once as the limiter allows (src/pool.ts).
  const jobs = cases
    .flatMap((c) => Array.from({ length: opts.trials }, (_, i) => ({ c, trial: i + 1 })))
    .filter(({ c, trial }) => !doneKeys.has(`${c.uri}#${trial}`))
  /** The agent's FORKED records, read once for every remote trial of the run. */
  let forked: Promise<SpaceRecord[]> | undefined
  try {
    await runPool(jobs, async ({ c, trial }, slowDown) => {
      if (opts.signal?.aborted) return
      let outcome: TrialOutcome | undefined
      const trialKey = `${runKey}-${trial}-${crypto.createHash('sha256').update(c.uri).digest('hex').slice(0, 8)}`
      const untrustedScripts = opts.untrustedScripts === true || (c.author === 'public' && opts.trustSuite !== true)
      // On a job worker when the service has them (src/remote-jobs.ts): the trial runs there on an in-memory fork.
      const jobs = opts.jobs === undefined ? remoteJobs() : opts.jobs || undefined
      if (jobs?.available()) {
        try {
          forked ??= forkedOf(actors.agent, entry)
          outcome = await remoteTrial(jobs, { state, entry, key: trialKey, listed: await forked, changes: opts.changes, c: c.value, models: opts.models, model, ownModel, judge, judgeSpec, untrustedScripts, overrideModel: opts.model !== undefined, agent: actors.agent, slowDown, style, ...(exec ? { exec } : {}) })
        } catch (e: unknown) {
          outcome = { status: 'error', error: show(e instanceof Error ? e.message : String(e), 4000), passed: false, checks: [], usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 } }
        }
        // Undefined: no worker took it. It runs here, once the host has CPU to spare.
        if (!outcome) await cpuRoom()
      }
      if (!outcome) {
        // Here too on an in-memory copy, never a scratch space with the agent's own session.
        try {
          forked ??= forkedOf(actors.agent, entry)
          outcome = await memoryTrial({ state, entry, key: trialKey, listed: await forked, changes: opts.changes, c: c.value, models: opts.models, model, ownModel, judge, judgeSpec, untrustedScripts, overrideModel: opts.model !== undefined, agent: actors.agent, slowDown, style, ...(exec ? { exec } : {}) })
        } catch (e: unknown) {
          outcome = { status: 'error', error: show(e instanceof Error ? e.message : String(e), 4000), passed: false, checks: [], usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 } }
        }
      }
      verdicts.get(c)![trial - 1] = outcome.passed
      const { trajectory: atif, ...rest } = outcome
      const repo = c.author === 'holdout' ? holdoutRepo! : home
      // The ATIF export goes in the result's blob, from the account that writes the result.
      const blob = atif ? await uploadJson(repo.session, atif) : undefined
      const value = { run: runRef.uri, trial, case: caseRef(c), ...rest, ...(blob ? { trajectory: blob } : {}), createdAt: new Date().toISOString() }
      const ref = await repo.create(NSID.evalResult, value)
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
  const allPassed = run.status === 'completed' && run.summary.passAll === 1000 && (!held.length || run.holdout.passAll === 1000)
  if (opts.gate) run.summary.passed = allPassed
  if (run.status === 'completed') {
    const isCandidate = hasForkChanges(opts.changes) || model !== ownModel
    run.verdict = isCandidate ? (allPassed ? 'candidate-pass' : 'candidate-fail') : allPassed ? 'pass' : 'fail'
  }
  run.finishedAt = new Date().toISOString()
  // A stop that already marked it stopped wins, or a resumable run aborted on shutdown stays `running` for the next boot.
  if ((opts.resumable && opts.signal?.aborted) || !inflight.delete(runRef.uri)) {
    inflight.delete(runRef.uri)
    return { uri: runRef.uri, run, results }
  }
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
  const p = ref.$type === 'com.atproto.repo.strongRef' ? undefined : parseSpaceUri(ref.uri)
  if (!p) return 'public'
  if (p.skey.endsWith('.holdout')) return 'holdout'
  return p.authorDid === entry.agent.did ? 'agent' : 'owner'
}

export interface CorpusOptions {
  run?: string
  since?: string
  pairs?: boolean
  /** Held-out trials too. Off by default, so the test set doesn't end up in training data. */
  holdout?: boolean
}

/** One trial as training data (corpus). */
export interface CorpusLine {
  result: string
  resultCid?: string
  /** The ATIF trajectory's blob ref, when the result kept one. */
  trajectory?: unknown
  run: string
  case: string
  caseCid: string
  caseAuthor: CaseAuthor
  model?: string
  status: string
  passed: boolean
  score?: number
  transcript: unknown[]
  [k: string]: unknown
}
/** A passing and a failing trial of one case against one config (corpus with pairs). */
export interface CorpusPair {
  case: string
  caseAuthor: CaseAuthor
  config?: string
  model?: string
  chosen: unknown[]
  rejected: unknown[]
  chosenResult: string
  rejectedResult: string
}

/**
 * The agent's eval results as training data, one JSON object per trial: the case and who wrote it,
 * what it ran against, the transcript, and each check's verdict. With `pairs`, a passing and a
 * failing trial of the same case against the same config instead.
 */
export async function corpus(readers: Readers, entry: AgentEntry, opts: CorpusOptions = {}): Promise<object[]> {
  if (opts.holdout && !readers.owner) throw new Error('only the owner can export held-out trials')
  return corpusOf(await runsOf(readers, entry), entry, opts)
}

/** corpus, from runs and results already read (a training space's rollouts, say). */
// biome-ignore lint/suspicious/noExplicitAny: eval records as read, the same as runsOf's
type AnyRecord = { uri: string; cid?: string; value: any }
export function corpusOf(all: { runs: AnyRecord[]; results: AnyRecord[] }, entry: AgentEntry, opts: CorpusOptions = {}): CorpusLine[] | CorpusPair[] {
  const runs = new Map(all.runs.map((r) => [r.uri, r.value]))
  const lines = all.results
    .filter((r) => (!opts.run || r.value.run === opts.run || r.value.run.endsWith(`/${opts.run}`)) && (!opts.since || r.value.createdAt >= opts.since))
    .sort((a, b) => (a.value.createdAt < b.value.createdAt ? -1 : 1))
    .map((r) => {
      const v = r.value
      const run = runs.get(v.run)
      return {
        result: r.uri,
        ...(r.cid ? { resultCid: r.cid } : {}),
        ...(v.trajectory ? { trajectory: v.trajectory } : {}),
        run: v.run,
        case: v.case.uri,
        caseCid: v.case.cid,
        caseAuthor: authorOfRef(v.case, entry),
        resultAuthor: parseSpaceUri(r.uri)?.authorDid === entry.agent.did ? 'agent' : 'owner',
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
        createdAt: v.createdAt ?? '',
      }
    })
    .filter((l) => opts.holdout || l.caseAuthor !== 'holdout')
  if (!opts.pairs) return lines
  const groups = new Map<string, typeof lines>()
  for (const l of lines) {
    const k = `${l.case} ${l.caseCid} ${l.config} ${l.model} ${JSON.stringify(l.changes ?? null)}`
    groups.set(k, [...(groups.get(k) ?? []), l])
  }
  const pairs: CorpusPair[] = []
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

let loadedLexicons: Lexicons | undefined
/** languid's lexicons (lexicons/*.json), for validating eval records. Read once: reading and compiling them
 * for every case blocked the service's event loop for 1.5s on one ai.languid.eval.putCases (2026-12-09). */
export function lexicons(): Lexicons {
  loadedLexicons ??= readLexicons()
  return loadedLexicons
}

function readLexicons(): Lexicons {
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

/** Clip a trial's transcript for agent self-debugging (getRun), keeping failures readable without blowing context. */
export function clipTranscriptForAgent(entries: TranscriptEntry[] | undefined): TranscriptEntry[] {
  if (!entries?.length) return []
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
  return entries.slice(-30).map((e) => ({
    role: e.role,
    text: clip(e.text, 1500),
    ...(e.calls?.length
      ? {
          calls: e.calls.slice(0, 15).map((c) => ({
            tool: c.tool,
            arguments: clip(c.arguments, 600),
            ...(c.output !== undefined ? { output: clip(c.output, 600) } : {}),
            ...(c.isError ? { isError: true } : {}),
          })),
        }
      : {}),
  }))
}

/** Find a single eval run by URI or rkey across the agent's and owner's repos (never the holdout). */
export async function findRun(readers: Readers, entry: AgentEntry, runRef: string): Promise<(SpaceRecord<Record<string, unknown>> & { by: 'owner' | 'agent' }) | undefined> {
  const key = runRef.split('/').pop()!
  for (const { author, repo } of evalRepos(readers, entry)) {
    const rec = await repo.get<Record<string, unknown>>(NSID.evalRun, key)
    if (rec) return { ...rec, by: author }
  }
  return undefined
}

export interface VerifiedSummary {
  cases: number
  passedCases: number
  passAll: number
  passAny: number
  mean: number
  passed?: boolean
}

export interface RunEvidence {
  runKey: string
  runUri: string
  by: 'owner' | 'agent'
  createdAt: string
  finishedAt?: string
  gate: boolean
  gatePassed?: boolean
  trials: number
  model: string
  currentModel: string
  configDrifted: boolean
  summary?: VerifiedSummary
  holdout?: VerifiedSummary
  changes: {
    systemPrompt?: string
    reasoning?: string
    blocks?: BlockForkChange[]
    machines?: MachineForkChange[]
    model?: string
  }
  /** Human-readable descriptions of each change this run tested. */
  changeLabels: string[]
}

const verifiedSummary = (s: unknown): VerifiedSummary | undefined => {
  if (!s || typeof s !== 'object') return undefined
  const o = s as { cases?: unknown; passAll?: unknown; passAny?: unknown; mean?: unknown; passed?: unknown }
  if (typeof o.cases !== 'number') return undefined
  const passAll = typeof o.passAll === 'number' ? o.passAll : 0
  return {
    cases: o.cases,
    passedCases: Math.round((passAll * o.cases) / 1000),
    passAll,
    passAny: typeof o.passAny === 'number' ? o.passAny : 0,
    mean: typeof o.mean === 'number' ? o.mean : 0,
    ...(o.passed !== undefined ? { passed: o.passed === true } : {}),
  }
}

/**
 * Service-verified evidence from a completed ai.languid.eval.run record, for proposing and applying
 * changes backed by eval proof. Throws unless the run completed and tested at least one change.
 */
export function evalRunEvidence(
  run: SpaceRecord<Record<string, unknown>> & { by: 'owner' | 'agent' },
  currentModel: string,
  currentConfigCid?: string,
  machineNames?: Map<string, string>,
): RunEvidence {
  const v = run.value as {
    status?: string
    target?: { model?: string; config?: { cid?: string } }
    changes?: ForkChanges
    summary?: unknown
    holdout?: unknown
    gate?: boolean
    trials?: number
    createdAt?: string
    finishedAt?: string
  }
  if (!v || v.status !== 'completed') throw new Error(`run ${run.rkey} is ${v?.status ?? 'not completed'}; wait for it to finish before proposing its changes`)
  const model = typeof v.target?.model === 'string' ? v.target.model : currentModel
  const changes: RunEvidence['changes'] = {}
  const labels: string[] = []
  if (v.changes?.systemPrompt !== undefined) {
    changes.systemPrompt = v.changes.systemPrompt
    labels.push('instructions')
  }
  if (v.changes?.reasoning !== undefined) {
    changes.reasoning = v.changes.reasoning
    labels.push(`reasoning to ${v.changes.reasoning}`)
  }
  if (model && model !== currentModel) {
    changes.model = model
    labels.push(`model to ${model}`)
  }
  if (Array.isArray(v.changes?.blocks) && v.changes.blocks.length) {
    changes.blocks = v.changes.blocks
    for (const b of v.changes.blocks) labels.push(`memory block ${b.label}`)
  }
  if (Array.isArray(v.changes?.machines) && v.changes.machines.length) {
    changes.machines = v.changes.machines
    for (const m of v.changes.machines) {
      const name = machineNames?.get(m.rkey)
      labels.push(name ? `Routine "${name}"` : `Routine ${m.rkey}`)
    }
  }
  if (!labels.length) throw new Error(`run ${run.rkey} did not test any changes to instructions, model, reasoning, blocks, or routines`)
  const summary = verifiedSummary(v.summary)
  const holdout = verifiedSummary(v.holdout)
  const gate = v.gate === true
  const configDrifted = !!(v.target?.config?.cid && currentConfigCid && v.target.config.cid !== currentConfigCid)
  return {
    runKey: run.rkey,
    runUri: run.uri,
    by: run.by,
    createdAt: v.createdAt ?? '',
    ...(v.finishedAt ? { finishedAt: v.finishedAt } : {}),
    gate,
    ...(gate ? { gatePassed: summary?.passed === true } : {}),
    trials: v.trials ?? 1,
    model,
    currentModel,
    configDrifted,
    ...(summary ? { summary } : {}),
    ...(holdout ? { holdout } : {}),
    changes,
    changeLabels: labels,
  }
}

/** Throw unless `value` is a valid case: the lexicon, each step has turns or a machine, and unique check ids. */
export function checkCase(value: any, where: string, lex = lexicons()) {
  try {
    lex.assertValidRecord(NSID.evalCase, value)
  } catch (e: any) {
    throw new Error(`${where}: not a valid ${NSID.evalCase}: ${e.message}`)
  }
  for (let i = 0; i < value.steps.length; i++) {
    const st = value.steps[i] as Step
    const hasTurns = (Array.isArray(st.turns) && st.turns.length > 0) || (Array.isArray(st.inbound) && st.inbound.length > 0)
    const hasMachine = !!st.machine
    if (!hasTurns && !hasMachine) throw new Error(`${where}: step ${i + 1} needs turns, inbound or a machine`)
    if (hasTurns && hasMachine) throw new Error(`${where}: step ${i + 1} cannot have both turns and a machine`)
    if (hasMachine && !st.machine!.rkey && !st.machine!.name) throw new Error(`${where}: step ${i + 1} machine needs rkey or name`)
  }
  const ids = value.steps.flatMap((st: Step) => (st.checks ?? []).map((k) => k.id))
  if (new Set(ids).size !== ids.length) throw new Error(`${where}: check ids must be unique`)
  // atproto records hold no floats (the lexicon's `unknown` fields don't say so; the PDS refuses them).
  const float = (v: unknown, at: string): string | undefined => {
    if (typeof v === 'number') return Number.isInteger(v) ? undefined : at
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      const f = float(x, `${at}/${k}`)
      if (f) return f
    }
    return undefined
  }
  const f = float(value, '')
  if (f) throw new Error(`${where}: ${f} is not a whole number; records hold no floats (use a string, or cents)`)
}
