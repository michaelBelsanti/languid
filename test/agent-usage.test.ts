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

test('meter writes wait for their flush when LANGUID_METER_FLUSH_MS is set, then go in one write', async () => {
  const { meteredModels, flushMeterWrites } = await import('../src/owners.ts')
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai')
  const saved = process.env.LANGUID_METER_FLUSH_MS
  process.env.LANGUID_METER_FLUSH_MS = '60000'
  try {
    type Disk = { owners: Record<string, { spentUsd: number }> } & Record<string, unknown>
    let disk: Disk = { pds: 'x', agents: {}, runners: {}, owners: { 'did:plc:o': { handle: 'o', createdAt: '', budgetUsd: 10, spentUsd: 0 } as { spentUsd: number } } }
    let saves = 0
    const read = () => JSON.parse(JSON.stringify(disk))
    const save = (s: unknown) => ((disk = JSON.parse(JSON.stringify(s))), saves++)
    const model = { provider: 'languid', id: 'inkling-2-small', api: 'openai-completions', cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }
    const inner = {
      streamSimple: () => {
        const s = createAssistantMessageEventStream()
        const message = { role: 'assistant', content: [], stopReason: 'stop', usage: { input: 1000, output: 100, cacheRead: 0, cost: { total: 0.01 } }, timestamp: 0 }
        queueMicrotask(() => (s.push({ type: 'done', reason: 'stop', message } as never), s.end()))
        return s
      },
    }
    const m = meteredModels(inner as never, 'did:plc:o', read as never, save, () => undefined, () => false, 'a')
    const first = (await m.streamSimple(model as never, { messages: [] } as never, {} as never).result()) as unknown as { languidCharge: { charged: number } }
    await m.streamSimple(model as never, { messages: [] } as never, {} as never).result()
    await new Promise((r) => setImmediate(r))
    assert.ok(first.languidCharge?.charged > 0, 'the reply carries its charge at once')
    assert.equal(saves, 0, 'nothing written yet')
    flushMeterWrites()
    assert.equal(saves, 1, 'both calls in one write')
    assert.ok(disk.owners['did:plc:o'].spentUsd > first.languidCharge.charged * 1.5)
  } finally {
    if (saved === undefined) delete process.env.LANGUID_METER_FLUSH_MS
    else process.env.LANGUID_METER_FLUSH_MS = saved
  }
})
