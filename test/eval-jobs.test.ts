// Evaluations survive any restart (Cameron, 2026-12-10: "single thing about language needs to be robust to any kind of
// restart and operating asynchronously"): a scoring killed mid-way resumes from its kept progress and finishes, and
// no replay it had finished runs (or is paid for) again.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scoreModel, type ScoreProgress } from '../src/train-eval.ts'
import type { Scores } from '../src/training.ts'

const set = {
  contexts: { c: { system: 's', tools: [] } },
  episodes: Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, kind: 'echo', source: { kind: 'generated-wake' as const }, channel: 'colibri' as const, context: 'c', messages: [{ role: 'user' as const, text: `wake ${i}` }], maxSends: 0, maxSteps: 6, holdout: true })),
}

test('a restart mid-evaluation: the job is kept on disk, resumes from its progress, completes, and never runs a finished replay again', async () => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-evaljobs-'))
  const ej = await import('../src/eval-jobs.ts')
  const trials = 2
  const expected = set.episodes.length * trials
  const job = ej.newJob({ id: 'run1-a', owner: 'did:plc:o', key: 'run1', agent: 'void', request: { current: false, trials, maxCost: 2 }, steps: [10], scoreCurrent: false })
  ej.saveJob(job)

  // The first process: every replay is a model call; after 9 of them, the process dies (calls never come back).
  const calls: string[] = []
  let evalsRun = 0
  const recorded: Scores[] = []
  const step = (die: number | undefined) => async (_ctx: unknown, messages: { text: string }[]) => {
    calls.push(messages[0].text)
    if (die !== undefined && calls.length > die) return new Promise<never>(() => undefined)
    return { text: 'ok', calls: [], costUsd: 0 }
  }
  const deps = (die: number | undefined, spend: { max: number; spent: number }) => ({
    trials,
    record: async (s: Scores) => void recorded.push(s),
    spend,
    episodes: async () => ({ set, version: 'v1' }),
    evals: async () => (evalsRun++, { passed: 1, trials: 2 }),
    step: () => step(die) as never,
    ...(job.progress ? { resume: job.progress } : {}),
    save: async (p: ScoreProgress) => {
      // A cent per finished replay, as if each had cost that (the test's model calls are free).
      job.progress = { target: 10, model: 'm/ck10', ...p, cost: 0.01 * p.results.length }
      ej.saveJob(job)
    },
  })
  const first = scoreModel('m/ck10', deps(9, { max: 2, spent: 0 }))
  void first
  // Let the first process run until it hangs.
  for (let i = 0; i < 50 && calls.length <= 9; i++) await new Promise((r) => setTimeout(r, 5))
  await new Promise((r) => setTimeout(r, 20))
  const kept = ej.unfinishedJobs()
  assert.equal(kept.length, 1, 'the job is on disk')
  const progress = kept[0].progress!
  assert.ok(progress.evalsDone, 'the held-out evals ran and were kept')
  assert.ok(progress.results.length >= 5 && progress.results.length <= 9, `kept ${progress.results.length} finished replays`)
  const finished = progress.results.length
  const callsBefore = calls.length

  // The restart: a new process reads the job and resumes it.
  Object.assign(job, kept[0])
  const spend = { max: 2, spent: kept[0].spent }
  const { scores } = await scoreModel('m/ck10', { ...deps(undefined, spend), resume: kept[0].progress })
  assert.equal(scores.status, 'done', scores.error ?? '')
  assert.equal(scores.stopping?.trials, expected, 'every replay counted once')
  assert.equal(evalsRun, 1, 'the held-out evals are not run again')
  // Only what wasn't finished ran again: the finished replays' calls were not repeated (in-flight ones at the kill are).
  const resumedCalls = calls.length - callsBefore
  assert.equal(resumedCalls, expected - finished, 'no finished replay runs again')
  // Its cost includes what was spent before the restart, once.
  assert.equal(scores.cost, progress.cost)
  assert.equal(spend.spent, progress.cost)
  ej.endJob(job.id)
  assert.deepEqual(ej.unfinishedJobs(), [])
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
})
