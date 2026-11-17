import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TokenBucket } from '../bucket.mjs'

const clock = () => {
  let t = 1_000_000
  return { now: () => t, tick: (ms) => (t += ms) }
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`)

test('starts full, takes, refuses without taking', () => {
  const c = clock()
  const b = new TokenBucket({ capacity: 3, refillPerSecond: 1, now: c.now })
  near(b.available(), 3)
  assert.equal(b.tryTake(2), true)
  assert.equal(b.tryTake(2), false)
  near(b.available(), 1)
  assert.equal(b.tryTake(), true)
  assert.equal(b.tryTake(), false)
})

test('refills continuously and caps at capacity', () => {
  const c = clock()
  const b = new TokenBucket({ capacity: 4, refillPerSecond: 2, now: c.now })
  b.tryTake(4)
  c.tick(250)
  near(b.available(), 0.5)
  c.tick(10_000)
  near(b.available(), 4)
})

test('waitTime', () => {
  const c = clock()
  const b = new TokenBucket({ capacity: 2, refillPerSecond: 4, now: c.now })
  assert.equal(b.waitTime(), 0)
  b.tryTake(2)
  near(b.waitTime(1), 250)
  near(b.waitTime(2), 500)
  c.tick(250)
  near(b.waitTime(1), 0)
})

test('RangeErrors', () => {
  for (const bad of [0, -1, Infinity, NaN]) {
    assert.throws(() => new TokenBucket({ capacity: bad, refillPerSecond: 1 }), RangeError)
    assert.throws(() => new TokenBucket({ capacity: 1, refillPerSecond: bad }), RangeError)
  }
  const b = new TokenBucket({ capacity: 2, refillPerSecond: 1 })
  assert.throws(() => b.tryTake(3), RangeError)
  assert.throws(() => b.tryTake(0), RangeError)
  assert.throws(() => b.waitTime(3), RangeError)
})

test('defaults to the real clock', () => {
  const b = new TokenBucket({ capacity: 1, refillPerSecond: 1 })
  assert.equal(b.tryTake(), true)
})
