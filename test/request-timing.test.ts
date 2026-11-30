import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { test } from 'node:test'
import { serverTiming, timedPds, timeRequest } from '../src/request-timing.ts'
import { xrpc } from '../src/atproto/xrpc.ts'

test('a request counts the PDS calls made under it, across awaits; nothing is counted outside one', async () => {
  assert.equal(serverTiming(), undefined)
  await timedPds(async () => 1)
  const seen = await timeRequest(async () => {
    await timedPds(async () => 'a')
    await Promise.all([timedPds(async () => 'b'), timedPds(async () => 'c')])
    await new Promise((r) => setTimeout(r, 5))
    return serverTiming()
  })
  assert.match(seen!, /^app;dur=\d+\.\d, pds;desc="3 calls";dur=\d+\.\d$/)
  // Requests don't share a counter.
  const [a, b] = await Promise.all([timeRequest(async () => (await timedPds(async () => 0), serverTiming())), timeRequest(async () => serverTiming())])
  assert.match(a!, /desc="1 calls"/)
  assert.match(b!, /desc="0 calls"/)
})

test('xrpc() calls count, failed ones too', async (t) => {
  const server = http.createServer((req, res) => {
    const ok = req.url!.includes('ok')
    res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' })
    res.end(JSON.stringify(ok ? { fine: true } : { error: 'Nope' }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const timing = await timeRequest(async () => {
    assert.deepEqual(await xrpc(url, 'test.ok'), { fine: true })
    await assert.rejects(xrpc(url, 'test.bad'), /Nope/)
    return serverTiming()
  })
  assert.match(timing!, /desc="2 calls"/)
})

test('requestMemo: once per read-only request, never for others, and a failure is tried again', async () => {
  const { requestMemo } = await import('../src/request-timing.ts')
  let n = 0
  const count = () => requestMemo('k', async () => ++n)
  assert.deepEqual(await timeRequest(async () => [await count(), await count()], true), [1, 1])
  // Each request works it out afresh.
  assert.equal(await timeRequest(() => count(), true), 2)
  // A POST (not read-only) and work outside a request never reuse an answer.
  assert.deepEqual(await timeRequest(async () => [await count(), await count()]), [3, 4])
  assert.equal(await count(), 5)
  let fails = 0
  await timeRequest(async () => {
    await assert.rejects(requestMemo('f', async () => { fails++; throw new Error('no') }))
    await assert.rejects(requestMemo('f', async () => { fails++; throw new Error('no') }))
  }, true)
  assert.equal(fails, 2)
})
