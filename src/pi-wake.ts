// A finished task's result wakes the thread that started it with a service-side run (docs/agents.md).
// The web chat watches for that while idle; pi must too, or the agent's answer only turns up when the
// owner next types. The watcher asks the service now and then whether a run is answering in pi's
// thread (often while tasks are out, slowly otherwise), follows it to the end and shows its reply.

import type { RunStatus } from './client.ts'

export interface ThreadActivity {
  /** Tasks started in the thread whose results haven't come back. */
  pending: number
  /** The service-side run answering in the thread now, or ''. */
  run: string
  /** The thread's latest run the service still keeps, running or ended, or '' (services before 2026-11-30 omit it). */
  last?: string
  /** A Slow turn waiting for spare compute at Sail (src/speed.ts): the service's words, with no timer. */
  waiting?: { label: string; tag: string }
}

export interface WakeWatcherDeps {
  /** The thread to watch, if pi has one yet. */
  thread: () => string | undefined
  /**
   * A thread pi resumed rather than started: the run that last ended in it before the first check
   * is old (its answer was given before this session), so it isn't shown.
   */
  resumed?: string
  activity: (thread: string) => Promise<ThreadActivity>
  getRun: (run: string, since: number) => Promise<RunStatus>
  /** False while pi runs a turn of its own: its runs aren't service-side, and a new one can't start then. */
  idle: () => boolean
  /** Show what the run answered. Called once per run, with the run's last text ('' for none). */
  show: (text: string, status: RunStatus) => void
  /** A Slow turn started or stopped waiting at Sail: show its words (one line, no timer), or clear them (undefined). */
  waiting?: (w: { label: string; tag: string } | undefined) => void
  /** How long to wait between checks while tasks are out (default 3 s). */
  fastMs?: number
  /** Between checks otherwise (default 30 s). */
  slowMs?: number
  /** Between polls of a run being followed (default 1 s). */
  runPollMs?: number
  /** The longest wait after failures (default 60 s). */
  maxBackoffMs?: number
}

/** The reply a run ended with: its last text event. */
export function runReply(events: RunStatus['events'], text = ''): string {
  for (const ev of events) if (ev.type === 'text') text = ev.text
  return text
}

export class WakeWatcher {
  private readonly d: WakeWatcherDeps
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = true
  private checking = false
  private failures = 0
  private pending = 0
  private baselined = false
  /** The waiting line is up. */
  private waitingShown = false
  /** Runs already shown, or being followed (here or by a send waiting on a busy thread). */
  private readonly claimed = new Set<string>()

  constructor(deps: WakeWatcherDeps) {
    this.d = deps
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.schedule(this.d.fastMs ?? 3000)
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Check soon: a turn just ended, and may have started a task. */
  kick() {
    if (this.stopped) return
    this.pending = Math.max(this.pending, 1)
    this.schedule(this.d.fastMs ?? 3000)
  }

  /**
   * Claim a run for showing. False if it was already claimed: someone else shows it. A send that
   * waited for a busy thread claims the run it waited on, so its answer isn't shown twice.
   */
  claim(run: string): boolean {
    if (!run || this.claimed.has(run)) return false
    // Never forgotten: the thread's latest run is reported until another starts, and must not show twice.
    this.claimed.add(run)
    return true
  }

  private schedule(ms: number) {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.check(), ms)
    this.timer.unref?.()
  }

  private nextDelay() {
    // A Slow turn waiting: looked at often, so its reply follows soon after Sail's answer.
    const base = this.pending > 0 || this.waitingShown ? (this.d.fastMs ?? 3000) : (this.d.slowMs ?? 30_000)
    if (!this.failures) return base
    return Math.min(this.d.maxBackoffMs ?? 60_000, base * 2 ** Math.min(this.failures, 6))
  }

  /** One check: is a run answering in the thread? Follow it and show its reply. Exposed for tests. */
  async check(): Promise<void> {
    if (this.stopped || this.checking) return
    this.checking = true
    try {
      const thread = this.d.thread()
      if (!thread || !this.d.idle()) return
      const act = await this.d.activity(thread)
      this.pending = act.pending
      this.failures = 0
      if (!!act.waiting !== this.waitingShown) {
        this.waitingShown = !!act.waiting
        this.d.waiting?.(act.waiting)
      }
      if (!this.baselined) {
        this.baselined = true
        if (thread === this.d.resumed && act.last && act.last !== act.run) this.claim(act.last)
      }
      // The running run, or one that started and ended between two checks.
      const run = act.run || act.last || ''
      if (this.claim(run)) await this.follow(run)
    } catch {
      this.failures++
    } finally {
      this.checking = false
      this.schedule(this.nextDelay())
    }
  }

  private async follow(run: string) {
    let since = 0
    let text = ''
    let errors = 0
    for (;;) {
      if (this.stopped) return
      let st: RunStatus
      try {
        st = await this.d.getRun(run, since)
        errors = 0
      } catch (e) {
        // A run that can't be read for a while (the service restarting, say) isn't shown; give it back.
        if (++errors >= 5) {
          this.claimed.delete(run)
          throw e
        }
        await new Promise((r) => setTimeout(r, (this.d.runPollMs ?? 1000) * errors))
        continue
      }
      text = runReply(st.events, text)
      since = st.next
      if (st.status !== 'running') {
        // A run woken by a task may itself start or finish tasks: check again soon.
        this.pending = Math.max(this.pending, 1)
        if (!this.stopped) this.d.show(text, st)
        return
      }
      await new Promise((r) => setTimeout(r, this.d.runPollMs ?? 1000))
    }
  }
}
