// Space writes wait out a PDS's rate limit (Cameron's examiner run, 2026-12-11: a 429 failed the whole pass).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpaceRepo, pdsLimit, withRateLimitPatience, withWritePatience } from '../src/atproto/space.ts'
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

test('inside withWritePatience a 429 waits only that long, so a waiting request answers soon; outside, the usual patience', async () => {
  const waits: number[] = []
  const sleep = async (ms: number) => void waits.push(ms)
  const always = async () => Promise.reject(limited(8000))
  await assert.rejects(withWritePatience(10_000, () => withRateLimitPatience(always, { sleep })), /RateLimitExceeded/)
  assert.equal(waits.length, 1, 'one 8s wait fits in 10s; a second does not')
  waits.length = 0
  let n = 0
  assert.equal(await withRateLimitPatience(async () => (++n < 3 ? Promise.reject(limited(8000)) : 'ok'), { sleep }), 'ok')
  assert.equal(waits.length, 2, 'background writes keep waiting')
})

test('a 429 is remembered for the account until the wait it asked for, with the PDS host; a write that goes through clears it', async () => {
  const did = 'did:plc:limited'
  const e = Object.assign(limited(120_000), { host: 'enoki.us-east.host.bsky.network' })
  await assert.rejects(withRateLimitPatience(async () => Promise.reject(e), { did, patienceMs: 0 }), /RateLimitExceeded/)
  const l = pdsLimit(did)
  assert.equal(l?.host, 'enoki.us-east.host.bsky.network')
  assert.ok(l && l.until > Date.now() + 100_000)
  assert.equal(pdsLimit(did, Date.now() + 130_000), undefined, 'gone once the wait has passed')
  await assert.rejects(withRateLimitPatience(async () => Promise.reject(e), { did, patienceMs: 0 }))
  await withRateLimitPatience(async () => 'ok', { did })
  assert.equal(pdsLimit(did), undefined)
})

test('a late success cannot clear a refusal received while the write was in flight', async () => {
  const did = 'did:plc:concurrent'
  const refuse = () => assert.rejects(withRateLimitPatience(async () => { throw limited(60_000) }, { did, patienceMs: 0 }), /RateLimitExceeded/)
  for (const alreadyLimited of [false, true]) {
    if (alreadyLimited) await refuse()
    let finish!: () => void
    const pending = withRateLimitPatience(() => new Promise<void>(resolve => { finish = resolve }), { did })
    await refuse()
    const latest = pdsLimit(did)
    assert.ok(latest)
    finish()
    await pending
    assert.equal(pdsLimit(did), latest)
    await withRateLimitPatience(async () => 'ok', { did })
    assert.equal(pdsLimit(did), undefined)
  }
})

test('an idempotent write is tried again when the connection drops; any other write, and other failures, are not', async () => {
  const sleep = async () => undefined
  const dropped = () => Object.assign(new Error('UND_ERR_SOCKET error'), { code: 'UND_ERR_SOCKET' })
  let n = 0
  assert.equal(await withRateLimitPatience(async () => (++n < 3 ? Promise.reject(dropped()) : 'ok'), { sleep, idempotent: true }), 'ok')
  assert.equal(n, 3)
  // Twice at most.
  n = 0
  await assert.rejects(withRateLimitPatience(async () => (++n, Promise.reject(dropped())), { sleep, idempotent: true }), /UND_ERR_SOCKET/)
  assert.equal(n, 3)
  // A create would land twice: not tried again.
  n = 0
  await assert.rejects(withRateLimitPatience(async () => (++n, Promise.reject(dropped())), { sleep }), /UND_ERR_SOCKET/)
  assert.equal(n, 1)
  // A refusal is an answer, not a dropped connection.
  n = 0
  await assert.rejects(withRateLimitPatience(async () => (++n, Promise.reject(new XrpcError('x', 400, 'InvalidRequest', 'no'))), { sleep, idempotent: true }))
  assert.equal(n, 1)
})
