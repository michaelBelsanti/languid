// Product analytics for owners' apps (src/analytics-projects.ts): projects, the capture checks
// (PostHog's body, closed props, consent, pseudonyms, route templates), defining events, counts,
// funnels, and the Node client against a local server. No dev stack: fake spaces stand in.

import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import type { AnalyticsStore, Batch } from '../src/analytics/index.ts'
import { analyticsReport, PROJECT_COLLECTION, PROJECT_SPACE_TYPE, Projects, routeOf } from '../src/analytics-projects.ts'
import { parseProps, snippet } from '../src/product-analytics-pages.ts'

function memStore(): AnalyticsStore & { data: Map<string, Map<string, unknown>> } {
  const data = new Map<string, Map<string, unknown>>()
  const col = (c: string) => data.get(c) ?? (data.set(c, new Map()), data.get(c)!)
  return {
    data,
    async put(c, rkey, record) {
      assert.match(rkey, /^[A-Za-z0-9._:~-]{1,512}$/, `bad record key ${rkey}`)
      col(c).set(rkey, structuredClone(record))
    },
    async get<T>(c: string, rkey: string) {
      const v = col(c).get(rkey)
      return v === undefined ? null : { value: structuredClone(v) as T }
    },
    async delete(c, rkey) {
      col(c).delete(rkey)
    },
    async list<T>(c: string) {
      return [...col(c)].sort((a, b) => a[0].localeCompare(b[0])).map(([rkey, value]) => ({ rkey, value: structuredClone(value) as T }))
    },
  }
}

function setup() {
  const ops = memStore()
  const spaces = new Map<string, ReturnType<typeof memStore>>()
  const calls: { did: string; nsid: string; body: unknown }[] = []
  let now = Date.parse('2026-11-27T10:00:00Z')
  const actor = (did: string) => ({ did, call: async (nsid: string, o?: { body?: unknown }) => (calls.push({ did, nsid, body: o?.body }), {}) }) as never
  const projects = new Projects({
    ops: async () => ops,
    writer: async () => actor('did:plc:ops'),
    ownerActor: async (did) => actor(did),
    secret: 's'.repeat(32),
    log: () => undefined,
    clock: () => now,
    repo: (_w, space) => spaces.get(space) ?? (spaces.set(space, memStore()), spaces.get(space)!),
  })
  return { projects, ops, spaces, calls, advance: (ms: number) => (now += ms) }
}

test('product analytics: a project is a space of the owner\'s, written by the ops account, listed from the ops space', async () => {
  const { projects, ops, calls } = setup()
  const p = await projects.create('did:plc:owner', '  My   app ')
  assert.equal(p.name, 'My app')
  assert.match(p.id, /^[a-z][a-z2-7]{9}$/)
  assert.match(p.key, /^lpk_[A-Za-z0-9_-]{24}$/)
  assert.equal(p.space, `at:space/did:plc:owner/${PROJECT_SPACE_TYPE}/${p.id}`)
  const made = calls.find((c) => c.nsid === 'com.atproto.space.createSpace')
  assert.equal(made?.did, 'did:plc:owner')
  const members = calls.find((c) => c.nsid === 'com.atproto.memberspace.putMembers')?.body as { members: { did: string; write: boolean }[] }
  assert.deepEqual(members.members.map((m) => m.did).sort(), ['did:plc:ops', 'did:plc:owner'])
  assert.ok(ops.data.get(PROJECT_COLLECTION)?.has(p.id))
  assert.equal((await projects.byKey(p.key))?.id, p.id)
  assert.equal(await projects.byKey('lpk_nope'), undefined)
  assert.equal(await projects.get('did:plc:someone-else', p.id), undefined)
  // A fresh process finds it again from the ops space.
  const again = new Projects({ ops: async () => ops, writer: async () => ({ did: 'x', call: async () => ({}) }) as never, ownerActor: async () => ({}) as never, secret: 'x', log: () => undefined })
  assert.equal((await again.list('did:plc:owner'))[0]?.key, p.key)
  await assert.rejects(projects.create('did:plc:owner', '   '), /name/)
})

