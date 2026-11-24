import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { requireChatService } from '../src/service-health.ts'

async function healthServer(t: TestContext, ...statuses: (number | 'disconnect' | 'hang')[]) {
  let requests = 0
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/xrpc/_health') {
      res.writeHead(404).end()
      return
    }
    const status = statuses[requests++] ?? 500
    if (status === 'disconnect') return req.socket.destroy()
    if (status !== 'hang') res.writeHead(status).end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    server.closeAllConnections()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  assert(address && typeof address !== 'string')
  return { url: `http://127.0.0.1:${address.port}`, requests: () => requests }
}

for (const first of [503, 'disconnect', 'hang'] as const) {
  test(`chat health succeeds after a transient ${first}`, async (t) => {
    const server = await healthServer(t, first, 200)
    await requireChatService(server.url)
    assert.equal(server.requests(), 2)
  })
}

test('chat health reports the final failure and does not retry again', async (t) => {
  const server = await healthServer(t, 503, 502, 200)
  await assert.rejects(requireChatService(server.url), /not answering after 2 attempts \(HTTP 502\)/)
  assert.equal(server.requests(), 2)
})

test('chat health does not retry a permanent HTTP error', async (t) => {
  const server = await healthServer(t, 404, 200)
  await assert.rejects(requireChatService(server.url), /not answering \(HTTP 404\)/)
  assert.equal(server.requests(), 1)
})

test('chat health makes a single request on success', async (t) => {
  const server = await healthServer(t, 200)
  await requireChatService(server.url)
  assert.equal(server.requests(), 1)
})

for (const [code, message] of [
  ['ENOTFOUND', 'could not resolve languid.test; check your internet connection and the service address, then try again'],
  ['ENETUNREACH', 'this computer has no network route to https://languid.test; check your network connection and try again'],
  ['ECONNREFUSED', 'the languid service at https://languid.test is not answering after 2 attempts (connection failed: ECONNREFUSED)'],
]) {
  test(`chat health reports ${code} without probing another service`, async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async (endpoint: URL) => {
      assert.equal(endpoint.href, 'https://languid.test/xrpc/_health')
      throw new TypeError('fetch failed', { cause: { code } })
    })
    await assert.rejects(requireChatService('https://languid.test'), { message })
    assert.equal(fetch.mock.callCount(), 2)
  })
}

test('chat health rejects URLs containing credentials without printing them', async () => {
  await assert.rejects(requireChatService('https://user:secret@example.test'), { message: 'languid service URL must not contain credentials' })
})
