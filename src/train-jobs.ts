// Training jobs that outlive a restart (Cameron's project deploys many times an hour; 2026-12-10: "single thing about
// language needs to be robust to any kind of restart"): generating an agent's episodes, building a run's data and
// validating its checks run in the background, and their state is kept in state.json beside the other queued work.
// After a restart every job left running starts again on its own: a generation from its cursor (server.ts), the others
// from the start (a validation is the owner's own request, so its judge calls are too).

/** feedback: a 👎 becoming a case (src/feedback-cases.ts). */
export type TrainJobKind = 'generate' | 'checks' | 'dataset' | 'examine' | 'reply' | 'feedback' | 'order'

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
  /** How many times it was started again after an unclean stop (a crash): what MAX_RESTARTS caps. */
  restarts?: number
  /** It was going when the service stopped cleanly (a deploy): its next start isn't counted against MAX_RESTARTS. */
  cleanStop?: boolean
  startedAt: string
  endedAt?: string
  /** In memory only: when its progress was last saved. */
  savedAt?: number
}

/**
 * A job started again this many times after unclean stops is failed instead (something in it keeps taking the
 * service down). Deploys, which stop the service cleanly many times an hour, aren't counted.
 */
export const MAX_RESTARTS = 10
/** Finished jobs are kept this long, for getJob. */
export const KEEP_MS = 86_400_000

/**
 * What a restart does with each job left running: start again (under MAX_RESTARTS), or fail with a reason.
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
    const { cleanStop, ...rest } = j
    if (cleanStop || (j.restarts ?? 0) < MAX_RESTARTS) {
      const again = { ...rest, restarts: (j.restarts ?? 0) + (cleanStop ? 0 : 1), progress: 'resuming after a restart' }
      keep[id] = again
      resume.push(again)
    } else {
      keep[id] = { ...rest, status: 'failed', error: `it kept stopping the service (${MAX_RESTARTS} tries): run it again`, endedAt: new Date(now).toISOString() }
    }
  }
  return { keep, resume }
}