test('product analytics: capture takes PostHog\'s body, checks the registry, and keeps consent, pseudonyms and route templates', async () => {
  const { projects, spaces } = setup()
  const p = await projects.create('did:plc:owner', 'Site')
  await projects.define(p, { name: 'signed_up', description: 'Made an account.', class: 'essential', subject: 'pseudonym', props: { plan: { type: 'enum', values: ['free', 'pro'] } }, retentionDays: 90, once: true, since: '2026-11-27T00:00:00Z' })
  const r = await projects.capture(p, [
    { event: '$pageview', distinct_id: 'user-1', properties: { $current_url: 'https://site.test/u/Robin%20Smith/settings?tab=1', $device_type: 'mobile', $browser: 'safari', $os: 'ios', $lib: 'web', $consent: true } },
    { event: '$pageview', distinct_id: 'user-2', properties: { $pathname: '/pricing' } },
    { event: 'signed_up', distinct_id: 'user-1', properties: { plan: 'pro', $set: { email: 'a@b.test' } } },
    { event: 'signed_up', distinct_id: 'user-1', properties: { plan: 'pro' } },
    { event: 'signed_up', distinct_id: 'user-3', properties: { plan: 'enterprise' } },
    { event: 'signed_up', properties: { plan: 'free' } },
    { event: 'signed_up', distinct_id: 'user-4', properties: { email: 'a@b.test' } },
    { event: 'clicked_buy', distinct_id: 'user-1', properties: { button: 'hero', count: 2 } },
    { event: '$autocapture', distinct_id: 'user-1', properties: { $elements: [] } },
    { event: 'signed_up', distinct_id: 'user-5', timestamp: '2020-01-01T00:00:00Z' },
  ])
  assert.equal(r.accepted, 4)
  // Taken but not saved, so callers can tell: the page view without consent, the repeat sign-up.
  assert.deepEqual(r.skipped, [{ index: 1, reason: 'no_consent' }, { index: 3, reason: 'once' }])
  assert.equal(r.ignored, 1)
  assert.deepEqual(r.rejected.map((x) => [x.index, x.error.code]), [[4, 'invalid_property'], [5, 'missing_distinct_id'], [6, 'invalid_property'], [7, 'unknown_event'], [9, 'invalid_payload']])
  assert.match(r.rejected[2].error.detail, /signed_up has no property email/)
  assert.match(r.rejected[3].error.detail, /isn't defined in this project/)
  const recent = await projects.recent(p)
  assert.deepEqual(recent.filter((e) => e.event === '$pageview').map((e) => e.result).reverse(), ['saved', 'no-consent'])
  assert.equal(recent.find((e) => e.event === '$pageview' && e.result === 'saved')?.props?.pathname, '/u/:id/settings')
  assert.ok(recent.some((e) => e.event === 'signed_up' && e.result === 'once'))
  // The unknown event is offered for defining, with its props' names.
  assert.deepEqual((await projects.seen(p))[0], { name: 'clicked_buy', count: 1, lastAt: '2026-11-27T10:00:00.000Z', props: { button: 'enum', count: 'int' } })
  // Written: pseudonyms only, no $ props, no person props, nothing refused.
  await projects.trends(p, {})
  const store = spaces.get(p.space)!
  const events = [...(store.data.get('ai.languid.analytics.eventBatch')?.values() ?? [])].flatMap((b) => (b as Batch).events)
  assert.equal(events.length, 2)
  const json = JSON.stringify(events)
  assert.doesNotMatch(json, /user-1|a@b\.test|Robin|"\$(?!pageview")|lib/)
  assert.deepEqual(events.find((e) => e.type === '$pageview')?.props, { pathname: '/u/:id/settings', device_type: 'mobile', browser: 'safari', os: 'ios' })
  assert.match(events[0].subject ?? '', /^[0-9a-f]{32}$/)
  // Record keys hold no $.
  assert.ok(store.data.get('ai.languid.analytics.eventType')?.has('~pageview'))
})

