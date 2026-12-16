// A PDS query whose connection drops before any answer (undici's "other side closed", UND_ERR_SOCKET) is tried again;
// a procedure (POST) never is. No dev stack needed: a local server drops the first connection.

import assert from 'node:assert/strict'
import http from 'node:http'
import type net from 'node:net'
import { test } from 'node:test'
import { droppedConnection, retryRead } from '../src/atproto/read-retry.ts'
import { xrpc } from '../src/atproto/xrpc.ts'

/** A server that destroys the first `drops` requests' sockets without answering, then answers {ok:true}. */
async function dropping(drops: number) {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    seen.push(req.method ?? '')
    req.resume()
    if (seen.length <= drops) return req.socket.destroy()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as net.AddressInfo
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('a query whose connection dropped is tried again and answers', async () => {
  const s = await dropping(1)
  try {
    const out = await xrpc(s.url, 'com.atproto.repo.getRecord', { params: { repo: 'did:plc:x', collection: 'a.b', rkey: 'c' } })
    assert.deepEqual(out, { ok: true })
    assert.deepEqual(s.seen, ['GET', 'GET'])
  } finally {
    await s.close()
  }
})

test('a query gives up after two more tries', async () => {
  const s = await dropping(10)
  try {
    await assert.rejects(xrpc(s.url, 'com.atproto.repo.getRecord', { params: { repo: 'did:plc:x' } }), (e: unknown) => droppedConnection(e))
    assert.equal(s.seen.length, 3)
  } finally {
    await s.close()
  }
})

test('a procedure whose connection dropped is never sent again', async () => {
  const s = await dropping(1)
  try {
    await assert.rejects(xrpc(s.url, 'com.atproto.repo.createRecord', { body: { repo: 'did:plc:x', collection: 'a.b', record: {} } }))
    assert.deepEqual(s.seen, ['POST'])
  } finally {
    await s.close()
  }
})

test('only dropped connections are retried, and never after an abort', async () => {
  const sleep = async () => undefined
  let n = 0
  const reset = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) })
  await assert.rejects(retryRead('GET', async () => { n++; throw new Error('boom') }, { sleep }))
  assert.equal(n, 1)
  n = 0
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(retryRead('GET', async () => { n++; throw reset }, { sleep, signal: ac.signal }))
  assert.equal(n, 1)
  n = 0
  assert.equal(await retryRead('GET', async () => { if (n++ === 0) throw reset; return 'ok' }, { sleep }), 'ok')
  assert.equal(droppedConnection(new DOMException('aborted', 'AbortError')), false)
  assert.equal(droppedConnection(Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })), true)
})
