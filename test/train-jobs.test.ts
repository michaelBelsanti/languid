import { test } from 'node:test'
import assert from 'node:assert/strict'
import { afterRestart, KEEP_MS, MAX_RESTARTS, type TrainJobState } from '../src/train-jobs.ts'

const now = Date.parse('2026-12-10T05:00:00Z')
const job = (o: Partial<TrainJobState>): TrainJobState => ({ id: 'j', kind: 'generate', agent: 'fern', owner: 'did:plc:o', input: { agent: 'fern', mode: 'generate' }, status: 'running', startedAt: '2026-12-10T04:59:00Z', ...o })

test('after a restart: every job left running starts again on its own (a validation too: the owner asked for it), old finished ones go', () => {
  const { keep, resume } = afterRestart({
    gen: job({ id: 'gen' }),
    chk: job({ id: 'chk', kind: 'checks' }),
    done: job({ id: 'done', status: 'done', endedAt: '2026-12-10T04:00:00Z', result: { count: 3 } }),
    old: job({ id: 'old', status: 'failed', endedAt: new Date(now - KEEP_MS - 1).toISOString() }),
  }, now)
  assert.deepEqual(resume.map((j) => [j.id, j.restarts, j.input]), [['gen', 1, { agent: 'fern', mode: 'generate' }], ['chk', 1, { agent: 'fern', mode: 'generate' }]])
  assert.equal(keep.gen.status, 'running')
  assert.equal(keep.chk.status, 'running')
  assert.deepEqual(keep.done.result, { count: 3 })
  assert.equal(keep.old, undefined)
})

test('a job that keeps getting cut off stops after many restarts in a row, visibly', () => {
  const { keep, resume } = afterRestart({ gen: job({ id: 'gen', restarts: MAX_RESTARTS }) }, now)
  assert.equal(resume.length, 0)
  assert.equal(keep.gen.status, 'failed')
  assert.match(keep.gen.error ?? '', /kept stopping the service \(10 tries\): run it again/)
})

test('a start after a clean stop (a deploy) is not counted against MAX_RESTARTS; only crashes are', () => {
  let jobs: Record<string, TrainJobState> = { gen: job({ id: 'gen', restarts: MAX_RESTARTS }) }
  for (let i = 0; i < 50; i++) {
    jobs.gen.cleanStop = true
    const { keep, resume } = afterRestart(jobs, now)
    assert.equal(resume.length, 1, 'a deploy never fails it')
    assert.equal(keep.gen.restarts, MAX_RESTARTS)
    assert.equal(keep.gen.cleanStop, undefined)
    jobs = keep
  }
  // The next stop was a crash: over the cap, it fails.
  assert.equal(afterRestart(jobs, now).keep.gen.status, 'failed')
})
