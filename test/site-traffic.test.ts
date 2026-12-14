// Site traffic (src/site-traffic.ts): path templates, referrer buckets, the bot filter, daily-salted
// visitor hashes kept only while the day is open, the report, and Stripe's analytics events.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Analytics, type AnalyticsStore, type Batch, Registry, type Rollup } from '../src/analytics/index.ts'
import { ANALYTICS_NS, LANGUID_EVENTS, runFinishedProps } from '../src/analytics-events.ts'
import { trafficPanel } from '../src/analytics-pages.ts'
import { page } from '../src/web.ts'
import { isBot, referrerOf, SITE_DAY_COLLECTION, SITE_JS_HREF, type SiteDay, SiteVisitors, sitePath, stripeAnalytics, trafficReport, trafficText, visitorHash } from '../src/site-traffic.ts'

const SELF = ['languid.ai', 'localhost:2590']

function memStore() {
  const data = new Map<string, Map<string, unknown>>()
  const col = (c: string) => data.get(c) ?? (data.set(c, new Map()), data.get(c)!)
  const store: AnalyticsStore = {
    async put(c, rkey, record) {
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
      return [...col(c)].map(([rkey, value]) => ({ rkey, value: structuredClone(value) as T }))
    },
  }
  return { store, day: (d: string) => col(SITE_DAY_COLLECTION).get(d) as SiteDay | undefined }
}

test('paths: templated, no assets, API or admin', () => {
  assert.equal(sitePath('/'), '/')
  assert.equal(sitePath('/docs/getting-started/'), '/docs/getting-started')
  assert.equal(sitePath('/Docs/Self-Hosting'), '/docs/self-hosting')
  assert.equal(sitePath('/plans'), '/plans')
  assert.equal(sitePath('/agents/alice/settings'), '/agents/:name')
  assert.equal(sitePath('/u/did:plc:abc123'), '/u/:id')
  assert.equal(sitePath('/docs/a/b/c/d/e'), '/docs/a/b/c')
  for (const p of ['/xrpc/_health', '/admin', '/admin/analytics', '/oauth/callback', '/style.abc.css', '/favicon.ico', '/i/v0/e', '/stripe/webhook', '/a/b/c/d/e/f/g', '/.well-known/atproto-did']) assert.equal(sitePath(p), undefined, p)
  // Every path it gives fits the event's route prop.
  const reg = new Registry(LANGUID_EVENTS)
  for (const p of ['/', '/docs/getting-started', '/agents/:name', '/u/:id', '/what-we-collect']) assert.equal(reg.check('site.page_viewed', { path: p, ref: 'direct' }).ok, true, p)
})

test('referrers: buckets, domains, self and direct', () => {
  assert.deepEqual(referrerOf(undefined, SELF), { bucket: 'direct' })
  assert.deepEqual(referrerOf('not a url', SELF), { bucket: 'direct' })
  assert.deepEqual(referrerOf('https://languid.ai/docs', SELF), { bucket: 'internal' })
  assert.deepEqual(referrerOf('https://pds.languid.ai/x', SELF), { bucket: 'internal' })
  assert.deepEqual(referrerOf('http://localhost:2590/', SELF), { bucket: 'internal' })
  assert.deepEqual(referrerOf('https://bsky.app/profile/x/post/y?ref=1', SELF), { bucket: 'bsky.app', domain: 'bsky.app' })
  assert.deepEqual(referrerOf('https://www.google.co.uk/', SELF), { bucket: 'google', domain: 'google.co.uk' })
  assert.deepEqual(referrerOf('https://t.co/abc', SELF), { bucket: 'x.com', domain: 't.co' })
  assert.deepEqual(referrerOf('https://news.ycombinator.com/item?id=1', SELF), { bucket: 'news.ycombinator.com', domain: 'news.ycombinator.com' })
  assert.deepEqual(referrerOf('https://someone.leaflet.pub/post', SELF), { bucket: 'leaflet.pub', domain: 'someone.leaflet.pub' })
  assert.deepEqual(referrerOf('https://tangled.sh/@x/y', SELF), { bucket: 'tangled.org', domain: 'tangled.sh' })
  assert.deepEqual(referrerOf('https://example.org/blog', SELF), { bucket: 'other', domain: 'example.org' })
  // The bucket is always one the event accepts.
  const reg = new Registry(LANGUID_EVENTS)
  for (const r of ['https://github.com/x', 'https://example.org', undefined]) assert.equal(reg.check('site.page_viewed', { path: '/', ref: referrerOf(r, SELF).bucket }).ok, true)
})

