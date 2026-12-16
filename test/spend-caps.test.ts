// Daily credit caps per agent (src/spend-caps.ts): what counts as spend on any key, when an agent is over its cap,
// that what an agent could read names no amount, the Inbox card, spend by agent, and the meter refusing calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import { agentSpend, CAPPED_FOR_AGENT, capCards, capRefusal, overCap, parseCap, setSpendCap, SpendCapError, spentToday } from '../src/spend-caps.ts'
import { inboxPage } from '../src/inbox-page.ts'
import type { State } from '../src/state.ts'

const owner = 'did:plc:owner'
const now = new Date('2026-12-16T12:00:00Z')
const totals = (cost: number, charged: number, calls = 1) => ({ calls, input: 1000 * calls, output: 100 * calls, cached: 0, cost, charged })
const stateWith = (): State => ({
  pds: 'http://pds.invalid',
  runners: {},
  agents: {
    qwen: { name: 'qwen', owner, agent: { handle: 'qwen.test', did: 'did:plc:qwen', password: '' }, space: 's1' } as State['agents'][string],
    kimi: { name: 'kimi', displayName: 'Kimi', owner, agent: { handle: 'kimi.test', did: 'did:plc:kimi', password: '' }, space: 's2' } as State['agents'][string],
    idle: { name: 'idle', owner, agent: { handle: 'idle.test', did: 'did:plc:idle', password: '' }, space: 's3' } as State['agents'][string],
    other: { name: 'other', owner: 'did:plc:someone', agent: { handle: 'other.test', did: 'did:plc:other', password: '' }, space: 's4' } as State['agents'][string],
  },
  usage: {
    [owner]: {
      recent: [],
      days: {
        '2026-12-15': { qwen: { 'openrouter/qwen/qwen3': totals(4, 0, 10) } },
        '2026-12-16': {
          // On the owner's own OpenRouter key: charged 0, so the list price counts.
          qwen: { 'openrouter/qwen/qwen3': totals(3, 0, 5), 'openrouter/qwen/qwen3-mini': totals(0.5, 0, 2) },
          // On Languid's credit: what the owner was charged counts.
          kimi: { 'sail/kimi-k2': totals(1, 1.2, 3) },
        },
      },
    },
  },
})

test('a cap is dollars over 0, to the cent, or off', () => {
  assert.equal(parseCap(5), 5)
  assert.equal(parseCap('5'), 5)
  assert.equal(parseCap('$2.505'), 2.51)
  assert.equal(parseCap(null), null)
  assert.equal(parseCap('off'), null)
  for (const bad of [0, -1, '0', 'five', '', 10_001, Number.NaN, undefined, {}]) assert.equal(parseCap(bad), undefined, String(bad))
})

test("today's spend counts the list price on the owner's key and the charge on credit, only today", () => {
  const s = stateWith()
  assert.equal(spentToday(s, owner, 'qwen', now), 3.5)
  assert.equal(spentToday(s, owner, 'kimi', now), 1.2)
  assert.equal(spentToday(s, owner, 'idle', now), 0)
})

