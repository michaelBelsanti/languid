// The product factory (docs/factory.md): a Languid agent gets a brief and an empty workspace, builds
// the product there, and the result is graded on what it left behind. Gates (commands that must
// pass, file rules) can't be outweighed; a judge scores fit to the brief on top.
//
// Each trial runs in a scratch fork of the agent (src/evals.ts), with one computer, `workspace`,
// whose tools run in this process, confined to the trial's directory. Commands run under
// sandbox-exec (macOS) or bwrap (Linux): no writes outside the workspace, no network, no reads of
// the home directory, and a scrubbed environment. Without either, the factory refuses to run.

import { withEvalRun } from './eval-guard.ts'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Model, Models } from '@earendil-works/pi-ai'
import { type CheckResult, type EvalCase, forkedOf, forkRecords, runTrial, type TrialOutcome, verdictOf } from './evals.ts'
import { MemorySpace } from './memory-space.ts'
import { trialReadAllowed } from './remote-jobs.ts'
import { Harness } from './harness.ts'
import type { RunnerPool } from './hub.ts'
import { JobManager } from './jobs.ts'
import { isRateLimit } from './pool.ts'
import { agentSpaceRef, type Authority } from './manager.ts'
import { NSID } from './records.ts'
import { execute, type RunRequest, type RunResponse } from './runner.ts'
import type { AgentEntry, State } from './state.ts'
import type { AgentSession } from './atproto/xrpc.ts'

/** The computer a factory trial works on. */
export const WORKSPACE = 'workspace'

export interface FactoryCheck {
  id: string
  description?: string
  /** Scored, not a gate. Defaults to false: a check is a gate unless it says otherwise. */
  advisory?: boolean
  weight?: number
  /** `command`: exits 0 in a fresh copy of the workspace. `files`: rules on what was left behind. `judge`: a model scores fit to the brief. */
  kind: 'command' | 'files' | 'judge'
  /** command: a shell command, run in the copy. */
  run?: string
  /** command: a directory beside spec.json, put at the same path in the copy first (replacing anything there), so the agent never sees it and can't change it. */
  overlay?: string
  /** command: seconds before it's stopped and fails. Default 60. */
  timeout?: number
  /** files: paths (relative, exact) that must exist. */
  require?: string[]
  /** files: at most this many files. */
  maxFiles?: number
  /** files: at most this many bytes in all. */
  maxBytes?: number
  /** judge: what good looks like. */
  rubric?: string
}

export interface FactorySpec {
  name: string
  /** What the agent is asked to build: the one user turn. */
  brief: string
  limits?: { seconds?: number; toolCalls?: number }
  checks: FactoryCheck[]
}

export interface LoadedSpec {
  slug: string
  dir: string
  spec: FactorySpec
}

/** Spec directories (each with a spec.json), or directories of them. */
export function readSpecs(paths: string[]): LoadedSpec[] {
  const out: LoadedSpec[] = []
  for (const p of paths) {
    if (fs.existsSync(path.join(p, 'spec.json'))) {
      const spec = JSON.parse(fs.readFileSync(path.join(p, 'spec.json'), 'utf8')) as FactorySpec
      if (!spec.name || !spec.brief || !Array.isArray(spec.checks)) throw new Error(`${p}/spec.json: needs name, brief and checks`)
      const ids = spec.checks.map((c) => c.id)
      if (new Set(ids).size !== ids.length) throw new Error(`${p}/spec.json: check ids must be unique`)
      for (const c of spec.checks) {
        if (c.kind === 'command' && !c.run) throw new Error(`${p}/spec.json: command check ${c.id} needs run`)
        if (c.overlay && !fs.statSync(path.join(p, c.overlay)).isDirectory()) throw new Error(`${p}/spec.json: overlay ${c.overlay} isn't a directory`)
        if (c.kind === 'judge' && !c.rubric) throw new Error(`${p}/spec.json: judge check ${c.id} needs a rubric`)
      }
      out.push({ slug: path.basename(path.resolve(p)), dir: path.resolve(p), spec })
    } else {
      const subs = fs.readdirSync(p).filter((d) => fs.existsSync(path.join(p, d, 'spec.json'))).sort()
      if (!subs.length) throw new Error(`${p}: no spec.json in it or its directories`)
      out.push(...readSpecs(subs.map((d) => path.join(p, d))))
    }
  }
  return out
}

