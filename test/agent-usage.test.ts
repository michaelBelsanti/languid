import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentStore } from '../src/store.ts'

function store(messages: unknown[] = [], summaries: unknown[] = []): AgentStore {
  return Object.assign(Object.create(AgentStore.prototype), { messages, summaries })
}
const message = (thread: string, usage?: Record<string, number>, role = 'assistant') => ({ value: { thread, role, usage } })
const summary = (thread: string, usage?: Record<string, number>) => ({ value: { thread, usage } })

test('usage totals include every retained thread and every compaction exactly once', () => {
  const h = store([
    message('chat', { input: 100, output: 20, cacheRead: 300, cacheWrite: 40 }),
    message('task', { input: 10, output: 2, cacheRead: 30, cacheWrite: 4 }),
    message('chat', { input: 9999 }, 'user'),
  ], [
    summary('chat', { input: 5, output: 6, cacheRead: 7, cacheWrite: 8 }),
    summary('chat', { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }),
  ])
  assert.deepEqual(h.usageTotals(), { input: 116, output: 30, cacheRead: 340, cacheWrite: 56, totalTokens: 542 })
})

test('usage totals tolerate old and partial usage records and count cache-only calls', () => {
  const h = store([message('old'), message('cached', { cacheRead: 30, cacheWrite: 10 })], [summary('old')])
  assert.deepEqual(h.usageTotals(), { input: 0, output: 0, cacheRead: 30, cacheWrite: 10, totalTokens: 40 })
  assert.deepEqual(store().usageTotals(), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 })
})

test('usage totals reflect the retained snapshot rather than caching or summing run records', () => {
  const h = store([message('a', { input: 10 }), message('b', { output: 20 })])
  Object.assign(h, { otherRecords: new Map([['ai.languid.run', [{ value: { inputTokens: 10, outputTokens: 20 } }]]]) })
  assert.equal(h.usageTotals().totalTokens, 30)
  h.messages.pop()
  assert.equal(h.usageTotals().totalTokens, 10)
})
