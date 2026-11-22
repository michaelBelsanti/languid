// The control room: aggregate numbers from usage totals, ops events and runs, and the page.

import assert from 'node:assert/strict'
import test from 'node:test'
import { compactions, controlRoomPage, eventCounts, hitRate, runStats, usageWindow } from '../src/control-room.ts'
import { recordUsage } from '../src/usage.ts'

const now = new Date('2026-11-20T12:00:00Z')
const call = (at: string, agent: string, model: string, input: number, cached: number, cost = 0.01) => ({ at, agent, model, input, output: 10, cached, cost, charged: cost * 1.05 })

test('cache hit rate per model and agent; Sail counts cached inside input', () => {
  const state: any = {}
  recordUsage(state, 'did:a', call('2026-11-20T10:00:00Z', 'scout', 'anthropic/claude-sonnet-5-5', 100, 900))
  recordUsage(state, 'did:b', call('2026-11-20T11:00:00Z', 'gardener', 'sail/m', 1000, 500))
  recordUsage(state, 'did:b', call('2026-11-10T11:00:00Z', 'gardener', 'sail/m', 1000, 1000))
  const today = usageWindow(state.usage, 1, 'Today', now)
  const m = Object.fromEntries(today.byModel.map((r) => [r.name, r.t]))
  assert.equal(hitRate(m['anthropic/claude-sonnet-5-5']), 0.9)
  assert.equal(hitRate(m['sail/m']), 0.5)
  assert.equal(today.total.prompt, 2000)
  assert.deepEqual(today.byAgent.map((a) => a.name).sort(), ['gardener', 'scout'])
  assert.equal(usageWindow(state.usage, 30, '30', now).total.calls, 3)
})

test('compactions parse from their ops lines; events count by kind over 24 h; runs summarize', () => {
  const line = (trigger: string, via: string, read: number) => `${trigger} compaction of thread t1 on anthropic/x (${via}): 120000 -> 8000 tokens, 40 messages summarized; input 1000, cache read ${read}, cache write 0, output 900`
  const events: any[] = [
    { level: 'info', kind: 'compaction', message: line('idle', 'cached request', 99000), createdAt: '2026-11-20T09:00:00Z' },
    { level: 'info', kind: 'compaction', message: line('manual', 'transcript fallback', 0), createdAt: '2026-11-20T08:00:00Z' },
    { level: 'warn', kind: 'compaction', message: 'idle compaction failed', createdAt: '2026-11-20T08:30:00Z' },
    { level: 'error', kind: 'pds', message: 'down', count: 3, createdAt: '2026-11-20T07:00:00Z' },
    { level: 'error', kind: 'bug', message: 'old', createdAt: '2026-11-18T07:00:00Z' },
  ]
  const c = compactions(events, 24, now)
  assert.equal(c.runs, 2)
  assert.deepEqual(c.byTrigger, { idle: 1, manual: 1 })
  assert.deepEqual(c.byPath, { cached: 1, fallback: 1 })
  assert.equal(c.cacheRead, 99000)
  const e = eventCounts(events, 24, now)
  assert.deepEqual(e[0], { kind: 'pds', error: 3, warn: 0, info: 0 })
  assert.equal(e.find((x) => x.kind === 'bug'), undefined)
  const r = runStats([
    { status: 'done', startedAt: '2026-11-20T10:00:00Z', finishedAt: '2026-11-20T10:00:10Z', via: 'web' },
    { status: 'error', startedAt: '2026-11-20T10:01:00Z', finishedAt: '2026-11-20T10:01:30Z', via: 'web', resumed: true },
    { status: 'running', startedAt: '2026-11-20T10:02:00Z' },
  ])
  assert.equal(r.errors, 1)
  assert.equal(r.resumed, 1)
  assert.equal(r.medianMs, 10_000)
  assert.equal(r.byVia.web, 2)
})

test('the page shows the panels and no message text', () => {
  const state: any = {}
  recordUsage(state, 'did:a', call('2026-11-20T10:00:00Z', 'scout', 'anthropic/claude-sonnet-5-5', 100, 900))
  const p = controlRoomPage({
    usage: state.usage,
    events: [],
    runs: [],
    live: { activeRuns: 2, approvalsWaiting: 1, computersOnline: 1, computers: 3, cloud: 2, cloudAwake: 0, tasks: 0, pickups: 0, version: 'abcdef123456', bootedAt: now.getTime() - 3_600_000 },
    now,
    window: 1,
  })
  assert.equal(p.status, 200)
  for (const s of ['Control room', 'Models and cache', 'Compaction', 'Runs', 'Ops events', '90%', 'abcdef1', '<svg', 'cloud sandboxes awake']) assert.ok(p.body.includes(s), s)
})
