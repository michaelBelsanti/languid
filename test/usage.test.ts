// Usage: each model call added up by day, agent and model, and the page that shows it.

import assert from 'node:assert/strict'
import test from 'node:test'
import { lastDays, recordUsage, summarizeUsage } from '../src/usage.ts'
import { ago, tokens, usagePage, usd } from '../src/usage-page.ts'
import type { State } from '../src/state.ts'
import type { RunKind } from '../src/runs.ts'
import type { TopRun } from '../src/usage.ts'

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
  assert.match(html, /href="\/billing">Billing/)
  assert.doesNotMatch(html, /Add credit/)
  assert.equal(html.match(/<span class="d/g)?.length, 7)
  assert.match(html, /Spent per day/)
  assert.match(html, /Scout the First/)
  assert.match(html, /deepseek-v4-flash/)
  assert.match(html, /Your key/)
  assert.doesNotMatch(html.replace(/<script src="\/forms\.js[^"]*" defer><\/script>/, ""), /<script/, "no script but the shared forms.js")
  const empty = usagePage({ range: 30, summary: summarizeUsage({} as any, 'did:x', 30), agentNames: {}, markupPct: 5 }).body
  assert.match(empty, /Nothing used a model in the last 30 days/)
  assert.match(empty, /No limit/)
})

test('numbers read the way people say them', () => {
  assert.equal(usd(0), '$0')
  assert.equal(usd(0.00001), 'under $0.0001')
  assert.equal(usd(0.001), '$0.001')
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

test('every call says why it spent: from the call, the code around it, or a fallback; runs add it up', async () => {
  const { usageTag, withSource } = await import('../src/usage.ts')
  const { RunTally, runRecord, withRunTally } = await import('../src/runs.ts')
  const state = {} as State
  const at = '2026-11-17T10:00:00Z'
  recordUsage(state, 'did:x', call(at, 'scout', 'together/judge', 0.001, { source: 'auto' }))
  withSource('idle', () => recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.02)))
  usageTag.run({ machine: 'm1' }, () => recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.5)))
  recordUsage(state, 'did:x', call(at, 'scout', 'search/tavily', 0.008), { fallback: 'search' })
  recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.01))
  // A run's own calls, and a check inside it, add up on its tally; the check keeps its own source.
  const tally = new RunTally()
  withRunTally(tally, () => {
    recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.1))
    recordUsage(state, 'did:x', call(at, 'scout', 'together/judge', 0.002, { source: 'auto' }))
  }, { source: 'schedule' })
  assert.equal(tally.modelCalls, 2)
  assert.equal(Number(tally.charged.toFixed(3)), 0.102)
  const day = state.usage!['did:x'].sources!['2026-11-17'] as Record<string, { calls: number }>
  assert.equal(day.auto.calls, 2)
  assert.equal(day.idle.calls, 1)
  assert.equal(day.machine.calls, 1, 'a Machine counts as one without a source')
  assert.equal(day.search.calls, 1)
  assert.equal(day.other.calls, 1)
  assert.equal(day.schedule.calls, 1)
  assert.equal(state.usage!['did:x'].recent[0].source, 'auto')

  const s = summarizeUsage(state, 'did:x', 7, new Date('2026-11-17T12:00:00Z'))
  assert.equal(s.bySource[0].name, 'machine')
  assert.deepEqual(s.byMachine.map((m) => `${m.agent}/${m.machine}`), ['scout/m1'])
  assert.equal(s.unattended.calls, 3, 'the Machine, the summary of a quiet chat and the scheduled wakeup')
  assert.equal(Number(s.unattended.charged.toFixed(2)), 0.62)

  // Runs from the agents' history: each day's costliest few; empty runs aren't listed.
  const rec = (charged: number, kind: RunKind = 'chat') => {
    const t = new RunTally()
    t.addCall({ model: 'm', input: 10, output: 5, cached: 0, cost: charged / 1.05, charged })
    return { agent: 'scout', value: runRecord(t, { kind, thread: `t${charged}`, model: 'm', status: 'done', startedAt: at, finishedAt: at }) }
  }
  const history = [0.1, 0.9, 0.3, 0.2, 0.5, 0.4, 0.05].map((c) => rec(c, c === 0.9 ? 'machine' : 'chat'))
  history.push({ agent: 'scout', value: runRecord(new RunTally(), { kind: 'chat', thread: 'empty', model: 'm', status: 'error', startedAt: at, finishedAt: at }) })
  const withRuns = summarizeUsage(state, 'did:x', 7, new Date('2026-11-17T12:00:00Z'), history)
  assert.deepEqual(withRuns.runs.map((r: TopRun) => r.charged), [0.9, 0.5, 0.4, 0.3, 0.2])
  assert.equal(withRuns.runs[0].source, 'machine')
  assert.equal(withRuns.runCounts.chat, 7)
  assert.ok(withRuns.runsKnown)
})