// ---- isolation ---------------------------------------------------------------

export type Isolation = 'sandbox-exec' | 'bwrap'

let cachedIsolation: Isolation | null | undefined

/** The isolation this computer has (verified to actually confine a process), or undefined. */
export function isolation(): Isolation | undefined {
  if (cachedIsolation !== undefined) return cachedIsolation ?? undefined
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
    const ok = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0
    cachedIsolation = ok ? 'sandbox-exec' : null
    return cachedIsolation ?? undefined
  }
  if (process.platform === 'linux') {
    const ok = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--', '/bin/true']).status === 0
    cachedIsolation = ok ? 'bwrap' : null
    return cachedIsolation ?? undefined
  }
  cachedIsolation = null
  return undefined
}

const PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', path.dirname(process.execPath)].join(':')

/** The argv that runs `command` in `dir` with nothing else writable, no network, and a clean environment. */
export function confined(dir: string, command: string, how: Isolation, writable: string[] = []): string[] {
  const env = ['/usr/bin/env', '-i', `PATH=${PATH}`, `HOME=${dir}`, `TMPDIR=${path.join(dir, '.tmp')}`, 'LANG=en_US.UTF-8']
  if (how === 'sandbox-exec') {
    const q = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`
    const profile = [
      '(version 1)',
      '(allow default)',
      '(deny network*)',
      '(allow network* (local unix))',
      '(deny file-write* (subpath "/"))',
      `(allow file-write* ${[dir, ...writable].map((d) => `(subpath ${q(d)})`).join(' ')} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
      `(allow file-read* ${writable.map((d) => `(subpath ${q(d)})`).join(' ')})`,
      `(deny file-read* (subpath ${q(os.homedir())}))`,
      `(allow file-read* (subpath ${q(dir)}))`,
    ].join('')
    return [...env, '/usr/bin/sandbox-exec', '-p', profile, '/bin/bash', '-c', command]
  }
  // The home tmpfs would hide a Node installed under it (nvm, fnm), so bind its install back read-only.
  const nodeHome = path.dirname(path.dirname(process.execPath))
  const keepNode = nodeHome.startsWith(os.homedir() + path.sep) ? ['--ro-bind', nodeHome, nodeHome] : []
  return [
    ...env,
    'bwrap', '--ro-bind', '/', '/', '--tmpfs', os.homedir(), ...keepNode, '--bind', dir, dir, ...writable.flatMap((d) => ['--bind', d, d]), '--dev', '/dev', '--proc', '/proc',
    '--unshare-all', '--die-with-parent', '--chdir', dir, '/bin/bash', '-c', command,
  ]
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Whether `p` (relative to `dir`, or absolute) stays inside `dir` once symlinks are resolved. */
export function inside(dir: string, p: string): boolean {
  const real = fs.realpathSync(dir)
  let target = path.resolve(real, p)
  // Resolve the deepest part that exists, so a new file under a symlinked directory is caught too.
  let rest = ''
  while (!fs.existsSync(target) && path.dirname(target) !== target) {
    rest = path.join(path.basename(target), rest)
    target = path.dirname(target)
  }
  const resolved = path.join(fs.realpathSync(target), rest)
  return resolved === real || resolved.startsWith(real + path.sep)
}

/**
 * The `workspace` computer: its tools run in this process, in `dir` and nowhere else. bash runs
 * confined; the file tools refuse paths outside the directory. Its background jobs keep their logs
 * in a directory of their own beside it (the shell writes them from inside the sandbox).
 */
export function workspaceRunner(dir: string, how: Isolation): RunnerPool & { close(): void } {
  const jobsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-factory-jobs-')))
  const jobs = new JobManager(jobsDir)
  const run = async (req: RunRequest): Promise<RunResponse> => {
    const args = { ...(req.args ?? {}) }
    if (req.tool === 'bash') {
      if (typeof args.command !== 'string') return { output: 'command is required', isError: true }
      fs.mkdirSync(path.join(dir, '.tmp'), { recursive: true })
      args.command = confined(dir, args.command, how, [jobsDir]).map(shellQuote).join(' ')
    } else if (typeof args.path === 'string' && !inside(dir, args.path)) {
      return { output: `${args.path} is outside the workspace (${dir}); only files in the workspace can be used`, isError: true }
    }
    return execute({ ...req, args, cwd: dir }, undefined, jobs)
  }
  return {
    has: (n) => n === WORKSPACE,
    online: (n) => n === WORKSPACE,
    dispatch: async (n, req) => (n === WORKSPACE ? run(req) : { output: `only the ${WORKSPACE} computer is available in a factory trial`, isError: true }),
    close: () => {
      for (const j of jobs.running()) jobs.kill(j.id)
      fs.rmSync(jobsDir, { recursive: true, force: true })
    },
  }
}

// ---- grading -------------------------------------------------------------------

type Graded = Omit<CheckResult, 'id' | 'step' | 'advisory'>
const show = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s)

