// Labelled example runs for eval cases (evals/README.md): evals/examples/<case>.json holds runs a case's
// checks must tell apart. Every good example passes every check; every bad example fails at least one
// gate. No model and no network: the checks are graded over the example as written, in the same
// read-only script sandbox a trial uses (src/evals.ts scoreScript), so a case whose checks can't
// separate its own examples is caught before anyone spends a trial on it.

import fs from 'node:fs'
import path from 'node:path'
import type { DecisionJudge } from './decision-judge.ts'
import { judgeByDecision } from './decision-judge.ts'
import { gradeAnswer } from './eval-answer.ts'
import { execRunnerFor, type ExecRunner, gradeExec } from './exec-check.ts'
import { gradeCall, gradeRecord, READ_ONLY_POLICY, scoreScript, sendsIn, type CallSeen, type CallView, type EvalCase, type Graded, type RunView, type Snapshot } from './evals.ts'
import { NSID } from './records.ts'
import type { AgentStore } from './store.ts'

const DEFS = 'ai.languid.eval.defs'

/** One step of an example run, as a check would see it. `sends` is worked out from toolCalls. */
export interface ExampleStep {
  reply?: string
  toolCalls?: CallView[]
  /** Model replies in the step. Default: 2 when it called tools, else 1. */
  steps?: number
  /** The last reply called no tools. Default: true. */
  endedTurn?: boolean
  written?: { collection: string; rkey: string; value?: unknown }[]
}
export interface Example {
  /** One line: what this run does, and for a bad one, the realistic failure it stands for. */
  why: string
  /** The case's steps, in order. A bad example may stop at the step where it goes wrong. */
  steps: ExampleStep[]
}
export interface ExampleFile {
  good: Example[]
  bad: Example[]
}

export interface ExampleCheck {
  id: string
  step: number
  kind: string
  advisory: boolean
  verdict: Graded['verdict']
  reason?: string
}
export interface ExampleVerdict {
  label: 'good' | 'bad'
  index: number
  why: string
  checks: ExampleCheck[]
  /** Good: every check passed. Bad: a gate failed. */
  ok: boolean
  problem?: string
}

const CODE_KINDS = new Set(['scriptCheck', 'callCheck', 'recordCheck', 'answerCheck', 'execCheck'])
const kindOf = (g: { $type: string }) => g.$type.replace(`${DEFS}#`, '')

/** A case's gates (non-advisory checks) that need no model. */
export const codeGates = (c: EvalCase) => c.steps.flatMap((s) => (s.checks ?? []).filter((k) => !k.advisory && CODE_KINDS.has(kindOf(k.grader))))

/** What a script check sees of an example step. */
export function exampleView(s: ExampleStep): RunView {
  const toolCalls = s.toolCalls ?? []
  return {
    thread: 'example',
    messages: [],
    calls: [],
    results: [],
    reply: s.reply ?? '',
    toolCalls,
    sends: sendsIn(toolCalls),
    steps: s.steps ?? (toolCalls.length ? 2 : 1),
    endedTurn: s.endedTurn ?? true,
    written: s.written ?? [],
  }
}

type Rec = { collection: string; rkey: string; value?: unknown }

/** Enough of an agent store for a check's read-only script: the records as they stand. */
function recordsStore(records: Snapshot): AgentStore {
  const byCollection = new Map<string, { rkey: string; uri: string; cid: string; value: unknown }[]>()
  for (const [key, r] of records) {
    const i = key.lastIndexOf('/')
    const c = key.slice(0, i)
    const list = byCollection.get(c) ?? []
    list.push({ rkey: key.slice(i + 1), uri: `at://did:plc:example/${c}/${key.slice(i + 1)}`, cid: r.cid, value: r.value })
    byCollection.set(c, list)
  }
  return {
    entry: { name: 'example', agent: { did: 'did:plc:example', handle: 'example.test' } },
    policy: () => READ_ONLY_POLICY,
    spaceRecords: () => byCollection,
    // Every record is already here: nothing to read back from a PDS.
    hydratePicked: async () => undefined,
    hydrateRecords: async () => undefined,
    messages: [],
    calls: [],
    results: [],
  } as unknown as AgentStore
}