test('before reasons were kept, the agents\' run history says why; Discord runs are their own reason', async () => {
  const { RunTally, runRecord } = await import('../src/runs.ts')
  // 30 requests on Nov 10, kept before reasons were: a Machine run, a scheduled wakeup and a Discord chat cover 26 of them.
  const state = { usage: { 'did:x': { days: { '2026-11-10': { blip: { 'xai/grok': { calls: 30, input: 3000, output: 300, cached: 0, cost: 0, charged: 0 } } } }, recent: [] } } } as unknown as State
  const run = (kind: RunKind, calls: number, extra: { machine?: string; via?: string } = {}) => {
    const t = new RunTally()
    for (let i = 0; i < calls; i++) t.addCall({ model: 'xai/grok', input: 100, output: 10, cached: 0, cost: 0, charged: 0, ownKey: true })
    return { agent: 'blip', value: runRecord(t, { kind, thread: 'th', model: 'xai/grok', status: 'done', startedAt: '2026-11-10T08:00:00Z', finishedAt: '2026-11-10T08:01:00Z', ...extra }) }
  }
  const s = summarizeUsage(state, 'did:x', 30, new Date('2026-11-27T12:00:00Z'), [run('machine', 12, { machine: 'm1' }), run('wakeup', 4), run('chat', 10, { via: 'discord' })])
  const by = Object.fromEntries(s.bySource.map((x) => [x.name, x.totals.calls]))
  assert.deepEqual(by, { machine: 12, discord: 10, schedule: 4, before: 4 })
  assert.equal(s.unattended.calls, 16)
  assert.deepEqual(s.byMachine.map((m) => [m.machine, m.totals.calls]), [['m1', 12]])
  const html = usagePage({ range: 30, summary: s, agentNames: { blip: 'blip' }, markupPct: 5, machineNames: { 'blip/m1': 'Digest' }, zone: 'UTC' }).body
  assert.match(html, /<b>With nobody chatting<\/b> last 30 days: Routines: 1 run, 12 requests, 1\.3k tokens; Old schedules: 1 run, 4 requests, 440 tokens\./)
  assert.match(html, /Started from outside Languid<\/b>, by you or anyone who can message your agents: Discord messages: 1 run, 10 requests/)
  assert.match(html, /Turn off summaries of quiet chats, chat titles and ideas on Home in <a href="\/settings\/models#background">Settings/)
  assert.match(html, /title="The three ideas on Home|title="Routines running on their own/)
  assert.doesNotMatch(html, /Nothing ran/)
  // Without the history, the page doesn't claim nothing ran.
  const blind = usagePage({ range: 30, summary: summarizeUsage(state, 'did:x', 30, new Date('2026-11-27T12:00:00Z')), agentNames: {}, markupPct: 5 }).body
  assert.doesNotMatch(blind, /Nothing ran|No requests from routines/)
})

test('calls from before reasons were kept count as Before, so reasons add up to the total; untagged calls after that are Other', async () => {
  const state = { usage: { 'did:x': { days: { '2026-11-17': { scout: { m: { calls: 3, input: 30, output: 3, cached: 0, cost: 0.3, charged: 0.315 } } } }, recent: [] } } } as unknown as State
  recordUsage(state, 'did:x', call('2026-11-17T10:00:00Z', 'scout', 'm', 0.1, { source: 'chat' }))
  const s = summarizeUsage(state, 'did:x', 1, new Date('2026-11-17T12:00:00Z'))
  assert.deepEqual(s.bySource.map((x) => [x.name, x.totals.calls]), [['before', 3], ['chat', 1]])
  assert.equal(s.bySource.reduce((n, x) => n + x.totals.calls, 0), s.total.calls)
  // A day after reasons started: anything without one is Other, and the process counts it.
  const { untaggedUsage } = await import('../src/usage.ts')
  const before = untaggedUsage()
  state.usage!['did:x'].days['2026-11-18'] = { scout: { m: { calls: 2, input: 20, output: 2, cached: 0, cost: 0, charged: 0 } } }
  recordUsage(state, 'did:x', call('2026-11-18T10:00:00Z', 'scout', 'm', 0))
  assert.equal(untaggedUsage(), before + 1)
  const later = summarizeUsage(state, 'did:x', 1, new Date('2026-11-18T12:00:00Z'))
  assert.deepEqual(later.bySource.map((x) => [x.name, x.totals.calls]), [['other', 3]])
})

