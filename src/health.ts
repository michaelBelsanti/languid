// The service watching itself for stalls (docs/decisions.md, 2026-11-22).
//
// Once a minute it takes a few cheap numbers: event-loop delay (perf_hooks), the longest wait for an
// agent's lock, requests slower than 5s, CPU busy and steal from /proc/stat (Linux only), Discord
// reply latency and Discord API trouble, and clients that had to retry (src/client-retry.ts). When
// one crosses its threshold it writes one ops event of kind "stall", at most once per signal per five
// minutes. Numbers, methods and DIDs only: never prompts, messages or arguments. The service passes
// no `alert`: stalls go to ops only, never to a person's Inbox (Cameron, 2026-11-27).
//
// The hour between notes outlives a restart (HealthOptions.lastAlert), and a blocked loop in the
// first minute after boot is logged but not sent: starting up always blocks for a few seconds on a
// shared CPU, and with several deploys an hour each boot would otherwise send its own note.

import fs from 'node:fs'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import v8 from 'node:v8'
import { writeFileAtomic, writeFileAtomicQuiet } from './durable.ts'
import { dropped } from './dropped.ts'

export const THRESHOLDS = {
  /** The event loop was blocked this long at least once in a minute. */
  loopMaxMs: 1000,
  /** A request waited this long for an agent's lock. */
  lockWaitMs: 5000,
  /** An XRPC call (not a long-poll or a remote command) took this long. */
  slowRequestMs: 5000,
  /** The host took this share of the CPU away over a minute. */
  stealPct: 30,
  /** Average busy CPU over cpuWindowMin, near shared-cpu-1x's 6.25% baseline. */
  cpuAvgPct: 5,
  cpuWindowMin: 15,
  /** A Discord message waited this long for typing or a reply. */
  discordFirstMs: 10_000,
  /** The V8 heap used this share of its limit at the end of a minute (exit 134 when it runs out). */
  heapPct: 80,
  /** This share of the runs that ended in runWindowMin failed, and at least runFailMin of them. */
  runFailPct: 50,
  runFailMin: 5,
  runWindowMin: 15,
}

export const SIGNAL_GAP_MS = 5 * 60_000
export const ALERT_GAP_MS = 60 * 60_000
/** Loop delay this soon after start() is boot work: an ops event, never a note to the owner. */
export const BOOT_GRACE_MS = 60_000
const CLIENT_GAP_MS = 5 * 60_000
const CLIENT_EVENTS_PER_HOUR = 20
const MINUTES = 60
const RECENT = 50

/** Calls that are slow by design: long-polls, remote commands, model and outside calls. */
export function slowByDesign(method: string): boolean {
  return /(^|\.)(model|web|voice)\./.test(method) || /\.(poll|stream|wait|execute|transcribe)$/.test(method) || method === 'ai.languid.runner.result'
}

export type Signal = 'loop' | 'lock' | 'request' | 'steal' | 'cpu' | 'discord' | 'discord-api' | 'memory'

/** The process's memory in MB: resident set, V8 heap used, and the heap's limit. */
export interface MemorySample {
  rssMb: number
  heapUsedMb: number
  heapLimitMb: number
}

const MB = 1024 * 1024
export function memorySample(): MemorySample {
  return { rssMb: Math.round(process.memoryUsage.rss() / MB), heapUsedMb: Math.round(process.memoryUsage().heapUsed / MB), heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / MB) }
}

export interface HealthMinute {
  at: string
  loopP99Ms?: number
  loopMaxMs?: number
  lockWaitMaxMs: number
  lockWaitAgent?: string
  slowRequests: number
  slowestMs: number
  slowestMethod?: string
  userSysPct?: number
  stealPct?: number
  discordReplies: number
  discordFirstMaxMs: number
  discordApiRetries: number
  discordApiFailures: number
  clientRetries: number
  rssMb?: number
  heapUsedMb?: number
  heapLimitMb?: number
}

export interface HealthEvent {
  level: 'error' | 'warn' | 'info'
  kind: 'stall' | 'client-retry' | 'run-failures'
  message: string
  subject?: string
  method?: string
  createdAt?: string
}

/** The first line of /proc/stat as busy, steal and total jiffies. */
export function parseProcStat(text: string): { busy: number; steal: number; total: number } | undefined {
  const line = text.split('\n', 1)[0]
  if (!line?.startsWith('cpu ')) return undefined
  const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = line.trim().split(/\s+/).slice(1).map(Number)
  if (![user, nice, system, idle].every(Number.isFinite)) return undefined
  const busy = user + nice + system + irq + softirq
  return { busy, steal, total: busy + idle + iowait + steal }
}