test('product analytics: defining checks the rules, and counts and funnels read what was saved', async () => {
  const { projects, advance } = setup()
  const p = await projects.create('did:plc:owner', 'App')
  const base = { description: 'x', class: 'usage' as const, subject: 'pseudonym' as const, props: {}, retentionDays: 30, since: '2026-11-27T00:00:00Z' }
  await assert.rejects(projects.define(p, { ...base, name: '$mine' }), /kept for built-in/)
  await assert.rejects(projects.define(p, { ...base, name: 'Signed Up' }), /lowercase words/)
  await assert.rejects(projects.define(p, { ...base, name: 'a_b', subject: 'did' }), /pseudonym or none/)
  await assert.rejects(projects.define(p, { ...base, name: 'a_b', props: { 'Bad-Name': { type: 'int' } } }), /property/)
  for (const name of ['opened_app', 'started_trial', 'paid']) await projects.define(p, { ...base, name })
  const ev = (event: string, who: string) => ({ event, distinct_id: who, properties: { $consent: true } })
  await projects.capture(p, [ev('opened_app', 'a'), ev('opened_app', 'b'), ev('opened_app', 'c'), ev('started_trial', 'a'), ev('started_trial', 'b'), ev('paid', 'c')])
  advance(60_000)
  await projects.capture(p, [ev('paid', 'a')])
  advance(60_000)
  const t = await projects.trends(p, { event: 'opened_app', days: 7 })
  assert.equal(t.series.rows.at(-1)?.total, 3)
  assert.equal(t.series.rows.at(-1)?.unique, 3)
  assert.equal(t.totals.paid, 2)
  const f = await projects.funnel(p, { steps: ['opened_app', 'started_trial', 'paid'] })
  assert.deepEqual(f.steps.map((s) => s.count), [3, 2, 1])
  // What an agent reads with product_analytics.
  assert.equal(projects.known('did:plc:owner'), true)
  assert.equal(projects.known('did:plc:nobody'), false)
  assert.match(await analyticsReport(projects, 'did:plc:owner', {}), /Project App \(id [a-z2-7]+\)[^]*- opened_app: 3/)
  assert.match(await analyticsReport(projects, 'did:plc:owner', { report: 'funnel', steps: ['opened_app', 'started_trial', 'paid'] }), /3\. paid: 1 people \(50% of the step before\)/)
  assert.match(await analyticsReport(projects, 'did:plc:owner', { report: 'trends', event: 'opened_app', days: 7 }), /2026-11-27: 3 events, 3 people/)
  assert.match(await analyticsReport(projects, 'did:plc:nobody', {}), /no analytics projects/)
  assert.equal(await projects.undefine(p, 'paid'), true)
  assert.equal((await projects.capture(p, [ev('paid', 'a')])).rejected[0].error.code, 'unknown_event')
  await assert.rejects(projects.undefine(p, '$pageview'), /built in/)
  await projects.remove(p)
  assert.equal(await projects.byKey(p.key), undefined)
})

test('product analytics: routes become templates, the Define form\'s props parse, the snippet carries the key', () => {
  assert.equal(routeOf('/'), '/')
  assert.equal(routeOf('/blog/my-post'), '/blog/my-post')
  assert.equal(routeOf('/users/42/Settings'), '/users/:id/:id')
  assert.equal(routeOf('https://x.test/a/robin@example.com?q=secret#h'), '/a/:id')
  assert.equal(routeOf('/a/b/c/d/e/f/g/h/i/j'), '/a/b/c/d/e/f/g/h')
  assert.deepEqual(parseProps('plan: enum free, pro\nseats: int\n\ntrial: bool'), { plan: { type: 'enum', values: ['free', 'pro'] }, seats: { type: 'int' }, trial: { type: 'bool' } })
  assert.throws(() => parseProps('plan: string'), /should look like/)
  assert.throws(() => parseProps('plan: enum'), /list the values/)
  assert.match(snippet('https://languid.test', 'lpk_abc'), /languid\.init\('lpk_abc', \{ api_host: 'https:\/\/languid\.test' \}\)/)
})

test('product analytics: the Node client batches to /batch/ and reports what wasn\'t saved', async () => {
  const bodies: { api_key: string; batch: { event: string; distinct_id?: string; properties: Record<string, unknown> }[] }[] = []
  const server = http.createServer((req, res) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => {
      bodies.push(JSON.parse(s))
      assert.equal(req.url, '/batch/')
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 'some_events_rejected', rejected: [{ index: 1, error: { detail: 'nope isn\'t defined' } }] }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const sdkPath = '../src/analytics-sdk/node.mjs'
  const { Languid } = (await import(sdkPath)) as { Languid: new (k: string, o: object) => { capture(m: object): void; shutdown(): Promise<void> } }
  const errors: string[] = []
  const client = new Languid('lpk_test', { host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, flushAt: 100, onError: (e: Error) => errors.push(e.message) })
  client.capture({ distinctId: 'u1', event: 'signed_up', properties: { plan: 'pro' }, consent: true })
  client.capture({ distinctId: 'u1', event: 'nope' })
  await client.shutdown()
  server.close()
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].api_key, 'lpk_test')
  assert.deepEqual(bodies[0].batch.map((e) => e.event), ['signed_up', 'nope'])
  assert.equal(bodies[0].batch[0].properties.$consent, true)
  assert.equal(bodies[0].batch[1].properties.$consent, undefined)
  assert.deepEqual(errors, ['event not saved: nope isn\'t defined'])
})
