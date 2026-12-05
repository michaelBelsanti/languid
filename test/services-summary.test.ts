import { test } from 'node:test'
import assert from 'node:assert/strict'
import { servicesSummary } from '../src/services-summary.ts'

test('a bare install names every optional service as off, with its setting', () => {
  const s = servicesSummary({})
  assert.match(s, /models on no service keys/)
  assert.match(s, /off: cloud sandboxes \(MODAL_TOKEN_ID, MODAL_TOKEN_SECRET\)/)
  assert.match(s, /email \(COMAIL_API_KEY, COMAIL_DID\)/)
  assert.match(s, /on: Colibri/)
})

test('keys turn services on, and a local model server counts as a model', () => {
  const s = servicesSummary({ ANTHROPIC_API_KEY: 'k', TOGETHER_API_KEY: 't', LANGUID_OPENAI_BASE_URL: 'http://x/v1', LANGUID_OPENAI_MODELS: 'qwen', LANGUID_COLIBRI: '0' })
  assert.match(s, /models on anthropic, together, local/)
  assert.match(s, /on: voice messages, Auto approvals;/)
  assert.match(s, /Colibri \(LANGUID_COLIBRI unset\)/)
  assert.doesNotMatch(s, /http:\/\/x/, 'no setting values in the log')
})
