// The house Inkling is `languid/inkling-2-small`; its old id, `together/thinkingmachines/Inkling-2-Small`,
// still names it wherever a saved model is read (src/model-aliases.ts, src/models.ts languidModels).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAssistantMessageEventStream, createInitialSystemMessage, type AssistantMessageEvent, type Models } from '@earendil-works/pi-ai'
import type { State } from '../src/state.ts'
import { canonicalModelId, canonicalModelIds, canonicalModelRef, withCanonicalModel } from '../src/model-aliases.ts'
import { createModels, flatRate, INKLING, languidModels } from '../src/models.ts'
import { guestDefaultModel, guestMayUse, houseModels, onLanguidKeys } from '../src/owners.ts'
import { recordUsage, summarizeUsage } from '../src/usage.ts'
import { piTools } from '../src/tools.ts'

const OLD = 'together/thinkingmachines/Inkling-2-Small'

test('the old Inkling id reads as languid/inkling-2-small; other ids are unchanged', () => {
  assert.equal(INKLING, 'languid/inkling-2-small')
  assert.equal(canonicalModelId(OLD), INKLING)
  assert.equal(canonicalModelId(INKLING), INKLING)
  assert.equal(canonicalModelId('together/deepseek-ai/DeepSeek-V4.1-Flash'), 'together/deepseek-ai/DeepSeek-V4.1-Flash')
  assert.equal(canonicalModelId(undefined), undefined)
  assert.deepEqual(canonicalModelRef('together', 'thinkingmachines/Inkling-2-Small'), { provider: 'languid', id: 'inkling-2-small' })
  assert.deepEqual(canonicalModelIds([OLD, 'xai/grok', INKLING]), [INKLING, 'xai/grok'])
  assert.deepEqual(withCanonicalModel({ provider: 'together', model: 'thinkingmachines/Inkling-2-Small', x: 1 }), { provider: 'languid', model: 'inkling-2-small', x: 1 })
  const other = { provider: 'xai', model: 'grok' }
  assert.equal(withCanonicalModel(other), other)
})

test('LANGUID_HOUSE_MODELS and LANGUID_GUEST_MODEL still work with the old id', () => {
  assert.deepEqual(houseModels({ LANGUID_HOUSE_MODELS: `${OLD},together/deepseek-ai/X` }), [INKLING, 'together/deepseek-ai/X'])
  assert.deepEqual(guestDefaultModel({ LANGUID_GUEST_MODEL: OLD }), { provider: 'languid', model: 'inkling-2-small' })
  for (const m of [{ provider: 'languid', id: 'inkling-2-small' }, { provider: 'together', id: 'thinkingmachines/Inkling-2-Small' }]) {
    assert.equal(onLanguidKeys(m, [INKLING]), true)
    assert.equal(guestMayUse(m, ['together/deepseek-ai/'], [INKLING]), true)
  }
  assert.equal(flatRate({ provider: 'languid', id: 'inkling-2-small' }, { LANGUID_INKLING_BASE_URL: 'http://x/v1', LANGUID_INKLING_API_KEY: 'k' }), true)
})

test('the model runtime finds Inkling by either id, lists it once as languid, and calls it upstream', async () => {
  const models = await createModels()
  const m = models.getModel('languid' as never, 'inkling-2-small')!
  assert.ok(m)
  assert.equal(m.provider, 'languid')
  assert.equal(m.name, 'Inkling 2 Small')
  assert.deepEqual(m.cost, { input: 0.3, output: 1, cacheRead: 0.03, cacheWrite: 0 })
  const old = models.getModel('together' as never, 'thinkingmachines/Inkling-2-Small')!
  assert.equal(`${old.provider}/${old.id}`, INKLING)
  const all = models.getModels().map((x) => `${x.provider}/${x.id}`)
  assert.ok(all.includes(INKLING))
  assert.ok(!all.includes(OLD))
  assert.deepEqual(models.getModels('languid' as never).map((x) => x.id), ['inkling-2-small'])
  assert.ok(!models.getModels('together' as never).some((x) => x.id === 'thinkingmachines/Inkling-2-Small'))
  // The request goes out under the upstream id.
  let body: { model?: string } | undefined
  const stream = models.streamSimple(m, { messages: [createInitialSystemMessage('test', piTools())!, { role: 'user', content: 'hi', timestamp: Date.now() }] } as never, {
    apiKey: 'test-key',
    onPayload: (p: unknown) => {
      body = p as { model?: string }
      throw new Error('caught')
    },
  } as never)
  const result = await stream.result()
  assert.equal(body?.model, 'thinkingmachines/Inkling-2-Small')
  assert.equal(result.provider, 'languid')
  assert.equal(result.model, 'inkling-2-small')
})

