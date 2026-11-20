// Run records (src/runs.ts) and the Activity tab that shows them (src/activity-page.ts): what a run
// tallies while it goes, the record it leaves, and how a page of them reads.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentRun, RUN_EVENTS, RunTally, runRecord, runTotals, withRunTally, type RunRecord } from '../src/runs.ts'
import { activityPage, costText, duration, matches, parseFilter, startedBy, tokens } from '../src/activity-page.ts'
import { usageTag } from '../src/usage.ts'

test('a run tallies its calls across awaits, and keeps an outer Machine tag', async () => {
  const t = new RunTally()
  await usageTag.run({ machine: 'm1' }, () =>
    withRunTally(t, async () => {
      await new Promise((r) => setTimeout(r, 1))
      assert.equal(usageTag.getStore()?.machine, 'm1')
      currentRun()?.addCall({ model: 'together/x', input: 100, output: 20, cached: 50, cost: 0.0012345, charged: 0.0013 })
      currentRun()?.tool()
      currentRun()?.note('asked', 'bash')
      currentRun()?.note('approved', 'bash')
    }),
  )
  assert.equal(currentRun(), undefined, 'outside the run there is no tally')
  const r = runRecord(t, { kind: 'chat', via: 'web', thread: 't1', model: 'fallback/m', status: 'done', startedAt: '2026-11-20T10:00:00.000Z', finishedAt: '2026-11-20T10:02:14.000Z' })
  assert.equal(r.model, 'together/x', "the calls' model wins")
  assert.equal(r.durationMs, 134_000)
  assert.equal(r.costUsdMicros, 1235)
  assert.equal(r.chargedUsdMicros, 1300)
  assert.deepEqual([r.inputTokens, r.outputTokens, r.cachedTokens, r.modelCalls, r.toolCalls], [100, 20, 50, 1, 1])
  assert.deepEqual(r.approvals, { asked: 1, approved: 1, denied: 0, auto: 0 })
  assert.equal(r.events?.length, 2)
  assert.ok(Object.values(r).every((v) => typeof v !== 'number' || Number.isInteger(v)), 'no floats in a record')
})

test('events stop at the cap, counts go on; errors are scrubbed', () => {
  const t = new RunTally()
  for (let i = 0; i < RUN_EVENTS + 10; i++) t.note('denied', 'bash')
  const r = runRecord(t, { kind: 'machine', machine: 'k', thread: 't', model: 'p/m', status: 'error', error: new Error('failed with sk-abcdefghijklmnopqrstuvwxyz0123456789 in /Users/cameron/x'), startedAt: new Date().toISOString() })
  assert.equal(r.events?.length, RUN_EVENTS)
  assert.equal(r.approvals.denied, RUN_EVENTS + 10)
  assert.doesNotMatch(r.error!, /cameron|sk-abcdef/)
})

const rec = (over: Partial<RunRecord> = {}): RunRecord => ({
  kind: 'chat', via: 'web', thread: 't1', model: 'together/inkling', status: 'done', startedAt: '2026-11-20T10:00:00.000Z', finishedAt: '2026-11-20T10:00:42.000Z', durationMs: 42_000,
  modelCalls: 2, inputTokens: 12_000, outputTokens: 400, cachedTokens: 0, costUsdMicros: 30_000, chargedUsdMicros: 31_500, toolCalls: 3, approvals: { asked: 2, approved: 1, denied: 1, auto: 0 }, createdAt: '2026-11-20T10:00:42.000Z', ...over,
})

test('the Activity tab reads each run in words', () => {
  assert.equal(duration(400), 'under 1s')
  assert.equal(duration(134_000), '2m 14s')
  assert.equal(duration(3_780_000), '1h 3m')
  assert.equal(tokens(12_400), '12.4k tokens')
  assert.equal(tokens(1), '1 token')
  assert.equal(costText(rec()), '$0.03')
  assert.equal(costText(rec({ chargedUsdMicros: 0, ownKey: true })), 'Your key')
  assert.equal(costText(rec({ chargedUsdMicros: 0 })), undefined)
  const machines = new Map([['k1', 'Memory keeper']])
  assert.equal(startedBy(rec({ kind: 'machine', machine: 'k1' }), machines), 'Machine: Memory keeper')
  assert.equal(startedBy(rec({ kind: 'helper', via: 'agent' }), machines), 'Helper')
  assert.equal(startedBy(rec({ via: 'discord' }), machines), 'Discord')
  assert.equal(parseFilter('nope'), 'all')
  assert.ok(matches(rec({ status: 'error' }), 'failed'))
  assert.ok(!matches(rec(), 'machine'))
  assert.deepEqual(runTotals([rec(), rec({ status: 'error' })]), { runs: 2, failed: 1, chargedUsd: 0.063, tokens: 24_800 })

  const html = activityPage({
    agent: 'scout', handle: 'scout.languid.ai', filter: 'all', zone: 'UTC',
    runs: [{ rkey: 'b', value: rec() }, { rkey: 'a', value: rec({ thread: 'gone', status: 'error', error: 'model <overloaded>' }) }],
    older: 'a', month: { runs: 2, failed: 1, chargedUsd: 0.063, tokens: 24_800 },
    threads: new Map([['t1', 'Plan the trip']]), machines, modelName: () => 'Inkling 2 Small',
  }).body
  assert.match(html, /<a href="\/agents\/scout\?thread=t1">Plan the trip<\/a>/)
  assert.match(html, /Asked you twice/)
  assert.match(html, /Failed/)
  assert.match(html, /model &#60;overloaded&#62;/, 'errors are escaped')
  assert.match(html, /href="\/agents\/scout\/activity\?before=a">Older/)
})
