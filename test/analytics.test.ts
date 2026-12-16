// Product analytics (src/analytics/): registry checks, pseudonyms, consent, folding, once, batches by
// day, rollups (incremental and rebuilt from batches agree), retention, and the funnel. No dev stack:
// a fake space with an op log stands in.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import { Analytics, type AnalyticsStore, type Batch, definitionErrors, type EventType, funnel, type PropType, pseudonym, pseudonymKey, Registry, type Rollup, series, dayRange, weekOf, type FirstSeen } from '../src/analytics/index.ts'
import type { FunnelEvent } from '../src/funnel.ts'
import { ANALYTICS_NS, funnelAnalytics, LANGUID_EVENTS } from '../src/analytics-events.ts'
import { routeTemplate } from '../src/visits.ts'

const SINCE = '2026-11-01T00:00:00Z'
const TYPES: EventType[] = [
  { name: 'signup.completed', description: 'Signed up.', class: 'essential', subject: 'did', props: {}, retentionDays: 400, once: true, since: SINCE },
  { name: 'agent.created', description: 'Made an agent.', class: 'essential', subject: 'did', props: { kind: { type: 'enum', values: ['chat', 'task'] } }, retentionDays: 400, once: true, since: SINCE },
  { name: 'page.viewed', description: 'Opened a page.', class: 'usage', subject: 'pseudonym', props: { route: { type: 'route' } }, retentionDays: 30, fold: true, since: SINCE },
  { name: 'turn.done', description: 'A turn ended.', class: 'essential', subject: 'none', props: { ms: { type: 'duration' }, ok: { type: 'bool' }, v: { type: 'version' } }, retentionDays: 7, since: SINCE },
]

/** A space in memory, with an op log like listRepoOps (revs ascending, `since` exclusive). */
function fakeStore() {
  const data = new Map<string, Map<string, unknown>>()
  const ops: { rev: string; collection: string; rkey: string; cid: string | null; prev: string | null; value?: unknown }[] = []
  let rev = 0
  const col = (c: string) => data.get(c) ?? (data.set(c, new Map()), data.get(c)!)
  const nextRev = () => String(++rev).padStart(10, '0')
  const store: AnalyticsStore & { failing?: boolean } = {
    async put(c, rkey, record) {
      if (store.failing) throw new Error('space down')
      const had = col(c).has(rkey)
      col(c).set(rkey, structuredClone(record))
      ops.push({ rev: nextRev(), collection: c, rkey, cid: `cid${rev}`, prev: had ? 'x' : null, value: structuredClone(record) })
    },
    async get<T>(c: string, rkey: string) {
      const v = col(c).get(rkey)
      return v === undefined ? null : { value: structuredClone(v) as T }
    },
    async delete(c, rkey) {
      col(c).delete(rkey)
      ops.push({ rev: nextRev(), collection: c, rkey, cid: null, prev: 'x' })
    },
    async list<T>(c: string) {
      return [...col(c)].sort((a, b) => a[0].localeCompare(b[0])).map(([rkey, value]) => ({ rkey, value: structuredClone(value) as T }))
    },
    async opsSince(since) {
      return { ops: ops.filter((o) => o.rev > since).map((o) => structuredClone(o)), complete: true }
    },
    async latestCommit() {
      return { rev: String(rev).padStart(10, '0') }
    },
  }
  return { store, data, col }
}

function setup(o: { consent?: (did: string) => boolean; now?: number; types?: EventType[] } = {}) {
  const f = fakeStore()
  let now = o.now ?? Date.parse('2026-11-20T10:00:00Z')
  const logs: string[] = []
  const a = new Analytics({ namespace: 'test.analytics', store: async () => f.store, types: o.types ?? TYPES, secret: 'k'.repeat(32), consent: o.consent ?? (() => true), writer: 'test', log: (l) => logs.push(l), clock: () => now })
  return { a, ...f, logs, at: (iso: string) => (now = Date.parse(iso)), advance: (ms: number) => (now += ms) }
}

/** Why the registry said no ('' when it said yes). */
const why = (r: ReturnType<Registry['check']>) => ('reason' in r ? r.reason : '')

const batches = (col: (c: string) => Map<string, unknown>) => [...col('test.analytics.eventBatch').values()] as Batch[]
const rollups = (col: (c: string) => Map<string, unknown>) => [...col('test.analytics.rollup').values()] as Rollup[]

