import { test } from 'node:test'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import assert from 'node:assert/strict'
import { billsFrom, costReport, estimateCosts, fairUseLimit, fairUseRefusal, FairUseError, measureRecords, meterCall, meterRun, meterSandbox, meterStep, meterStorage, meterTranscription, METER_DAYS, placementOf, STEP_OPTION, stepsToday, storageDue, storageLocation } from '../src/meter.ts'
import { meteredModels } from '../src/owners.ts'
import { RunTally, withRunTally } from '../src/runs.ts'
import { SANDBOX_COMPUTER } from '../src/sandboxes.ts'
import type { State } from '../src/state.ts'

/** Only the parts of State a test needs. */
const blank = (more: Partial<State> = {}): State => ({ agents: {}, runners: {}, pds: 'https://pds.languid.ai', ...more }) as State
const noop = () => undefined
type Stream = { result(): Promise<unknown> }
import { advance, directLane } from '../src/step.ts'

const at = new Date('2026-11-26T12:00:00Z')

test('steps count to whoever paid for their tokens, and failed steps count too', () => {
  const state = blank()
  meterStep(state, 'alice', 'scout', { input: 100, output: 20, cached: 50 }, at)
  meterStep(state, 'alice', 'scout', { input: 10, output: 5, cached: 0, ownKey: true }, at)
  meterStep(state, 'alice', 'scout', { input: 0, output: 0, cached: 0, failed: true }, at)
  meterCall(state, 'alice', 'scout', { input: 7, output: 1, cached: 0 }, at)
  const t = state.meter!.alice.days['2026-11-26'].scout
  assert.equal(t.steps, 3)
  assert.equal(t.failedSteps, 1)
  assert.deepEqual(t.hosted, { calls: 3, input: 107, output: 21, cached: 50 })
  assert.deepEqual(t.ownKey, { calls: 1, input: 10, output: 5, cached: 0 })
  assert.equal(stepsToday(state, 'alice', 'scout', at), 3)
})

test('runs count by kind with their tool calls by placement; sandbox time goes to the owner', () => {
  const state = blank()
  meterRun(state, 'alice', 'scout', { kind: 'chat', durationMs: 1000, tools: { service: 2, sandbox: 1 } }, at)
  meterRun(state, 'alice', 'scout', { kind: 'helper', durationMs: 500 }, at)
  meterRun(state, 'alice', 'scout', { kind: 'wakeup', durationMs: 10 }, at)
  meterRun(state, 'alice', 'scout', { kind: 'machine', durationMs: 10, tools: { runner: 3 } }, at)
  meterTranscription(state, 'alice', 'scout', 90, at)
  meterSandbox(state, 'alice', 600, at)
  meterSandbox(state, 'alice', NaN, at)
  const day = state.meter!.alice.days['2026-11-26']
  assert.equal(day.scout.runs, 2)
  assert.equal(day.scout.wakeups, 1)
  assert.equal(day.scout.machineRuns, 1)
  assert.equal(day.scout.runMs, 1520)
  assert.deepEqual(day.scout.toolCalls, { runner: 3, sandbox: 1, service: 2 })
  assert.equal(day.scout.transcriptionSeconds, 90)
  assert.equal(day[''].sandboxSeconds, 600)
})

test('days older than METER_DAYS are dropped', () => {
  const state = blank()
  meterStep(state, 'alice', 'scout', { input: 1, output: 1, cached: 0 }, new Date('2026-01-01T00:00:00Z'))
  meterStep(state, 'alice', 'scout', { input: 1, output: 1, cached: 0 }, new Date(Date.parse('2026-01-01T00:00:00Z') + (METER_DAYS + 1) * 86_400_000))
  assert.deepEqual(Object.keys(state.meter!.alice.days).length, 1)
})

test('a tool call is placed on the service, a runner, or the cloud sandbox', () => {
  assert.equal(placementOf(undefined), 'service')
  assert.equal(placementOf(''), 'service')
  assert.equal(placementOf('laptop'), 'runner')
  assert.equal(placementOf(SANDBOX_COMPUTER), 'sandbox')
  const t = new RunTally()
  t.tool()
  t.tool('laptop')
  t.tool(SANDBOX_COMPUTER)
  assert.equal(t.toolCalls, 3)
  assert.deepEqual(t.tools, { runner: 1, sandbox: 1, service: 1 })
})

