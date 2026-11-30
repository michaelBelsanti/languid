import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { withOwnerChatGPT } from '../src/chatgpt.ts'
import { checkOpenRouterKey, OPENROUTER, OpenRouterConnections } from '../src/model-keys.ts'
import { budgetRefusal, guestDefaultModel, onLanguidKeys } from '../src/owners.ts'

const KEY = 'sk-or-v1-' + 'ab12'.repeat(16)

function fakeRuntime() {
  const keys = new Map<string, string>()
  const runtime = {
    setRuntimeApiKey: async (p: string, k: string) => { keys.set(p, k) },
    removeRuntimeApiKey: async (p: string) => { keys.delete(p) },
    getAvailable: async () => [],
    getAuth: async (p: string) => keys.has(p) ? { auth: { apiKey: keys.get(p) } } : undefined,
  } as unknown as ModelRuntime
  return { runtime, keys }
}

test('an OpenRouter key is checked, sealed on disk, and serves the owner’s openrouter models', async (t) => {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 9).toString('base64')
  t.after(() => { if (before === undefined) delete process.env.LANGUID_SECRET_KEY; else process.env.LANGUID_SECRET_KEY = before })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-or-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const or = new OpenRouterConnections({ dir: (did) => path.join(dir, did), check: async (k) => (k === KEY ? 'ok' : 'invalid') })
  const alice = fakeRuntime()
  await assert.rejects(or.save('alice', 'sk-ant-nope-nope-nope-nope-nope', alice.runtime), /sk-or-/)
  await assert.rejects(or.save('alice', 'sk-or-v1-' + 'f'.repeat(64), alice.runtime), /OpenRouter didn’t accept/)
  await or.save('alice', KEY, alice.runtime)
  assert.equal(alice.keys.get(OPENROUTER), KEY)
  const disk = fs.readFileSync(path.join(dir, 'alice', 'openrouter.json'), 'utf8')
  assert.doesNotMatch(disk, /ab12ab12/)
  assert.equal(or.status('alice').status, 'connected')

  const host = { getAuth: async () => ({ auth: { apiKey: 'HOST' } }), getAvailable: async () => [] } as any
  const models = withOwnerChatGPT(host, alice.runtime, () => false, () => (or.has('alice') ? [OPENROUTER] : []))
  assert.equal((await models.getAuth(OPENROUTER))?.auth.apiKey, KEY)
  await or.remove('alice', alice.runtime)
  assert.equal((await models.getAuth(OPENROUTER))?.auth.apiKey, 'HOST')
})

test('checkOpenRouterKey reads OpenRouter’s answer', async () => {
  const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch
  assert.equal(await checkOpenRouterKey(KEY, answer(200)), 'ok')
  assert.equal(await checkOpenRouterKey(KEY, answer(401)), 'invalid')
  assert.equal(await checkOpenRouterKey(KEY, answer(502)), 'unreachable')
})

test('Languid’s keys run only Languid’s picks, for everyone; own keys are not limited', (t) => {
  const before = process.env.LANGUID_HOUSE_MODELS
  t.after(() => { if (before === undefined) delete process.env.LANGUID_HOUSE_MODELS; else process.env.LANGUID_HOUSE_MODELS = before })
  const inkling = { provider: 'together', id: 'thinkingmachines/Inkling-2-Small', cost: { input: 1, output: 1 } }
  const opus = { provider: 'openrouter', id: 'anthropic/claude-opus-5', cost: { input: 1, output: 1 } }
  const state = { owner: { did: 'did:install' }, owners: { 'did:guest': { budgetUsd: 5, spentUsd: 0 } } } as any
  // A service that names no picks doesn't limit its keys.
  delete process.env.LANGUID_HOUSE_MODELS
  const guestBefore = process.env.LANGUID_GUEST_MODEL
  delete process.env.LANGUID_GUEST_MODEL
  t.after(() => { if (guestBefore !== undefined) process.env.LANGUID_GUEST_MODEL = guestBefore })
  assert.equal(onLanguidKeys(opus), true)
  assert.equal(budgetRefusal(state, 'did:guest', opus), undefined)
  process.env.LANGUID_HOUSE_MODELS = 'languid/inkling-2-small,together/deepseek-ai/DeepSeek-V4.1-Flash'
  // By its id, and by its old one (src/model-aliases.ts).
  assert.equal(onLanguidKeys({ ...inkling, provider: 'languid', id: 'inkling-2-small' }), true)
  assert.equal(onLanguidKeys(inkling), true)
  assert.equal(onLanguidKeys(opus), false)
  assert.equal(budgetRefusal(state, 'did:guest', inkling), undefined)
  assert.match(budgetRefusal(state, 'did:guest', opus)!, /Model connections/)
  // The installation owner too: only their own keys run anything else.
  assert.match(budgetRefusal(state, 'did:install', opus)!, /Model connections/)
  assert.equal(budgetRefusal(state, 'did:install', opus, true), undefined)
})

test('LANGUID_GUEST_MODEL names new guests’ default model', () => {
  assert.deepEqual(guestDefaultModel({ LANGUID_GUEST_MODEL: 'openrouter/deepseek/deepseek-v4-flash' }), { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' })
  assert.equal(guestDefaultModel({}), undefined)
  assert.equal(guestDefaultModel({ LANGUID_GUEST_MODEL: 'nope' }), undefined)
})

test('OpenRouter OAuth binds a random state nonce so cross-site GETs cannot cancel an in-progress sign-in', async (t) => {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => { if (before === undefined) delete process.env.LANGUID_SECRET_KEY; else process.env.LANGUID_SECRET_KEY = before })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-or-state-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const exchanges: any[] = []
  const fetcher = (async (_input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    exchanges.push(body)
    return body.code === 'good' ? Response.json({ key: KEY }) : new Response('{}', { status: 403 })
  }) as unknown as typeof fetch
  const or = new OpenRouterConnections({ dir: (did) => path.join(dir, did), check: async (k) => (k === KEY ? 'ok' : 'invalid'), fetcher })
  const alice = fakeRuntime()

  const started = or.begin('alice', 'https://languid.example/settings/models/openrouter')
  assert.ok(started.state.length >= 24)
  const authUrl = new URL(started.url)
  const cbUrl = new URL(authUrl.searchParams.get('callback_url')!)
  assert.equal(cbUrl.origin + cbUrl.pathname, 'https://languid.example/settings/models/openrouter')
  assert.equal(cbUrl.searchParams.get('state'), started.state)

  // Missing or wrong state (e.g. cross-site navigation) is refused WITHOUT cancelling the pending sign-in.
  await assert.rejects(or.finish('alice', 'bad', alice.runtime, undefined, started.state), /sign-in check failed/)
  await assert.rejects(or.finish('alice', 'bad', alice.runtime, 'wrong-state', started.state), /sign-in check failed/)
  await assert.rejects(or.finish('alice', 'bad', alice.runtime, started.state, undefined), /sign-in check failed/)
  await assert.rejects(or.finish('alice', 'bad', alice.runtime, started.state, 'wrong-cookie'), /sign-in check failed/)
  assert.equal(exchanges.length, 0)

  // The real callback with matching state + cookie still succeeds.
  await or.finish('alice', 'good', alice.runtime, started.state, started.state)
  assert.equal(exchanges.length, 1)
  assert.equal(alice.keys.get(OPENROUTER), KEY)

  // Replaying the consumed sign-in fails as expired.
  await assert.rejects(or.finish('alice', 'good', alice.runtime, started.state, started.state), /expired/)
})
