// Run records (src/runs.ts) and the Activity tab that shows them (src/activity-page.ts): what a run
// tallies while it goes, the record it leaves, and how a page of them reads.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clientTurnRun, currentRun, RUN_EVENT_CHARS, RUN_EVENTS, runKey, Runs, RunTally, runRecord, runTotals, trimRunEvents, withRunTally, type RunRecord } from '../src/runs.ts'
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

test("a client's turn (pi): one record from its replies since the user's message, keyed by that message", () => {
  const msg = (rkey: string, role: 'user' | 'assistant', at: string, extra: Record<string, unknown> = {}) => ({
    rkey,
    value: { thread: 't1', role, author: 'did:plc:a', parts: [], createdAt: `2026-12-15T10:00:${at}Z`, ...extra } as never,
  })
  const step = { provider: 'p', model: 'm', usage: { input: 10, output: 2, cacheRead: 4, cacheWrite: 0 }, costUsdMicros: 1000, chargedUsdMicros: 1100 }
  const messages = [
    msg('u0', 'user', '00'),
    msg('a0', 'assistant', '01', { ...step, stopReason: 'stop' }),
    msg('u1', 'user', '10'),
    msg('a1', 'assistant', '11', { ...step, stopReason: 'toolUse' }),
    msg('a2', 'assistant', '12', { ...step, stopReason: 'error', errorMessage: 'overloaded' }),
    msg('a3', 'assistant', '15', { ...step, stopReason: 'stop' }),
    msg('x', 'assistant', '16', { ...step, thread: 't2', stopReason: 'stop' }),
  ]
  const calls = [{ value: { thread: 't1', message: 'a1', callId: 'c', index: 0, tool: 'bash', argumentsJson: '{}', assignedComputer: 'box', createdAt: '' } }]
  assert.equal(clientTurnRun('t1', messages, calls, 'a1', 'pi'), undefined, 'a reply that asks for tools ends nothing')
  assert.equal(clientTurnRun('t1', messages, calls, 'nope', 'pi'), undefined)
  const failed = clientTurnRun('t1', messages.slice(0, 5), calls, 'a2', 'pi')!
  assert.equal(failed.rkey, 'u1')
  assert.equal(failed.record.status, 'error')
  assert.equal(failed.record.error, 'overloaded')
  const done = clientTurnRun('t1', messages, calls, 'a3', 'pi')!
  assert.equal(done.rkey, 'u1', 'the retry that answered rewrites the same record')
  assert.deepEqual([done.record.kind, done.record.via, done.record.status, done.record.model], ['chat', 'pi', 'done', 'p/m'])
  assert.deepEqual([done.record.startedAt, done.record.finishedAt, done.record.durationMs], ['2026-12-15T10:00:10Z', '2026-12-15T10:00:15Z', 5000])
  assert.deepEqual([done.record.modelCalls, done.record.inputTokens, done.record.outputTokens, done.record.cachedTokens], [3, 30, 6, 12])
  assert.deepEqual([done.record.costUsdMicros, done.record.chargedUsdMicros, done.record.toolCalls, done.tally.tools.runner], [3000, 3300, 1, 1])
  assert.equal(clientTurnRun('t1', messages, calls, 'a0', 'pi')!.rkey, 'u0')
  const stopped = clientTurnRun('t1', [msg('a9', 'assistant', '20', { ...step, stopReason: 'aborted' })], [], 'a9', 'cli')!
  assert.deepEqual([stopped.rkey, stopped.record.status, stopped.record.via], ['a9', 'stopped', 'cli'])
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

test('the Runs view of Threads (Activity until 2026-12-16) reads each run in words', () => {
  assert.equal(duration(400), 'under 1s')
  assert.equal(duration(134_000), '2m 14s')
  assert.equal(duration(3_780_000), '1h 3m')
  assert.equal(tokens(12_400), '12.4k tokens')
  assert.equal(tokens(1), '1 token')
  assert.equal(costText(rec()), '$0.03')
  assert.equal(costText(rec({ chargedUsdMicros: 0, ownKey: true })), 'Your key')
  assert.equal(costText(rec({ chargedUsdMicros: 0 })), undefined)
  const machines = new Map([['k1', 'Memory']])
  assert.equal(startedBy(rec({ kind: 'machine', machine: 'k1' }), machines), 'Routine: Memory')
  assert.equal(startedBy(rec({ kind: 'helper', via: 'agent' }), machines), 'Task')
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
  assert.match(html, /<title>Threads · Languid<\/title>/)
  assert.match(html, /<h1(?: class="dup")?>Threads<\/h1>/)
  assert.match(html, /<a href="\/agents\/scout\/threads">Threads<\/a><a href="\/agents\/scout\/threads\?view=runs" aria-current="page">Runs<\/a>/, 'Threads | Runs, with Runs current')
  assert.match(html, /<a href="\/agents\/scout\/threads\?view=runs&show=failed">Failed<\/a>/)
  assert.match(html, /<a href="\/agents\/scout\/threads\?view=runs" aria-current="true">All<\/a>/)
  assert.match(html, /href="\/agents\/scout\/threads\?view=runs&before=a">Older/)
  assert.doesNotMatch(html, /\/agents\/scout\/activity/, 'nothing links to the old address')
})

test('live runs: one active run per thread, kept by id until pruned', () => {
  const runs = new Runs<{ id: string; agent: string; thread: string; status: string }>()
  const a = { id: 'a', agent: 'ann', thread: 't1', status: 'running' }
  const b = { id: 'b', agent: 'ann', thread: 't2', status: 'running' }
  const c = { id: 'c', agent: 'bob', thread: 't1', status: 'running' }
  for (const r of [a, b, c]) runs.start(r)
  assert.equal(runKey('ann', 't1'), 'ann/t1')
  assert.equal(runs.activeFor('ann', 't1'), a)
  assert.equal(runs.activeId('bob', 't1'), 'c')
  assert.ok(runs.busy('ann', 't2') && !runs.busy('ann', 't3'))
  assert.equal(runs.activeCount, 3)
  assert.deepEqual(runs.active('ann').map((x) => x.thread), ['t1', 't2'])
  assert.deepEqual(runs.active().map((x) => x.id), ['a', 'b', 'c'])

  // A later run on the thread takes the claim; the earlier one is no longer current but stays kept.
  const a2 = { id: 'a2', agent: 'ann', thread: 't1', status: 'running' }
  runs.start(a2)
  assert.ok(runs.isCurrent(a2) && !runs.isCurrent(a))
  assert.equal(runs.get('a'), a)
  assert.equal(runs.activeCount, 3)

  runs.release('ann', 't1')
  assert.equal(runs.activeFor('ann', 't1'), undefined)
  assert.equal(runs.get('a2'), a2, 'releasing the thread keeps the run')

  runs.prune(2)
  assert.deepEqual(runs.list().map((x) => x.id), ['c', 'a2'], 'the oldest go first')
  assert.equal(runs.activeId('ann', 't2'), 'b', 'a pruned run keeps its claim')
  assert.equal(runs.activeFor('ann', 't2'), undefined)
  runs.remove('c')
  assert.deepEqual(runs.list().map((x) => x.id), ['a2'])
})

test('live runs: controls and the approvals waiting on the owner', async () => {
  const runs = new Runs<{ id: string; agent: string; thread: string }, 'ask' | 'deny'>()
  runs.start({ id: 'r', agent: 'ann', thread: 't' })
  assert.equal(runs.approvalsWaiting('r'), 0)
  const approvals = new Map<string, (approved: boolean) => void>()
  let mode: 'ask' | 'deny' = 'ask'
  let stopped = false
  runs.setControls('r', { approvals, stop: () => { stopped = true }, mode: () => mode, setMode: (m) => { mode = m } })
  approvals.set('call1', () => undefined)
  approvals.set('call2', () => undefined)
  assert.equal(runs.approvalsWaiting('r'), 2)
  await runs.controls('r')?.setMode?.('deny')
  assert.equal(runs.controls('r')?.mode?.(), 'deny')
  await runs.controls('r')?.stop()
  assert.ok(stopped)
  runs.dropControls('r')
  assert.equal(runs.controls('r'), undefined)
  assert.equal(runs.approvalsWaiting('r'), 0)
})

test("a finished run's long tool outputs and arguments are trimmed; its text and short fields stay whole", () => {
  const long = 'x'.repeat(5000)
  const events = [
    { seq: 0, type: 'text', text: long },
    { seq: 1, type: 'tool_call', id: 'c', tool: 'bash', arguments: long },
    { seq: 2, type: 'tool_result', id: 'c', tool: 'bash', output: long, isError: false },
    { seq: 3, type: 'tool_result', id: 'd', tool: 'ls', output: 'short', isError: false },
  ]
  assert.equal(trimRunEvents(events, 100), 2 * 4900)
  assert.equal(events[0].text, long)
  assert.equal(events[1].arguments, `${'x'.repeat(100)}… [4900 more characters, in the thread's records]`)
  assert.equal(events[2].output?.startsWith('x'.repeat(100) + '…'), true)
  assert.equal(events[3].output, 'short')
  assert.equal(trimRunEvents(events, RUN_EVENT_CHARS), 0)
})
