// The ChatGPT plan's Fast and Ultrafast speeds, as models of their own: see src/codex-speeds.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Api, Context, Model, Models } from '@earendil-works/pi-ai'
import { streamSimple as codexStream } from '@earendil-works/pi-ai/api/openai-codex-responses'
import { codexSpeeds, parseSpeedId } from '../src/codex-speeds.ts'
import { createModels } from '../src/models.ts'

// A token shaped like a ChatGPT sign-in's, so the request gets as far as its body.
const claim = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-test' } })).toString('base64url')
const apiKey = `x.${claim}.y`

/** The catalog, with calls made straight to pi's Codex API: no stored sign-in needed. */
async function unsigned(): Promise<Models> {
  const runtime = await createModels()
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'streamSimple') return codexStream
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

/** The request body a call would send, caught before it goes anywhere. */
type Body = Record<string, unknown>
async function payloadFor(model: Model<Api>, onPayload?: (p: Body) => Body, models?: Models): Promise<Body> {
  models ??= codexSpeeds(await unsigned())
  let body: Body | undefined
  const context: Context = { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }
  const stream = models.streamSimple(model, context, {
    apiKey,
    onPayload: async (p: unknown) => {
      body = onPayload?.(p as Body) ?? (p as Body)
      throw new Error('caught')
    },
  })
  await stream.result()
  assert.ok(body, 'no payload')
  return body
}

test('speed models are listed under the ChatGPT plan next to their base model', async () => {
  const models = await createModels()
  const ids = models.getModels('openai-codex').map((m) => m.id)
  const at = ids.indexOf('gpt-6.2-sol')
  assert.ok(at >= 0)
  assert.deepEqual(ids.slice(at, at + 3), ['gpt-6.2-sol', 'gpt-6.2-sol-fast', 'gpt-6.2-sol-ultrafast'])
  const ultra = models.getModel('openai-codex', 'gpt-6.2-sol-ultrafast')!
  assert.equal(ultra.name, 'GPT-6.2 Sol Ultrafast')
  assert.equal(ultra.provider, 'openai-codex')
  assert.equal(models.getModel('openai-codex', 'gpt-6.1-sol-ultrafast'), undefined)
  assert.equal(parseSpeedId('openai', 'gpt-6.2-sol-fast'), undefined)
  // GPT-6.3 Astra supports Fast mode, not Ultrafast.
  const astraAt = ids.indexOf('gpt-6.3-astra')
  assert.ok(astraAt >= 0)
  assert.deepEqual(ids.slice(astraAt, astraAt + 2), ['gpt-6.3-astra', 'gpt-6.3-astra-fast'])
  const astraFast = models.getModel('openai-codex', 'gpt-6.3-astra-fast')!
  assert.equal(astraFast.name, 'GPT-6.3 Astra Fast')
  assert.equal(models.getModel('openai-codex', 'gpt-6.3-astra-ultrafast'), undefined)
  assert.equal(parseSpeedId('openai', 'gpt-6.3-astra-fast'), undefined)
})

test('a call to a speed model goes out as the base model with its service tier', async () => {
  const models = await createModels()
  const ultra = await payloadFor(models.getModel('openai-codex', 'gpt-6.2-sol-ultrafast')!)
  assert.equal(ultra.model, 'gpt-6.2-sol')
  assert.equal(ultra.service_tier, 'ultrafast')
  const fast = await payloadFor(models.getModel('openai-codex', 'gpt-6.2-sol-fast')!)
  assert.equal(fast.model, 'gpt-6.2-sol')
  assert.equal(fast.service_tier, 'priority')
  const standard = await payloadFor(models.getModel('openai-codex', 'gpt-6.2-sol')!)
  assert.equal(standard.service_tier, undefined)
  const astraFast = await payloadFor(models.getModel('openai-codex', 'gpt-6.3-astra-fast')!)
  assert.equal(astraFast.model, 'gpt-6.3-astra')
  assert.equal(astraFast.service_tier, 'priority')
  const astraStandard = await payloadFor(models.getModel('openai-codex', 'gpt-6.3-astra')!)
  assert.equal(astraStandard.service_tier, undefined)
})

test("the caller's own onPayload still runs, and wrapping twice lists each speed once", async () => {
  assert.equal(codexSpeeds(await createModels()).getModels('openai-codex').filter((m) => m.id === 'gpt-6.2-sol-fast').length, 1)
  const models = codexSpeeds(codexSpeeds(await unsigned()))
  const body = await payloadFor(models.getModel('openai-codex', 'gpt-6.2-sol-fast')!, (p) => ({ ...p, marked: true }), models)
  assert.equal(body.marked, true)
  assert.equal(body.service_tier, 'priority')
})
