// Background jobs on a runner: shell commands that outlive the tool call that started them.
//
// Every bash call starts as a job. If it finishes within YIELD_MS the call returns its output
// as usual; otherwise the call returns a job id and the command keeps running, detached from
// the runner. Each job lives in its own directory under <languid home>/jobs/<id>:
//
//   meta.json   what was run, where, when, its process group, and what became of it
//   output.log  stdout and stderr, appended by the shell itself
//   exit        the exit code, written by the wrapper shell when the command ends
//
// The shell writes the log and the exit code, not the runner, so a job survives the runner
// restarting (or being upgraded) and its result is still there when the runner comes back.

import { spawn, spawnSync } from 'node:child_process'
import { getShellConfig } from '@earendil-works/pi-coding-agent'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { home } from './state.ts'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'
import { getEnv, processEnv } from './config.ts'

/** How long a bash call waits before leaving its command running as a background job. */
export const YIELD_MS = 10_000
/** Most jobs that may run at once on one computer. */
export const MAX_RUNNING = 32
/** How long a finished job's directory (and log) is kept. */
export const KEEP_MS = 7 * 86_400_000
/** Lines and bytes of output kept in a completion report. */
const TAIL_LINES = 50
const TAIL_BYTES = 8_000
const PTY_NOTICE = 'Terminal input and output stay in Rex.'
/** Most bytes readFrom() allocates in a single call, so huge logs cannot OOM the runner. */
export const MAX_READ_BYTES = 1024 * 1024
const MAX_DRAIN_CHUNKS = 8
/** A job whose output passes this is stopped, so a runaway command can't fill the disk. */
export const MAX_LOG_BYTES = 2 * 1024 ** 3
/** The runner's own secrets, never handed to the commands it runs. */
const PRIVATE_ENV = ['LANGUID_RUNNER_TOKEN', 'LANGUID_SERVER_TOKEN', 'LANGUID_SECRET_KEY']

export type JobStatus = 'running' | 'exited' | 'killed' | 'timeout' | 'lost'

export interface JobMeta {
  id: string
  command: string
  cwd: string
  /** Process group of the wrapper shell or Rex worker (it is the group leader). */
  pgid: number
  /** This job owns a terminal. The log and completion report carry only lifecycle information. */
  interactive?: boolean
  /** Linux boot id when it started: after a reboot the pgid may belong to something else. */
  bootId?: string
  /** When the computer booted (ms since epoch), on every platform: after a reboot the pgid may belong to something else. */
  bootTime?: number
  startedAt: string
  /** Kill the job at this time (ms since epoch), when the call gave a timeout. */
  deadline?: number
  /** Opaque context from the service (which agent and call started it), echoed in reports. */
  origin?: Record<string, string>
  /** Set once the command left the foreground, i.e. the bash call returned a job id. */
  background?: boolean
  status: JobStatus
  exitCode?: number
  finishedAt?: string
  /** The service has this job's final state; nothing more to report. */
  reported?: boolean
}

/** A finished background job, as reported to the service. */
export interface JobReport {
  id: string
  status: JobStatus
  exitCode?: number
  startedAt: string
  finishedAt: string
  /** The last lines of output. */
  tail: string
  logPath: string
  origin?: Record<string, string>
}

/** When this computer booted, to within a few seconds. */
const readBootTime = () => Date.now() - os.uptime() * 1000

/** Boot times this far apart are different boots (uptime has whole-second precision, and clocks get adjusted). */
const BOOT_SLACK_MS = 120_000

const readBootId = () => {
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
  } catch {
    return undefined
  }
}

// Windows has no process groups: the wrapper's pid stands for the job, and taskkill /T takes its tree.
const WINDOWS = process.platform === 'win32'

/**
 * Windows' bash: Git for Windows' if it's installed, else the PortableGit that install.ps1 puts in
 * ~\.languid\git when it isn't, else whatever pi finds on PATH. Ours comes before PATH, where WSL's
 * System32\bash.exe would otherwise win.
 */
export function windowsBash(env: NodeJS.ProcessEnv = processEnv(), exists: (p: string) => boolean = fs.existsSync): string {
  const installed = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((d) => path.win32.join(d!, 'Git', 'bin', 'bash.exe'))
  const ours = path.win32.join(env.LANGUID_HOME ?? path.win32.join(env.USERPROFILE ?? os.homedir(), '.languid'), 'git', 'bin', 'bash.exe')
  const found = [...installed, ours].find((p) => exists(p))
  return found ?? getShellConfig().shell
}