test('the page says what ran with nobody chatting, why it spent, and the costliest runs in the owner\'s zone', async () => {
  const { RunTally, runRecord } = await import('../src/runs.ts')
  const state = {} as State
  const now = new Date()
  const at = now.toISOString()
  recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.4, { source: 'machine', machine: 'm1' }))
  recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.1, { source: 'idle' }))
  recordUsage(state, 'did:x', call(at, 'scout', 'm', 0.2, { source: 'chat' }))
  const t = new RunTally()
  t.addCall({ model: 'openrouter/deepseek/deepseek-v4-flash', input: 1200, output: 300, cached: 800, cost: 0.38, charged: 0.4 })
  const history = [{ agent: 'scout', value: runRecord(t, { kind: 'machine', machine: 'm1', thread: 'th1', model: 'm', status: 'done', startedAt: at, finishedAt: at }) }]
  const view = (range: number, extra: object = {}) =>
    usagePage({ range, summary: summarizeUsage(state, 'did:x', range, new Date(), history), agentNames: { scout: 'Scout' }, markupPct: 5, machineNames: { 'scout/m1': 'Morning digest' }, zone: 'America/Denver', ...extra }).body
  const html = view(7)
  assert.match(html, /<b>With nobody chatting<\/b> last 7 days: Routines: 1 run, 1 request, 1\.1k tokens, \$0\.40; Summaries of quiet chats: 1 request, 1\.1k tokens, \$0\.10\./)
  assert.match(html, /What spent it/)
  assert.match(html, /Morning digest · Scout/)
  assert.match(html, /Nobody chatting/)
  assert.match(html, /What cost most each day<span>up to 5 a day, costliest first, times in America\/Denver/)
  assert.match(html, /href="\/agents\/scout\/activity"/)
  assert.match(html, /href="\/agents\/scout\?thread=th1">Routine: Morning digest<\/a>/)
  assert.match(html, /800 reused/)
  assert.match(view(1), /href="\/usage\?days=1" aria-current="page">Today/)
  assert.doesNotMatch(view(1), /per day/, 'no chart for one day')
  const quiet = {} as State
  recordUsage(quiet, 'did:x', call(at, 'scout', 'm', 0.2, { source: 'chat' }))
  // Nothing ran with nobody chatting: no box at all; the table says what spent.
  assert.doesNotMatch(usagePage({ range: 7, summary: summarizeUsage(quiet, 'did:x', 7, new Date(), []), agentNames: {}, markupPct: 5 }).body, /class="alone"|Nothing ran/)
  const sb = view(30, { sandbox: { active: true, usd: 10, hours: 3.25, included: 100, volume: true } })
  assert.match(sb, /Cloud sandbox<span>/)
  assert.match(sb, /3\.3 of 100 hours/)
  assert.match(sb, /\$10\.00 a month by card, spends no credit/)
  assert.match(sb, /Volume<\/b><small>Included with the sandbox/)
})

test('with a usage book open, calls go to usage.sqlite, survive a reopen, and state.json saves without usage', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { UsageBook, useUsageBook, ownerUsage, allUsage, forgetUsage } = await import('../src/usage.ts')
  const { keepUsageOutOfState, loadState, saveState } = await import('../src/state.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-usage-book-'))
  process.env.LANGUID_HOME = dir
  const file = path.join(dir, 'usage.sqlite')
  const at = '2026-12-09T10:00:00Z'
  const kept = { days: { '2026-12-08': { scout: { m: { calls: 3, input: 30, output: 3, cached: 0, cost: 0.3, charged: 0.3 } } } }, recent: [] }
  const book = new UsageBook(file)
  try {
    // Moving from state.json: owners the book lacks come over; one it has keeps its own row.
    assert.equal(book.importMissing({ 'did:a': kept }), 1)
    useUsageBook(book)
    keepUsageOutOfState(true)
    const state = { pds: 'p', agents: {}, runners: {} } as unknown as State
    recordUsage(state, 'did:a', call(at, 'scout', 'm', 0.1, { source: 'chat' }))
    recordUsage(state, 'did:b', call(at, 'scout', 'm', 0.2, { source: 'chat' }))
    assert.equal(state.usage, undefined, 'nothing lands in state')
    assert.equal(book.importMissing({ 'did:a': { days: {}, recent: [] } }), 0)
    assert.equal(ownerUsage(state, 'did:a')!.days['2026-12-08'].scout.m.calls, 3)
    assert.equal(summarizeUsage(state, 'did:a', 2, new Date(at)).total.calls, 4)
    assert.deepEqual(Object.keys(allUsage(state)).sort(), ['did:a', 'did:b'])
    forgetUsage(state, 'did:b')
    assert.equal(ownerUsage(state, 'did:b'), undefined)
    // A state still carrying usage (loaded before the move) saves without it.
    saveState({ ...state, usage: { 'did:z': kept } } as State)
    assert.equal(loadState().usage, undefined)
  } finally {
    useUsageBook(undefined)
    keepUsageOutOfState(false)
    book.close()
  }
  const again = new UsageBook(file)
  assert.equal(again.get('did:a')!.recent.length, 1)
  assert.equal(again.get('did:b'), undefined)
  again.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