test('storage: records and blobs measured once each, sampled daily, located by PDS', () => {
  const blob = { $type: 'blob', ref: { $link: 'bafyimg' }, mimeType: 'image/png', size: 1000 }
  const m = measureRecords([{ value: { text: 'hi' } }, { value: { content: [{ type: 'image', image: blob }] } }, { value: { content: [{ type: 'image', image: blob }] } }])
  assert.equal(m.records, 3)
  assert.equal(m.blobBytes, 1000)
  assert.ok(m.recordBytes > 0)
  const state = blank()
  assert.equal(storageDue(state, 'alice', 'scout', at.getTime()), true)
  meterStorage(state, 'alice', 'scout', { location: 'languid', ...m }, at)
  assert.equal(storageDue(state, 'alice', 'scout', at.getTime() + 3600_000), false)
  assert.equal(storageDue(state, 'alice', 'scout', at.getTime() + 25 * 3600_000), true)
  assert.equal(storageLocation(undefined, 'https://pds.languid.ai'), 'languid')
  assert.equal(storageLocation('https://pds.languid.ai/', 'https://pds.languid.ai'), 'languid')
  assert.equal(storageLocation('https://pds.example.com', 'https://pds.languid.ai'), 'own')
})

test('fair use: off unless LANGUID_FAIR_USE_STEPS is set; then refused at the limit, per agent, per UTC day', () => {
  assert.equal(fairUseLimit({}), undefined)
  assert.equal(fairUseLimit({ LANGUID_FAIR_USE_STEPS: 'lots' }), undefined)
  assert.equal(fairUseLimit({ LANGUID_FAIR_USE_STEPS: '500' }), 500)
  const state = blank()
  for (let i = 0; i < 3; i++) meterStep(state, 'alice', 'scout', { input: 1, output: 1, cached: 0 }, at)
  assert.equal(fairUseRefusal(state, 'alice', 'scout', undefined, at), undefined)
  assert.equal(fairUseRefusal(state, 'alice', 'scout', 4, at), undefined)
  assert.match(fairUseRefusal(state, 'alice', 'scout', 3, at)!, /scout has taken 3 steps today/)
  assert.equal(fairUseRefusal(state, 'alice', 'other', 3, at), undefined)
  assert.equal(fairUseRefusal(state, 'alice', 'scout', 3, new Date('2026-11-27T00:00:01Z')), undefined)
})

function fakeModels(stopReason = 'stop') {
  const seen: Record<string, unknown>[] = []
  return {
    seen,
    models: {
      streamSimple: (_model: unknown, _context: unknown, options: Record<string, unknown>): Stream => {
        seen.push(options)
        const message = { role: 'assistant', stopReason, content: [{ type: 'text', text: 'ok' }], usage: { input: 10, output: 2, cacheRead: 0, cost: { total: 0.001 } } }
        return { result: async () => message }
      },
    } as unknown as Models,
  }
}

const tick = () => new Promise((r) => setImmediate(r))

test('metered models count calls marked as steps as steps, other calls only as tokens, and drop the step mark', async () => {
  const state = blank({ owners: { alice: { handle: 'alice.test', createdAt: '2026-11-01T00:00:00Z', spentUsd: 0 } } })
  const { models, seen } = fakeModels()
  const metered = meteredModels(models, 'alice', () => state, noop, noop, () => false, 'scout')
  const model = { provider: 'together', id: 'inkling', cost: { input: 1, output: 1 } }
  await advance({ thread: 't', latency: 'now', model, context: { messages: [] }, options: { [STEP_OPTION]: true } }, [directLane(metered, 0.05)], 0.05)
  metered.streamSimple(model as unknown as Model<Api>, { messages: [] }, {})
  await tick()
  assert.equal(seen[0].languidStep, undefined, 'the provider never sees the mark')
  const t = state.meter!.alice.days[new Date().toISOString().slice(0, 10)].scout
  assert.equal(t.steps, 1)
  assert.equal(t.hosted.calls, 2)
  assert.equal(t.hosted.input, 20)
  assert.ok((state.owners?.alice.spentUsd ?? 0) > 0, 'usage and credit still recorded')
})