test('analytics: the registry refuses bad definitions, unknown types, unknown props and values that don\'t fit', () => {
  assert.deepEqual(definitionErrors(TYPES[0]), [])
  assert.match(definitionErrors({ ...TYPES[2], subject: 'did' }).join(), /usage events can't carry a DID/)
  assert.match(definitionErrors({ ...TYPES[0], name: 'Signup' }).join(), /lowercase words/)
  assert.match(definitionErrors({ ...TYPES[3], once: true }).join(), /once needs a subject/)
  assert.match(definitionErrors({ ...TYPES[1], props: { kind: { type: 'string' } as unknown as PropType } }).join(), /type must be one of/)
  assert.throws(() => new Registry([TYPES[0], TYPES[0]]), /defined twice/)
  const r = new Registry(TYPES)
  assert.equal(r.check('nope.event', {}).ok, false)
  assert.match(why(r.check('agent.created', { name: 'my secret' })), /no prop name/)
  assert.match(why(r.check('agent.created', { kind: 'other' })), /must be one of chat, task/)
  assert.match(why(r.check('page.viewed', { route: '/agents/my secret project' })), /route template/)
  assert.match(why(r.check('page.viewed', { route: 'https://x.test/a' })), /route template/)
  assert.match(why(r.check('turn.done', { ms: -1 })), /milliseconds/)
  assert.match(why(r.check('turn.done', { ok: 'yes' })), /true or false/)
  assert.match(why(r.check('turn.done', { v: 'a b' })), /version/)
  assert.deepEqual(r.check('turn.done', { ms: 1200, ok: true, v: 'e24abd9', extra: undefined }), { ok: true, type: TYPES[3], props: { ms: 1200, ok: true, v: 'e24abd9' } })
  // Every route template the service counts fits the route type.
  for (const p of ['/', '/inbox', '/agents/x/settings', '/agents/x/threads/3lbcd2x7k2s2a', '/admin/owners/robin.languid.ai', '/docs/getting-started', '/billing/usage']) {
    const route = routeTemplate('GET', p, 'text/html')!
    assert.equal(r.check('page.viewed', { route }).ok, true, route)
  }
})

test('analytics: Languid\'s event types are valid, and funnel steps map onto them', () => {
  const r = new Registry(LANGUID_EVENTS)
  for (const t of LANGUID_EVENTS) assert.notEqual(t.class === 'usage' && t.subject, 'did')
  const did = 'did:plc:abc'
  const cases: [Omit<FunnelEvent, 'createdAt'>, string | undefined][] = [
    [{ step: 'signed-up', owner: did }, 'signup.completed'],
    [{ step: 'model-setup-opened', owner: did }, 'model_setup.opened'],
    [{ step: 'model-setup-attempted', owner: did }, 'model_setup.attempted'],
    [{ step: 'model-setup-connected', owner: did }, 'model_setup.connected'],
    [{ step: 'signed-in', owner: did, detail: 'web' }, 'signin.completed'],
    [{ step: 'signed-in', owner: did, detail: 'backfill' }, undefined],
    [{ step: 'sign-up-failed', owner: 'invite:abc' }, undefined],
    [{ step: 'onboarding-step', owner: did, detail: 'job: x' }, undefined],
    [{ step: 'onboarded', owner: did, detail: 'skipped' }, 'onboarding.completed'],
    [{ step: 'first-chat', owner: did, detail: 'telegram' }, 'first_chat.sent'],
    [{ step: 'sign-in-failed', owner: did, detail: 'The PDS said no: secret' }, 'signin.failed'],
  ]
  for (const [e, type] of cases) {
    const a = funnelAnalytics({ createdAt: SINCE, ...e })
    assert.equal(a?.type, type, e.step)
    // Every mapped event passes the registry: a failure's reason never travels.
    if (a) assert.equal(r.check(a.type, a.props).ok, true, `${a.type} ${JSON.stringify(a.props)}`)
  }
  assert.deepEqual(funnelAnalytics({ step: 'first-chat', owner: did, detail: 'telegram', createdAt: SINCE })?.props, { via: 'other' })
  assert.deepEqual(funnelAnalytics({ step: 'model-setup-attempted', owner: did, detail: 'private', createdAt: SINCE })?.props, {})
  // The lexicons load, and a batch and a rollup as written are valid records.
  const dir = path.resolve(import.meta.dirname, '../lexicons')
  const lex = new Lexicons(fs.readdirSync(dir).filter((f) => f.startsWith(`${ANALYTICS_NS}.`)).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))))
  lex.assertValidRecord(`${ANALYTICS_NS}.eventBatch`, { $type: `${ANALYTICS_NS}.eventBatch`, writer: 'x', day: '2026-11-20', events: [{ type: 'page.viewed', subject: 'ab', props: { route: '/' }, at: '2026-11-20T10:00:00.000Z', count: 2 }], createdAt: '2026-11-20T10:00:00.000Z' })
  lex.assertValidRecord(`${ANALYTICS_NS}.rollup`, { $type: `${ANALYTICS_NS}.rollup`, day: '2026-11-20', type: 'page.viewed', total: 3, uniqueSubjects: 1, counts: [{ prop: 'route', value: '/', n: 3 }], updatedAt: '2026-11-20T10:00:00.000Z' })
  lex.assertValidRecord(`${ANALYTICS_NS}.consent`, { $type: `${ANALYTICS_NS}.consent`, usage: true, updatedAt: '2026-11-20T10:00:00.000Z' })
})

