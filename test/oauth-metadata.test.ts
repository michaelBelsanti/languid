// An OAuth server's metadata survives it being briefly unreachable (src/oauth-metadata.ts): a failed fetch is tried
// once more, then answered with the last good copy, never one older than a day. Other requests pass straight through.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { metadataFallback, STALE_MS } from '../src/oauth-metadata.ts'

const AS = 'https://bsky.social/.well-known/oauth-authorization-server'
const META = { issuer: 'https://bsky.social', client_id_metadata_document_supported: true }
const ok = () => new Response(JSON.stringify(META), { status: 200, headers: { 'content-type': 'application/json' } })
const drop = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })

function setup(script: Array<'ok' | 'drop' | 503>) {
  let t = 0
  const calls: string[] = []
  const logs: string[] = []
  const inner = (async (input: string | URL | Request) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const step = script.shift() ?? 'ok'
    if (step === 'drop') throw drop()
    if (step === 503) return new Response('down', { status: 503 })
    return ok()
  }) as typeof fetch
  const f = metadataFallback(inner, { now: () => t, wait: async () => undefined, log: (m) => logs.push(m) })
  return { f, calls, logs, advance: (ms: number) => (t += ms) }
}

test('a dropped metadata fetch is tried once more', async () => {
  const s = setup(['drop', 'ok'])
  const res = await s.f(new Request(AS))
  assert.equal(res.status, 200)
  assert.equal(s.calls.length, 2)
})

test('when both tries fail, the last good copy answers', async () => {
  const s = setup(['ok', 'drop', 503])
  await (await s.f(new Request(AS))).json()
  s.advance(10 * 60_000)
  const res = await s.f(new Request(AS))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), META)
  assert.match(s.logs[0], /unreachable \(HTTP 503\): using the copy from 10 min ago/)
})

test('with no copy, or one older than a day, the failure stands', async () => {
  const none = setup(['drop', 'drop'])
  await assert.rejects(none.f(new Request(AS)), /fetch failed/)
  const http = setup([503, 503])
  assert.equal((await http.f(new Request(AS))).status, 503)
  const old = setup(['ok', 'drop', 'drop'])
  await (await old.f(new Request(AS))).text()
  old.advance(STALE_MS + 1)
  await assert.rejects(old.f(new Request(AS)), /fetch failed/)
})

test('other requests and methods pass straight through, untried again', async () => {
  const s = setup(['drop', 'drop'])
  await assert.rejects(s.f('https://bsky.social/oauth/token', { method: 'POST' }))
  await assert.rejects(s.f(AS, { method: 'POST' }))
  assert.equal(s.calls.length, 2)
})