test('a step refused before usage keeps its funding for run analytics; auxiliary calls do not overwrite it', () => {
  const tally = new RunTally()
  const models = { streamSimple: () => { throw new Error('402') } } as unknown as Models
  const metered = meteredModels(models, 'alice', () => blank(), noop, noop, (m) => m.provider === 'own')
  const call = (provider: string, step: boolean) => {
    const options = { [STEP_OPTION]: step, transport: 'auto' as const }
    return withRunTally(tally, () => metered.streamSimple({ provider, id: 'inkling' } as Model<Api>, { messages: [] }, options))
  }
  assert.throws(() => call('own', true), /402/)
  assert.equal(tally.lastStepOwnKey, true)
  assert.equal(tally.ownKey, false)
  assert.throws(() => call('together', false), /402/)
  assert.equal(tally.lastStepOwnKey, true)
  assert.equal(tally.lastStepProvider, 'own')
  assert.throws(() => call('together', true), /402/)
  assert.equal(tally.lastStepOwnKey, false)
  assert.equal(tally.lastStepProvider, 'together')
})

test('a failed step counts, and the fair-use limit refuses the next step but not other calls', async (t) => {
  const before = process.env.LANGUID_FAIR_USE_STEPS
  process.env.LANGUID_FAIR_USE_STEPS = '1'
  t.after(() => (before === undefined ? delete process.env.LANGUID_FAIR_USE_STEPS : (process.env.LANGUID_FAIR_USE_STEPS = before)))
  const state = blank({ owners: { alice: { handle: 'alice.test', createdAt: '2026-11-01T00:00:00Z', spentUsd: 0 } } })
  const { models } = fakeModels('error')
  const metered = meteredModels(models, 'alice', () => state, noop, noop, () => true, 'scout')
  const model = { provider: 'together', id: 'inkling', cost: { input: 1, output: 1 } }
  const lanes = [directLane(metered, 0.05)]
  await assert.rejects(advance({ thread: 't', latency: 'now', model, context: { messages: [] }, options: { [STEP_OPTION]: true } }, lanes, 0.05))
  await tick()
  const day = state.meter!.alice.days[new Date().toISOString().slice(0, 10)].scout
  assert.equal(day.steps, 1)
  assert.equal(day.failedSteps, 1)
  assert.equal(day.ownKey.calls, 1)
  await assert.rejects(advance({ thread: 't', latency: 'now', model, context: { messages: [] }, options: { [STEP_OPTION]: true } }, lanes, 0.05), FairUseError)
  assert.doesNotThrow(() => metered.streamSimple(model as unknown as Model<Api>, { messages: [] }, {}))
  // The installation owner (no owner entry) has no limit.
  const install = meteredModels(models, 'root', () => blank({ meter: state.meter }), noop, noop, () => true, 'scout')
  state.meter!.root = state.meter!.alice
  await assert.rejects(advance({ thread: 't', latency: 'now', model, context: { messages: [] }, options: { [STEP_OPTION]: true } }, [directLane(install, 0.05)], 0.05), (e: unknown) => !(e instanceof FairUseError))
})

