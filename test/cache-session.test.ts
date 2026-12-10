import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Harness, onModal } from '../src/harness.ts'

test('a thread\'s cache key: hashed, new after a compaction, sent to Modal as its routing key, none for Anthropic', () => {
  let summary: string | undefined
  const h = Object.assign(Object.create(Harness.prototype), {
    entry: { agent: { did: 'did:plc:agent' } },
    latestSummary: () => (summary ? { rkey: summary } : undefined),
  }) as Harness
  const modal = { api: 'openai-completions', baseUrl: 'https://someone--ep-languid-inkling-server.us-west.modal.direct/v1' }
  const a = h.cacheSession('t1', modal)
  assert.match(a.sessionId!, /^[0-9a-f]{32}$/)
  assert.ok(!a.sessionId!.includes('did:plc'))
  assert.deepEqual(a.headers, { 'Modal-Routing-Affinity-Key': a.sessionId })
  assert.equal(h.cacheSession('t1', modal).sessionId, a.sessionId, 'the same key for the thread')
  assert.notEqual(h.cacheSession('t2', modal).sessionId, a.sessionId)
  summary = 's1'
  assert.notEqual(h.cacheSession('t1', modal).sessionId, a.sessionId, 'a new key after a compaction')
  // Other providers get the key, not Modal's header; Anthropic's Messages API neither.
  assert.equal(h.cacheSession('t1', { api: 'openai-responses', baseUrl: 'https://api.x.ai/v1' }).headers, undefined)
  assert.deepEqual(h.cacheSession('t1', { api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }), {})
  assert.ok(onModal('https://x.modal.run/v1') && !onModal('https://modal.direct.evil.test/v1') && !onModal(undefined) && !onModal('not a url'))
})
