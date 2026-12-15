// The one way a test waits for something: poll until it holds, by time, not by a count of tries. A count of tries
// is a guess at how fast the machine is; on Tangled CI's runner, which runs everything slower than a workstation,
// those guesses ran out every few runs (2026-12-14/15). The deadline is scaled by LANGUID_TEST_TIME_SCALE
// (scripts/ci-check.sh sets it), so a wait sized for a workstation still holds there.
// lint-ratchet's languid/pollLoop refuses hand-rolled polling loops in test/: use waitFor.

/** How much longer than on a workstation waits may take here. */
export const TIME_SCALE = Math.max(1, Number(process.env.LANGUID_TEST_TIME_SCALE) || 1)

/** `ms` scaled for this machine: for a test's own `timeout` or a fixed wait. */
export const scaled = (ms: number) => Math.round(ms * TIME_SCALE)

export interface WaitOptions {
  /** What's being waited for, for the error when it never comes. */
  label: string
  /** On a workstation; scaled by LANGUID_TEST_TIME_SCALE. Default 30 s. */
  timeoutMs?: number
  /** Between tries. Default 50 ms. */
  everyMs?: number
}

/**
 * Calls `check` until it returns something truthy, and returns that. A check that throws is tried again (the
 * service may be restarting); the last error is in the timeout's message, and so is the last value it returned.
 */
/** What a truthy check returned: its type without the falsy cases. */
export type Truthy<T> = Exclude<T, false | 0 | '' | null | undefined>

export async function waitFor<T>(check: () => T | Promise<T>, o: WaitOptions): Promise<Truthy<T>> {
  const timeout = scaled(o.timeoutMs ?? 30_000)
  const deadline = Date.now() + timeout
  let last: unknown
  let error: unknown
  for (;;) {
    try {
      const v = await check()
      if (v) return v as Truthy<T>
      last = v
      error = undefined
    } catch (e) {
      error = e
    }
    if (Date.now() >= deadline) break
    await sleep(o.everyMs ?? 50)
  }
  const said = error !== undefined ? `last error: ${error instanceof Error ? error.message : String(error)}` : `last: ${describe(last)}`
  throw new Error(`timed out after ${(timeout / 1000).toFixed(0)}s waiting for ${o.label} (${said})`)
}

/** Keeps this thread busy for `ms`, blocking the event loop (a stall to measure, not a wait). */
export function burnCpu(ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) void 0
}

/** A fixed pause (pacing, not waiting for a condition: that's waitFor). */
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function describe(v: unknown): string {
  try {
    const s = JSON.stringify(v)
    return s === undefined ? String(v) : s.length > 300 ? `${s.slice(0, 300)}…` : s
  } catch {
    return String(v)
  }
}
