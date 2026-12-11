// Where a blocked event loop spent its time (2026-11-27). The stall signals in src/health.ts say the
// loop was blocked for 14s, but not by what, and the stall is over before anyone can attach a
// profiler. So the service keeps a cheap CPU profile running (one sample every 50 ms, under 0.5% of a core) in one-minute
// windows. At the end of each window it looks for a busy stretch of a second or more; when there is
// one it reports the functions that took the time (an ops event of kind "stall") and keeps the
// profile in the service's home (the newest few) for scripts/cpuprofile-top.ts or Chrome DevTools.
// Windows with no long stretch are thrown away. Function names and source lines only, never data.

import fs from 'node:fs'
import { Session } from 'node:inspector/promises'
import path from 'node:path'

export interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]
  samples: number[]
  timeDeltas: number[]
}

export interface BusyStretch {
  ms: number
  /** Self time by function, most first. */
  self: [string, number][]
  /** The outermost frames from the app's own source, most first. */
  app: [string, number][]
}


/** Busy stretches of at least `minMs` in a profile, longest first. */
export function busyStretches(p: CpuProfile, minMs: number): BusyStretch[] {
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const name = (id: number) => {
    const f = byId.get(id)!.callFrame
    const file = f.url.replace(/^.*\/(src|node_modules)\//, '$1/')
    return file ? `${f.functionName || '(anonymous)'} ${file}:${f.lineNumber + 1}` : f.functionName || '(anonymous)'
  }
  const runs: { id: number; ms: number }[][] = []
  let cur: { id: number; ms: number }[] | undefined
  p.samples.forEach((id, i) => {
    // Only (idle) ends a stretch: (program) and (garbage collector) are the VM working, and a sync
    // native call (fs, sqlite) shows up as (program) too.
    if ((byId.get(id)?.callFrame.functionName ?? '(idle)') === '(idle)') {
      if (cur) runs.push(cur)
      cur = undefined
      return
    }
    ;(cur ??= []).push({ id, ms: (p.timeDeltas[i + 1] ?? 0) / 1000 })
  })
  if (cur) runs.push(cur)
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]): [string, number] => [k, Math.round(v)])
  const out: BusyStretch[] = []
  for (const r of runs) {
    const ms = r.reduce((a, x) => a + x.ms, 0)
    if (ms < minMs) continue
    const self = new Map<string, number>()
    const app = new Map<string, number>()
    for (const x of r) {
      self.set(name(x.id), (self.get(name(x.id)) ?? 0) + x.ms)
      const frames: number[] = []
      for (let y: number | undefined = x.id; y !== undefined; y = parent.get(y)) if (byId.get(y)!.callFrame.url.includes('/src/')) frames.push(y)
      const outer = frames.reverse().slice(0, 3).map(name).join(' > ') || '(none)'
      app.set(outer, (app.get(outer) ?? 0) + x.ms)
    }
    out.push({ ms: Math.round(ms), self: top(self), app: top(app) })
  }
  return out.sort((a, b) => b.ms - a.ms)
}

/** One line for the ops log. */
export function describeStretch(s: BusyStretch): string {
  const list = (xs: [string, number][]) => xs.slice(0, 3).map(([k, v]) => `${k} ${v}ms`).join('; ')
  return `the event loop was busy for ${(s.ms / 1000).toFixed(1)}s: ${list(s.self)} (from ${list(s.app)})`
}

export interface StallProfilerOptions {
  dir: string
  report: (message: string) => void
  log: (line: string) => void
  minMs?: number
  windowMs?: number
  /** Sampling interval in microseconds. */
  intervalUs?: number
  keep?: number
}

export class StallProfiler {
  private session?: Session
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false
  private readonly opts: StallProfilerOptions
  constructor(opts: StallProfilerOptions) {
    this.opts = opts
  }

  async start(): Promise<void> {
    const s = new Session()
    s.connect()
    this.session = s
    await s.post('Profiler.enable')
    await s.post('Profiler.setSamplingInterval', { interval: this.opts.intervalUs ?? 50_000 })
    await s.post('Profiler.start')
    this.schedule()
  }

  private schedule() {
    if (this.stopped) return
    this.timer = setTimeout(() => void this.cycle(), this.opts.windowMs ?? 60_000)
    this.timer.unref?.()
  }

  private async cycle() {
    const s = this.session
    if (!s || this.stopped) return
    try {
      const { profile } = (await s.post('Profiler.stop')) as { profile: CpuProfile }
      await s.post('Profiler.start')
      const long = busyStretches(profile, this.opts.minMs ?? 1000)
      if (long.length) {
        const file = this.save(profile)
        this.opts.report(`${describeStretch(long[0])}${file ? ` (profile ${path.basename(file)})` : ''}`)
      }
    } catch (e) {
      this.opts.log(`stall profile: ${e instanceof Error ? e.message : e}`)
    }
    this.schedule()
  }

  private save(profile: CpuProfile): string | undefined {
    try {
      const file = path.join(this.opts.dir, `stall-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`)
      fs.writeFileSync(file, JSON.stringify(profile), { mode: 0o600 })
      const old = fs.readdirSync(this.opts.dir).filter((f) => /^stall-.*\.cpuprofile$/.test(f)).sort().reverse().slice(this.opts.keep ?? 3)
      for (const f of old) fs.rmSync(path.join(this.opts.dir, f), { force: true })
      return file
    } catch (e) {
      this.opts.log(`stall profile not saved: ${e instanceof Error ? e.message : e}`)
      return undefined
    }
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    void this.session?.post('Profiler.stop').catch((e) => console.warn(`stall-profile: Profiler.stop failed: ${e instanceof Error ? e.message : e}`))
    this.session?.disconnect()
    this.session = undefined
  }
}
