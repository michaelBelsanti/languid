import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { checkGeminiKey, checkVertexKey, GeminiConnections, GOOGLE, GOOGLE_VERTEX, VertexConnections } from '../src/google.ts'

const GEMINI_KEY = 'AIza' + 'Sy0-_aB1'.repeat(4) + 'WXYZ'

const reply = (status: number, body = '') => (async () => new Response(body, { status })) as unknown as typeof fetch

test('Google key checks: 200 ok, 400 API_KEY_INVALID / 401 / 403 refused, anything else unreachable', async () => {
  assert.equal(await checkGeminiKey(GEMINI_KEY, reply(200, '{}')), 'ok')
  assert.equal(await checkGeminiKey(GEMINI_KEY, reply(400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}')), 'invalid')
  assert.equal(await checkGeminiKey(GEMINI_KEY, reply(403)), 'invalid')
  assert.equal(await checkGeminiKey(GEMINI_KEY, reply(400, '{"error":{"message":"bad request"}}')), 'unreachable')
  assert.equal(await checkGeminiKey(GEMINI_KEY, reply(503)), 'unreachable')
  assert.equal(await checkGeminiKey(GEMINI_KEY, (async () => { throw new Error('offline') }) as unknown as typeof fetch), 'unreachable')
  // The key goes in a header, never the URL (which could be logged).
  let seen: { url: string; init: RequestInit } | undefined
  await checkVertexKey('vertex-key-' + 'x'.repeat(30), (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response('{}') }) as unknown as typeof fetch)
  assert.equal(seen!.init.method, 'POST')
  assert.doesNotMatch(seen!.url, /key=/)
  assert.equal((seen!.init.headers as Record<string, string>)['x-goog-api-key'], 'vertex-key-' + 'x'.repeat(30))
})

test('Gemini and Vertex AI keys are checked, then serve their own provider only', async (t) => {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-google-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  })
  const keys = new Map<string, string>()
  const runtime = { setRuntimeApiKey: async (p: string, k: string) => { keys.set(p, k) }, removeRuntimeApiKey: async (p: string) => { keys.delete(p) } } as unknown as ModelRuntime
  const gemini = new GeminiConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  const vertex = new VertexConnections({ dir: (did) => path.join(dir, did), check: async () => 'invalid' })
  await assert.rejects(gemini.save('alice', 'sk-ant-nope', runtime), /That doesn’t look like a Gemini API key\. Keys start with AIza\./)
  await gemini.save('alice', ` ${GEMINI_KEY}\n`, runtime)
  assert.equal(keys.get(GOOGLE), GEMINI_KEY)
  assert.equal(gemini.status('alice').status, 'connected')
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'alice', `${GOOGLE}.json`), 'utf8'), new RegExp(GEMINI_KEY))
  await assert.rejects(vertex.save('alice', 'short', runtime), /That doesn’t look like a Vertex AI API key\.$/)
  await assert.rejects(vertex.save('alice', 'AQ.' + 'v'.repeat(40), runtime), /Vertex AI didn’t accept that key/)
  assert.equal(keys.has(GOOGLE_VERTEX), false)
  await gemini.remove('alice', runtime)
  assert.equal(keys.has(GOOGLE), false)
})
