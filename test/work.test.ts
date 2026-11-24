import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Leases } from '../src/leases.ts'
import { advance, directLane, pickLane, priceCap, type Lane } from '../src/step.ts'
import { unfinished, type AgentRecords } from '../src/work.ts'

const rec = <T>(rkey: string, value: T, collection = 'x') => ({ uri: `ats://space/did:a/${collection}/${rkey}`, cid: `cid-${rkey}`, rkey, value })
const empty = (): AgentRecords => ({ threads: [], messages: [], calls: [], results: [], requests: [], approvals: [], wakeups: [], summaries: [] })
const msg = (rkey: string, thread: string, role: 'user' | 'assistant', extra: object = {}) => rec(rkey, { thread, role, createdAt: '2026-11-24T00:00:00Z', ...extra })
const call = (rkey: string, thread: string, message: string) => rec(rkey, { thread, message, index: 0, tool: 't', createdAt: '2026-11-24T00:00:00Z' }, 'ai.languid.tool.call')

test('unfinished: a thread ending in a user message', () => {
  const r = empty()
  r.messages.push(msg('a1', 't1', 'user'), msg('a2', 't2', 'user'), msg('a3', 't2', 'assistant'))
  assert.deepEqual(unfinished(r), [{ thread: 't1', kind: 'user', head: 'a1', latency: 'now' }])
})

test('unfinished: a user message sent while the reply was written still counts', () => {
  const r = empty()
  r.messages.push(msg('a1', 't', 'user'), msg('a2', 't', 'user'), msg('a3', 't', 'assistant', { contextEnd: 'a1' }))
  assert.equal(unfinished(r)[0]?.kind, 'user')
})

test('unfinished: failed replies are skipped', () => {
  const r = empty()
  r.messages.push(msg('a1', 't', 'user'), msg('a2', 't', 'assistant', { stopReason: 'error' }))
  assert.equal(unfinished(r)[0]?.kind, 'user')
})

test('unfinished: calls, results, asks and answers', () => {
  const at = Date.parse('2026-11-24T01:00:00Z')
  const base = () => {
    const r = empty()
    r.messages.push(msg('a1', 't', 'user'), msg('a2', 't', 'assistant', { stopReason: 'toolUse' }))
    r.calls.push(call('c1', 't', 'a2'))
    return r
  }
  assert.equal(unfinished(base(), at)[0]?.kind, 'calls')
  const done = base()
  done.results.push(rec('r1', { call: 'c1' }))
  assert.equal(unfinished(done, at)[0]?.kind, 'results')
  const asked = base()
  asked.requests.push(rec('q1', { thread: 't', call: { uri: 'ats://space/did:a/ai.languid.tool.call/c1', cid: 'cid-c1' }, expiresAt: '2026-11-24T02:00:00Z' }))
  assert.equal(unfinished(asked, at)[0]?.kind, 'parked')
  assert.equal(unfinished(asked, Date.parse('2026-11-24T03:00:00Z'))[0]?.kind, 'calls')
  asked.approvals.push(rec('q1', {}))
  assert.equal(unfinished(asked, at)[0]?.kind, 'approved')
})

test('unfinished: a summary hides what it covers', () => {
  const r = empty()
  r.messages.push(msg('a1', 't', 'user'), msg('a2', 't', 'assistant'))
  r.summaries.push(rec('s1', { thread: 't', firstKept: 'a2' }))
  assert.deepEqual(unfinished(r), [])
})

test('unfinished: an open wakeup until a reply names it', () => {
  const r = empty()
  const w = rec('w1', { thread: 'm', kind: 'machine', createdAt: '2026-11-24T00:00:00Z' }, 'ai.languid.wakeup')
  r.wakeups.push(w)
  assert.deepEqual(unfinished(r), [{ thread: 'm', kind: 'wakeup', head: 'w1', latency: 'soon' }])
  r.messages.push(msg('a1', 'm', 'assistant', { stopReason: 'toolUse' }))
  r.calls.push(call('c1', 'm', 'a1'))
  assert.equal(unfinished(r)[0]?.kind, 'calls')
  r.results.push(rec('r1', { call: 'c1' }))
  r.messages.push(msg('a2', 'm', 'assistant', { wakeup: { uri: w.uri, cid: w.cid } }))
  assert.deepEqual(unfinished(r), [])
})

const model = { provider: 'together', id: 'm', cost: { input: 0.3, output: 1, cacheRead: 0.03 } }
const lane = (id: string, p?: { input: number; cacheRead: number; output: number }, reply: any = { stopReason: 'stop', content: [{ type: 'text', text: 'hi' }] }): Lane => ({
  id,
  price: () => p,
  stream: () => ({ result: async () => reply }),
})

test('price cap is list price plus the markup', () => {
  const cap = priceCap(model, 0.05)!
  assert.ok(Math.abs(cap.input - 0.315) < 1e-9 && Math.abs(cap.output - 1.05) < 1e-9 && Math.abs(cap.cacheRead - 0.0315) < 1e-9)
  assert.equal(priceCap({ provider: 'x', id: 'y' }, 0.05), undefined)
})

test('pickLane: cheapest lane within the cap; never above it', () => {
  const cheap = lane('node', { input: 0.1, cacheRead: 0.01, output: 0.5 })
  const pricey = lane('pricey', { input: 0.5, cacheRead: 0.05, output: 2 })
  assert.equal(pickLane([directLane({ streamSimple: () => ({ result: async () => ({}) }) }, 0.05), cheap, pricey], model, 0.05).id, 'node')
  assert.throws(() => pickLane([pricey], model, 0.05), /price cap/)
  // An unpriced model (the owner's own key) takes the first lane that serves it.
  assert.equal(pickLane([lane('none'), pricey], { provider: 'p', id: 'q' }, 0.05).id, 'pricey')
})

test('advance: done, continue, and failures write nothing', async () => {
  const input = { thread: 't', latency: 'soon' as const, model, context: { messages: [] }, maxTokens: 100 }
  assert.equal((await advance(input, [lane('a', { input: 0, cacheRead: 0, output: 0 })], 0.05)).next, 'done')
  const calling = lane('a', { input: 0, cacheRead: 0, output: 0 }, { stopReason: 'toolUse', content: [{ type: 'toolCall', id: '1', name: 't', arguments: {} }] })
  assert.equal((await advance(input, [calling], 0.05)).next, 'continue')
  const broken = lane('a', { input: 0, cacheRead: 0, output: 0 }, { stopReason: 'error', errorMessage: 'boom' })
  await assert.rejects(advance(input, [broken], 0.05), /boom/)
})

test('leases: one holder, lapse frees it, a moved head refuses completion', () => {
  let t = 0
  const l = new Leases(() => t)
  const a = l.claim('agent/t', 'w1', 'h1', 1000)!
  assert.ok(a)
  assert.equal(l.claim('agent/t', 'w2', 'h1', 1000), undefined)
  t = 1500
  const b = l.claim('agent/t', 'w2', 'h1', 1000)!
  assert.ok(b)
  assert.equal(l.complete(a.id, 'h1'), 'unknown')
  assert.equal(l.complete(b.id, 'h2'), 'moved')
  const c = l.claim('agent/t', 'w3', 'h2', 1000)!
  assert.equal(typeof l.complete(c.id, 'h2'), 'object')
  const d = l.claim('agent/t', 'w3', 'h2', 1000)!
  t = 9999
  assert.equal(l.complete(d.id, 'h2'), 'expired')
})
