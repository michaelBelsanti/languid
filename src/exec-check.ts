// execCheck (docs/evals.md "Code checks"): the reply's code, run with the case's tests. Imported coding packs
// (McEval, HumanEval.jl, the Julia LLM Leaderboard, MultiPL-E; src/eval-import.ts) grade with it. The code is the
// model's and untrusted, so it never runs on the service: it goes to one of the agent's connected computers, which
// runs it confined to a scratch directory with no network (src/confine.ts: bwrap or sandbox-exec) and a timeout.
// Modal is an opt-in fallback (LANGUID_EXEC_MODAL=on): it is paid per run, so it stays off unless the owner of the
// installation turns it on. A computer that is asleep (a cloud sandbox) is never woken for a check.
//
// A check passes when the program (setup, the reply's code, the tests) exits 0 and reaches its end: the last line
// prints a one-time token the reply's code can't see in its environment, so a stray `exit(0)` in the reply doesn't
// pass. That stops accidents, not a determined attempt to read the harness: grade rewards with that in mind.

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { confined, isolation, type Isolation } from './confine.ts'
import { getEnv } from './config.ts'
import { dropped } from './dropped.ts'

export type ExecLanguage = 'julia'
export const EXEC_LANGUAGES: readonly ExecLanguage[] = ['julia']

/** An ai.languid.eval.defs#execCheck, less its $type. */
export interface ExecCheck {
  language: ExecLanguage
  /** Test code, run after the reply's code. It fails by throwing (`@assert`, `@test`, `@testset`) or exiting non-zero. */
  tests: string
  /** Code run before the reply's (imports the tests need, such as `using Test`). */
  setup?: string
  /** Seconds the whole program may take. Default 60, at most 300. */
  timeoutSeconds?: number
}

/** What a computer is asked to run. */
export interface ExecRequest {
  language: ExecLanguage
  setup?: string
  code: string
  tests: string
  timeoutSeconds: number
}

export interface ExecResult {
  /** Exited 0 and reached the end of the tests. */
  passed: boolean
  exitCode: number | null
  timedOut: boolean
  /** The end of stdout and stderr together. */
  output: string
  ms: number
  /** Where it ran: a computer's name, `local` or `modal`. */
  where?: string
  /** It couldn't run here at all (no Julia, no isolation): try somewhere else. */
  unavailable?: string
}

export type ExecRunner = (req: ExecRequest) => Promise<ExecResult>

export interface ExecGrade {
  verdict: 'pass' | 'fail' | 'unscored'
  score?: number
  reason: string
}

export const EXEC_TIMEOUT = 60
export const EXEC_TIMEOUT_MAX = 300
/** The most code or test text a check carries. */
export const EXEC_MAX_CODE = 100_000
const OUTPUT_KEEP = 4000

const clip = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s)

const FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\n`]*)\n([\s\S]*?)\n\1\2[ \t]*$/gm

/**
 * The reply's program: every fenced block tagged with the language (or, when none is, every untagged block), in
 * order, leaving out REPL transcripts (blocks that start with `julia>`). A reply with no fence counts as code only if it starts like
 * code. Undefined when there is none.
 */
export function codeOf(reply: string, language: ExecLanguage = 'julia'): string | undefined {
  const tags = language === 'julia' ? ['julia', 'jl'] : [language]
  const blocks = [...reply.matchAll(FENCE)].map((m) => ({ tag: (m[3] ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '', body: m[4] ?? '' }))
  const tagged = blocks.filter((b) => tags.includes(b.tag))
  const chosen = (tagged.length ? tagged : blocks.filter((b) => b.tag === '')).map((b) => b.body).filter((b) => !/^\s*julia>/.test(b))
  if (chosen.length) return chosen.join('\n\n')
  if (!blocks.length && /^\s*(function|using|import|module|const|struct|mutable struct|abstract type|[A-Za-z_][A-Za-z0-9_!]*\(.*\)\s*=)/.test(reply)) return reply
  return undefined
}

/** The request a check makes of a reply, or why it can't be graded (a broken check) or fails outright (no code). */
export function execRequest(g: Record<string, unknown>, reply: string): { req: ExecRequest } | { unscored: string } | { fail: string } {
  if (!EXEC_LANGUAGES.includes(g.language as ExecLanguage)) return { unscored: `execCheck language ${String(g.language).slice(0, 40)} isn't supported (julia only)` }
  if (typeof g.tests !== 'string' || !g.tests.trim()) return { unscored: 'execCheck has no tests' }
  if (g.tests.length > EXEC_MAX_CODE || (typeof g.setup === 'string' && g.setup.length > EXEC_MAX_CODE)) return { unscored: 'execCheck tests are too long' }
  const t = g.timeoutSeconds === undefined ? EXEC_TIMEOUT : Number(g.timeoutSeconds)
  if (!Number.isFinite(t) || t <= 0) return { unscored: `bad timeoutSeconds ${String(g.timeoutSeconds).slice(0, 20)}` }
  const language = g.language as ExecLanguage
  const code = codeOf(reply, language)
  if (!code?.trim()) return { fail: `no ${language} code block in the reply` }
  if (code.length > EXEC_MAX_CODE) return { fail: 'the reply’s code is too long to run' }
  return { req: { language, ...(typeof g.setup === 'string' && g.setup.trim() ? { setup: g.setup } : {}), code, tests: g.tests, timeoutSeconds: Math.min(EXEC_TIMEOUT_MAX, Math.ceil(t)) } }
}