const alive = (pgid: number) => {
  try {
    process.kill(WINDOWS ? pgid : -pgid, 0)
    return true
  } catch (e: any) {
    return e.code === 'EPERM'
  }
}

// The wrapper runs the command in its own bash, appends all output to the log and records the
// exit code atomically. Arguments travel in the environment, so the command needs no quoting.
const WRAPPER =
  'bash -c "$LANGUID_JOB_COMMAND" </dev/null >>"$LANGUID_JOB_LOG" 2>&1; code=$?; ' +
  'printf %s "$code" >"$LANGUID_JOB_EXIT.tmp" && mv "$LANGUID_JOB_EXIT.tmp" "$LANGUID_JOB_EXIT"'

export class JobManager {
  readonly dir: string
  /** How long a bash call waits before yielding (tests shorten it). */
  readonly yieldMs: number
  private bootId = readBootId()
  private bootTime = readBootTime()

  constructor(dir = path.join(home(), 'jobs'), opts: { yieldMs?: number } = {}) {
    this.dir = dir
    this.yieldMs = opts.yieldMs ?? (Number(getEnv('LANGUID_JOB_YIELD_MS')) || YIELD_MS)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  }

  logPath = (id: string) => path.join(this.dir, id, 'output.log')
  private metaPath = (id: string) => path.join(this.dir, id, 'meta.json')
  private exitPath = (id: string) => path.join(this.dir, id, 'exit')

  get(id: string): JobMeta | undefined {
    if (!/^job_[0-9a-f]+$/.test(id)) return undefined
    try {
      const file = this.metaPath(id)
      if (!fs.lstatSync(path.dirname(file)).isDirectory() || !fs.lstatSync(file).isFile()) return undefined
      const meta: JobMeta = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (meta.id !== id || !Number.isSafeInteger(meta.pgid) || meta.pgid <= 1) return undefined
      return meta
    } catch {
      return undefined
    }
  }

  private save(meta: JobMeta) {
    const p = this.metaPath(meta.id)
    writeFileAtomic(p, JSON.stringify(meta, null, 2))
  }

  update(id: string, patch: Partial<JobMeta>) {
    const meta = this.get(id)
    if (!meta) return undefined
    Object.assign(meta, patch)
    this.save(meta)
    return meta
  }

  list(): JobMeta[] {
    let ids: string[] = []
    try {
      ids = fs.readdirSync(this.dir)
    } catch (e) {
      dropped("a job directory that isn't there yet", e)
    }
    return ids.map((id) => this.get(id)).filter((m): m is JobMeta => !!m)
  }

  running() {
    return this.list().filter((m) => m.status === 'running')
  }

  private reserve(notice = '') {
    this.refresh()
    if (this.running().length >= MAX_RUNNING) {
      throw new Error(`too many jobs running on this computer (${MAX_RUNNING}); wait for some to finish or stop them with job_stop`)
    }
    const id = `job_${crypto.randomBytes(5).toString('hex')}`
    fs.mkdirSync(path.join(this.dir, id), { mode: 0o700 })
    fs.writeFileSync(this.logPath(id), notice, { mode: 0o600, flag: 'wx' })
    return id
  }

