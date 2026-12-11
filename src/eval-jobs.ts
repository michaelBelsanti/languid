// Checkpoint evaluations that outlive any restart (Cameron, 2026-12-10: "why did rl1 stop on restart? single thing
// about language needs to be robust to any kind of restart and operating asynchronously"). An evaluation is a job: its
// request (which checkpoints, whether the current model too, trials, the cap), what it has spent, what is left, and
// the progress of the model it is scoring down to each replay, kept in a file of its own under the service's home on
// its volume, written as it goes. After a restart every unfinished job resumes where it stopped, under its own cap,
// never paying for a replay twice. Only an owner's Evaluate makes a job (nothing starts on its own); a job never adds
// to its request (a paid baseline it didn't ask for).

import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from './durable.ts'
import { home } from './state.ts'
import type { ScoreProgress } from './train-eval.ts'

/** What an evaluation scores next: the agent's current model, or a checkpoint by its step. */
export type EvalTarget = 'current' | number

export interface EvalJob {
  id: string
  /** The run's owner (who asked), its key and agent. */
  owner: string
  key: string
  agent: string
  /** The owner's request, as made: nothing is added to it on a resume. */
  request: { steps?: number[]; current: boolean; force?: boolean; trials: number; maxCost: number }
  /** Spent on targets already finished, in US dollars. */
  spent: number
  /** Targets still to score, in order. */
  queue: EvalTarget[]
  /** The target being scored, and how far it got. */
  progress?: { target: EvalTarget; model: string } & ScoreProgress
  /** How many times it came back from a stop that wasn't clean (a crash, an out-of-memory kill): what MAX_RESUMES caps. */
  resumed?: number
  /** It was going when the service stopped cleanly (a deploy): its next resume isn't counted against MAX_RESUMES. */
  cleanStop?: boolean
  /** An agent's baseline (training.ts Baseline), not a run's: its key is `baseline:<agent>`. */
  baseline?: boolean
  /** Score on everything held out, not the fixed sample the baseline is on (its scores then don't compare). */
  full?: boolean
  startedAt: string
  updatedAt: string
}

/**
 * A job that comes back this many times from an unclean stop without finishing is ended (something in it keeps taking
 * the service down). Deploys, which stop the service cleanly many times an hour, aren't counted.
 */
export const MAX_RESUMES = 10

/** What the rows of a job ended at MAX_RESUMES say: a real error, never "stopped by a restart". */
export const tooManyResumes = (j: Pick<EvalJob, 'resumed'>) => `the evaluation kept stopping the service (${j.resumed ?? MAX_RESUMES} tries); evaluate again`

const dir = () => path.join(home(), 'eval-jobs')
const fileOf = (id: string) => path.join(dir(), `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)

/** Keep a job (atomically: a crash leaves the old file or the new one, never half of one). */
export function saveJob(job: EvalJob): void {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 })
  writeFileAtomic(fileOf(job.id), JSON.stringify({ ...job, updatedAt: new Date().toISOString() }))
}

/** A job is over (done, or failed for its own reasons): its file goes. */
export function endJob(id: string): void {
  try {
    fs.rmSync(fileOf(id), { force: true })
  } catch (e) {
    console.error(`eval job ${id} not removed: ${e instanceof Error ? e.message : e}`)
  }
}

/** Every unfinished job on this service: what a boot resumes. A file that doesn't read is reported and left alone. */
export function unfinishedJobs(): EvalJob[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir()).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const out: EvalJob[] = []
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir(), n), 'utf8')) as EvalJob
      if (j && typeof j.id === 'string' && typeof j.key === 'string' && Array.isArray(j.queue)) out.push(j)
    } catch (e) {
      console.error(`eval job ${n} unreadable: ${e instanceof Error ? e.message : e}`)
    }
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

/** A new job for an owner's Evaluate: the current model first when asked, then each checkpoint. */
export function newJob(o: { id: string; owner: string; key: string; agent: string; request: EvalJob['request']; steps: number[]; scoreCurrent: boolean }): EvalJob {
  const at = new Date().toISOString()
  return { id: o.id, owner: o.owner, key: o.key, agent: o.agent, request: o.request, spent: 0, queue: [...(o.scoreCurrent ? ['current' as const] : []), ...o.steps], startedAt: at, updatedAt: at }
}

/** Count a resume against MAX_RESUMES unless the stop before it was clean. */
export function countResume(job: EvalJob): void {
  if (!job.cleanStop) job.resumed = (job.resumed ?? 0) + 1
  delete job.cleanStop
}