/** The files the agent left, relative to `dir`, without the scratch directory. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, d.name)
      if (r === '.tmp' || d.name === '.git' || d.name === 'node_modules') continue
      if (d.isDirectory()) walk(r)
      else if (d.isFile()) out.push(r)
    }
  }
  walk('')
  return out.sort()
}

/**
 * Copy what the agent left (regular files only: symlinks are dropped) into a fresh directory, then
 * put the overlay directory at the same path in it, replacing anything the agent left there.
 */
function freshCopy(from: string, specDir: string, overlay?: string): string {
  const to = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-factory-check-')))
  for (const f of listFiles(from)) {
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true })
    fs.copyFileSync(path.join(from, f), path.join(to, f))
  }
  if (overlay) {
    fs.rmSync(path.join(to, overlay), { recursive: true, force: true })
    fs.cpSync(path.join(specDir, overlay), path.join(to, overlay), { recursive: true })
  }
  return to
}

export async function gradeCommand(c: FactoryCheck, workspace: string, specDir: string, how: Isolation): Promise<Graded> {
  const dir = freshCopy(workspace, specDir, c.overlay)
  fs.mkdirSync(path.join(dir, '.tmp'), { recursive: true })
  try {
    const [cmd, ...argv] = confined(dir, c.run!, how)
    const r = await new Promise<{ code: number | null; out: string; timedOut: boolean }>((resolve) => {
      const child = spawn(cmd, argv, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let timedOut = false
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (out += d))
      const timer = setTimeout(() => ((timedOut = true), child.kill('SIGKILL')), (c.timeout ?? 60) * 1000)
      child.on('close', (code) => (clearTimeout(timer), resolve({ code, out, timedOut })))
    })
    const tail = show(r.out.trim(), 1500)
    if (r.timedOut) return { verdict: 'fail', score: 0, reason: `\`${c.run}\` took over ${c.timeout ?? 60}s`, evidence: [{ collection: 'command', rkey: c.id, excerpt: tail }] }
    return {
      verdict: r.code === 0 ? 'pass' : 'fail',
      score: r.code === 0 ? 1000 : 0,
      reason: `\`${c.run}\` exited ${r.code}`,
      evidence: [{ collection: 'command', rkey: c.id, excerpt: tail }],
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function gradeFiles(c: FactoryCheck, workspace: string): Graded {
  const files = listFiles(workspace)
  const problems: string[] = []
  for (const r of c.require ?? []) if (!files.includes(r)) problems.push(`missing ${r}`)
  if (c.maxFiles !== undefined && files.length > c.maxFiles) problems.push(`${files.length} files (at most ${c.maxFiles})`)
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(workspace, f)).size, 0)
  if (c.maxBytes !== undefined && bytes > c.maxBytes) problems.push(`${bytes} bytes (at most ${c.maxBytes})`)
  const reason = problems.length ? problems.join('; ') : `${files.length} files, ${bytes} bytes`
  return { verdict: problems.length ? 'fail' : 'pass', score: problems.length ? 0 : 1000, reason }
}

const JUDGE_SYSTEM = `You review a small software product an AI agent built from a brief. Read the brief, the files and the agent's final reply, then score it against the rubric. Answer with JSON only: {"score": <0 to 1>, "reason": "<one or two sentences>"}.`

/** The files as the judge reads them: each up to 6000 characters, 40000 in all. */
export function filesForJudge(dir: string): string {
  let budget = 40_000
  const parts: string[] = []
  for (const f of listFiles(dir)) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    const body = text.length > 6000 ? `${text.slice(0, 6000)}\n[… ${text.length - 6000} more characters]` : text
    if (body.length > budget) {
      parts.push(`--- ${f} (left out: over the reading budget)`)
      continue
    }
    budget -= body.length
    parts.push(`--- ${f}\n${body}`)
  }
  return parts.join('\n\n') || '(no files)'
}

