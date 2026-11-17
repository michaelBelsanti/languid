import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { withOwnerChatGPT } from '../src/chatgpt.ts'
import { checkOpenRouterKey, OPENROUTER, OpenRouterConnections } from '../src/model-keys.ts'
import { budgetRefusal, guestDefaultModel, guestMayUse, guestModels } from '../src/owners.ts'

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

test('guests run only LANGUID_GUEST_MODELS on the service’s keys; the installation owner and own keys are not limited', (t) => {
  const before = process.env.LANGUID_GUEST_MODELS
  t.after(() => { if (before === undefined) delete process.env.LANGUID_GUEST_MODELS; else process.env.LANGUID_GUEST_MODELS = before })
  const deepseek = { provider: 'openrouter', id: 'deepseek/deepseek-v4-flash', cost: { input: 1, output: 1 } }
  const opus = { provider: 'openrouter', id: 'anthropic/claude-opus-5', cost: { input: 1, output: 1 } }
  const state = { owner: { did: 'did:install' }, owners: { 'did:guest': { budgetUsd: 5, spentUsd: 0 } } } as any
  delete process.env.LANGUID_GUEST_MODELS
  assert.equal(guestModels(), undefined)
  assert.equal(budgetRefusal(state, 'did:guest', opus), undefined)
  process.env.LANGUID_GUEST_MODELS = 'openrouter/deepseek/, xai/'
  assert.deepEqual(guestModels(), ['openrouter/deepseek/', 'xai/'])
  assert.equal(guestMayUse(deepseek), true)
  assert.equal(guestMayUse(opus), false)
  assert.equal(budgetRefusal(state, 'did:guest', deepseek), undefined)
  assert.match(budgetRefusal(state, 'did:guest', opus)!, /Model connections/)
  assert.match(budgetRefusal(state, 'did:outsider', opus)!, /Model connections/)
  assert.equal(budgetRefusal(state, 'did:guest', opus, true), undefined)
  assert.equal(budgetRefusal(state, 'did:install', opus), undefined)
})

test('LANGUID_GUEST_MODEL names new guests’ default model', () => {
  assert.deepEqual(guestDefaultModel({ LANGUID_GUEST_MODEL: 'openrouter/deepseek/deepseek-v4-flash' }), { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' })
  assert.equal(guestDefaultModel({}), undefined)
  assert.equal(guestDefaultModel({ LANGUID_GUEST_MODEL: 'nope' }), undefined)
})