/** Busy and steal as shares of the time between two samples. */
export function cpuShare(a: { busy: number; steal: number; total: number }, b: { busy: number; steal: number; total: number }) {
  const d = b.total - a.total
  if (!(d > 0)) return undefined
  return { userSysPct: (100 * (b.busy - a.busy)) / d, stealPct: (100 * (b.steal - a.steal)) / d }
}

/** At most one pass per key per gap. */
export class Gate {
  private last = new Map<string, number>()
  private gapMs: number
  private clock: () => number
  constructor(gapMs: number, clock: () => number = Date.now) {
    this.gapMs = gapMs
    this.clock = clock
  }
  allow(key: string): boolean {
    const now = this.clock()
    const t = this.last.get(key)
    if (t !== undefined && now - t < this.gapMs) return false
    this.last.set(key, now)
    if (this.last.size > 1000) for (const [k, v] of this.last) if (now - v >= this.gapMs) this.last.delete(k)
    return true
  }
}

/** HealthOptions.lastAlert in a small JSON file, e.g. the service home's health-alert.json. */
export function alertFileStore(file: string): NonNullable<HealthOptions['lastAlert']> {
  return {
    read: () => {
      try {
        const at = JSON.parse(fs.readFileSync(file, 'utf8')).at
        return typeof at === 'number' ? at : undefined
      } catch {
        return undefined
      }
    },
    write: (at) => writeFileAtomic(file, JSON.stringify({ at })),
  }
}

interface ClientAgg {
  client: string
  route: string
  subject?: string
  count: number
  attemptsMax: number
  waitMaxMs: number
}

const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
const blank = (at: number): HealthMinute => ({ at: new Date(at).toISOString(), lockWaitMaxMs: 0, slowRequests: 0, slowestMs: 0, discordReplies: 0, discordFirstMaxMs: 0, discordApiRetries: 0, discordApiFailures: 0, clientRetries: 0 })

export interface HealthOptions {
  event: (ev: HealthEvent) => void
  /** Tell the installation owner (at most once an hour). */
  alert?: (text: string) => void
  clock?: () => number
  /** /proc/stat's text; undefined off Linux. */
  readStat?: () => string | undefined
  thresholds?: Partial<typeof THRESHOLDS>
  /** When the owner last heard of a stall, kept across restarts (epoch ms). */
  lastAlert?: { read: () => number | undefined; write: (at: number) => void }
  /** Loop delay for the minute, instead of perf_hooks' histogram (tests). */
  loopDelay?: () => { p99Ms: number; maxMs: number } | undefined
  /** The process's memory, instead of process.memoryUsage (tests). */
  memory?: () => MemorySample | undefined
  /** Called with each minute once it closes: the run marker (RunMarker.beat) keeps the last memory sample. */
  onMinute?: (m: HealthMinute) => void
}

export class Health {
  readonly t: typeof THRESHOLDS
  private opts: HealthOptions
  private clock: () => number
  private cur: HealthMinute
  private done: HealthMinute[] = []
  private recentEvents: HealthEvent[] = []
  private loop?: ReturnType<typeof monitorEventLoopDelay>
  private timer?: ReturnType<typeof setInterval>
  private lastStat?: { busy: number; steal: number; total: number }
  private signals: Gate
  private lastAlertAt?: number
  private startedAt: number
  private suppressed = new Map<Signal, number>()
  private clients = new Map<string, ClientAgg>()
  private clientGate: Gate
  private clientHour: number[] = []
  /** Runs that ended in the last runWindowMin: when, from where, and whether they failed. */
  private ended: { at: number; source: string; failed: boolean }[] = []
  private runGate: Gate

  constructor(opts: HealthOptions) {
    this.opts = opts
    this.clock = opts.clock ?? Date.now
    this.t = { ...THRESHOLDS, ...opts.thresholds }
    this.cur = blank(this.clock())
    this.signals = new Gate(SIGNAL_GAP_MS, this.clock)
    this.startedAt = this.clock()
    try {
      this.lastAlertAt = opts.lastAlert?.read()
    } catch (e) {
      dropped('reading the last health alert time: alert as if none was sent', e)
    }
    this.clientGate = new Gate(CLIENT_GAP_MS, this.clock)
    this.runGate = new Gate(ALERT_GAP_MS, this.clock)
  }

