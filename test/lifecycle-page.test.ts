import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lifecyclePage, statechartSvg, threadHistory } from '../src/lifecycle-page.ts'
import type { AgentRecords } from '../src/work.ts'

const rec = <T>(rkey: string, value: T) => ({ uri: `at://did:plc:a/c/${rkey}`, cid: `c${rkey}`, rkey, value })
const at = Date.parse('2026-12-15T00:00:00Z')

test("a thread's records replay through the lifecycle, a reply and its calls as one write", () => {
  const r: AgentRecords = {
    threads: [],
    messages: [rec('r1', { thread: 't', role: 'user' as const, createdAt: '' }), rec('r2', { thread: 't', role: 'assistant' as const, stopReason: 'toolUse', createdAt: '' }), rec('r9', { thread: 'other', role: 'user' as const, createdAt: '' })],
    calls: [rec('r3', { thread: 't', message: 'r2', index: 0, tool: 'bash', createdAt: '' })],
    results: [],
    requests: [rec('r4', { thread: 't', call: { uri: 'at://did:plc:a/c/r3', cid: 'cr3' }, expiresAt: new Date(at + 60_000).toISOString() })],
    approvals: [rec('r4', {})],
    wakeups: [],
    summaries: [],
  }
  assert.deepEqual(threadHistory(r, 't', at), [
    { rkey: 'r1', event: 'owner message', phase: 'user' },
    { rkey: 'r2', event: 'reply with calls', phase: 'calls' },
    { rkey: 'r4', event: 'ask', phase: 'parked' },
    { rkey: 'r4', event: 'answer', phase: 'approved' },
  ])
  const html = String(lifecyclePage({ agent: 'scout', thread: 't', rows: threadHistory(r, 't', at) }).body)
  assert.match(html, /<g class="node now"><rect[^>]*\/><text[^>]*>approved</)
  assert.match(html, /<td>answer<\/td><td>approved<\/td>/)
})

test('the statechart draws one arrow per pair of phases a write moves between', () => {
  const svg = statechartSvg()
  assert.equal((svg.match(/class="node"/g) ?? []).length, 7)
  assert.match(svg, /parked[\s\S]*answer/)
})
