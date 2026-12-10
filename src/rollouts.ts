// What happened inside a training run (Cameron, 2026-12-10: "how many evaluations is this? Can I see examples of
// what's happening inside the run?"): each step's rollouts, from any trainer. A trainer sends them with its points
// (ai.languid.train.log `rollouts`), or the service keeps them itself when the trainer scores through
// ai.languid.train.scoreReply with the run and step. They live as a private blob per step in the run's own space
// (src/training.ts addRollouts), listed on the run record; never public.
import crypto from 'node:crypto'

export interface Rollout {
  /** Stable per rollout: a resend of the same rollout replaces it. */
  id: string
  step: number
  /** Its group (GRPO: the rollouts of one case that are compared). */
  group?: string
  /** The case or episode it ran. */
  case?: string
  /** What it answered, clipped. */
  prompt?: string
  /** What the model said at the end. */
  reply: string
  calls?: { name: string; args?: unknown; result?: string; isError?: boolean }[]
  reward: number
  /** The reward's named parts. */
  components?: Record<string, number>
  checks?: { name: string; passed: boolean; flagged?: boolean }[]
}

/** Per step, at most this many rollouts are kept. */
export const ROLLOUTS_PER_STEP = 256
/** Steps whose rollouts the run lists (the newest). */
export const ROLLOUT_STEPS = 300

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * Rollouts from a trainer, checked and clipped. Each needs a whole step, a reply (it may be empty) and a reward;
 * anything else is optional. Throws a sentence naming the first bad one.
 */
export function parseRollouts(input: unknown): Rollout[] {
  if (!Array.isArray(input)) throw new Error('rollouts is a list')
  if (input.length > 2000) throw new Error('at most 2000 rollouts at a time')
  return input.map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>
    const step = o.step
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 0) throw new Error(`rollout ${i + 1}: step is a whole number`)
    const reward = num(o.reward)
    if (reward === undefined) throw new Error(`rollout ${i + 1}: reward is a number`)
    const reply = typeof o.reply === 'string' ? o.reply : typeof o.completion === 'string' ? o.completion : ''
    const calls = Array.isArray(o.calls)
      ? (o.calls as unknown[]).slice(0, 40).map((c) => {
          const k = (c ?? {}) as Record<string, unknown>
          const args = k.args === undefined ? undefined : JSON.stringify(k.args).length > 4000 ? JSON.stringify(k.args).slice(0, 4000) : k.args
          return { name: str(k.name, 100) ?? '?', ...(args !== undefined ? { args } : {}), ...(typeof k.result === 'string' ? { result: k.result.slice(0, 2000) } : {}), ...(k.isError === true ? { isError: true } : {}) }
        })
      : undefined
    const components = o.components && typeof o.components === 'object' ? Object.fromEntries(Object.entries(o.components as Record<string, unknown>).slice(0, 20).flatMap(([k, v]) => (num(v) !== undefined ? [[k.slice(0, 64), v as number]] : []))) : undefined
    const checks = Array.isArray(o.checks) ? (o.checks as unknown[]).slice(0, 40).flatMap((c) => { const k = (c ?? {}) as Record<string, unknown>; return typeof k.name === 'string' && typeof k.passed === 'boolean' ? [{ name: k.name.slice(0, 100), passed: k.passed, ...(k.flagged === true ? { flagged: true } : {}) }] : [] }) : undefined
    const r: Omit<Rollout, 'id'> = {
      step,
      ...(str(o.group, 200) ? { group: str(o.group, 200) } : {}),
      ...(str(o.case, 200) ? { case: str(o.case, 200) } : {}),
      ...(str(o.prompt, 4000) ? { prompt: str(o.prompt, 4000) } : {}),
      reply: reply.slice(0, 8000),
      ...(calls?.length ? { calls } : {}),
      reward,
      ...(components && Object.keys(components).length ? { components } : {}),
      ...(checks?.length ? { checks } : {}),
    }
    const id = str(o.id, 100) ?? crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16)
    return { id, ...r }
  })
}

export interface StepStats {
  step: number
  count: number
  /** Groups of two or more rollouts. */
  groups: number
  /** Groups whose rewards are all the same: nothing to learn from them. */
  flat: number
  mean: number
  best: number
  worst: number
}

export function stepStats(step: number, rs: Rollout[]): StepStats {
  const by = new Map<string, number[]>()
  for (const r of rs) if (r.group) by.set(r.group, [...(by.get(r.group) ?? []), r.reward])
  const groups = [...by.values()].filter((g) => g.length >= 2)
  const rewards = rs.map((r) => r.reward)
  return {
    step,
    count: rs.length,
    groups: groups.length,
    flat: groups.filter((g) => Math.max(...g) - Math.min(...g) < 1e-9).length,
    mean: rewards.length ? rewards.reduce((a, b) => a + b, 0) / rewards.length : 0,
    best: rewards.length ? Math.max(...rewards) : 0,
    worst: rewards.length ? Math.min(...rewards) : 0,
  }
}

/** A step's rollouts merged with more: by id, the newest kept, at most ROLLOUTS_PER_STEP. */
export function mergeRollouts(had: Rollout[], more: Rollout[]): Rollout[] {
  const by = new Map(had.map((r) => [r.id, r]))
  for (const r of more) by.set(r.id, r)
  return [...by.values()].slice(-ROLLOUTS_PER_STEP)
}

/** The run's rollouts in a line: "32 rollouts per step · 96 in all". */
export function rolloutsLine(steps: { count: number }[]): string | undefined {
  if (!steps.length) return undefined
  const total = steps.reduce((a, s) => a + s.count, 0)
  const counts = [...new Set(steps.map((s) => s.count))]
  const per = counts.length === 1 ? `${counts[0]}` : `${Math.min(...counts)}–${Math.max(...counts)}`
  return `${per} rollout${per === '1' ? '' : 's'} per step · ${total} in all`
}