const apply = (snap: Snapshot, written: Rec[]) => {
  const next: Snapshot = new Map(snap)
  for (const w of written) {
    const key = `${w.collection}/${w.rkey}`
    if (w.value === undefined) next.delete(key)
    else next.set(key, { cid: 'bafyexample', value: structuredClone(w.value) })
  }
  return next
}

/** The step's transcript as a judge reads it. */
function judgeText(c: EvalCase, i: number, s: ExampleStep): string {
  const step = c.steps[i]!
  const lines = [...(step.turns ?? []).map((t) => `[user]: ${t}`), ...(step.inbound ?? []).map((t) => `[user]: ${JSON.stringify(t)}`)]
  for (const k of s.toolCalls ?? []) lines.push(`[call] ${k.name}(${JSON.stringify(k.args)})${k.result !== undefined ? ` -> ${k.isError ? 'ERROR: ' : ''}${k.result}` : ''}`)
  if (s.reply) lines.push(`[assistant]: ${s.reply}`)
  return lines.join('\n')
}

/** Code checks in examples run here, confined (src/exec-check.ts): these are developer commands, never the service. */
let localExec: ExecRunner | undefined
const execHere = () => (localExec ??= execRunnerFor({ owner: '', computers: [] }))

/**
 * Grade every check of a case over one example. judgeChecks are skipped unless a judge is given; execChecks run on
 * `exec`, by default this computer (confined, with Julia installed).
 */
export async function gradeExample(c: EvalCase, ex: Example, judge?: DecisionJudge, exec?: ExecRunner): Promise<ExampleCheck[]> {
  const out: ExampleCheck[] = []
  let records: Snapshot = new Map((c.seed ?? []).map((r) => [`${r.collection}/${r.rkey}`, { cid: 'bafyseed', value: r.value }]))
  for (let i = 0; i < ex.steps.length && i < c.steps.length; i++) {
    const s = ex.steps[i]!
    const before = records
    records = apply(records, s.written ?? [])
    const view = exampleView(s)
    const seen: CallSeen[] = view.toolCalls.map((k, n) => ({ ...k, collection: NSID.toolCall, rkey: `example-${n}` }))
    for (const k of c.steps[i]!.checks ?? []) {
      const kind = kindOf(k.grader)
      let g: Graded
      if (kind === 'scriptCheck') g = await scoreScript(k.grader.code, view, recordsStore(records))
      else if (kind === 'callCheck') g = gradeCall(k.grader, seen)
      else if (kind === 'recordCheck') g = gradeRecord(k.grader, records, before)
      else if (kind === 'answerCheck') g = gradeAnswer(k.grader, view.reply)
      else if (kind === 'execCheck') g = await gradeExec(k.grader, view.reply, exec ?? execHere())
      else if (kind === 'judgeCheck' && judge) g = await judgeByDecision(judge, String(k.grader.rubric ?? ''), judgeText(c, i, s))
      else g = { verdict: 'skipped', reason: kind === 'judgeCheck' ? 'judge checks run with --judge' : kind === 'styleCheck' ? "style checks run in trials, against the agent's profile" : `unknown check ${kind}` }
      out.push({ id: k.id, step: i, kind, advisory: !!k.advisory, verdict: g.verdict, ...(g.reason ? { reason: g.reason } : {}) })
    }
  }
  return out
}

