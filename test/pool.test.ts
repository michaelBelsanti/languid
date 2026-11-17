// Running trials at once (src/pool.ts): a fixed limit holds, 'auto' halves when rate-limited and
// grows back on clean finishes, results keep their order, and one failure doesn't stop the rest.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isRateLimit, Limiter, machineCeiling, runPool } from '../src/pool.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

test('a fixed limit is never exceeded, and results keep their order', async () => {
  let running = 0
  let most = 0
  const out = await runPool(Array.from({ length: 20 }, (_, i) => i), async (i) => {
    most = Math.max(most, ++running)
    await tick(1 + (i % 3))
    running--
    return i * 2
  }, new Limiter({ concurrency: 3 }))
  assert.equal(most, 3)
  assert.deepEqual(out, Array.from({ length: 20 }, (_, i) => i * 2))
})

test("'auto' halves on a rate limit and grows back by one per clean finish, up to the ceiling", async () => {
  const changes: number[] = []
  const l = new Limiter({ concurrency: 'auto', start: 8, ceiling: 10, onLimit: (n) => changes.push(n) })
  assert.equal(l.limit, 8)
  l.backoff('429')
  assert.equal(l.limit, 4)
  l.backoff('429 again, at the same moment')
  assert.equal(l.limit, 4, 'rate limits arriving together count once')
  await runPool([1, 2, 3, 4, 5, 6, 7, 8], async () => tick(), l)
  assert.equal(l.limit, 10, 'clean finishes grow it back, but not past the ceiling')
  assert.deepEqual(changes, [4, 5, 6, 7, 8, 9, 10])
})

test('a task that slows down is not a clean finish, and every task runs even when one throws', async () => {
  const l = new Limiter({ concurrency: 'auto', start: 4, ceiling: 4 })
  await runPool([1], async (_i, slowDown) => slowDown('rate limited'), l)
  assert.equal(l.limit, 2)
  const done: number[] = []
  await assert.rejects(
    runPool([1, 2, 3], async (i) => {
      await tick()
      if (i === 1) throw new Error('boom')
      done.push(i)
    }, new Limiter({ concurrency: 1 })),
    /boom/,
  )
  assert.deepEqual(done, [2, 3])
})

test('rate-limit errors are told apart from other model errors, and the ceiling is sane', () => {
  for (const m of ['429 Too Many Requests', 'rate_limit_error', 'Overloaded', 'exceeded your quota']) assert.equal(isRateLimit(m), true, m)
  for (const m of ['invalid api key', 'context length exceeded', 'fetch failed']) assert.equal(isRateLimit(m), false, m)
  const c = machineCeiling()
  assert.ok(c >= 1 && c <= 64)
  assert.equal(new Limiter({ concurrency: 2 }).limit, 2)
})
