// A new account that connects a model at sign-up gets that provider's newest model, not the first its
// catalog lists, which is the oldest (Cameron, 2026-12-08: a Grok plan got Grok 4.3, not 4.7). Run
// against pi's real catalogs, so a catalog update that adds a newer model moves the pick with it.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { modelVersion, newestFirst, newestModel } from '../src/model-groups.ts'

type M = { provider: string; id: string; cost: { input: number } }
const catalog = (provider: string): M[] =>
  Object.values(JSON.parse(readFileSync(new URL(`../node_modules/@earendil-works/pi-ai/dist/providers/data/${provider}.json`, import.meta.url), 'utf8')) as Record<string, Record<string, M>>)
    .flatMap((api) => Object.values(api))

test('versions come from the short numbers in an id, never a date', () => {
  assert.deepEqual(modelVersion('grok-4.7'), [4, 7])
  assert.deepEqual(modelVersion('claude-opus-4-5-20251101'), [4, 5])
  assert.deepEqual(modelVersion('anthropic/claude-opus-4.8'), [4, 8])
  assert.deepEqual(modelVersion('~anthropic/claude-sonnet-latest'), [Infinity])
})

test('connecting a provider picks its newest model', () => {
  const xai = catalog('xai')
  assert.ok(xai.some((m) => m.id === 'grok-4.7'), 'pi lists Grok 4.7')
  assert.equal(xai[0].id, 'grok-4.3', 'the catalog lists the oldest first, which is what went wrong')
  assert.equal(newestModel(xai)?.id, 'grok-4.7')
  // Of the newest version, not a small tier, then the cheapest.
  assert.equal(newestModel(catalog('openai-codex'))?.id, 'gpt-6.2-sol')
  assert.equal(newestModel(catalog('anthropic'))?.id, 'claude-sonnet-5-5')
  // OpenRouter: its first maker (Anthropic), whose "latest" aliases beat every number.
  assert.equal(newestModel(catalog('openrouter'))?.id, '~anthropic/claude-sonnet-latest')
  assert.equal(newestModel([]), undefined)
})

test('a later catalog entry with a lower version never wins', () => {
  const p = 'xai'
  assert.equal(newestModel([{ provider: p, id: 'grok-4.7', cost: { input: 2 } }, { provider: p, id: 'grok-4.3', cost: { input: 1 } }])?.id, 'grok-4.7')
  assert.equal(newestModel([{ provider: p, id: 'grok-5-mini', cost: { input: 1 } }])?.id, 'grok-5-mini', 'only a small tier: still picked')
})

test('the picker lists a connection newest first, OpenRouter makers kept together', () => {
  assert.deepEqual(newestFirst(catalog('xai')).map((m) => m.id), ['grok-4.7', 'grok-4.6', 'grok-4.5', 'grok-4.3'])
  assert.equal(newestFirst(catalog('openai-codex'))[0].id.startsWith('gpt-6.2'), true)
  const or = [
    { provider: 'openrouter', id: 'anthropic/claude-opus-4.1' },
    { provider: 'openrouter', id: 'anthropic/claude-opus-4.8' },
    { provider: 'openrouter', id: 'x-ai/grok-4.3' },
    { provider: 'openrouter', id: 'x-ai/grok-4.7' },
  ]
  assert.deepEqual(newestFirst(or).map((m) => m.id), ['anthropic/claude-opus-4.8', 'anthropic/claude-opus-4.1', 'x-ai/grok-4.7', 'x-ai/grok-4.3'])
})