test('over its cap, an agent is refused with no amount in the words, and the Inbox shows it', () => {
  const s = stateWith()
  assert.equal(overCap(s, owner, 'qwen', now), false, 'no cap, never over')
  setSpendCap(s, 'qwen', 3, now)
  setSpendCap(s, 'kimi', 5, now)
  assert.equal(overCap(s, owner, 'qwen', now), true)
  assert.equal(overCap(s, owner, 'kimi', now), false)
  assert.equal(overCap(s, owner, 'qwen', new Date('2026-12-17T00:00:01Z')), false, 'a new UTC day starts over')
  const refusal = capRefusal(s, s.agents.qwen!, now)
  assert.match(refusal!, /daily credit cap/)
  assert.doesNotMatch(refusal!, /\$|\d+\.\d/, 'no amounts where a guest or the agent could read it')
  assert.doesNotMatch(CAPPED_FOR_AGENT, /\$|cap|spen/)
  assert.equal(new SpendCapError().message, CAPPED_FOR_AGENT)
  assert.equal(capRefusal(s, s.agents.kimi!, now), undefined)

  const cards = capCards(s, owner, now)
  assert.deepEqual(cards, [{ agent: 'qwen', agentName: 'qwen', dailyUsd: 3, spentUsd: 3.5 }])
  assert.deepEqual(capCards(s, 'did:plc:someone', now), [], "another owner's agents aren't theirs")
  const html = inboxPage({ items: [], capped: cards, now: now.getTime() }).body
  assert.match(html, /qwen is paused until 00:00 UTC · spent \$3\.50 of a \$3\.00 daily cap/)
  assert.match(html, /href="\/usage\?days=1"/)

  setSpendCap(s, 'qwen', 10, now)
  assert.equal(overCap(s, owner, 'qwen', now), false, 'raising the cap lets it run at once')
  setSpendCap(s, 'qwen', null)
  setSpendCap(s, 'kimi', null)
  assert.equal(s.spendCaps, undefined, 'nothing left behind')
})

test('spend by agent: every agent of the owner, costliest first, with its models, today and cap', () => {
  const s = stateWith()
  setSpendCap(s, 'qwen', 3, now)
  const one = agentSpend(s, owner, 1, now, (a) => (a === 'kimi' ? 'sail/kimi-k2' : undefined))
  assert.deepEqual(one.map((a) => a.agent), ['qwen', 'kimi', 'idle'], "another owner's agent isn't listed; one with no calls is")
  const q = one[0]!
  assert.equal(q.spentUsd, 3.5)
  assert.equal(q.todayUsd, 3.5)
  assert.equal(q.chargedUsd, 0)
  assert.equal(q.dailyCapUsd, 3)
  assert.equal(q.paused, true)
  assert.deepEqual(q.models.map((m) => m.model), ['openrouter/qwen/qwen3', 'openrouter/qwen/qwen3-mini'])
  assert.equal(one[1]!.model, 'sail/kimi-k2')
  assert.equal(one[1]!.paused, undefined)
  const week = agentSpend(s, owner, 7, now)
  assert.equal(week[0]!.spentUsd, 7.5, 'yesterday counts over 7 days')
  assert.equal(week[0]!.todayUsd, 3.5)
  assert.equal(week[0]!.calls, 17)
})

test('the meter refuses an agent over its cap on any key, and only that agent', async () => {
  const { meteredModels } = await import('../src/owners.ts')
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai')
  const s = stateWith()
  setSpendCap(s, 'qwen', 3, new Date())
  // Usage on the real today, so the meter (which reads the clock) sees it.
  const today = new Date().toISOString().slice(0, 10)
  s.usage![owner]!.days[today] = { qwen: { 'openrouter/qwen/qwen3': totals(3.2, 0) } }
  let called = 0
  const inner = {
    streamSimple: () => {
      called++
      const st = createAssistantMessageEventStream()
      queueMicrotask(() => (st.push({ type: 'done', reason: 'stop', message: { role: 'assistant', content: [], stopReason: 'stop', timestamp: 0 } } as never), st.end()))
      return st
    },
  }
  const model = { provider: 'openrouter', id: 'qwen/qwen3', api: 'openai-completions' }
  const read = () => s
  const ownKey = () => true
  const capped = meteredModels(inner as never, owner, read, () => undefined, () => undefined, ownKey, 'qwen')
  assert.throws(() => capped.streamSimple(model as never, { messages: [] } as never, {} as never), SpendCapError)
  assert.equal(called, 0, 'the provider is never called')
  const fine = meteredModels(inner as never, owner, read, () => undefined, () => undefined, ownKey, 'kimi')
  await fine.streamSimple(model as never, { messages: [] } as never, {} as never).result()
  assert.equal(called, 1)
})
