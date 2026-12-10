// pi's calls to the service through a deploy's restart (src/client.ts untilAnswered, streamModel): the
// proxy's 502s are waited out, and a call the service may have run is never sent twice. No dev stack needed.
import assert from 'node:assert/strict'
import http from 'node:http'
import type net from 'node:net'
import { test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { LanguidClient, untilAnswered } from '../src/client.ts'

/** A service that answers 502 `down` times (a restart), then with `answer`. */
async function restarting(down: number, answer: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    seen.push(req.url ?? '')
    if (seen.length <= down) {
      res.writeHead(502, { 'content-type': 'text/plain' })
      return res.end('bad gateway')
    }
    answer(req, res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const client = new LanguidClient(url, 'token', 'scout')
  client.ledger = undefined
  return { client, seen, close: () => new Promise((r) => server.close(r)) }
}

test('untilAnswered waits out unanswered calls, and throws anything else at once', async () => {
  let n = 0
  assert.equal(await untilAnswered(async () => (++n < 3 ? Promise.reject(new XrpcError('x', 502)) : 'ok'), { waits: [1, 1, 1] }), 'ok')
  assert.equal(n, 3)
  n = 0
  await assert.rejects(untilAnswered(async () => { n++; throw new XrpcError('x', 400, 'InvalidRequest') }, { waits: [1, 1] }), /InvalidRequest|400/)
  assert.equal(n, 1)
  n = 0
  await assert.rejects(untilAnswered(async () => { n++; throw new TypeError('fetch failed') }, { waits: [1, 1], dropped: false }))
  assert.equal(n, 1, 'a dropped connection is not tried again when the call may have run')
  n = 0
  await assert.rejects(untilAnswered(async () => { n++; throw new XrpcError('x', 504) }, { waits: [1, 1] }))
  assert.equal(n, 3, 'gives up after its waits')
})

test("a model call through a restart's 502 is tried again and streams", async () => {
  const done = { type: 'done', reason: 'stop', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stopReason: 'stop' } }
  const svc = await restarting(2, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.end(`${JSON.stringify(done)}\n`)
  })
  try {
    const model = { api: 'faux', provider: 'faux', id: 'faux' } as Parameters<LanguidClient['streamModel']>[0]
    const events = []
    for await (const e of svc.client.streamModel(model, 't1')) events.push(e)
    assert.equal(events.at(-1)?.type, 'done', JSON.stringify(events))
    assert.equal(svc.seen.length, 3)
  } finally {
    await svc.close()
  }
})

test("recording and running a tool through a restart's 502", async () => {
  const svc = await restarting(1, (req, res) => {
    res.writeHead(req.url?.includes('tool.execute') ? 409 : 200, { 'content-type': 'application/json' })
    res.end(req.url?.includes('tool.execute') ? JSON.stringify({ error: 'ToolAlreadyRan', message: 'already ran' }) : JSON.stringify({}))
  })
  try {
    assert.deepEqual(await svc.client.recordMessage('t1', { role: 'user', content: 'hi', timestamp: 1 }), {})
    const ran = await svc.client.executeTool('c1', 'bash', {})
    assert.equal(ran.isError, true)
    assert.match(ran.output, /output was lost when Languid restarted/)
  } finally {
    await svc.close()
  }
})