  /** Start a command as a job. Throws when too many are already running. */
  start(command: string, cwd: string, opts: { env?: NodeJS.ProcessEnv; timeoutS?: number; origin?: Record<string, string> } = {}): JobMeta {
    const id = this.reserve()
    // On Windows, bash is Git Bash, found the way pi finds it.
    const env = { ...(opts.env ?? processEnv()) }
    for (const k of PRIVATE_ENV) delete env[k]
    const child = spawn(WINDOWS ? windowsBash() : 'bash', ['-c', WRAPPER], {
      cwd,
      env: {
        ...env,
        LANGUID_JOB_COMMAND: command,
        LANGUID_JOB_LOG: this.logPath(id),
        LANGUID_JOB_EXIT: this.exitPath(id),
        LANGUID_JOB_ID: id,
      },
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    if (!child.pid) throw new Error('could not start bash')
    return this.register(id, command, cwd, child.pid, opts)
  }

  /** Rex creates the PTY and isolated process group. Saving meta.json releases the
   * waiting worker, so the job is already recoverable before the command can run. */
  async startInteractive(command: string, cwd: string, opts: { timeoutS?: number; origin: Record<string, string> }, launch: (id: string) => Promise<number>) {
    const id = this.reserve(`${PTY_NOTICE}\n`)
    const pgid = await launch(id)
    if (!Number.isSafeInteger(pgid) || pgid <= 1) throw new Error('Missing job process group')
    if (this.running().length >= MAX_RUNNING) throw new Error('Too many jobs running')
    return this.register(id, command, cwd, pgid, opts, true)
  }

  private register(id: string, command: string, cwd: string, pgid: number, opts: { timeoutS?: number; origin?: Record<string, string> }, interactive = false) {
    const startedAt = new Date()
    const meta: JobMeta = {
      id,
      command,
      cwd,
      pgid,
      ...(interactive ? { interactive: true, background: true } : {}),
      bootId: this.bootId,
      bootTime: this.bootTime,
      startedAt: startedAt.toISOString(),
      deadline: opts.timeoutS && opts.timeoutS > 0 ? startedAt.getTime() + opts.timeoutS * 1000 : undefined,
      origin: opts.origin,
      status: 'running',
    }
    this.save(meta)
    return meta
  }

  /** Bring a running job's recorded state up to date: exited, timed out, or lost. Returns the new state. */
  check(id: string): JobMeta | undefined {
    const meta = this.get(id)
    if (!meta || meta.status !== 'running') return meta
    const completed = this.receipt(meta)
    if (completed) return completed
    const rebooted =
      (meta.bootId && this.bootId && meta.bootId !== this.bootId) ||
      // Without a boot id (macOS, Windows), the boot time tells boots apart.
      (!this.bootId && meta.bootTime !== undefined && Math.abs(meta.bootTime - this.bootTime) > BOOT_SLACK_MS)
    if (rebooted || !alive(meta.pgid)) {
      // The group may have just finished: the exit file is written before the shell exits.
      const late = rebooted ? undefined : this.receipt(meta)
      if (late) return late
      return this.update(id, { status: 'lost', finishedAt: new Date().toISOString() })
    }
    if (meta.deadline && Date.now() > meta.deadline) return this.kill(id, 'timeout')
    if (this.logSize(id) > MAX_LOG_BYTES) {
      const stopped = this.kill(id)
      try {
        fs.appendFileSync(this.logPath(id), `\n[languid: stopped this job: its output passed ${MAX_LOG_BYTES / 1024 ** 3} GiB]\n`)
      } catch (e) {
        dropped('noting a stopped job in its log', e)
      }
      return stopped
    }
    return meta
  }

  private logSize(id: string): number {
    try {
      return fs.statSync(this.logPath(id)).size
    } catch {
      return 0
    }
  }

  /** Check every running job. */
  refresh() {
    for (const m of this.list()) if (m.status === 'running') this.check(m.id)
  }

  /** Kill a job's whole process group. */
  kill(id: string, status: 'killed' | 'timeout' = 'killed'): JobMeta | undefined {
    const meta = this.get(id)
    if (!meta) return undefined
    if (meta.status !== 'running') return meta
    // Record the outcome first: once the group is gone, a missing exit file would read as "lost".
    const updated = this.update(id, { status, finishedAt: new Date().toISOString() })
    if (WINDOWS) {
      spawnSync('taskkill', ['/PID', String(meta.pgid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      return updated
    }
    try {
      process.kill(-meta.pgid, 'SIGTERM')
    } catch (e) {
      dropped("signalling a job's process group that already exited", e)
    }
    const pgid = meta.pgid
    setTimeout(() => {
      try {
        if (alive(pgid)) process.kill(-pgid, 'SIGKILL')
      } catch (e) {
        dropped("killing a job's process group that already exited", e)
      }
    }, 5_000).unref()
    return updated
  }

  private receipt(meta: JobMeta) {
    let result: string
    try {
      result = fs.readFileSync(this.exitPath(meta.id), 'utf8')
    } catch {
      return undefined
    }
    const finishedAt = new Date().toISOString()
    // The PTY worker can enforce its own deadline even while this runner is down.
    if (meta.interactive && result === 'timeout') return this.update(meta.id, { status: 'timeout', finishedAt })
    const exitCode = Number.parseInt(result, 10)
    if (!Number.isNaN(exitCode)) return this.update(meta.id, { status: 'exited', exitCode, finishedAt })
    return undefined
  }

  /** Read new output from `offset` on, capped at `maxBytes` per call. */
  readFrom(id: string, offset: number, maxBytes = MAX_READ_BYTES): { data: Buffer; offset: number } {
    if (!/^job_[0-9a-f]+$/.test(id)) return { data: Buffer.alloc(0), offset }
    let fd: number | undefined
    try {
      fd = fs.openSync(this.logPath(id), 'r')
      const size = fs.fstatSync(fd).size
      if (size <= offset) return { data: Buffer.alloc(0), offset }
      const cap = Math.max(1, Math.min(maxBytes, MAX_READ_BYTES))
      const len = Math.min(size - offset, cap)
      const data = Buffer.alloc(len)
      const n = fs.readSync(fd, data, 0, len, offset)
      return { data: n === len ? data : data.subarray(0, n), offset: offset + n }
    } catch {
      return { data: Buffer.alloc(0), offset }
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  /** The end of a job's output: the last TAIL_LINES lines, at most TAIL_BYTES. */
  tail(id: string): string {
    let fd: number | undefined
    try {
      fd = fs.openSync(this.logPath(id), 'r')
      const size = fs.fstatSync(fd).size
      const len = Math.min(size, TAIL_BYTES)
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, size - len)
      let text = buf.toString('utf8')
      if (len < size) text = text.slice(text.indexOf('\n') + 1)
      const lines = text.split('\n')
      if (lines.at(-1) === '') lines.pop()
      const kept = lines.slice(-TAIL_LINES).join('\n')
      return len < size || lines.length > TAIL_LINES ? `[last ${Math.min(lines.length, TAIL_LINES)} lines]\n${kept}` : kept
    } catch {
      return ''
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  report(meta: JobMeta): JobReport {
    return {
      id: meta.id,
      status: meta.status,
      exitCode: meta.exitCode,
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt ?? new Date().toISOString(),
      tail: meta.interactive ? PTY_NOTICE : this.tail(meta.id),
      logPath: this.logPath(meta.id),
      origin: meta.origin,
    }
  }

  /** Delete jobs that ended (and were reported) more than `maxAgeMs` ago, logs included. */
  prune(maxAgeMs = KEEP_MS) {
    const cutoff = Date.now() - maxAgeMs
    for (const m of this.list()) {
      if (m.status === 'running' || !m.reported || Date.parse(m.finishedAt ?? m.startedAt) > cutoff) continue
      fs.rmSync(path.join(this.dir, m.id), { recursive: true, force: true })
    }
  }

  /** Background jobs that finished and haven't been reported to the service yet. */
  unreported(): JobMeta[] {
    this.refresh()
    return this.list().filter((m) => m.background && m.status !== 'running' && !m.reported)
  }
}

/** Thrown by the bash operations when a command outlives YIELD_MS; the job keeps running. */
export class JobYielded extends Error {
  job: JobMeta
  output: string
  constructor(job: JobMeta, output: string) {
    super(`job ${job.id} is still running`)
    this.job = job
    this.output = output
  }
}

/**
 * pi's bash tool calls `exec` and waits for an exit code. This one runs the command as a job,
 * streams its log to pi while it runs, and if it's still running after `yieldMs`, throws
 * JobYielded so the tool call can return the job id instead of waiting.
 */
export function jobBashOperations(jobs: JobManager, opts: { origin?: Record<string, string> } = {}) {
  const yieldMs = jobs.yieldMs
  return {
    exec(command: string, cwd: string, o: { onData: (d: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv }) {
      return new Promise<{ exitCode: number | null }>((resolve, reject) => {
        let job: JobMeta
        try {
          job = jobs.start(command, cwd, { env: o.env, timeoutS: o.timeout, origin: opts.origin })
        } catch (e) {
          return reject(e)
        }
        let offset = 0
        let seen = ''
        const drain = () => {
          for (let i = 0; i < MAX_DRAIN_CHUNKS; i++) {
            const r = jobs.readFrom(job.id, offset)
            offset = r.offset
            if (!r.data.length) break
            seen = (seen + r.data.toString('utf8')).slice(-64_000)
            o.onData(r.data)
            if (r.data.length < MAX_READ_BYTES) break
          }
        }
        const done = () => {
          clearInterval(timer)
          o.signal?.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
          done()
          jobs.kill(job.id)
          drain()
          jobs.update(job.id, { reported: true })
          reject(new Error('aborted'))
        }
        const started = Date.now()
        const timer = setInterval(() => {
          drain()
          const m = jobs.check(job.id)
          if (!m) return
          if (m.status === 'exited') {
            done()
            drain()
            jobs.update(job.id, { reported: true })
            return resolve({ exitCode: m.exitCode ?? null })
          }
          if (m.status === 'timeout') {
            done()
            drain()
            jobs.update(job.id, { reported: true })
            return reject(new Error(`timeout:${o.timeout}`))
          }
          if (m.status !== 'running') {
            done()
            drain()
            jobs.update(job.id, { reported: true })
            return resolve({ exitCode: null })
          }
          if (Date.now() - started >= yieldMs) {
            done()
            const yielded = jobs.update(job.id, { background: true }) ?? m
            reject(new JobYielded(yielded, seen))
          }
        }, 100)
        if (o.signal?.aborted) onAbort()
        else o.signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
}