test('calls to languid/inkling-2-small go to the upstream model and come back labelled languid', async () => {
  const seen: string[] = []
  type Ref = { provider: string; id: string; api?: string }
  const upstream: Ref = { provider: 'together', id: 'thinkingmachines/Inkling-2-Small', api: 'openai-completions' }
  const msg = (m: Ref) => ({ role: 'assistant', content: [], api: m.api, provider: m.provider, model: m.id, usage: {}, stopReason: 'stop', timestamp: 0 })
  const fake = {
    getModel: (p: string, id: string) => (p === 'together' && id === upstream.id ? upstream : undefined),
    getModels: () => [upstream, { provider: 'xai', id: 'grok' }],
    getAvailable: async () => [upstream],
    hasConfiguredAuth: (p: string) => p === 'together',
    streamSimple: (m: Ref) => {
      seen.push(`${m.provider}/${m.id}`)
      const s = createAssistantMessageEventStream()
      setTimeout(() => {
        s.push({ type: 'start', partial: msg(m) } as never)
        s.push({ type: 'done', reason: 'stop', message: msg(m) } as never)
        s.end()
      })
      return s
    },
    completeSimple: async (m: Ref) => {
      seen.push(`${m.provider}/${m.id}`)
      return msg(m)
    },
  }
  const models = languidModels(fake as never as Models)
  assert.deepEqual((await models.getAvailable()).map((m) => `${m.provider}/${m.id}`), [INKLING])
  assert.equal((models as unknown as { hasConfiguredAuth(p: string): boolean }).hasConfiguredAuth('languid'), true)
  const m = models.getModel('languid' as never, 'inkling-2-small')!
  let last: AssistantMessageEvent | undefined
  for await (const e of models.streamSimple(m, {} as never)) last = e
  assert.equal(last?.type === 'done' && `${last.message.provider}/${last.message.model}`, INKLING)
  const done = await models.completeSimple(m, {} as never)
  assert.equal(`${done.provider}/${done.model}`, INKLING)
  // Other models pass through untouched.
  await models.completeSimple({ provider: 'xai', id: 'grok' } as never, {} as never)
  assert.deepEqual(seen, [OLD, OLD, 'xai/grok'])
})

test('usage saved under the old id counts, and prices, under the new one', () => {
  const state = {} as State
  const at = new Date().toISOString()
  // A row saved before the rename, with its cost as charged then.
  const day = at.slice(0, 10)
  state.usage = { 'did:x': { days: { [day]: { a: { [OLD]: { calls: 1, input: 100, output: 10, cached: 0, cost: 0.5, charged: 0.6 } } } }, recent: [{ at, agent: 'a', model: OLD, input: 100, output: 10, cached: 0, cost: 0.5, charged: 0.6 }] } }
  recordUsage(state, 'did:x', { at, agent: 'a', model: OLD, input: 50, output: 5, cached: 0, cost: 0.25, charged: 0.3 }, { tag: undefined })
  assert.ok(state.usage?.['did:x'].days[day].a[INKLING])
  const s = summarizeUsage(state, 'did:x', 1)
  assert.deepEqual(s.byModel.map((m) => m.name), [INKLING])
  assert.equal(s.byModel[0].totals.input, 150)
  assert.ok(Math.abs(s.byModel[0].totals.cost - 0.75) < 1e-9)
  assert.ok(s.recent.every((c) => c.model === INKLING))
})
