// Runs going right now, kept in host.sqlite (kv namespace `openRuns`) so a restart can pick every one of them up on its
// own (Cameron, 2026-12-12: "this should always restart"). A chat send's run already has its chat intent; this covers
// the rest that end in the owner's thread: runs a task's result, a Space or Discord woke, and runs Continue or Retry
// started. A run notes itself when it starts and drops its note when it ends in any way but the service stopping.
//
// The next process resumes each noted thread the way Continue would (closeInterrupted, then the ordinary turn loop), as
// long as the thread still has something to pick up. Only unclean stops count toward the cap: a deploy marks every note
// `clean` (interruptRuns), a crash can't. A run cut off by MAX_AUTO_RESUMES crashes in a row is left for the owner's
// Continue, so a run that takes the service down doesn't do it forever.

export const OPEN_RUNS_NS = 'openRuns'

/** Unclean stops in a row after which a run is left for the owner's Continue. */
export const MAX_AUTO_RESUMES = 3

export interface OpenRun {
  agent: string
  thread: string
  /** The caller the run went as: its DID and how it called (the owner's session, a token, an app). */
  caller: { did: string; via: 'session' | 'token' | 'app' }
  approval: string
  via: string
  from?: { did: string; via: string; place?: string; guest?: string }
  computer?: string
  cwd?: string
  /** Unclean stops in a row that cut this run off and were resumed automatically. */
  resumes: number
  /** The last process stopped on purpose (a deploy): this cut-off doesn't count toward the cap. */
  clean?: boolean
  /** This go of the run: only it drops the note when it ends. */
  id: string
  /**
   * The run id clients follow (getRun). The next process picks the run up under it, so an app following the run
   * across a deploy finds it going on rather than gone (Cameron's Android app, 2026-12-14: a stale spinner, then
   * "Reply failed", for a run that resumed).
   */
  run?: string
  /** How many events the run had when its process stopped: the picked-up run's numbering goes on from there. */
  seq?: number
  startedAt: string
}

/** How many unclean stops in a row the next go of this run will have behind it. */
export function nextResumes(prior: Pick<OpenRun, 'resumes' | 'clean'> | undefined): number {
  if (!prior) return 0
  return prior.resumes + (prior.clean ? 0 : 1)
}

export type PickUp =
  | { do: 'resume'; resumes: number }
  /** Not this sweep's to do now: a chat intent (recoverChat), or a run already going here. Try again later. */
  | { do: 'wait' }
  /** Nothing to do: drop the note. `capped` when it was left for the owner's Continue. */
  | { do: 'drop'; why: string; capped?: boolean }

/** What the boot sweep does with one noted run, given the thread as the new process sees it. */
export function pickUpDecision(
  rec: OpenRun,
  t: { agentExists: boolean; busy: boolean; chatIntent: boolean; driver: 'machine' | 'task' | 'subagent' | 'chat'; parked: boolean; resumable: boolean },
): PickUp {
  if (!t.agentExists) return { do: 'drop', why: 'the agent is gone' }
  if (t.busy || t.chatIntent) return { do: 'wait' }
  if (t.driver !== 'chat') return { do: 'drop', why: `its ${t.driver} carries it on` }
  if (t.parked) return { do: 'drop', why: 'it waits on the owner’s answer' }
  if (!t.resumable) return { do: 'drop', why: 'nothing left to pick up' }
  const resumes = nextResumes(rec)
  if (resumes > MAX_AUTO_RESUMES) return { do: 'drop', why: `cut off by ${resumes} crashes in a row`, capped: true }
  return { do: 'resume', resumes }
}