test('estimateCosts spreads the bills: service by steps, Modal by sandbox time and sandbox calls, PDS by bytes on Languid', () => {
  const state = blank()
  const d = new Date('2026-11-10T12:00:00Z')
  for (let i = 0; i < 300; i++) meterStep(state, 'alice', 'scout', { input: 1, output: 1, cached: 0 }, d)
  for (let i = 0; i < 100; i++) meterStep(state, 'alice', 'writer', { input: 1, output: 1, cached: 0, ownKey: true }, d)
  for (let i = 0; i < 600; i++) meterStep(state, 'bob', 'own-pds', { input: 1, output: 1, cached: 0 }, d)
  meterRun(state, 'alice', 'scout', { kind: 'chat', durationMs: 1, tools: { sandbox: 3 } }, d)
  meterRun(state, 'alice', 'writer', { kind: 'chat', durationMs: 1, tools: { sandbox: 1 } }, d)
  meterSandbox(state, 'alice', 3600, d)
  meterStorage(state, 'alice', 'scout', { location: 'languid', records: 10, recordBytes: 1e9, blobBytes: 0 }, d)
  meterStorage(state, 'bob', 'own-pds', { location: 'own', records: 10, recordBytes: 5e9, blobBytes: 0 }, d)
  // Outside the period: not counted.
  meterStep(state, 'alice', 'scout', { input: 1, output: 1, cached: 0 }, new Date('2026-12-01T00:00:00Z'))
  const e = estimateCosts(state, { from: '2026-11-01', to: '2026-12-01', serviceUsd: 10, pdsUsd: 4, modalUsd: 2 })
  assert.equal(e.steps, 1000)
  assert.equal(e.usdPerStep, 0.01)
  assert.equal(e.usdPerSandboxHour, 2)
  assert.equal(e.languidGb, 1)
  const by = Object.fromEntries(e.agents.map((a) => [`${a.owner}/${a.agent}`, a]))
  assert.equal(by['alice/scout'].serviceUsd, 3)
  assert.equal(by['alice/scout'].sandboxSeconds, 2700)
  assert.equal(by['alice/scout'].sandboxUsd, 1.5)
  assert.equal(by['alice/writer'].sandboxUsd, 0.5)
  assert.equal(by['alice/scout'].pdsUsd, 4)
  assert.equal(by['bob/own-pds'].pdsUsd, 0, "storage on the owner's own PDS isn't Languid's cost")
  assert.equal(by['bob/own-pds'].serviceUsd, 6, 'but their steps are')
  assert.equal(by['alice/scout'].totalUsd, 8.5)
  assert.deepEqual(e.owners.map((o) => [o.owner, Number(o.totalUsd.toFixed(2)), o.agents]), [['alice', 10, 2], ['bob', 6, 1]])
  const text = costReport(e, { alice: 'alice.test' })
  assert.match(text, /per step \$0\.01/)
  assert.match(text, /alice\.test {2}\$10\.00/)
  assert.match(text, /\(own PDS\)/)
})

test('sandbox time with no sandbox calls is shared evenly, or kept by the owner when they have no agents metered', () => {
  const state = blank()
  const d = new Date('2026-11-10T12:00:00Z')
  meterSandbox(state, 'carol', 7200, d)
  meterStep(state, 'dave', 'a', { input: 1, output: 1, cached: 0 }, d)
  meterStep(state, 'dave', 'b', { input: 1, output: 1, cached: 0 }, d)
  meterSandbox(state, 'dave', 7200, d)
  const e = estimateCosts(state, { from: '2026-11-01', to: '2026-12-01', serviceUsd: 0, pdsUsd: 0, modalUsd: 4 })
  const by = Object.fromEntries(e.agents.map((a) => [`${a.owner}/${a.agent}`, a]))
  assert.equal(by['carol/'].sandboxUsd, 2)
  assert.equal(by['dave/a'].sandboxUsd, 1)
  assert.equal(by['dave/b'].sandboxUsd, 1)
})

test('billsFrom reads the admin costs flags', () => {
  const now = new Date('2026-11-26T12:00:00Z')
  assert.deepEqual(billsFrom({}, now), { from: '2026-11-01', to: '2026-11-27', serviceUsd: 0, pdsUsd: 0, modalUsd: 0 })
  assert.deepEqual(billsFrom({ from: '2026-10-01', to: '2026-11-01', 'service-usd': '7.5', 'modal-usd': '20' }, now), { from: '2026-10-01', to: '2026-11-01', serviceUsd: 7.5, pdsUsd: 0, modalUsd: 20 })
  assert.throws(() => billsFrom({ from: '2026-11-01', to: '2026-10-01' }, now))
  assert.throws(() => billsFrom({ 'pds-usd': '-1' }, now))
})

test('the step mark is set by the service, never inside advance(): remote workers pass advance() straight to unmetered models', async () => {
  const { models, seen } = fakeModels()
  const model = { provider: 'together', id: 'inkling', cost: { input: 1, output: 1 } }
  await advance({ thread: 't', latency: 'soon', model, context: { messages: [] } }, [directLane(models, 0)], 0)
  assert.equal(seen[0][STEP_OPTION], undefined)
})
