import { test } from 'node:test'
import assert from 'node:assert/strict'
import { servicesSummary } from '../src/services-summary.ts'

test('a bare install names every optional service as off, with its setting', () => {
  const s = servicesSummary({})
  assert.match(s, /models on no service keys/)
  assert.match(s, /off: cloud sandboxes \(MODAL_TOKEN_ID, MODAL_TOKEN_SECRET\)/)
  assert.match(s, /email \(LANGUID_SMTP_URL, or COMAIL_API_KEY and COMAIL_DID\)/)
  assert.match(s, /on: Colibri/)
})

test('keys turn services on, and a local model server counts as a model', () => {
  const s = servicesSummary({ ANTHROPIC_API_KEY: 'k', TOGETHER_API_KEY: 't', LANGUID_OPENAI_BASE_URL: 'http://x/v1', LANGUID_OPENAI_MODELS: 'qwen', LANGUID_COLIBRI: '0', LANGUID_DECISION_URL: 'http://x/v1', LANGUID_DECISION_MODEL: 'qwen' })
  assert.match(s, /models on anthropic, together, local/)
  assert.match(s, /on: voice messages, Auto approvals;/)
  assert.match(s, /Colibri \(remove LANGUID_COLIBRI=0\)/)
  assert.doesNotMatch(s, /http:\/\/x/, 'no setting values in the log')
})

test('Colibri is on by default on a self-hosted install, and LANGUID_COLIBRI=0 turns it off', () => {
  assert.match(servicesSummary({ LANGUID_SELFHOST: '1' }), /on: .*Colibri/)
  assert.match(servicesSummary({ LANGUID_SELFHOST: '1', LANGUID_COLIBRI: '0' }), /off: .*Colibri \(remove LANGUID_COLIBRI=0\)/)
})