test('analytics: subjects are the DID, a stable keyed pseudonym, or nobody; usage needs consent', async () => {
  const consenting = new Set(['did:plc:yes'])
  const s = setup({ consent: (d) => consenting.has(d) })
  assert.deepEqual(s.a.track('signup.completed', 'did:plc:yes'), { ok: true })
  assert.deepEqual(s.a.track('page.viewed', 'did:plc:no', { route: '/' }), { ok: true, dropped: 'consent' })
  assert.deepEqual(s.a.track('page.viewed', 'did:plc:yes', { route: '/' }), { ok: true })
  assert.deepEqual(s.a.track('turn.done', undefined, { ms: 5 }), { ok: true })
  assert.equal(s.a.track('signup.completed', undefined).ok, false)
  assert.equal(s.a.track('signup.completed', 'robin.test').ok, false)
  assert.equal(s.a.track('bogus.event', 'did:plc:yes').ok, false)
  await s.a.flush({ final: true, rollup: false })
  const events = batches(s.col).flatMap((b) => b.events)
  assert.equal(events.length, 3)
  const byType = Object.fromEntries(events.map((e) => [e.type, e]))
  assert.equal(byType['signup.completed'].subject, 'did:plc:yes')
  const p = byType['page.viewed'].subject!
  assert.match(p, /^[0-9a-f]{32}$/)
  assert.notEqual(p, 'did:plc:yes')
  assert.equal(p, pseudonym(pseudonymKey('k'.repeat(32)), 'did:plc:yes'))
  assert.notEqual(p, pseudonym(pseudonymKey('another secret'), 'did:plc:yes'), 'a new secret unlinks pseudonyms')
  assert.equal(byType['turn.done'].subject, undefined)
  assert.ok(!JSON.stringify(batches(s.col)).includes('did:plc:no'))
  // A refusal is logged once per reason.
  s.a.track('bogus.event', 'did:plc:yes')
  assert.equal(s.logs.filter((l) => l.includes('unknown event type bogus.event')).length, 1)
})

test('analytics: repeats fold for five minutes into one event with a count; once types drop repeats', async () => {
  const s = setup()
  for (let i = 0; i < 3; i++) {
    s.a.track('page.viewed', 'did:plc:a', { route: '/inbox' })
    s.advance(60_000)
  }
  s.a.track('page.viewed', 'did:plc:a', { route: '/' })
  await s.a.flush({ rollup: false })
  assert.equal(batches(s.col).length, 0, 'folded events wait out their five minutes')
  s.advance(5 * 60_000)
  s.a.track('page.viewed', 'did:plc:a', { route: '/inbox' })
  await s.a.flush({ rollup: false })
  const written = batches(s.col).flatMap((b) => b.events)
  assert.deepEqual(written.map((e) => [e.props.route, e.count ?? 1]).sort(), [['/', 1], ['/inbox', 3]])
  await s.a.flush({ final: true, rollup: false })
  assert.equal(batches(s.col).flatMap((b) => b.events).length, 3, 'shutdown writes the open fold')

  assert.deepEqual(s.a.track('agent.created', 'did:plc:a', { kind: 'chat' }), { ok: true })
  assert.deepEqual(s.a.track('agent.created', 'did:plc:a', { kind: 'task' }), { ok: true, dropped: 'once' })
})