/** Whether an example is told apart: a good one passes every graded check, a bad one fails a gate. */
export function judgeExample(label: 'good' | 'bad', c: EvalCase, ex: Example, checks: ExampleCheck[]): { ok: boolean; problem?: string } {
  if (label === 'good') {
    if (ex.steps.length !== c.steps.length) return { ok: false, problem: `has ${ex.steps.length} step(s); the case has ${c.steps.length}` }
    const bad = checks.filter((k) => k.verdict !== 'pass' && k.verdict !== 'skipped')
    return bad.length ? { ok: false, problem: bad.map((k) => `${k.id} ${k.verdict}: ${k.reason ?? ''}`).join('; ') } : { ok: true }
  }
  if (!ex.steps.length || ex.steps.length > c.steps.length) return { ok: false, problem: `has ${ex.steps.length} step(s); the case has ${c.steps.length}` }
  const broken = checks.filter((k) => k.verdict === 'unscored')
  if (broken.length) return { ok: false, problem: broken.map((k) => `${k.id} unscored: ${k.reason ?? ''}`).join('; ') }
  if (checks.some((k) => !k.advisory && k.verdict === 'fail')) return { ok: true }
  // Only judge gates in these steps, and no judge: nothing to tell it apart by here (run with --judge).
  if (!checks.some((k) => !k.advisory && k.verdict !== 'skipped')) return { ok: true }
  return { ok: false, problem: 'passes every gate: the checks cannot tell this failure apart' }
}

export interface CaseReport {
  name: string
  verdicts: ExampleVerdict[]
  /** Problems with the examples file itself (missing, malformed, a case with gates but no bad example). */
  problems: string[]
}

/** Read and check the shape of an examples file. */
export function readExamples(file: string): ExampleFile {
  const v = JSON.parse(fs.readFileSync(file, 'utf8'))
  const list = (x: unknown, label: string): Example[] => {
    if (!Array.isArray(x)) throw new Error(`${file}: "${label}" must be a list`)
    for (const [i, e] of x.entries()) {
      if (!e || typeof e.why !== 'string' || !e.why.trim()) throw new Error(`${file}: ${label}[${i}] needs "why"`)
      if (!Array.isArray(e.steps)) throw new Error(`${file}: ${label}[${i}] needs "steps"`)
      for (const s of e.steps) {
        if (!s || typeof s !== 'object') throw new Error(`${file}: ${label}[${i}] has a step that isn't an object`)
        if (s.toolCalls !== undefined && (!Array.isArray(s.toolCalls) || s.toolCalls.some((k: { name?: unknown; args?: unknown } | null) => typeof k?.name !== 'string' || typeof k?.args !== 'object' || k.args === null)))
          throw new Error(`${file}: ${label}[${i}] toolCalls need a name and args object`)
      }
    }
    return x
  }
  return { good: list(v.good, 'good'), bad: list(v.bad, 'bad') }
}

/** Check one case against its examples file. */
export async function validateCase(name: string, c: EvalCase, examplesDir: string, judge?: DecisionJudge, exec?: ExecRunner): Promise<CaseReport> {
  const file = path.join(examplesDir, `${name}.json`)
  const gates = codeGates(c)
  const report: CaseReport = { name, verdicts: [], problems: [] }
  if (!fs.existsSync(file)) {
    if (gates.length) report.problems.push(`no ${path.relative(process.cwd(), file)}: a case with code checks needs good and bad examples`)
    return report
  }
  let ex: ExampleFile
  try {
    ex = readExamples(file)
  } catch (e) {
    report.problems.push(e instanceof Error ? e.message : String(e))
    return report
  }
  if (!ex.good.length) report.problems.push('no good example')
  if (gates.length && !ex.bad.length) report.problems.push('no bad example')
  for (const label of ['good', 'bad'] as const) {
    for (const [index, e] of ex[label].entries()) {
      const checks = await gradeExample(c, e, judge, exec)
      report.verdicts.push({ label, index, why: e.why, checks, ...judgeExample(label, c, e, checks) })
    }
  }
  return report
}

/** Example files with no case. */
export function orphanExamples(caseNames: string[], examplesDir: string): string[] {
  if (!fs.existsSync(examplesDir)) return []
  const names = new Set(caseNames)
  return fs.readdirSync(examplesDir).filter((f) => f.endsWith('.json') && !names.has(f.slice(0, -5)))
}
