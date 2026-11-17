import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { ANTHROPIC, checkAnthropicKey, ClaudeConnections } from '../src/anthropic.ts'
import { CODEX, withOwnerChatGPT } from '../src/chatgpt.ts'
import { hashToken } from '../src/hub.ts'
import { meteredModels } from '../src/owners.ts'
import { createService } from '../src/server.ts'

const KEY = 'sk-ant-api03-' + 'A1b2'.repeat(10) + 'WXYZ'
const claudeModel = { provider: ANTHROPIC, id: 'claude-test', cost: { input: 1, output: 1 } }
const api = { provider: 'openrouter', id: 'test-api', cost: { input: 1, output: 1 } }

function fakeRuntime() {
  const keys = new Map<string, string>()
  const runtime = {
    setRuntimeApiKey: async (p: string, k: string) => { keys.set(p, k) },
    removeRuntimeApiKey: async (p: string) => { keys.delete(p) },
    getAvailable: async (p?: string) => (!p || p === ANTHROPIC) && keys.has(ANTHROPIC) ? [claudeModel] : [],
    getAuth: async (p: string) => keys.has(p) ? { auth: { apiKey: keys.get(p) } } : undefined,
    streamSimple: () => 'owner stream',
    listCredentials: async () => [],
    hasConfiguredAuth: () => false,
    logout: async () => {},
  } as unknown as ModelRuntime
  return { runtime, keys }
}

function withSecretKey(t: any) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => { if (before === undefined) delete process.env.LANGUID_SECRET_KEY; else process.env.LANGUID_SECRET_KEY = before })
}

const tmp = (t: any) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-claude-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a Claude key is checked, sealed on disk, owner scoped, and removable', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  let verdict: 'ok' | 'invalid' | 'unreachable' = 'invalid'
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => verdict })
  const alice = fakeRuntime()
  await assert.rejects(claude.save('alice', 'not-a-key', alice.runtime), /sk-ant-/)
  await assert.rejects(claude.save('alice', KEY, alice.runtime), /didn’t accept/)
  verdict = 'unreachable'
  await assert.rejects(claude.save('alice', KEY, alice.runtime), /Couldn’t reach/)
  assert.equal(claude.has('alice'), false)
  verdict = 'ok'
  await claude.save('alice', `  ${KEY}\n`, alice.runtime)
  assert.equal(alice.keys.get(ANTHROPIC), KEY)
  assert.deepEqual({ ...claude.status('alice'), addedAt: undefined }, { status: 'connected', hint: 'WXYZ', addedAt: undefined })
  assert.equal(claude.has('bob'), false)
  const file = path.join(dir, 'alice', 'anthropic.json')
  const disk = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(disk, /A1b2A1b2/)
  assert.match(disk, /enc:v1:/)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  // A fresh process (new instance, new runtime) opens the sealed key into memory once.
  const again = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  const fresh = fakeRuntime()
  await again.apply('alice', fresh.runtime)
  assert.equal(fresh.keys.get(ANTHROPIC), KEY)

  await claude.remove('alice', alice.runtime)
  assert.equal(fs.existsSync(file), false)
  assert.equal(alice.keys.has(ANTHROPIC), false)
  assert.deepEqual(claude.status('alice'), { status: 'disconnected' })
})

test('without LANGUID_SECRET_KEY a Claude key is never stored', async (t) => {
  const before = process.env.LANGUID_SECRET_KEY
  delete process.env.LANGUID_SECRET_KEY
  t.after(() => { if (before !== undefined) process.env.LANGUID_SECRET_KEY = before })
  const dir = tmp(t)
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  await assert.rejects(claude.save('alice', KEY, fakeRuntime().runtime), /encryption key/)
  assert.equal(fs.existsSync(path.join(dir, 'alice', 'anthropic.json')), false)
})

