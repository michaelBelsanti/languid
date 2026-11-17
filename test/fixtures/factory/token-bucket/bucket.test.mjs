import { test } from 'node:test'
import assert from 'node:assert'
import { TokenBucket } from './bucket.mjs'
test('take', () => assert.equal(new TokenBucket({ capacity: 1, refillPerSecond: 1 }).tryTake(), true))
