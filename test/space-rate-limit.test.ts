// Space writes wait out a PDS's rate limit (Cameron's examiner run, 2026-12-11: a 429 failed the whole pass).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpaceRepo, withRateLimitPatience } from '../src/atproto/space.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'

const limited = (ms?: number) => Object.assign(new XrpcError('com.atproto.space.putRecord', 429, 'RateLimitExceeded'), ms === undefined ? {} : { retryAfterMs: ms })

test('a 429 is waited out, as long as the PDS asked, else 2s doubling; other errors and a spent patience go to the caller', async () => {
  const waits: number[] = []
  const sleep = async (ms: number) => void waits.push(ms)
  let n = 0
  assert.equal(await withRateLimitPatience(async () => (++n < 3 ? Promise.reject(limited(n === 1 ? 7000 : undefined)) : 'ok'), { sleep }), 'ok')
  assert.deepEqual(waits.map((w) => Math.floor(w / 1000)), [7, 4], 'the asked 7s, then 2s doubled once')
  await assert.rejects(withRateLimitPatience(async () => Promise.reject(new XrpcError('x', 500, 'Boom')), { sleep }), /Boom/)
  await assert.rejects(withRateLimitPatience(async () => Promise.reject(limited(60_000)), { sleep, patienceMs: 100_000 }), /RateLimitExceeded/)
})

test('SpaceRepo.put waits out a 429', async () => {
  let calls = 0
  const actor = { did: 'did:plc:a', call: async () => (++calls === 1 ? Promise.reject(limited(1)) : { uri: 'u', cid: 'c' }) }
  const r = await new SpaceRepo(actor as never, 'at://did:plc:a/ai.languid.space.agent/x').put('ai.languid.eval.case', 'k', {})
  assert.deepEqual([r, calls], [{ uri: 'u', cid: 'c' }, 2])
})
