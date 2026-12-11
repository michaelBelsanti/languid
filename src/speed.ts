// Fast and Slow (Cameron, 2026-12-11): how soon a turn gets its model. Fast runs now. Slow waits for spare compute
// (Sail Research's flex speed, src/flex-lane.ts), for less. The picker's Speed row shows these words; the service owns
// them, and the clients only render them. No timers: the expectation, never a countdown. Import-free, so pages and
// the harness can both load it.

export type Speed = 'fast' | 'slow'

/** Each speed's name and what to expect, from Sail's own service tiers (docs.sailresearch.com/service-tiers.md). */
export const SPEEDS_SHOWN: Record<Speed, { label: string; expect: string }> = {
  fast: { label: 'Fast', expect: 'Starts now' },
  slow: { label: 'Slow', expect: 'Starts within an hour' },
}

/** A slow turn waiting at Sail, as the thread shows it. */
export const WAITING_SHOWN = { label: 'Waiting for compute', tag: 'Slow' } as const

export const speedOf = (v: unknown): Speed | undefined => (v === 'fast' || v === 'slow' ? v : undefined)

/**
 * A step's latency (src/work.ts) from its speed: slow waits for spare compute (`whenever`), the one latency the flex
 * lane serves; fast runs now in a chat, and soon in a run nobody is watching (a routine).
 */
export const latencyOf = (speed: Speed, watched: boolean): 'now' | 'soon' | 'whenever' => (speed === 'slow' ? 'whenever' : watched ? 'now' : 'soon')
