import { test } from 'node:test'
import assert from 'node:assert/strict'
import { afterRestart, KEEP_MS, MAX_RESTARTS, type TrainJobState } from '../src/train-jobs.ts'

const now = Date.parse('2026-12-10T05:00:00Z')
const job = (o: Partial<TrainJobState>): TrainJobState => ({ id: 'j', kind: 'generate', agent: 'fern', owner: 'did:plc:o', input: { agent: 'fern', mode: 'generate' }, status: 'running', startedAt: '2026-12-10T04:59:00Z', ...o })

test('after a restart: a free job starts again, one that spends credit fails with a reason, old finished ones go', () => {
  const { keep, resume } = afterRestart({
    gen: job({ id: 'gen' }),
    chk: job({ id: 'chk', kind: 'checks' }),
    done: job({ id: 'done', status: 'done', endedAt: '2026-12-10T04:00:00Z', result: { count: 3 } }),
    old: job({ id: 'old', status: 'failed', endedAt: new Date(now - KEEP_MS - 1).toISOString() }),
  }, now)
  assert.deepEqual(resume.map((j) => [j.id, j.restarts, j.input]), [['gen', 1, { agent: 'fern', mode: 'generate' }]])
  assert.equal(keep.gen.status, 'running')
  assert.equal(keep.chk.status, 'failed')
  assert.match(keep.chk.error ?? '', /calls the judge, so run it again yourself/)
  assert.deepEqual(keep.done.result, { count: 3 })
  assert.equal(keep.old, undefined)
})

test('a free job that keeps getting cut off stops after a few restarts, visibly', () => {
  const { keep, resume } = afterRestart({ gen: job({ id: 'gen', restarts: MAX_RESTARTS }) }, now)
  assert.equal(resume.length, 0)
  assert.equal(keep.gen.status, 'failed')
  assert.match(keep.gen.error ?? '', /restarts: run it again/)
})