export async function gradeFactoryJudge(c: FactoryCheck, models: Models, judge: Model<any> | undefined, brief: string, workspace: string, reply: string): Promise<Graded> {
  if (!judge) return { verdict: 'unscored', reason: 'no judge model (--judge)' }
  const prompt = `Brief:\n${brief}\n\nRubric:\n${c.rubric}\n\nFiles:\n${filesForJudge(workspace)}\n\nThe agent's final reply:\n${reply || '(none)'}`
  try {
    const res = await models
      .streamSimple(judge, { systemPrompt: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: 1000 } as any)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') return { verdict: 'unscored', reason: `judge failed: ${res.errorMessage ?? res.stopReason}` }
    const text = res.content.filter((x: any) => x.type === 'text').map((x: any) => x.text).join('')
    const v = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? 'null')
    if (typeof v?.score !== 'number' || v.score < 0 || v.score > 1) return { verdict: 'unscored', reason: `judge gave no score: ${show(text, 200)}` }
    const score = Math.round(v.score * 1000)
    return { verdict: score >= 500 ? 'pass' : 'fail', score, reason: String(v.reason ?? '').slice(0, 900) }
  } catch (e: any) {
    return { verdict: 'unscored', reason: `judge failed: ${e?.message ?? e}` }
  }
}

/** Grade the workspace against every check of the spec. Never throws: a broken grader is unscored. */
export async function gradeWorkspace(s: LoadedSpec, workspace: string, reply: string, how: Isolation, models: Models, judge?: Model<any>): Promise<CheckResult[]> {
  const out: CheckResult[] = []
  for (const c of s.spec.checks) {
    let g: Graded
    try {
      if (c.kind === 'command') g = await gradeCommand(c, workspace, s.dir, how)
      else if (c.kind === 'files') g = gradeFiles(c, workspace)
      else if (c.kind === 'judge') g = await gradeFactoryJudge(c, models, judge, s.spec.brief, workspace, reply)
      else g = { verdict: 'unscored', reason: `unknown check kind ${(c as any).kind}` }
    } catch (e: any) {
      g = { verdict: 'unscored', reason: `grader failed: ${e?.message ?? e}` }
    }
    out.push({ id: c.id, step: 0, ...(c.advisory ? { advisory: true } : {}), ...g })
  }
  return out
}

// ---- trials --------------------------------------------------------------------

export interface FactoryOutcome extends TrialOutcome {
  /** Where the files the agent left are kept, for review. */
  artifact: string
  files: string[]
  reply: string
  /** Dollars, from the model's prices; undefined when it has none. */
  cost?: number
}

/** The brief as the agent gets it. */
export const briefTurn = (brief: string) =>
  `${brief}\n\nWork on the \`${WORKSPACE}\` computer, in its current directory, which starts empty. It has no network access, so use only what's installed. When you're done, reply with a short summary of what you built and how to run it.`

export interface FactoryTrialOptions {
  models: Models
  /** provider/id to run the fork on, instead of the agent's own model. */
  model?: { provider: string; model: string }
  judge?: Model<any>
  /** Where the trial's files are kept afterwards. */
  artifact: string
  how: Isolation
  /** Called when a model call is rate-limited, so a pool can run fewer trials at once. */
  onRateLimit?: (why: string) => void
}