/** Grade a reply with an execCheck on `run`. Never throws: nowhere to run it, or a broken check, is unscored. */
export async function gradeExec(g: Record<string, unknown>, reply: string, run: ExecRunner | undefined): Promise<ExecGrade> {
  const r = execRequest(g, reply)
  if ('unscored' in r) return { verdict: 'unscored', reason: r.unscored }
  if ('fail' in r) return { verdict: 'fail', score: 0, reason: r.fail }
  if (!run) return { verdict: 'unscored', reason: NO_RUNNER }
  let res: ExecResult
  try {
    res = await run(r.req)
  } catch (e) {
    return { verdict: 'unscored', reason: `the code couldn't be run: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) }
  }
  if (res.unavailable) return { verdict: 'unscored', reason: res.unavailable.slice(0, 500) }
  const where = `${r.req.language}${res.where ? ` on ${res.where}` : ''}, ${(res.ms / 1000).toFixed(1)} s`
  if (res.passed) return { verdict: 'pass', score: 1000, reason: `the tests passed (${where})` }
  const why = res.timedOut ? `timed out after ${r.req.timeoutSeconds} s` : res.exitCode === 0 ? 'stopped before the end of the tests' : `exit ${res.exitCode ?? 'signal'}`
  return { verdict: 'fail', score: 0, reason: `the tests failed: ${why} (${where})${res.output.trim() ? `\n${clip(res.output.trim(), 600)}` : ''}` }
}

export const NO_RUNNER = 'no computer to run the code on: connect one of the agent’s computers with Julia installed (julialang.org/install), or turn on Modal code checks (LANGUID_EXEC_MODAL=on, paid per run)'

// ---------------------------------------------------------------------------------------------
// The program

const NONCE_ENV = 'LANGUID_EXEC_NONCE'

/** The files of one run: the reply's code alone in solution.jl, included by main.jl between the setup and the tests. */
export function programFiles(req: ExecRequest): { main: string; solution: string } {
  // The token leaves the environment before the reply's code runs, so the code can't print it itself.
  const main = [`const __languid_done = pop!(ENV, "${NONCE_ENV}", "")`, req.setup ?? '', 'include(joinpath(@__DIR__, "solution.jl"))', req.tests, 'println(); println(__languid_done)', ''].join('\n')
  return { main, solution: `${req.code}\n` }
}

/** Whether a run's output ends with its token on a line of its own. */
const reachedEnd = (output: string, nonce: string) => output.split('\n').some((l) => l.trim() === nonce)

// ---------------------------------------------------------------------------------------------
// Running here, confined (a connected computer's runner, or a developer's own computer)

let juliaFound: { bin: string; root: string } | undefined

/** Where Julia is installed on this computer (juliaup or a plain install), found once. */
export function findJulia(): { bin: string; root: string } | undefined {
  if (juliaFound) return juliaFound
  const home = os.homedir()
  const extra = [path.join(home, '.juliaup', 'bin'), path.join(home, '.julia', 'juliaup', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/Applications/Julia-1.11.app/Contents/Resources/julia/bin']
  const PATHS = [...(getEnv('PATH') ?? '').split(path.delimiter), ...extra].filter(Boolean)
  for (const dir of PATHS) {
    const exe = path.join(dir, 'julia')
    if (!fs.existsSync(exe)) continue
    // juliaup's `julia` is a launcher: ask Julia itself where its binaries are, so the sandbox runs the real one.
    try {
      const out = spawnSyncText(exe, ['--startup-file=no', '--history-file=no', '-e', 'print(Sys.BINDIR)'])
      const bindir = out?.trim()
      if (bindir && fs.existsSync(path.join(bindir, 'julia'))) {
        juliaFound = { bin: path.join(bindir, 'julia'), root: path.dirname(bindir) }
        return juliaFound
      }
    } catch {
      // Not a working Julia: keep looking.
      continue
    }
  }
  return undefined
}

function spawnSyncText(cmd: string, args: string[]): string | undefined {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60_000 })
  return r.status === 0 ? r.stdout : undefined
}

/** Checks running at once on this computer: a long eval shouldn't take over the owner's machine. */
const SLOTS = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)))
let running = 0
const queue: (() => void)[] = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= SLOTS) await new Promise<void>((resolve) => queue.push(resolve))
  running++
  try {
    return await fn()
  } finally {
    running--
    queue.shift()?.()
  }
}

/** Run a check's program on this computer, confined (bwrap or sandbox-exec). Without isolation or Julia it doesn't run. */
export function runLocal(req: ExecRequest, o: { how?: Isolation; signal?: AbortSignal } = {}): Promise<ExecResult> {
  const how = o.how ?? isolation()
  if (!how) return Promise.resolve({ passed: false, exitCode: null, timedOut: false, output: '', ms: 0, unavailable: `${os.hostname()} can't confine code (Linux needs bwrap, the bubblewrap package)` })
  const julia = findJulia()
  if (!julia) return Promise.resolve({ passed: false, exitCode: null, timedOut: false, output: '', ms: 0, unavailable: `Julia isn't installed on ${os.hostname()} (julialang.org/install)` })
  return slot(() => runConfined(req, how, julia, o.signal))
}

async function runConfined(req: ExecRequest, how: Isolation, julia: { bin: string; root: string }, signal?: AbortSignal): Promise<ExecResult> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-exec-')))
  const t0 = Date.now()
  try {
    fs.mkdirSync(path.join(dir, '.tmp'))
    const files = programFiles(req)
    fs.writeFileSync(path.join(dir, 'main.jl'), files.main)
    fs.writeFileSync(path.join(dir, 'solution.jl'), files.solution)
    const nonce = crypto.randomBytes(12).toString('hex')
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
    // A fresh depot in the scratch directory: nothing one check compiles or writes is seen by the next.
    const command = `exec ${q(julia.bin)} --startup-file=no --history-file=no --color=no main.jl`
    const [cmd, ...argv] = confined(dir, command, how, [], { readable: [julia.root], env: { [NONCE_ENV]: nonce, JULIA_DEPOT_PATH: `${path.join(dir, '.julia')}:`, JULIA_PKG_OFFLINE: 'true' } })
    return await new Promise<ExecResult>((resolve) => {
      const child = spawn(cmd!, argv, { cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      const keep = (b: Buffer) => {
        out += b.toString('utf8')
        if (out.length > 64_000) out = out.slice(-32_000)
      }
      child.stdout.on('data', keep)
      child.stderr.on('data', keep)
      let timedOut = false
      const kill = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
      const timer = setTimeout(() => ((timedOut = true), kill()), req.timeoutSeconds * 1000)
      signal?.addEventListener('abort', kill, { once: true })
      const done = (code: number | null) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', kill)
        const ended = reachedEnd(out, nonce)
        const shown = out.split(nonce).join('').trimEnd()
        resolve({ passed: code === 0 && !timedOut && ended, exitCode: code, timedOut, output: shown.slice(-OUTPUT_KEEP), ms: Date.now() - t0, where: 'local' })
      }
      child.on('error', (e) => {
        clearTimeout(timer)
        resolve({ passed: false, exitCode: null, timedOut: false, output: '', ms: Date.now() - t0, unavailable: `couldn't start the sandbox: ${e.message}` })
      })
      child.on('close', done)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** A runner's `exec_check` tool (src/runner.ts): the request from the service, the result as JSON. */
export async function execTool(args: Record<string, unknown>, signal?: AbortSignal): Promise<{ output: string; isError: boolean }> {
  const req = checkRequest(args)
  if (typeof req === 'string') return { output: req, isError: true }
  const r = await runLocal(req, { signal })
  return { output: JSON.stringify({ ...r, where: os.hostname() }), isError: false }
}

/** A request as it arrives from elsewhere, checked; a string says what's wrong with it. */
export function checkRequest(a: Record<string, unknown>): ExecRequest | string {
  if (!EXEC_LANGUAGES.includes(a.language as ExecLanguage)) return 'exec_check: language must be julia'
  if (typeof a.code !== 'string' || typeof a.tests !== 'string') return 'exec_check: code and tests are required'
  if (a.code.length > EXEC_MAX_CODE || a.tests.length > EXEC_MAX_CODE || (typeof a.setup === 'string' && a.setup.length > EXEC_MAX_CODE)) return 'exec_check: too long'
  const t = Number(a.timeoutSeconds ?? EXEC_TIMEOUT)
  if (!Number.isFinite(t) || t <= 0) return 'exec_check: bad timeoutSeconds'
  return { language: a.language as ExecLanguage, code: a.code, tests: a.tests, ...(typeof a.setup === 'string' ? { setup: a.setup } : {}), timeoutSeconds: Math.min(EXEC_TIMEOUT_MAX, Math.ceil(t)) }
}

// ---------------------------------------------------------------------------------------------
// On the agent's computers (the service), with Modal as an opt-in fallback

/** What the service's runner hub offers (src/hub.ts RunnerPool), as far as code checks need it. */
export interface ExecPool {
  online(name: string): boolean
  awake?(name: string): boolean
  dispatch(name: string, req: { tool: string; args: Record<string, unknown> }): Promise<{ output: string; isError: boolean }>
}

let servicePools: ((owner: string) => ExecPool) | undefined
/**
 * One owner's computers on the service's runner hub (server.ts: hub.forOwner), once it's up. Without it, checks run
 * on this computer when it isn't the hosted service.
 */
export function setExecPools(pools: ((owner: string) => ExecPool) | undefined) {
  servicePools = pools
}

/** Languid's cloud computer is a Modal sandbox: paid by the hour, so it only runs checks when Modal checks are on. */
const CLOUD_COMPUTER = 'languid-cloud'

/** Run on the first of `computers` that is connected, awake and has Julia. Undefined result: none could. */
export function onComputers(pool: ExecPool, computers: string[]): (req: ExecRequest) => Promise<ExecResult | { none: string[] }> {
  return async (req) => {
    const why: string[] = []
    for (const name of computers) {
      if (!pool.online(name)) {
        why.push(`${name} isn't connected`)
        continue
      }
      // A cloud sandbox that is asleep costs money to wake: never for a check.
      if (pool.awake && !pool.awake(name)) {
        why.push(`${name} is asleep`)
        continue
      }
      const r = await pool.dispatch(name, { tool: 'exec_check', args: { ...req } })
      if (r.isError) {
        why.push(/does not implement tool/.test(r.output) ? `${name} runs an older Languid (update it)` : `${name}: ${r.output.slice(0, 200)}`)
        continue
      }
      let res: ExecResult
      try {
        res = JSON.parse(r.output) as ExecResult
      } catch {
        why.push(`${name} answered something that isn't a result`)
        continue
      }
      if (res.unavailable) {
        why.push(res.unavailable)
        continue
      }
      return { ...res, where: name }
    }
    return { none: why }
  }
}

const MODAL_APP = 'languid-exec'
const MODAL_IMAGE = 'julia:1.11'

/** Run on a Modal sandbox (paid per run): no network, a fresh container each time, stopped at the timeout. */
export async function runOnModal(req: ExecRequest): Promise<ExecResult> {
  const { ModalClient } = await import('modal')
  const client = new ModalClient()
  const app = await client.apps.fromName(MODAL_APP, { createIfMissing: true })
  const image = client.images.fromRegistry(MODAL_IMAGE)
  const files = programFiles(req)
  const nonce = crypto.randomBytes(12).toString('hex')
  const write = (name: string, text: string) => `printf %s ${Buffer.from(text).toString('base64')} | base64 -d > /w/${name}`
  const script = ['mkdir -p /w', write('main.jl', files.main), write('solution.jl', files.solution), 'cd /w && exec julia --startup-file=no --history-file=no --color=no main.jl 2>&1'].join(' && ')
  const t0 = Date.now()
  const sb = await client.sandboxes.create(app, image, { command: ['bash', '-c', script], timeoutMs: (req.timeoutSeconds + 60) * 1000, blockNetwork: true, cpu: 1, memoryMiB: 2048, env: { [NONCE_ENV]: nonce } })
  let timedOut = false
  const timer = setTimeout(() => ((timedOut = true), void sb.terminate().catch((e) => dropped('stopping a timed-out Modal code check', e))), (req.timeoutSeconds + 30) * 1000)
  try {
    const code = await sb.wait()
    const out = await sb.stdout.readText().catch((e) => (dropped('reading a Modal code check’s output', e), ''))
    return { passed: code === 0 && !timedOut && reachedEnd(out, nonce), exitCode: code, timedOut, output: out.split(nonce).join('').trimEnd().slice(-OUTPUT_KEEP), ms: Date.now() - t0, where: 'modal' }
  } finally {
    clearTimeout(timer)
    await sb.terminate().catch((e) => dropped('stopping a Modal code check', e))
  }
}

/** Modal code checks are on (LANGUID_EXEC_MODAL=on): off unless someone turns them on, since each run is paid. */
export const modalExecOn = () => /^(1|true|on|yes)$/i.test(getEnv('LANGUID_EXEC_MODAL') ?? '')

/**
 * Where an agent's code checks run: its connected computers first, then Modal if that's turned on. Without the
 * service's hub (a script, a laptop's `languid serve` with no runners), this computer, confined, unless hosted.
 */
export function execRunnerFor(o: { owner: string; computers: string[]; pool?: ExecPool; modal?: boolean }): ExecRunner {
  const pool = o.pool ?? servicePools?.(o.owner)
  const modal = o.modal ?? modalExecOn()
  const computers = modal ? o.computers : o.computers.filter((c) => c !== CLOUD_COMPUTER)
  return async (req) => {
    const why: string[] = []
    if (pool && computers.length) {
      const r = await onComputers(pool, computers)(req)
      if (!('none' in r)) return r
      why.push(...r.none)
    }
    if (!pool && !getEnv('FLY_APP_NAME')) {
      const r = await runLocal(req)
      if (!r.unavailable) return r
      why.push(r.unavailable)
    }
    if (modal) return runOnModal(req)
    return { passed: false, exitCode: null, timedOut: false, output: '', ms: 0, unavailable: `${NO_RUNNER}${why.length ? ` (${why.join('; ')})` : ''}` }
  }
}
