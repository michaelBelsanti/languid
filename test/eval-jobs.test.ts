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
import { waitFor } from './wait.ts'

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
  await waitFor(() => !(calls.length <= 9), { label: '!(calls.length <= 9)', timeoutMs: 30_000 })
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

test('a deploy mid-evaluation: replays its stop cut off are not failures; nothing is recorded failed, the job resumes and finishes under its cap', async () => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-evaljobs-'))
  const ej = await import('../src/eval-jobs.ts')
  const { ScoringInterrupted } = await import('../src/train-eval.ts')
  const trials = 1
  const job = ej.newJob({ id: 'run2-a', owner: 'did:plc:o', key: 'run2', agent: 'void', request: { current: false, trials, maxCost: 2 }, steps: [20], scoreCurrent: false })
  ej.saveJob(job)
  let stopping = false
  let calls = 0
  const recorded: Scores[] = []
  const deps = (spend: { max: number; spent: number }) => ({
    trials,
    record: async (s: Scores) => void recorded.push(s),
    spend,
    episodes: async () => ({ set, version: 'v1' }),
    evals: async () => ({ passed: 1, trials: 1 }),
    // After 5 replays the service starts stopping, and every model call after that is aborted.
    step: () =>
      (async () => {
        if (++calls > 5) {
          stopping = true
          throw new Error('This operation was aborted')
        }
        return { text: 'ok', calls: [], costUsd: 0 }
      }) as never,
    interrupted: () => stopping,
    save: async (p: ScoreProgress) => {
      job.progress = { target: 20, model: 'm/ck20', ...p, cost: 0.01 * p.results.length }
      ej.saveJob(job)
    },
  })
  await assert.rejects(scoreModel('m/ck20', deps({ max: 2, spent: 0 })), ScoringInterrupted)
  assert.ok(!recorded.some((s) => s.status === 'failed'), 'nothing recorded as failed')
  assert.equal(recorded.at(-1)?.status, 'running', 'the row stays running')
  const kept = ej.unfinishedJobs()[0]
  assert.equal(kept.progress?.results.length, 5, 'only the replays that finished are kept')
  assert.ok(kept.progress!.results.every((r) => !r.error), 'no cut-off replay is kept as a failure')

  // The next boot resumes it: only the 7 replays left run, and what was spent before counts against the cap.
  stopping = false
  calls = -100
  const spend = { max: 2, spent: kept.spent }
  const { scores } = await scoreModel('m/ck20', { ...deps(spend), resume: kept.progress })
  assert.equal(scores.status, 'done', scores.error ?? '')
  assert.equal(scores.stopping?.trials, set.episodes.length)
  assert.equal(calls, -100 + 7, 'only unfinished replays ran again')
  assert.equal(scores.cost, kept.progress!.cost, 'the earlier spend is counted once')
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
})

test('a resume after a clean stop (a deploy) is not counted against MAX_RESUMES; a crash is, and the job then fails for real', async () => {
  const ej = await import('../src/eval-jobs.ts')
  const { failReason } = await import('../src/training.ts')
  const job = ej.newJob({ id: 'run3-a', owner: 'did:plc:o', key: 'run3', agent: 'void', request: { current: false, trials: 1, maxCost: 2 }, steps: [1], scoreCurrent: false })
  for (let i = 0; i < 50; i++) {
    job.cleanStop = true
    ej.countResume(job)
  }
  assert.equal(job.resumed ?? 0, 0, 'fifty deploys count for nothing')
  assert.equal(job.cleanStop, undefined)
  for (let i = 0; i < ej.MAX_RESUMES; i++) ej.countResume(job)
  assert.equal(job.resumed, ej.MAX_RESUMES)
  const error = ej.tooManyResumes(job)
  assert.equal(failReason({ status: 'failed', model: 'm', error, at: new Date().toISOString() }), 'kept stopping the service')
})

test("checkpoint scoring: the model runs inside the eval run, the host's bookkeeping (record, save) outside it, so a lazy sign-in there isn't refused", async () => {
  const { evalRun, breaches, EvalWriteRefused } = await import('../src/eval-guard.ts')
  const { xrpc } = await import('../src/atproto/xrpc.ts')
  const http = await import('node:http')
  // A PDS that answers any sign-in.
  const pds = http.createServer((_req, res) => void res.writeHead(200, { 'content-type': 'application/json' }).end('{"accessJwt":"a","refreshJwt":"r","did":"did:plc:t"}'))
  await new Promise<void>((r) => pds.listen(0, '127.0.0.1', r))
  const service = `http://127.0.0.1:${(pds.address() as import('node:net').AddressInfo).port}`
  const seen: Record<string, (string | undefined)[]> = { record: [], save: [], evals: [], step: [] }
  const before = breaches.length
  const signIns: unknown[] = []
  try {
    const { scores } = await scoreModel('m/ck30', {
      trials: 1,
      record: async () => {
        seen.record.push(evalRun()?.kind)
        // The training store's session, signing in again after its 30 minutes.
        signIns.push(await xrpc(service, 'com.atproto.server.createSession', { body: { identifier: 'training', password: 'x' } }).catch((e: unknown) => e))
      },
      save: async () => void seen.save.push(evalRun()?.kind),
      episodes: async () => ({ set: { ...set, episodes: set.episodes.slice(0, 2) }, version: 'v1' }),
      evals: async () => (seen.evals.push(evalRun()?.kind), { passed: 1, trials: 1 }),
      step: () =>
        (async () => {
          seen.step.push(evalRun()?.kind)
          return { text: 'ok', calls: [], costUsd: 0 }
        }) as never,
    })
    assert.equal(scores.status, 'done')
  } finally {
    pds.close()
  }
  assert.ok(seen.record.length >= 2 && seen.record.every((k) => k === undefined), `record ran outside the eval run: ${seen.record}`)
  assert.ok(seen.save.length >= 1 && seen.save.every((k) => k === undefined), `save ran outside the eval run: ${seen.save}`)
  assert.deepEqual(seen.evals, ['checkpoint'])
  assert.ok(seen.step.length >= 2 && seen.step.every((k) => k === 'checkpoint'), `the model ran inside the eval run: ${seen.step}`)
  assert.ok(signIns.every((s) => !(s instanceof EvalWriteRefused) && (s as { did?: string }).did === 'did:plc:t'), 'every sign-in went through')
  assert.equal(breaches.length, before, 'no breach reported')
  // The guard itself is as strict as ever: a sign-in from inside the eval run is still refused.
  const { withEvalRun } = await import('../src/eval-guard.ts')
  await assert.rejects(withEvalRun({ kind: 'checkpoint' }, () => xrpc(service, 'com.atproto.server.createSession', { body: {} })), EvalWriteRefused)
})
