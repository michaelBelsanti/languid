// Answering an approval from the CLI or pi when Languid is restarting (a deploy): the client tries again, and when it
// still can't get through it says so in one line, never with the proxy's HTML page. No dev stack needed.

import assert from 'node:assert/strict'
import http from 'node:http'
import type net from 'node:net'
import { test } from 'node:test'
import { plainMessage } from '../src/atproto/xrpc.ts'
import { LanguidClient } from '../src/client.ts'

const PAGE = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title><style>body{x:y}</style></head><body><h1>Bad gateway</h1><p>languid.ai is restarting</p></body></html>'

async function serve(statuses: number[]) {
  const seen: unknown[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push(JSON.parse(body || '{}'))
      const status = statuses.shift() ?? 200
      if (status === 200) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ rule: { tool: 'ai.languid.web.fetch', domain: 'github.com' } }))
      }
      res.writeHead(status, { 'content-type': 'text/html' })
      res.end(PAGE)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as net.AddressInfo
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('an HTML error page becomes one plain line', () => {
  assert.equal(plainMessage(PAGE), '502 Bad Gateway')
  assert.equal(plainMessage('<html><body><p>Service&nbsp;unavailable</p></body></html>'), 'Service unavailable')
  assert.equal(plainMessage('not html'), 'not html')
  assert.ok(plainMessage(`<p>${'x'.repeat(400)}</p>`).length <= 160)
})

test('answering an approval tries again through a restart, and the answer lands once', async (t) => {
  const s = await serve([502, 503])
  t.after(s.close)
  const c = new LanguidClient(s.url, 'tok', 'scout')
  const got = await c.answerApproval('at://x/ai.languid.approval.request/1', true, { always: true, via: 'pi' })
  assert.equal(got.rule?.domain, 'github.com')
  assert.equal(s.seen.length, 3)
  assert.deepEqual(s.seen.at(-1), { agent: 'scout', request: 'at://x/ai.languid.approval.request/1', approved: true, always: true, via: 'pi' })
})

test('when Languid stays unreachable, the error is one line pointing to the Inbox', async (t) => {
  const s = await serve([502, 502, 502, 502, 502, 502])
  t.after(s.close)
  const c = new LanguidClient(s.url, 'tok', 'scout')
  await assert.rejects(c.answerApproval('at://x/r/1', true), (e: Error) => {
    assert.equal(e.message, `Couldn't reach Languid to send your answer (502). Answer in the Inbox: ${s.url}/inbox`)
    assert.doesNotMatch(e.message, /<|DOCTYPE/)
    return true
  })
  assert.equal(s.seen.length, 5, 'four tries again, then it stops')
})

test("a real refusal isn't retried", async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(409, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'NotWaiting', message: 'it was already answered' }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise<void>((r) => server.close(() => r())))
  const c = new LanguidClient(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, 'tok', 'scout')
  await assert.rejects(c.answerApproval('at://x/r/1', false), /409 NotWaiting/)
})

test('a tool stream tries again through a restart (2026-12-02: pi showed ai.languid.tool.stream: 502 during a deploy)', async (t) => {
  let n = 0
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (n++ === 0) {
        res.writeHead(502, { 'content-type': 'text/html' })
        return res.end(PAGE)
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      res.end(JSON.stringify({ type: 'result', result: { text: 'ok', isError: false } }) + '\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise<void>((r) => server.close(() => r())))
  const { port } = server.address() as net.AddressInfo
  const c = new LanguidClient(`http://127.0.0.1:${port}`, 'tok', 'scout')
  const r = await c.streamTool('call1', { uri: 'at://x/c/1', cid: 'c' }, async () => true)
  assert.deepEqual(r, { text: 'ok', isError: false })
  assert.equal(n, 2)
})
