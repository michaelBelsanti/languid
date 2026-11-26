// Usage: each model call added up by day, agent and model, and the page that shows it.

import assert from 'node:assert/strict'
import test from 'node:test'
import { lastDays, recordUsage, summarizeUsage } from '../src/usage.ts'
import { ago, tokens, usagePage, usd } from '../src/usage-page.ts'

const call = (at: string, agent: string, model: string, charged: number, extra: object = {}) => ({ at, agent, model, input: 1000, output: 100, cached: 0, cost: charged / 1.05, charged, ...extra })

test('calls add up by day, agent and model; old days drop off; the latest calls are kept', () => {
  const state: any = {}
  const now = new Date('2026-11-17T12:00:00Z')
  recordUsage(state, 'did:x', call('2026-11-17T10:00:00Z', 'scout', 'openrouter/deepseek/deepseek-v4-flash', 0.02))
  recordUsage(state, 'did:x', call('2026-11-17T11:00:00Z', 'scout', 'openrouter/deepseek/deepseek-v4-flash', 0.03))
  recordUsage(state, 'did:x', call('2026-11-15T11:00:00Z', 'gardener', 'anthropic/claude-sonnet-5-5', 0, { cost: 0.5, ownKey: true }))
  recordUsage(state, 'did:x', call('2026-08-01T11:00:00Z', 'scout', 'm', 1))
  recordUsage(state, 'did:x', call('2026-11-17T11:30:00Z', 'scout', 'openrouter/deepseek/deepseek-v4-pro', 0.1))
  assert.equal(state.usage['did:x'].days['2026-08-01'], undefined, 'over 90 days old')
  const t = state.usage['did:x'].days['2026-11-17'].scout['openrouter/deepseek/deepseek-v4-flash']
  assert.equal(t.calls, 2)
  assert.equal(t.input, 2000)
  const s = summarizeUsage(state, 'did:x', 7, now)
  assert.equal(s.days.length, 7)
  assert.equal(s.days[6].day, '2026-11-17')
  assert.equal(s.total.calls, 4)
  assert.equal(Number(s.total.charged.toFixed(2)), 0.15)
  assert.deepEqual(s.byAgent.map((a) => a.name), ['scout', 'gardener'])
  assert.deepEqual(s.byModel.map((m) => m.name), ['openrouter/deepseek/deepseek-v4-pro', 'openrouter/deepseek/deepseek-v4-flash', 'anthropic/claude-sonnet-5-5'])
  assert.equal(s.recent[0].at, '2026-11-17T11:30:00Z')
  assert.equal(s.recent.length, 4, 'the 90-day-old call is out of range')
  assert.deepEqual(summarizeUsage(state, 'did:nobody', 7, now).total.calls, 0)
  assert.deepEqual(lastDays(3, now), ['2026-11-15', '2026-11-16', '2026-11-17'])
})

test('the page: credit, totals, a bar a day, breakdowns and the latest calls', () => {
  const state: any = {}
  const now = new Date()
  recordUsage(state, 'did:x', call(now.toISOString(), 'scout', 'openrouter/deepseek/deepseek-v4-flash', 0.5))
  recordUsage(state, 'did:x', call(now.toISOString(), 'gardener', 'anthropic/claude-sonnet-5-5', 0, { cost: 0.2, ownKey: true }))
  const html = usagePage({ range: 7, summary: summarizeUsage(state, 'did:x', 7), credit: { left: 4.5, budget: 5 }, agentNames: { scout: 'Scout the First' }, markupPct: 5 }).body
  assert.match(html, /<h1(?: class="dup")?>Usage<\/h1>/)
  assert.match(html, /href="\/usage\?days=7" aria-current="page"/)
  assert.match(html, /Credit left<\/span><span class="num">\$4\.50/)
  assert.match(html, /href="\/billing">Add credit/)
  assert.equal(html.match(/<span class="d/g)?.length, 7)
  assert.match(html, /Spent per day/)
  assert.match(html, /Scout the First/)
  assert.match(html, /deepseek-v4-flash/)
  assert.match(html, /Your key/)
  assert.doesNotMatch(html.replace(/<script src="\/forms\.js[^"]*" defer><\/script>/, ""), /<script/, "no script but the shared forms.js")
  const empty = usagePage({ range: 30, summary: summarizeUsage({} as any, 'did:x', 30), agentNames: {}, markupPct: 5 }).body
  assert.match(empty, /No model calls in the last 30 days/)
  assert.match(empty, /No limit/)
})

test('numbers read the way people say them', () => {
  assert.equal(usd(0), '$0')
  assert.equal(usd(0.0016), '$0.0016')
  assert.equal(usd(1234.5), '$1,234.50')
  assert.equal(tokens(950), '950')
  assert.equal(tokens(12_400), '12k')
  assert.equal(tokens(1_500), '1.5k')
  assert.equal(tokens(3_100_000), '3.1M')
  const now = Date.parse('2026-11-17T12:00:00Z')
  assert.equal(ago('2026-11-17T11:59:30Z', now), 'just now')
  assert.equal(ago('2026-11-17T11:00:00Z', now), '1 h ago')
  assert.equal(ago('2026-11-16T11:00:00Z', now), 'yesterday')
  assert.equal(ago('2026-11-01T11:00:00Z', now), 'Nov 1')
})
