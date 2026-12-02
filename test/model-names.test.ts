import assert from 'node:assert/strict'
import { test } from 'node:test'
import { friendlyName } from '../src/models.ts'

test("OpenRouter's maker prefix leaves model names; other providers' names stay as they are", () => {
  assert.equal(friendlyName({ provider: 'openrouter', name: 'Anthropic: Claude Fable Latest' }).name, 'Claude Fable Latest')
  assert.equal(friendlyName({ provider: 'openrouter', name: 'DeepSeek: DeepSeek V4 Flash' }).name, 'DeepSeek V4 Flash')
  assert.equal(friendlyName({ provider: 'openrouter', name: 'Grok 4.7' }).name, 'Grok 4.7')
  assert.equal(friendlyName({ provider: 'languid', name: 'Inkling 2 Small' }).name, 'Inkling 2 Small')
  assert.equal(friendlyName({ provider: 'anthropic', name: 'Odd: Name' }).name, 'Odd: Name')
})