  /** Sample every minute (the service calls this; tests call tick by hand). */
  start() {
    if (this.timer) return
    this.startedAt = this.clock()
    this.cur = blank(this.startedAt)
    try {
      this.loop = monitorEventLoopDelay({ resolution: 20 })
      this.loop.enable()
    } catch (e) {
      dropped('event-loop delay monitoring is unavailable here', e)
    }
    this.lastStat = this.stat()
    this.timer = setInterval(() => this.tick(), 60_000)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.loop?.disable()
  }

  /** A request waited `ms` for an agent's lock. */
  lockWait(agent: string, ms: number) {
    if (ms > this.cur.lockWaitMaxMs) {
      this.cur.lockWaitMaxMs = ms
      this.cur.lockWaitAgent = agent
    }
    if (ms > this.t.lockWaitMs) this.stall('lock', `a request waited ${secs(ms)} for agent ${agent}'s lock`, { subject: agent })
  }

  /** An XRPC call took `ms`. */
  request(method: string, ms: number) {
    if (slowByDesign(method) || ms <= this.t.slowRequestMs) return
    this.cur.slowRequests++
    if (ms > this.cur.slowestMs) {
      this.cur.slowestMs = ms
      this.cur.slowestMethod = method
    }
    this.stall('request', `${method} took ${secs(ms)}`, { method })
  }

  /** A Discord message got its first typing or reply `firstMs` after it arrived; its run started at `runStartMs`. */
  discordReply(bot: string, firstMs: number, runStartMs?: number, lagMs?: number) {
    this.cur.discordReplies++
    this.cur.discordFirstMaxMs = Math.max(this.cur.discordFirstMaxMs, firstMs)
    if (firstMs > this.t.discordFirstMs) {
      const parts = [runStartMs !== undefined ? `run started at ${secs(runStartMs)}` : '', lagMs !== undefined && lagMs > 1000 ? `Discord delivered it ${secs(lagMs)} late` : ''].filter(Boolean)
      this.stall('discord', `bot ${bot} took ${secs(firstMs)} to start answering${parts.length ? ` (${parts.join(', ')})` : ''}`, { subject: bot })
    }
  }

  /** Discord's API made the service wait (a 429) or failed (a timeout, a network error, a 5xx). */
  discordApi(kind: 'retry' | 'failure', what: string) {
    if (kind === 'retry') this.cur.discordApiRetries++
    else {
      this.cur.discordApiFailures++
      this.stall('discord-api', `Discord API: ${what}`)
    }
  }

  /**
   * A run ended. When at least runFailPct of the runs that ended in the last runWindowMin failed (and
   * at least runFailMin of them), one ops event of kind "run-failures", at most once an hour: a whole
   * source failing (every Colibri wake, a model provider down) shows up even when nothing else logs
   * it. Sources and counts only, never what the runs said. Ops only, never the owner's Inbox.
   */
  run(source: string, failed: boolean) {
    const now = this.clock()
    const since = now - this.t.runWindowMin * 60_000
    this.ended = this.ended.filter((r) => r.at >= since)
    this.ended.push({ at: now, source: source || 'other', failed })
    if (this.ended.length > 10_000) this.ended.shift()
    if (!failed) return
    const fails = this.ended.filter((r) => r.failed)
    if (fails.length < this.t.runFailMin || (100 * fails.length) / this.ended.length < this.t.runFailPct) return
    if (!this.runGate.allow('runs')) return
    const by = new Map<string, number>()
    for (const r of fails) by.set(r.source, (by.get(r.source) ?? 0) + 1)
    const where = [...by].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ')
    this.emit({ level: 'error', kind: 'run-failures', message: `${fails.length} of ${this.ended.length} runs failed in the last ${this.t.runWindowMin} minutes (${where})` })
  }

  /** A client got through after `attempts` tries over `waitMs` (src/client-retry.ts). */
  clientRetry(r: { client: string; method: string; attempts: number; waitMs: number; route?: string; subject?: string }) {
    if (r.attempts < 2) return
    this.cur.clientRetries++
    const route = r.route ?? r.method
    const key = `${r.subject ?? ''}|${r.client}|${route}`
    const agg = this.clients.get(key) ?? { client: r.client, route, ...(r.subject ? { subject: r.subject } : {}), count: 0, attemptsMax: 0, waitMaxMs: 0 }
    agg.count++
    agg.attemptsMax = Math.max(agg.attemptsMax, r.attempts)
    agg.waitMaxMs = Math.max(agg.waitMaxMs, r.waitMs)
    this.clients.set(key, agg)
    this.flushClient(key)
  }