test('checkAnthropicKey reads Anthropic’s answer', async () => {
  const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch
  assert.equal(await checkAnthropicKey(KEY, answer(200)), 'ok')
  assert.equal(await checkAnthropicKey(KEY, answer(401)), 'invalid')
  assert.equal(await checkAnthropicKey(KEY, answer(529)), 'unreachable')
  assert.equal(await checkAnthropicKey(KEY, (async () => { throw new Error('down') }) as unknown as typeof fetch), 'unreachable')
})

test('with a key, anthropic models run on the owner’s runtime and skip the budget', async () => {
  const owner = fakeRuntime()
  await owner.runtime.setRuntimeApiKey(ANTHROPIC, KEY)
  const hostClaude = { ...claudeModel, id: 'host-claude' }
  const host = {
    getAvailable: async () => [api, hostClaude],
    getAuth: async () => ({ auth: { apiKey: 'HOST_SECRET' } }),
    streamSimple: () => 'host stream',
  } as any
  let connected = true
  const models = withOwnerChatGPT(host, owner.runtime, () => false, () => (connected ? [ANTHROPIC] : []))
  assert.deepEqual(await models.getAvailable(), [api, claudeModel])
  assert.equal((await models.getAuth(ANTHROPIC))?.auth.apiKey, KEY)
  assert.equal((await models.getAuth('openrouter'))?.auth.apiKey, 'HOST_SECRET')
  const state = { owners: { alice: { budgetUsd: 0, spentUsd: 0 } } } as any
  const metered = meteredModels(models, 'alice', () => state, () => assert.fail('must not charge own key'), () => {}, (m) => m.provider === CODEX || (m.provider === ANTHROPIC && connected))
  assert.equal(metered.streamSimple(claudeModel as any, { messages: [] }), 'owner stream')
  connected = false
  assert.deepEqual(await models.getAvailable(), [api, hostClaude])
  assert.equal((await models.getAuth(ANTHROPIC))?.auth.apiKey, 'HOST_SECRET')
  assert.throws(() => metered.streamSimple(claudeModel as any, { messages: [] }), /used your/)
})

test('the Model connections page saves and removes a Claude key without ever showing it', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  const alice = fakeRuntime()
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async (k) => k === KEY ? 'ok' : 'invalid' })
  const chatgpt = { runtime: async () => alice.runtime, status: async () => ({ status: 'disconnected' }), close: async () => {} } as any
  const token = 'lgs_' + 'a'.repeat(43)
  const sessions = { [hashToken(token)]: { did: 'alice', handle: 'alice.test', kind: 'web', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions } as any),
    oauth: { metadata: () => ({}), forget: async () => {} } as any,
    chatgpt, claude, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const url = `http://127.0.0.1:${(server.address() as any).port}/settings/chatgpt`
  const cookie = `languid_session=${token}`
  const post = (origin: string, body: Record<string, string>) => fetch(url, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  let html = await (await fetch(url, { headers: { cookie } })).text()
  assert.match(html, /<h2>Claude<\/h2>/)
  assert.match(html, /Connect Claude/)
  assert.equal((await post('https://evil.test', { action: 'claude-save', key: KEY })).status, 403)
  assert.equal(claude.has('alice'), false)
  const bad = 'sk-ant-api03-' + 'Q'.repeat(40)
  const refused = await post('http://127.0.0.1:2590', { action: 'claude-save', key: bad })
  assert.equal(refused.status, 400)
  html = await refused.text()
  assert.match(html, /didn’t accept/)
  assert.doesNotMatch(html, /QQQQ/)
  assert.equal((await post('http://127.0.0.1:2590', { action: 'claude-save', key: KEY })).status, 303)
  const response = await fetch(url, { headers: { cookie } })
  html = await response.text()
  assert.match(html, /key ending in <code>WXYZ<\/code>/)
  assert.doesNotMatch(html, /A1b2A1b2/)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.equal((await post('http://127.0.0.1:2590', { action: 'claude-remove' })).status, 303)
  assert.equal(claude.has('alice'), false)
  assert.equal(alice.keys.has(ANTHROPIC), false)
})