test('analytics: one batch per UTC day, at most 200 events each; nothing lost while the space is down', async () => {
  const s = setup({ now: Date.parse('2026-11-20T23:59:30Z') })
  for (let i = 0; i < 250; i++) s.a.track('turn.done', undefined, { ms: i })
  s.advance(60_000)
  s.a.track('turn.done', undefined, { ms: 1 })
  s.store.failing = true
  await s.a.flush({ rollup: false })
  assert.equal(batches(s.col).length, 0)
  s.store.failing = false
  await s.a.flush({ rollup: false })
  const bs = batches(s.col)
  assert.deepEqual(bs.map((b) => [b.day, b.events.length]).sort(), [['2026-11-20', 200], ['2026-11-20', 50], ['2026-11-21', 1]])
  assert.ok(bs.every((b) => b.events.every((e) => e.at.startsWith(b.day))))
})

test('analytics: rollups count totals, unique subjects and prop values, incrementally and rebuilt alike', async () => {
  const s = setup()
  const day1 = '2026-11-20', day2 = '2026-11-21'
  s.at(`${day1}T10:00:00Z`)
  s.a.track('signup.completed', 'did:plc:a')
  s.a.track('agent.created', 'did:plc:a', { kind: 'chat' })
  s.a.track('signup.completed', 'did:plc:b')
  for (const ms of [100, 300]) s.a.track('turn.done', undefined, { ms, ok: true })
  s.a.track('page.viewed', 'did:plc:a', { route: '/' })
  s.a.track('page.viewed', 'did:plc:a', { route: '/' })
  s.a.track('page.viewed', 'did:plc:b', { route: '/inbox' })
  await s.a.flush({ final: true, rollup: true })
  s.at(`${day2}T09:00:00Z`)
  s.a.track('agent.created', 'did:plc:b', { kind: 'task' })
  s.a.track('page.viewed', 'did:plc:a', { route: '/' })
  await s.a.flush({ final: true, rollup: false })
  // A second process that hasn't seen did:plc:a's agent writes it again: the rollup counts the first only.
  const other = new Analytics({ namespace: 'test.analytics', store: async () => s.store, types: TYPES, secret: 'k'.repeat(32), consent: () => true, clock: () => Date.parse(`${day2}T09:30:00Z`) })
  other.track('agent.created', 'did:plc:a', { kind: 'task' })
  await other.flush({ final: true, rollup: false })
  const r = await s.a.rollups.run()
  assert.equal(r.rebuilt, false)
  assert.equal(r.batches, 2)

  const get = (day: string, type: string) => rollups(s.col).find((x) => x.day === day && x.type === type)!
  assert.equal(get(day1, 'signup.completed').total, 2)
  assert.equal(get(day1, 'signup.completed').uniqueSubjects, 2)
  assert.equal(get(day1, 'page.viewed').total, 3)
  assert.equal(get(day1, 'page.viewed').uniqueSubjects, 2)
  assert.deepEqual(get(day1, 'page.viewed').counts, [{ prop: 'route', value: '/', n: 2 }, { prop: 'route', value: '/inbox', n: 1 }])
  assert.deepEqual(get(day1, 'turn.done').sums, [{ prop: 'ms', sum: 400 }])
  assert.deepEqual(get(day1, 'turn.done').counts, [{ prop: 'ok', value: 'true', n: 2 }])
  assert.equal(get(day2, 'agent.created').total, 1, 'the repeat from the other process is not counted')
  assert.deepEqual(get(day2, 'agent.created').counts, [{ prop: 'kind', value: 'task', n: 1 }])
  const firsts = [...s.col('test.analytics.firstSeen').values()] as FirstSeen[]
  assert.deepEqual(firsts.find((f) => f.type === 'agent.created')!.subjects.map((x) => x.subject), ['did:plc:a', 'did:plc:b'])

  // Running again with nothing new changes nothing.
  const before = JSON.stringify(rollups(s.col).map(({ updatedAt: _, ...x }) => x))
  assert.equal((await s.a.rollups.run()).batches, 0)
  // Rebuilt from the batches alone: the same counts.
  for (const k of [...s.col('test.analytics.rollup').keys()]) s.col('test.analytics.rollup').delete(k)
  s.col('test.analytics.firstSeen').clear()
  await s.a.rollups.rebuild()
  assert.equal(JSON.stringify(rollups(s.col).map(({ updatedAt: _, ...x }) => x)), before)
  // With no saved place in the op log, a run rebuilds.
  s.col('test.analytics.state').clear()
  assert.equal((await s.a.rollups.run()).rebuilt, true)
  assert.equal(JSON.stringify(rollups(s.col).map(({ updatedAt: _, ...x }) => x)), before)
})

