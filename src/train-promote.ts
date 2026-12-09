// Use a checkpoint for its agent (Training, src/training.ts): the only way a tuned model reaches production.
//
// The owner's click is their yes; the holdout gate is the check. The gate runs the agent's gated cases and
// its held-out cases (evals.ts gateCases) once on the agent's current model and once on the checkpoint, each
// in scratch forks. The agent switches to the checkpoint only when it passes at least as many trials as the
// current model; otherwise the agent's model stays. The answer goes on the checkpoint record either way.
//
// The checkpoint runs on the owner's own Tinker server (custom-endpoints.ts): the checkpoint's id is added to
// that server's models when it isn't there yet.

import type { Promotion } from './training.ts'

export type Tally = { passed: number; trials: number }

/** Trials passed, of all, from a run's results. */
export const tally = (results: { value: { passed?: unknown } }[]): Tally => ({ passed: results.filter((r) => r.value.passed === true).length, trials: results.length })

/** Whether the checkpoint may replace the agent's model: a finished gate where it passes at least as large a share as the current model. */
export function promotes(candidate: Tally, current: Tally): boolean {
  if (!candidate.trials || !current.trials) return false
  return candidate.passed * current.trials >= current.passed * candidate.trials
}

/** The owner's Tinker server, among their own servers: the one at Tinker's address. */
export const isTinkerServer = (baseUrl: string) => {
  try {
    return new URL(baseUrl).hostname === 'tinker.thinkingmachines.dev'
  } catch {
    return false
  }
}

export interface PromoteDeps {
  /** The checkpoint's provider on the owner's Tinker server, adding the id to it when missing. Throws a sentence when there's no Tinker server. */
  provider: (sampler: string) => Promise<string>
  /** The agent's model now, as provider/model. */
  currentModel: () => Promise<string>
  /** One gate run on a model; its URI and results. Throws when there are no cases. */
  gate: (model: string) => Promise<{ uri: string; status: string; results: { value: { passed?: unknown } }[] }>
  /** Switch the agent to a model. */
  setModel: (provider: string, model: string) => Promise<void>
  /** Write the promotion on the checkpoint. */
  record: (p: Promotion) => Promise<void>
  now?: () => string
}

/** Run the gate and switch the agent if the checkpoint holds up. Records `checking` first, then the answer. */
export async function promote(sampler: string, deps: PromoteDeps): Promise<Promotion> {
  const at = deps.now ?? (() => new Date().toISOString())
  let p: Promotion = { status: 'checking', at: at() }
  await deps.record(p)
  try {
    const provider = await deps.provider(sampler)
    const to = `${provider}/${sampler}`
    const from = await deps.currentModel()
    p = { ...p, from, to }
    await deps.record(p)
    const current = await deps.gate(from)
    const candidate = await deps.gate(to)
    const runs = [current.uri, candidate.uri]
    if (current.status !== 'completed' || candidate.status !== 'completed') throw new Error('a gate run didn’t finish; try again')
    const c = tally(candidate.results)
    const k = tally(current.results)
    const use = promotes(c, k)
    if (use) await deps.setModel(provider, sampler)
    p = { status: use ? 'used' : 'kept', from, to, candidate: c, current: k, runs, at: at() }
  } catch (e) {
    p = { ...p, status: 'failed', error: (e instanceof Error ? e.message : String(e)).slice(0, 300), at: at() }
  }
  await deps.record(p)
  return p
}