test('bots: programs and link previews are not people', () => {
  for (const ua of ['', 'Googlebot/2.1 (+http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'curl/8.4.0', 'python-requests/2.31', 'Bluesky Cardyb/1.1', 'facebookexternalhit/1.1', 'Mozilla/5.0 HeadlessChrome/120', 'node-fetch/1.0', 'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 (compatible; Discordbot/2.0)']) assert.equal(isBot(ua), true, ua)
  for (const ua of ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15', 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148']) assert.equal(isBot(ua), false, ua)
})

test('visitor hashes: stable within a salt, different across salts', () => {
  const a = visitorHash('s1', '1.2.3.4', 'ua')
  assert.equal(a.length, 16)
  assert.equal(visitorHash('s1', '1.2.3.4', 'ua'), a)
  assert.notEqual(visitorHash('s2', '1.2.3.4', 'ua'), a)
  assert.notEqual(visitorHash('s1', '1.2.3.5', 'ua'), a)
})

test('site days: uniques, referrers, kept across a restart, salt and hashes gone when the day ends', async () => {
  const m = memStore()
  let now = Date.parse('2026-12-11T10:00:00Z')
  const v = new SiteVisitors({ store: async () => m.store, clock: () => now })
  // Noted before the day was read: held, then counted.
  v.note('1.1.1.1', 'Firefox', { bucket: 'bsky.app', domain: 'bsky.app' })
  await v.flush()
  v.note('1.1.1.1', 'Firefox', { bucket: 'direct' })
  v.note('2.2.2.2', 'Safari', { bucket: 'other', domain: 'example.org' })
  await v.flush()
  let d = m.day('2026-12-11')!
  assert.equal(d.views, 3)
  assert.equal(d.uniques, 2)
  assert.equal(d.direct, 1)
  assert.deepEqual(d.referrers, { 'bsky.app': 1, 'example.org': 1 })
  assert.ok(d.salt && d.visitors?.length === 2)
  assert.ok(!JSON.stringify(d).includes('1.1.1.1'), 'no address kept')
  // A new process the same day reads the salt back: the same visitor isn't counted twice.
  const v2 = new SiteVisitors({ store: async () => m.store, clock: () => now })
  v2.note('1.1.1.1', 'Firefox', { bucket: 'direct' })
  v2.note('3.3.3.3', 'Chrome', { bucket: 'direct' })
  await v2.flush()
  d = m.day('2026-12-11')!
  assert.equal(d.views, 5)
  assert.equal(d.uniques, 3)
  assert.equal(v2.today()?.uniques, 3)
  // The next day: yesterday closes, keeping counts only, and today gets its own salt.
  now = Date.parse('2026-12-12T00:05:00Z')
  v2.note('1.1.1.1', 'Firefox', { bucket: 'direct' })
  await v2.flush()
  const closed = m.day('2026-12-11')!
  assert.equal(closed.closed, true)
  assert.equal(closed.salt, undefined)
  assert.equal(closed.visitors, undefined)
  assert.equal(closed.uniques, 3)
  const today = m.day('2026-12-12')!
  assert.equal(today.uniques, 1)
  assert.notEqual(today.salt, d.salt)
  // A day left open by a process that stopped is closed by the next one.
  now = Date.parse('2026-12-14T09:00:00Z')
  const v3 = new SiteVisitors({ store: async () => m.store, clock: () => now })
  await v3.flush()
  assert.equal(m.day('2026-12-12')!.closed, true)
  assert.equal(m.day('2026-12-12')!.salt, undefined)
})

test('site days: an unreachable space keeps views for later', async () => {
  const m = memStore()
  let down = true
  const v = new SiteVisitors({ store: async () => (down ? Promise.reject(new Error('down')) : m.store), clock: () => Date.parse('2026-12-11T10:00:00Z') })
  v.note('1.1.1.1', 'Firefox', { bucket: 'direct' })
  await v.flush()
  down = false
  await v.flush()
  assert.equal(m.day('2026-12-11')?.views, 1)
})

test('the report: views, uniques, runs, chats, calls, owners, purchases and plans', () => {
  const days = ['2026-12-10', '2026-12-11']
  const rollups: Rollup[] = [
    { day: '2026-12-11', type: 'site.page_viewed', total: 9, uniqueSubjects: 0, counts: [{ prop: 'path', value: '/', n: 6 }, { prop: 'path', value: '/docs/:page', n: 3 }, { prop: 'ref', value: 'bsky.app', n: 5 }], updatedAt: '' },
    { day: '2026-12-11', type: 'run.finished', total: 4, uniqueSubjects: 0, counts: [{ prop: 'kind', value: 'chat', n: 3 }, { prop: 'kind', value: 'wakeup', n: 1 }, { prop: 'outcome', value: 'done', n: 3 }, { prop: 'outcome', value: 'error', n: 1 }, { prop: 'via', value: 'web', n: 3 }], updatedAt: '' },
    { day: '2026-12-11', type: 'signup.completed', total: 6, uniqueSubjects: 6, counts: [], updatedAt: '' },
    { day: '2026-12-11', type: 'plan.changed', total: 1, uniqueSubjects: 0, counts: [{ prop: 'pair', value: 'support.subscribed', n: 1 }], updatedAt: '' },
    { day: '2026-12-01', type: 'signup.completed', total: 50, uniqueSubjects: 50, counts: [], updatedAt: '' },
  ]
  const siteDays: SiteDay[] = [{ day: '2026-12-11', views: 9, uniques: 4, direct: 2, referrers: { 'bsky.app': 5, 'github.com': 2 }, updatedAt: '' }]
  const usage = {
    'did:a': { days: { '2026-12-11': { agent: { 'm/x': { calls: 5 } } }, '2026-12-10': { agent: { 'm/x': { calls: 1 } } } } },
    'did:b': { days: { '2026-12-11': { agent: { 'm/x': { calls: 2 } } } } },
  }
  const r = trafficReport({ rollups, siteDays, usage, purchases: [{ usd: 10, at: '2026-12-11T12:00:00Z' }, { usd: 5, at: '2026-12-01T00:00:00Z' }], billing: { 'did:a': { support: { status: 'active' } }, 'did:b': { sandbox: { status: 'canceled' } } }, today: { day: '2026-12-11', views: 11, uniques: 4 } }, days)
  const t = r.days[1]!
  assert.equal(t.views, 11)
  assert.equal(t.uniques, 4)
  assert.equal(t.signups, 6)
  assert.equal(t.runs, 4)
  assert.equal(t.chats, 3)
  assert.equal(t.failedRuns, 1)
  assert.equal(t.modelCalls, 7)
  assert.equal(t.activeOwners, 2)
  assert.equal(t.purchases, 1)
  assert.equal(t.purchasedUsd, 10)
  assert.equal(r.days[0]!.modelCalls, 1)
  assert.equal(r.totals.signups, 6, 'days outside the window are left out')
  assert.equal(r.totals.activeOwners, 2)
  assert.deepEqual(r.paths, [{ path: '/', views: 6 }, { path: '/docs/:page', views: 3 }])
  assert.deepEqual(r.referrers, [{ domain: 'bsky.app', views: 5 }, { domain: 'github.com', views: 2 }])
  assert.deepEqual(r.plans, { active: { support: 1 }, changes: { 'support.subscribed': 1 } })
  const text = trafficText(r)
  assert.match(text, /Totals: 11 page views, 4 visitors, 6 sign-ups/)
  assert.match(text, /Top referrers: bsky\.app 5, github\.com 2/)
})

test('failed attempts separate local, provider and account errors without guessing from a bare HTTP code', () => {
  const rec = { kind: 'machine', status: 'error', durationMs: 42, ownKey: true } as const
  const cause = (error: string, own?: boolean) => runFinishedProps({ ...rec, error }, own).failure
  assert.equal(cause('model error: the step worker stopped partway through the reply'), 'platform')
  assert.equal(cause('ENOSPC: no space left on device'), 'platform')
  assert.equal(cause('model error: 402: insufficient credits', true), 'account')
  assert.equal(cause('model error: 402: insufficient credits', false), 'platform', 'an earlier call used the owner key, the last did not')
  assert.equal(cause('model error: 402: insufficient credits'), 'unclassified')
  assert.equal(cause('model error: 401 invalid API key', true), 'account')
  assert.equal(cause("model error: you've used your $5 of Languid credit ($5 spent)"), 'account')
  assert.equal(cause('model error: 429 quota exceeded', true), 'provider')
  assert.equal(cause('model error: HTTP 503 service unavailable', false), 'provider')
  assert.equal(cause('com.atproto.space.listRecords: 429 RateLimitExceeded', true), 'unclassified')
  assert.equal(cause('model error: UND_ERR_SOCKET error'), 'unclassified')
  for (const status of ['done', 'waiting', 'stopped'] as const) assert.ok(!('failure' in runFinishedProps({ ...rec, status, error: 'ENOSPC' }, false)))
  assert.equal(new Registry(LANGUID_EVENTS).check('run.finished', { failure: 'sensitive text' }).ok, false)
})

test('anonymous run batches through rollups: retries, mixed historical days, window and daily reports', async () => {
  const { store } = memStore()
  const day = '2026-12-14'
  const a = new Analytics({ namespace: ANALYTICS_NS, types: LANGUID_EVENTS, store: async () => store, secret: 'k'.repeat(32), consent: () => false, clock: () => Date.parse(`${day}T13:00:00Z`) })
  const legacy = { kind: 'chat', outcome: 'error', via: 'web', durationMs: 1, ownKey: false }
  a.track('run.finished', undefined, legacy, { at: '2026-12-13T23:59:59Z' })
  a.track('run.finished', undefined, legacy)
  const run = { kind: 'machine', status: 'error', via: 'private-value', durationMs: 20, thread: 'private-thread' } as const
  for (const error of ['model error: 402 private-text', 'model error: 402 private-text', 'model error: 503', 'model error: the worker returned an unfinished reply', 'unexpected']) {
    assert.equal(a.track('run.finished', undefined, runFinishedProps({ ...run, error }, true)).ok, true)
  }
  a.track('run.finished', undefined, runFinishedProps({ ...run, status: 'done' }, false))
  await a.flush({ rollup: true })
  const batches = await store.list<Batch>(a.nsid.eventBatch)
  assert.doesNotMatch(JSON.stringify(batches), /private-|unexpected|subject|model error/)
  const report = async () => trafficReport({ rollups: (await store.list<Rollup>(a.nsid.rollup)).map((r) => r.value), siteDays: [], usage: {}, purchases: [], billing: {} }, ['2026-12-13', day])
  const r = await report()
  assert.equal(r.totals.runs, 8)
  assert.equal(r.totals.failedRuns, 7)
  assert.deepEqual(r.totals.failures, { platform: 1, provider: 1, account: 2, unclassified: 3 })
  assert.deepEqual(r.days[1]!.failures, { platform: 1, provider: 1, account: 2, unclassified: 2 })
  assert.match(trafficText(r), /2026-12-14 failed runs: 6 \(platform 1, provider 1, account 2, unclassified 2\)/)
  assert.match(trafficPanel(r), /Unclassified<\/td><td>2<\/td><td>3</)
  await a.rollups.rebuild()
  assert.deepEqual(await report(), r)
  const old = structuredClone(r)
  for (const row of [old.totals, ...old.days]) Reflect.deleteProperty(row, 'failures')
  assert.match(trafficText(old), /Failed runs: 7 .*unclassified 7/)
})

test('stripe: purchases, refunds and plan changes, with no person', () => {
  const plans = ['sandbox', 'volume', 'familiar', 'support']
  const reg = new Registry(LANGUID_EVENTS)
  const check = (list: { type: string; props: Record<string, unknown> }[]) => {
    for (const e of list) assert.equal(reg.check(e.type, e.props).ok, true, JSON.stringify(reg.check(e.type, e.props)))
    return list
  }
  const credit = { type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'payment', amount_subtotal: 1000, amount_total: 1080, currency: 'usd', client_reference_id: 'did:plc:x', metadata: { kind: 'credits' } } } }
  assert.deepEqual(check(stripeAnalytics(credit, 'granted $10.00 to did:plc:x', plans)), [{ type: 'credit.purchased', props: { cents: 1000, currency: 'usd' } }])
  assert.deepEqual(stripeAnalytics(credit, 'nothing to grant (already granted, or did:plc:x isn\'t metered here)', plans), [])
  const sub = { type: 'checkout.session.completed', data: { object: { mode: 'subscription', amount_subtotal: 500, currency: 'usd', metadata: { kind: 'support' } } } }
  assert.deepEqual(check(stripeAnalytics(sub, 'subscribed did:plc:x to support (active)', plans)), [{ type: 'plan.changed', props: { plan: 'support', change: 'subscribed', cents: 500, currency: 'usd', pair: 'support.subscribed' } }])
  const canceling = { type: 'customer.subscription.updated', data: { object: { status: 'active', cancel_at_period_end: true, metadata: { kind: 'sandbox' } }, previous_attributes: { cancel_at_period_end: false } } }
  assert.equal(check(stripeAnalytics(canceling, 'sandbox for did:plc:x is active', plans))[0]?.props.change, 'canceling')
  const renewal = { type: 'customer.subscription.updated', data: { object: { status: 'active', metadata: { kind: 'sandbox' } }, previous_attributes: { current_period_end: 1 } } }
  assert.deepEqual(stripeAnalytics(renewal, 'sandbox for did:plc:x is active', plans), [])
  const ended = { type: 'customer.subscription.deleted', data: { object: { status: 'canceled', metadata: { kind: 'familiar' } } } }
  assert.equal(check(stripeAnalytics(ended, 'familiar for did:plc:x is canceled', plans))[0]?.props.pair, 'familiar.ended')
  const invoice = { type: 'invoice.paid', data: { object: { billing_reason: 'subscription_cycle', amount_paid: 1000, currency: 'usd', parent: { subscription_details: { metadata: { kind: 'sandbox' } } } } } }
  assert.equal(check(stripeAnalytics(invoice, 'ignored: invoice.paid', plans))[0]?.props.change, 'renewed')
  const refund = { type: 'charge.refunded', data: { object: { payment_intent: 'pi_1', amount_refunded: 500, currency: 'usd' } } }
  assert.deepEqual(check(stripeAnalytics(refund, 'took back $5.00 from did:plc:x (refund)', plans)), [{ type: 'credit.refunded', props: { cents: 500, reason: 'refund' } }])
  assert.deepEqual(stripeAnalytics({ type: 'customer.created', data: { object: {} } }, 'ignored: customer.created', plans), [])
})

test('the view ping: on public pages that answered 200, allowed by their CSP', () => {
  const ok = page(200, 'Docs · Languid', '<h1>Docs</h1>')
  assert.ok(ok.body.includes(`<script src="${SITE_JS_HREF}" defer></script>`))
  assert.match(String(ok.headers['content-security-policy']), /script-src 'self'/)
  assert.ok(!page(404, 'Not found', '<h1>Not found</h1>').body.includes(SITE_JS_HREF))
  assert.ok(!page(200, 'Home · Languid', '<h1>Home</h1>', { app: true }).body.includes(SITE_JS_HREF), 'app pages are signed in')
})