test('analytics: retention prunes batches by type, closed days keep counts only, and pruned batches are not recounted', async () => {
  const s = setup({ now: Date.parse('2026-11-01T10:00:00Z') })
  s.a.track('turn.done', undefined, { ms: 1 })
  s.a.track('signup.completed', 'did:plc:a')
  s.a.track('page.viewed', 'did:plc:a', { route: '/' })
  await s.a.flush({ final: true, rollup: true })
  assert.ok(rollups(s.col).every((r) => r.subjects?.length === (r.type === 'turn.done' ? 0 : 1) && !r.closed), 'open days keep subject hashes')
  // Ten days on: turn.done (7 days) is gone from the batch, the rest stay; old days close.
  s.at('2026-11-11T10:00:00Z')
  await s.a.rollups.run()
  const bs = [...s.col('test.analytics.eventBatch').values()] as (Batch & { pruned?: boolean })[]
  assert.equal(bs.length, 1)
  assert.deepEqual(bs[0].events.map((e) => e.type).sort(), ['page.viewed', 'signup.completed'])
  assert.equal(bs[0].pruned, true)
  assert.ok(rollups(s.col).every((r) => r.closed && r.subjects === undefined), 'closed days drop subject hashes')
  const turn = rollups(s.col).find((r) => r.type === 'turn.done')!
  assert.equal(turn.total, 1, 'rollups outlive the events')
  // The next run doesn't count the rewritten batch again (it's past the daily prune, so force one).
  s.at('2026-11-12T11:00:00Z')
  await s.a.rollups.run()
  assert.equal(rollups(s.col).find((r) => r.type === 'signup.completed')!.total, 1)
  // Forty days on, page.viewed (30 days) goes too, and the batch with it once signup goes (400 days).
  s.at('2026-12-12T11:00:00Z')
  await s.a.rollups.run()
  assert.deepEqual(([...s.col('test.analytics.eventBatch').values()] as Batch[])[0].events.map((e) => e.type), ['signup.completed'])
})

test('analytics: the explorer series and the funnel by signup week', () => {
  const days = dayRange('2026-11-21', 3)
  assert.deepEqual(days, ['2026-11-19', '2026-11-20', '2026-11-21'])
  const r = (day: string, total: number, counts: Rollup['counts']): Rollup => ({ day, type: 'page.viewed', total, uniqueSubjects: 1, counts, updatedAt: '' })
  const s = series([r('2026-11-20', 3, [{ prop: 'route', value: '/', n: 1 }, { prop: 'route', value: '/inbox', n: 2 }]), r('2026-11-01', 9, [])], 'page.viewed', days, 'route')
  assert.deepEqual(s.rows.map((x) => x.total), [0, 3, 0])
  assert.deepEqual(s.values, ['/inbox', '/'])

  assert.equal(weekOf('2026-11-26T10:00:00Z'), '2026-11-23')
  assert.equal(weekOf('2026-11-23T00:00:00Z'), '2026-11-23')
  assert.equal(weekOf('2026-11-22T23:00:00Z'), '2026-11-16')
  const firsts: FirstSeen[] = [
    { type: 'a', updatedAt: '', subjects: [{ subject: 's1', at: '2026-11-17T00:00:00Z' }, { subject: 's2', at: '2026-11-18T00:00:00Z' }, { subject: 's3', at: '2026-11-24T00:00:00Z' }] },
    { type: 'b', updatedAt: '', subjects: [{ subject: 's1', at: '2026-11-17T01:00:00Z' }, { subject: 's3', at: '2026-11-25T00:00:00Z' }, { subject: 's9', at: '2026-11-17T00:00:00Z' }] },
    // s3 reached c before b: not counted at c.
    { type: 'c', updatedAt: '', subjects: [{ subject: 's1', at: '2026-11-18T00:00:00Z' }, { subject: 's3', at: '2026-11-24T12:00:00Z' }] },
  ]
  const f = funnel(firsts, ['a', 'b', 'c'])
  assert.deepEqual(f.total, [3, 2, 1])
  assert.deepEqual(f.cohorts, [{ week: '2026-11-23', reached: [1, 1, 0] }, { week: '2026-11-16', reached: [2, 1, 1] }])
})
