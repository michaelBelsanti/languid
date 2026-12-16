// Model ids the menus offer can be set (setModel's shape check, src/model-aliases.ts modelRefShape), and
// OpenRouter's batch-only `…:batch` ids are never offered or run (src/models.ts withoutBatchModels).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { isBatchOnly, modelRefShape, unbatched, withCanonicalModel } from '../src/model-aliases.ts'
import { createModels, withoutBatchModels } from '../src/models.ts'
import { parseLine } from '../src/grader-help.ts'

test('every model the catalog offers has the shape setModel takes, latest aliases included', async () => {
  const models = await createModels()
  const all = models.getModels()
  assert.ok(all.length > 100, 'the bundled catalog loaded')
  const refused = all.filter((m) => !modelRefShape(m.provider, m.id)).map((m) => `${m.provider}/${m.id}`)
  assert.deepEqual(refused, [])
  // OpenRouter's "latest" aliases start with `~` (the ids an owner couldn't set).
  assert.ok(all.some((m) => m.provider === 'openrouter' && m.id.startsWith('~')), 'the catalog has ~ aliases')
  assert.ok(modelRefShape('openrouter', '~deepseek/deepseek-v4-flash-latest'))
  assert.ok(!modelRefShape('openrouter', 'bad id'))
  assert.ok(!modelRefShape('open router', 'x'))
})

test('no catalog list offers a batch-only model, and a saved batch id finds its chat model', async () => {
  const models = await createModels()
  assert.deepEqual(models.getModels().filter((m) => isBatchOnly(m.id)).map((m) => m.id), [])
  assert.deepEqual(models.getModels('openrouter').filter((m) => isBatchOnly(m.id)).map((m) => m.id), [])
  assert.deepEqual((await models.getAvailable()).filter((m) => isBatchOnly(m.id)).map((m) => m.id), [])
  assert.deepEqual(models.getAvailableSnapshot().filter((m) => isBatchOnly(m.id)).map((m) => m.id), [])
  const chat = models.getModel('openrouter', 'x-ai/grok-4.6')
  assert.ok(chat, 'the chat model is still offered')
  assert.equal(models.getModel('openrouter', 'x-ai/grok-4.6:batch')?.id, 'x-ai/grok-4.6')
})

test('withoutBatchModels filters any runtime\'s lists, the owner\'s own included', async () => {
  const m = (id: string) => ({ provider: 'openrouter', id, name: id }) as Model<Api>
  const list = [m('a/b'), m('a/b:batch'), m('~a/latest')]
  const inner = {
    getModels: () => list,
    getAvailable: async () => list,
    getAvailableSnapshot: () => list,
    getModel: (_p: string, id: string) => list.find((x) => x.id === id),
  } as unknown as Models & { getAvailableSnapshot(): readonly Model<Api>[] }
  const w = withoutBatchModels(inner)
  assert.deepEqual(w.getModels().map((x) => x.id), ['a/b', '~a/latest'])
  assert.deepEqual((await w.getAvailable()).map((x) => x.id), ['a/b', '~a/latest'])
  assert.deepEqual(w.getAvailableSnapshot().map((x) => x.id), ['a/b', '~a/latest'])
  assert.equal(w.getModel('openrouter', 'a/b:batch')?.id, 'a/b')
})

test('an agent config saved with a batch id reads as its chat model', () => {
  assert.equal(unbatched('x-ai/grok-4.6:batch'), 'x-ai/grok-4.6')
  assert.equal(unbatched('~x-ai/grok-latest'), '~x-ai/grok-latest')
  assert.deepEqual(withCanonicalModel({ provider: 'openrouter', model: 'x-ai/grok-4.6:batch' }), { provider: 'openrouter', model: 'x-ai/grok-4.6' })
})

test('a grader judge may be a ~ latest alias', () => {
  const form = new URLSearchParams({ 'g.text': 'Replies are short.', 'g.judge': 'openrouter/~x-ai/grok-latest' })
  const line = parseLine(form, 'g')
  assert.ok(!('error' in line), JSON.stringify(line))
  assert.equal(line.judge, 'openrouter/~x-ai/grok-latest')
})