/**
 * One trial: fork the agent, give the fork the workspace computer, send the brief, grade what it
 * left. Never throws for the agent's failures; they're in the outcome.
 */
export async function runFactoryTrial(state: State, authority: Authority, entry: AgentEntry, session: AgentSession, s: LoadedSpec, key: string, opts: FactoryTrialOptions): Promise<FactoryOutcome> {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `languid-factory-${s.slug}-`)))
  const empty = { inputTokens: 0, outputTokens: 0, toolCalls: 0, durationMs: 0 }
  let outcome: TrialOutcome = { status: 'error', error: 'did not start', passed: false, checks: [], usage: empty }
  let reply = ''
  let cost: number | undefined
  const runner = workspaceRunner(workspace, opts.how)
  try {
    // On an in-memory copy of the agent, like every trial (evals.ts memoryTrial): its session never reaches the fork.
    const space = agentSpaceRef(entry.owner, `${entry.name}.eval.${key}`)
    const memory = new MemorySpace({
      did: entry.agent.did,
      space,
      records: forkRecords(await forkedOf(session, entry), entry.space, space),
      read: (nsid, params) => (trialReadAllowed(nsid) ? session.call(nsid, { params, method: 'GET' }) : Promise.reject(new Error(`a trial can't read ${nsid}`))),
    })
    const now = new Date().toISOString()
    const h = new Harness(state, { ...entry, space, agent: { ...entry.agent, password: '' } }, memory, opts.models, { approve: async () => true, onRetry: (_n, error) => isRateLimit(error) && opts.onRateLimit?.(error) })
    await h.repo.put(NSID.computer, WORKSPACE, { name: WORKSPACE, hostname: `${os.hostname()}-factory`, os: `${process.platform} (confined to one directory, no network)`, capabilities: ['posix-shell'], createdAt: now, lastSeenAt: now })
    h.runners = runner
    await h.load()
    if (opts.model) await h.setModel(opts.model.provider, opts.model.model)
    const c: EvalCase = { name: s.spec.name, steps: [{ turns: [briefTurn(s.spec.brief)] }], limits: s.spec.limits }
    // An eval run on a confined workspace: its computer tools may run there, and nothing else goes out (src/eval-guard.ts).
    outcome = await withEvalRun({ kind: 'trial', agent: entry.name, confined: true }, () => runTrial(h, c))
    const last = h.messages.filter((m) => m.value.role === 'assistant').at(-1)
    reply = last ? last.value.parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n') : ''
    const price = (h.model() as any).cost
    if (price) cost = (h.messages.reduce((n, m) => n + (m.value.usage?.input ?? 0) * price.input + (m.value.usage?.output ?? 0) * price.output + (m.value.usage?.cacheRead ?? 0) * (price.cacheRead ?? 0) + (m.value.usage?.cacheWrite ?? 0) * (price.cacheWrite ?? 0), 0)) / 1e6
  } catch (e: any) {
    outcome = { ...outcome, status: 'error', error: e?.message ?? String(e) }
  } finally {
    runner.close()
  }

  let checks: CheckResult[]
  if (outcome.status === 'completed') checks = [...outcome.checks, ...(await gradeWorkspace(s, workspace, reply, opts.how, opts.models, opts.judge))]
  else checks = [...outcome.checks, ...s.spec.checks.map((c) => ({ id: c.id, step: 0, ...(c.advisory ? { advisory: true } : {}), verdict: 'skipped' as const, reason: `the trial ended: ${outcome.status}` }))]
  const weights = new Map(s.spec.checks.map((c) => [c.id, c.weight ?? 1] as const))

  fs.mkdirSync(path.dirname(opts.artifact), { recursive: true })
  const files = listFiles(workspace)
  fs.cpSync(workspace, opts.artifact, { recursive: true, filter: (src) => !src.startsWith(path.join(workspace, '.tmp')) && !src.includes(`${path.sep}node_modules`) })
  fs.rmSync(workspace, { recursive: true, force: true })
  return { ...outcome, checks, ...verdictOf(outcome.status, checks, weights), artifact: opts.artifact, files, reply, ...(cost !== undefined ? { cost } : {}) }
}
