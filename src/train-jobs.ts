// Training jobs that outlive a restart (Cameron's project deploys many times an hour): generating an agent's episodes
// and validating its checks run in the background, and their state is kept in state.json beside the other queued
// work. After a restart, a job that spends nothing (generating: no model calls) starts again; one that spends credit
// (validating calls the judge) is marked failed and waits for the owner to run it again.

export type TrainJobKind = 'generate' | 'checks' | 'dataset'

export interface TrainJobState {
  id: string
  kind: TrainJobKind
  /** The agent's name, and its owner's DID: whose job it is, and who it runs as. */
  agent: string
  owner: string
  /** The call's own input, to start it again. */
  input: Record<string, unknown>
  status: 'running' | 'done' | 'failed'
  progress?: string
  result?: unknown
  error?: string
  /** How many times a restart started it again. */
  restarts?: number
  startedAt: string
  endedAt?: string
  /** In memory only: when its progress was last saved. */
  savedAt?: number
}

/** Kinds that cost nothing to run again: no model or judge calls. */
export const FREE_KINDS: ReadonlySet<TrainJobKind> = new Set(['generate', 'dataset'])
/** A job a restart started this many times is failed instead (something in it keeps taking the service down). */
export const MAX_RESTARTS = 3
/** Finished jobs are kept this long, for getJob. */
export const KEEP_MS = 86_400_000

/**
 * What a restart does with each job left running: start again (free kinds, under MAX_RESTARTS), or fail with a reason.
 * Finished jobs older than KEEP_MS are dropped.
 */
export function afterRestart(jobs: Record<string, TrainJobState>, now = Date.now()): { keep: Record<string, TrainJobState>; resume: TrainJobState[] } {
  const keep: Record<string, TrainJobState> = {}
  const resume: TrainJobState[] = []
  for (const [id, j] of Object.entries(jobs)) {
    if (j.status !== 'running') {
      if (now - Date.parse(j.endedAt ?? j.startedAt) < KEEP_MS) keep[id] = j
      continue
    }
    if (FREE_KINDS.has(j.kind) && (j.restarts ?? 0) < MAX_RESTARTS) {
      const again = { ...j, restarts: (j.restarts ?? 0) + 1, progress: 'starting again after a restart' }
      keep[id] = again
      resume.push(again)
    } else {
      keep[id] = { ...j, status: 'failed', error: FREE_KINDS.has(j.kind) ? `stopped by ${MAX_RESTARTS} restarts: run it again` : 'stopped by a restart; it calls the judge, so run it again yourself', endedAt: new Date(now).toISOString() }
    }
  }
  return { keep, resume }
}