  private flushClient(key: string) {
    const agg = this.clients.get(key)
    if (!agg) return
    const now = this.clock()
    this.clientHour = this.clientHour.filter((t) => now - t < 3600_000)
    if (this.clientHour.length >= CLIENT_EVENTS_PER_HOUR || !this.clientGate.allow(key)) return
    this.clientHour.push(now)
    this.clients.delete(key)
    const times = agg.count > 1 ? ` (${agg.count} times; the most ${agg.attemptsMax} tries, ${secs(agg.waitMaxMs)})` : ` after ${agg.attemptsMax} tries over ${secs(agg.waitMaxMs)}`
    this.emit({ level: 'warn', kind: 'client-retry', message: `${agg.client} got through to ${agg.route}${times}`, method: agg.route, ...(agg.subject ? { subject: agg.subject } : {}) })
  }

  /** Close the minute: loop delay, CPU, the CPU average, waiting client reports. */
  tick() {
    const m = this.cur
    const sample = this.opts.loopDelay?.()
    if (sample) {
      m.loopP99Ms = Math.round(sample.p99Ms)
      m.loopMaxMs = Math.round(sample.maxMs)
    } else if (this.loop) {
      m.loopP99Ms = Math.round(this.loop.percentile(99) / 1e6)
      m.loopMaxMs = Math.round(this.loop.max / 1e6)
      this.loop.reset()
    }
    const s = this.stat()
    const share = s && this.lastStat ? cpuShare(this.lastStat, s) : undefined
    if (s) this.lastStat = s
    if (share) {
      m.userSysPct = Math.round(share.userSysPct * 10) / 10
      m.stealPct = Math.round(share.stealPct * 10) / 10
    }
    let mem: MemorySample | undefined
    try {
      mem = this.opts.memory ? this.opts.memory() : memorySample()
    } catch (e) {
      dropped('No memory figures this minute', e)
    }
    if (mem) Object.assign(m, mem)
    this.done.push(m)
    if (this.done.length > MINUTES) this.done.shift()
    this.cur = blank(this.clock())
    if (m.loopMaxMs !== undefined && m.loopMaxMs > this.t.loopMaxMs) {
      const booting = Date.parse(m.at) < this.startedAt + BOOT_GRACE_MS
      this.stall('loop', `the event loop was blocked for ${secs(m.loopMaxMs)} (p99 ${m.loopP99Ms}ms)${booting ? ' while the service was starting' : ''}`, {}, !booting)
    }
    if (m.stealPct !== undefined && m.stealPct > this.t.stealPct) this.stall('steal', `the host took ${m.stealPct}% of the CPU over a minute (busy ${m.userSysPct}%)`)
    const window = this.done.slice(-this.t.cpuWindowMin).map((x) => x.userSysPct)
    if (window.length === this.t.cpuWindowMin && window.every((x) => x !== undefined)) {
      const avg = window.reduce((a, b) => a + b!, 0) / window.length
      if (avg > this.t.cpuAvgPct) this.stall('cpu', `CPU averaged ${avg.toFixed(1)}% busy over ${this.t.cpuWindowMin} minutes, near the shared-CPU baseline (6.25%)`)
    }
    if (mem && mem.heapLimitMb > 0 && (100 * mem.heapUsedMb) / mem.heapLimitMb > this.t.heapPct) {
      this.stall('memory', `the heap used ${mem.heapUsedMb} MB of its ${mem.heapLimitMb} MB limit (RSS ${mem.rssMb} MB)`, {}, false)
    }
    for (const key of [...this.clients.keys()]) this.flushClient(key)
    try {
      this.opts.onMinute?.(m)
    } catch (e) {
      dropped('a health minute listener that threw', e)
    }
  }

  /** Finished minutes, oldest first, and the one in progress. */
  minutes(): HealthMinute[] {
    return [...this.done]
  }
  current(): HealthMinute {
    return { ...this.cur }
  }
  /** Stall and client-retry events this process wrote, newest first. */
  recent(): HealthEvent[] {
    return [...this.recentEvents].reverse()
  }

