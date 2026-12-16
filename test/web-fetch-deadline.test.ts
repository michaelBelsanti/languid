// A web fetch that never gets an answer, or whose body stops halfway, ends in time with an error naming its URL,
// so two fetches in one xrpc script (60s) can't run past the script's limit. No dev stack needed.

import assert from 'node:assert/strict'
import http from 'node:http'
import type net from 'node:net'
import zlib from 'node:zlib'
import { test } from 'node:test'
import { noop } from '../src/noop.ts'

process.env.LANGUID_PRIVATE_HOSTS = '127.0.0.1'
const { guardedWebGet, webFetch, withFetchDeadline } = await import('../src/web-search.ts')

async function serve(handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as net.AddressInfo
  return {
    url: `http://127.0.0.1:${port}/page`,
    close: () => new Promise<void>((r) => {
      server.closeAllConnections()
      server.close(() => r())
    }),
  }
}

test('a fetch from a server that never answers times out naming the URL', async () => {
  const s = await serve(noop)
  try {
    const started = Date.now()
    await assert.rejects(withFetchDeadline(s.url, (signal) => webFetch(s.url, 1000, signal), undefined, 300), (e: Error) => {
      assert.equal(e.message, `fetching ${s.url} timed out after 0.3s`)
      return true
    })
    assert.ok(Date.now() - started < 2000)
  } finally {
    await s.close()
  }
})

test('the deadline holds even when the fetch ignores its signal', async () => {
  await assert.rejects(withFetchDeadline('https://example.com/x', () => new Promise(noop), undefined, 200), /fetching https:\/\/example\.com\/x timed out/)
})

test('a gzipped body that stops arriving ends when the signal does', async () => {
  const s = await serve((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
    // Half a gzip stream, then nothing.
    const z = zlib.gzipSync(Buffer.from('<html><body>'.padEnd(5000, 'x')))
    res.write(z.subarray(0, 20))
  })
  try {
    await assert.rejects(guardedWebGet(s.url, AbortSignal.timeout(300)), /fetching .* was stopped/)
  } finally {
    await s.close()
  }
})

test('a page that answers is read', async () => {
  const s = await serve((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<html><head><title>Hi</title></head><body><p>hello</p></body></html>')
  })
  try {
    const page = await withFetchDeadline(s.url, (signal) => webFetch(s.url, 1000, signal), undefined, 2000)
    assert.equal(page.title, 'Hi')
    assert.match(page.text, /hello/)
  } finally {
    await s.close()
  }
})
