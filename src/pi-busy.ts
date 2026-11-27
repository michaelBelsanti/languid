// pi records each message before the model call, and waits for that. The service keeps one writer per
// thread, so a message typed while a service-side run owns the thread (a finished task's result being
// answered, say) is refused with 409 ThreadBusy. Instead of dropping it, pi waits for that run to end
// and records the message then; the model's context comes from the service, so it includes that run.

import type { RunStatus } from './client.ts'

/** The run a ThreadBusy refusal names, if it names one ("a service-side run (<id>) is active …"). */
export function busyRun(e: unknown): string | undefined {
  const err = e as { status?: number; error?: string; message?: string } | undefined
  if (err?.status !== 409 || err.error !== 'ThreadBusy') return undefined
  return /service-side run \(([^)\s]+)\)/.exec(err.message ?? '')?.[1] ?? ''
}

export interface WaitHooks {
  getRun: (run: string, since: number) => Promise<RunStatus>
  /** Told once, when the first refusal comes. */
  onWait?: (run: string) => void
  /** The text the run answered with, once it ends. */
  onRunEnd?: (status: RunStatus, text: string) => void
  signal?: AbortSignal
  pollMs?: number
  /** How long to wait in all before giving up and throwing the last refusal. */
  maxMs?: number
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
    const stop = () => { clearTimeout(t); reject(new Error('aborted')) }
    signal?.addEventListener('abort', stop, { once: true })
  })

/**
 * Run `record`; while the service refuses it as ThreadBusy, wait for the named run to end (or, for a
 * refusal that names none, a short while) and try again. Any other error is thrown at once.
 */
export async function recordWhenFree<T>(record: () => Promise<T>, hooks: WaitHooks): Promise<T> {
  const pollMs = hooks.pollMs ?? 1000
  const until = Date.now() + (hooks.maxMs ?? 15 * 60_000)
  let told = false
  for (;;) {
    try {
      return await record()
    } catch (e) {
      const run = busyRun(e)
      if (run === undefined || Date.now() >= until) throw e
      if (!told) {
        told = true
        hooks.onWait?.(run)
      }
      if (!run) {
        await sleep(pollMs * 2, hooks.signal)
        continue
      }
      let since = 0
      let text = ''
      for (;;) {
        const st = await hooks.getRun(run, since)
        for (const ev of st.events) if (ev.type === 'text') text = ev.text
        since = st.next
        if (st.status !== 'running') {
          hooks.onRunEnd?.(st, text)
          break
        }
        if (Date.now() >= until) throw e
        await sleep(pollMs, hooks.signal)
      }
    }
  }
}