  private stall(signal: Signal, message: string, extra: { subject?: string; method?: string } = {}, tell = true) {
    if (!this.signals.allow(signal)) {
      this.suppressed.set(signal, (this.suppressed.get(signal) ?? 0) + 1)
      return
    }
    const more = this.suppressed.get(signal)
    this.suppressed.delete(signal)
    const text = `${message}${more ? ` (and ${more} more since the last report)` : ''}`
    this.emit({ level: 'warn', kind: 'stall', message: `${signal}: ${text}`, ...extra })
    // The CPU average is a budget warning, not a stall anyone felt: logged, not sent.
    if (tell && signal !== 'cpu' && this.opts.alert && this.alertDue()) this.opts.alert(text)
  }

  /** At most one note an hour, counting notes sent before a restart. */
  private alertDue(): boolean {
    const now = this.clock()
    if (this.lastAlertAt !== undefined && now - this.lastAlertAt < ALERT_GAP_MS && now >= this.lastAlertAt) return false
    this.lastAlertAt = now
    try {
      this.opts.lastAlert?.write(now)
    } catch (e) {
      dropped('saving the last health alert time', e)
    }
    return true
  }

  private emit(ev: HealthEvent) {
    const e = { ...ev, createdAt: new Date(this.clock()).toISOString() }
    this.recentEvents.push(e)
    if (this.recentEvents.length > RECENT) this.recentEvents.shift()
    try {
      this.opts.event(ev)
    } catch (e) {
      dropped('a health event listener that threw', e)
    }
  }

  private stat() {
    try {
      const text = this.opts.readStat ? this.opts.readStat() : process.platform === 'linux' ? fs.readFileSync('/proc/stat', 'utf8') : undefined
      return text ? parseProcStat(text) : undefined
    } catch {
      return undefined
    }
  }
}

/** What a running service last said about itself, in RunMarker's file. */
export interface RunMarkerState {
  pid: number
  version?: string
  startedAt: string
  lastAt: string
  rssMb?: number
  heapUsedMb?: number
  heapLimitMb?: number
}

/**
 * A file that says the service is running, removed when it stops on purpose (a deploy's SIGTERM).
 * Found at the next start, it means the last process died without stopping: an abort (exit 134, the
 * V8 heap ran out), a kill or a power loss, none of which can log anything themselves. It keeps the
 * last minute's memory, so the ops event can say whether memory was the likely cause.
 */
export class RunMarker {
  private file: string
  private state?: RunMarkerState
  private clock: () => number
  constructor(file: string, clock: () => number = Date.now) {
    this.file = file
    this.clock = clock
  }

  /** The marker an earlier process left behind, if any (then removed), and a fresh one for this one. */
  start(version?: string): RunMarkerState | undefined {
    let prior: RunMarkerState | undefined
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (v && typeof v.startedAt === 'string') prior = v
    } catch (e) {
      dropped('None, or unreadable: nothing to report', e)
    }
    const at = new Date(this.clock()).toISOString()
    this.state = { pid: process.pid, ...(version ? { version } : {}), startedAt: at, lastAt: at }
    this.write()
    return prior
  }

  /** A minute closed: keep its time and memory. */
  beat(m: Partial<MemorySample>) {
    if (!this.state) return
    this.state.lastAt = new Date(this.clock()).toISOString()
    if (m.rssMb !== undefined) this.state.rssMb = m.rssMb
    if (m.heapUsedMb !== undefined) this.state.heapUsedMb = m.heapUsedMb
    if (m.heapLimitMb !== undefined) this.state.heapLimitMb = m.heapLimitMb
    this.write()
  }

  /** Stopping on purpose: no marker, so the next start doesn't call it a crash. */
  clear() {
    this.state = undefined
    try {
      fs.rmSync(this.file, { force: true })
    } catch (e) {
      dropped("removing the health state file on stop", e)
    }
  }

  private write() {
    writeFileAtomicQuiet(this.file, JSON.stringify(this.state))
  }
}

/** The ops message for a process that ended without stopping (RunMarker.start's result). */
export function uncleanExitMessage(prior: RunMarkerState): string {
  const mem = prior.heapUsedMb !== undefined && prior.heapLimitMb ? `; its last minute had the heap at ${prior.heapUsedMb} of ${prior.heapLimitMb} MB, RSS ${prior.rssMb ?? '?'} MB` : ''
  const nearLimit = prior.heapUsedMb !== undefined && prior.heapLimitMb && prior.heapUsedMb / prior.heapLimitMb > 0.8 ? ', likely out of memory' : ''
  return `the previous process${prior.version ? ` (${prior.version})` : ''}, up since ${prior.startedAt}, ended without stopping after ${prior.lastAt}${mem}: a crash, abort or kill${nearLimit}`
}
