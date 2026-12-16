// The Apps tab and the ai.languid.account.* reads (src/account-apps.ts): collections group into apps by namespace, counts
// stop at 1000, only the agent's own repo is read, and the tab renders its rows and its empty state. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appOf, clearAppsCache, countCollection, countLabel, getOwnRecord, groupApps, kindName, listApps, listOwnRecords, ownRecordUri, readApps } from '../src/account-apps.ts'
import { accountAppPage, accountAppsPage } from '../src/account-apps-page.ts'
import type { PdsCall } from '../src/atproto/xrpc.ts'
import { methodByNsid, type MethodContext } from '../src/methods.ts'
import { decide, DEFAULT_POLICY, withBuiltins } from '../src/policy.ts'
import { AGENT_HEAD } from '../src/web.ts'

const self = { did: 'did:plc:me', handle: 'me.test' }

/** A fake PDS: `counts` records per collection, served 100 (or `limit`) at a time, newest first. */
function fakePds(counts: Record<string, number>, calls: string[] = []): PdsCall {
  return (async (nsid: string, opts?: { params?: Record<string, unknown> }) => {
    const p = opts?.params ?? {}
    calls.push(`${nsid} ${p.collection ?? ''} ${p.cursor ?? ''}`.trim())
    if (p.repo !== self.did) throw new Error(`read another repo: ${p.repo}`)
    if (nsid === 'com.atproto.repo.describeRepo') return { did: self.did, handle: self.handle, collections: Object.keys(counts) }
    if (nsid === 'com.atproto.repo.listRecords') {
      const total = counts[String(p.collection)] ?? 0
      const from = Number(p.cursor ?? 0)
      const n = Math.max(0, Math.min(Number(p.limit ?? 50), total - from))
      const records = Array.from({ length: n }, (_, i) => ({ uri: `at://${self.did}/${p.collection}/${from + i}`, cid: 'bafy', value: { createdAt: new Date(Date.UTC(2026, 11, 9) - (from + i) * 60_000).toISOString() } }))
      return { records, ...(from + n < total || (n && from + n === total && total % 100 === 0) ? { cursor: String(from + n) } : {}) }
    }
    if (nsid === 'com.atproto.repo.getRecord') return { uri: `at://${self.did}/${p.collection}/${p.rkey}`, cid: 'bafy', value: { text: 'hi' } }
    throw new Error(`unexpected ${nsid}`)
  }) as PdsCall
}

test('collections group into apps by namespace: known names, the longest match, and reversed domains for the rest', () => {
  assert.deepEqual(appOf('app.bsky.feed.post'), { id: 'app.bsky', name: 'Bluesky' })
  assert.deepEqual(appOf('chat.bsky.actor.declaration'), { id: 'chat.bsky', name: 'Bluesky Chat' })
  assert.deepEqual(appOf('sh.tangled.repo.issue'), { id: 'sh.tangled', name: 'Tangled' })
  assert.deepEqual(appOf('com.whtwnd.blog.entry'), { id: 'com.whtwnd', name: 'WhiteWind' })
  assert.deepEqual(appOf('events.smokesignal.calendar.event'), { id: 'events.smokesignal', name: 'Smoke Signal' })
  assert.deepEqual(appOf('fyi.unravel.frontpage.post'), { id: 'fyi.unravel.frontpage', name: 'Frontpage' })
  assert.deepEqual(appOf('ai.languid.agent.link'), { id: 'ai.languid', name: 'Languid' })
  assert.deepEqual(appOf('place.wisp.fs'), { id: 'place.wisp', name: 'wisp.place' })
  assert.deepEqual(appOf('fyi.unravel.other.thing'), { id: 'fyi.unravel', name: 'unravel.fyi' })
  assert.equal(kindName('app.bsky.feed.post'), 'Posts')
  assert.equal(kindName('app.bsky.graph.listitem'), 'List members')
  assert.equal(kindName('sh.tangled.repo.issue.comment'), 'Repo issue comment')
  assert.equal(kindName('place.wisp.fs'), 'Fs')
  assert.equal(kindName('com.example.myApp.blogPost'), 'My app blog post')

  const apps = groupApps([
    { nsid: 'app.bsky.feed.like', name: 'Likes', count: 1000, capped: true, latest: '2026-12-01T00:00:00.000Z' },
    { nsid: 'app.bsky.feed.post', name: 'Posts', count: 40, latest: '2026-12-08T00:00:00.000Z' },
    { nsid: 'sh.tangled.repo', name: 'Repo', count: 3 },
    { nsid: 'place.wisp.fs', name: 'Fs' },
  ])
  assert.deepEqual(apps.map((a) => [a.name, a.count, a.capped]), [['Bluesky', 1040, true], ['Tangled', 3, false], ['wisp.place', 0, false]])
  assert.equal(apps[0].latest, '2026-12-08T00:00:00.000Z')
  assert.deepEqual(apps[0].collections.map((c) => c.nsid), ['app.bsky.feed.like', 'app.bsky.feed.post'])
  assert.equal(countLabel(apps[0].count, apps[0].capped), '1,040+')
  assert.equal(countLabel(undefined), '')
})

test('counting stops at 1000 and says so; a smaller collection is counted exactly', async () => {
  const calls: string[] = []
  const pds = fakePds({ 'app.bsky.feed.like': 5000, 'app.bsky.feed.post': 250 }, calls)
  assert.deepEqual(await countCollection(pds, self.did, 'app.bsky.feed.like'), { count: 1000, capped: true, latest: '2026-12-09T00:00:00.000Z' })
  assert.equal(calls.filter((c) => c.includes('feed.like')).length, 10)
  const post = await countCollection(pds, self.did, 'app.bsky.feed.post')
  assert.equal(post.count, 250)
  assert.equal(post.capped, false)
  // Exactly 1000 reads 1000+: a PDS gives a cursor after a full page, so the cap can't tell.
  assert.equal((await countCollection(fakePds({ 'x.y.z': 1000 }), self.did, 'x.y.z')).capped, true)
  assert.deepEqual((await countCollection(fakePds({ 'x.y.z': 999 }), self.did, 'x.y.z')), { count: 999, capped: false, latest: '2026-12-09T00:00:00.000Z' })
})

test('readApps lists the repo, and listApps keeps it for a while without reading again', async () => {
  clearAppsCache()
  const calls: string[] = []
  const pds = fakePds({ 'app.bsky.feed.post': 12, 'sh.tangled.repo': 2, 'not an nsid': 4 }, calls)
  const apps = await readApps(pds, self.did)
  assert.deepEqual(apps.map((a) => [a.name, a.count]), [['Bluesky', 12], ['Tangled', 2]])
  const before = calls.length
  await listApps(pds, self.did, 1_000)
  const after = calls.length
  await listApps(pds, self.did, 2_000)
  assert.equal(calls.length, after)
  assert.ok(after > before)
  // A failed read isn't kept.
  clearAppsCache()
  const broken = (async () => {
    throw new Error('down')
  }) as PdsCall
  await assert.rejects(listApps(broken, self.did, 3_000))
  await new Promise((r) => setImmediate(r))
  assert.equal((await listApps(pds, self.did, 4_000)).length, 2)
  clearAppsCache()
})

test('only the agent’s own repo is read: another account’s record is refused before any call', async () => {
  assert.deepEqual(ownRecordUri('at://did:plc:me/app.bsky.feed.post/3abc', self), { collection: 'app.bsky.feed.post', rkey: '3abc' })
  assert.deepEqual(ownRecordUri('at://ME.test/app.bsky.actor.profile/self', self), { collection: 'app.bsky.actor.profile', rkey: 'self' })
  assert.throws(() => ownRecordUri('at://did:plc:someone/app.bsky.feed.post/3abc', self), /only records in your own account \(me\.test\)/)
  assert.throws(() => ownRecordUri('at://other.test/app.bsky.feed.post/3abc', self), /another account/)
  assert.throws(() => ownRecordUri('https://bsky.app/profile/me.test', self), /at:\/\/ URI/)
  assert.throws(() => ownRecordUri('at://did:plc:me/app.bsky.feed.post/..', self), /record key/)
  assert.throws(() => ownRecordUri('at://did:plc:me/not-nsid/3abc', self), /collection NSID/)
  const calls: string[] = []
  const pds = fakePds({ 'app.bsky.feed.post': 3 }, calls)
  await assert.rejects(getOwnRecord(pds, self, { uri: 'at://did:plc:someone/app.bsky.feed.post/3abc' }), /another account/)
  assert.equal(calls.length, 0)
  assert.deepEqual(await getOwnRecord(pds, self, { uri: 'at://did:plc:me/app.bsky.feed.post/3abc' }), { uri: 'at://did:plc:me/app.bsky.feed.post/3abc', cid: 'bafy', value: { text: 'hi' } })
  const page = await listOwnRecords(pds, self, { collection: 'app.bsky.feed.post', limit: 2 })
  assert.equal(page.records.length, 2)
  assert.equal(page.cursor, '2')
  await assert.rejects(listOwnRecords(pds, self, { collection: '../etc' }), /collection NSID/)
})

test('the account methods read the agent’s own session, are always allowed, and getRecord refuses other DIDs', async () => {
  const policy = withBuiltins({ rules: DEFAULT_POLICY.rules })
  for (const nsid of ['ai.languid.account.listApps', 'ai.languid.account.listRecords', 'ai.languid.account.getRecord']) {
    const m = methodByNsid.get(nsid)
    assert.ok(m, nsid)
    assert.equal(decide(policy, { method: nsid, ...m.target({ collection: 'app.bsky.feed.post', uri: 'at://did:plc:me/app.bsky.feed.post/1' }, self) }).effect, 'allow', nsid)
  }
  // An owner's policy from before these methods still gets them (BUILTIN_RULES).
  assert.equal(decide(withBuiltins({ rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' }] }), { method: 'ai.languid.account.listApps', repo: 'network', write: false }).effect, 'allow')
  const calls: string[] = []
  const session = { did: self.did, call: fakePds({ 'app.bsky.feed.post': 3 }, calls) }
  const ctx = { store: { entry: { agent: self }, session, accountGates: () => undefined }, allowed: () => true } as unknown as MethodContext
  await assert.rejects(methodByNsid.get('ai.languid.account.getRecord')!.run({ uri: 'at://did:plc:else/app.bsky.feed.post/1' }, ctx), /another account/)
  assert.equal(calls.length, 0)
  clearAppsCache()
  const out = await methodByNsid.get('ai.languid.account.listApps')!.run({}, ctx)
  const ro = { read: 'always', write: 'never', delete: 'never' }
  assert.deepEqual(out, { did: self.did, apps: [{ name: 'Bluesky', count: 3, capped: false, latest: '2026-12-09T00:00:00.000Z', collections: [{ nsid: 'app.bsky.feed.post', name: 'Posts', count: 3, capped: false, latest: '2026-12-09T00:00:00.000Z', gates: ro }], namespace: 'app.bsky', gates: ro }] })
  clearAppsCache()
})

test('the Apps page: a row per app to its own page; an app’s page has its kinds with counts and gates', () => {
  const apps = groupApps([
    { nsid: 'app.bsky.feed.post', name: 'Posts', count: 1000, capped: true, latest: '2026-12-03T10:00:00.000Z' },
    { nsid: 'app.bsky.graph.follow', name: 'Follows', count: 612 },
    { nsid: 'ing.dasl.masl', name: 'Tiles', count: 2, latest: '2026-12-04T10:00:00.000Z' },
  ])
  const html = String(accountAppsPage({ agent: 'scout', did: self.did, zone: 'UTC', apps }).body)
  assert.ok(html.includes(AGENT_HEAD('apps')))
  // Bluesky always has a row; an app known only by its records opens its own page by namespace.
  assert.match(html, /href="\/agents\/scout\/apps\/bluesky"/)
  assert.match(html, /href="\/agents\/scout\/apps\/ing\.dasl"[^]*Web Tiles<\/span><span class="k-sub">2 · Updated 4 Dec 2026 · Write /)
  const page = String(accountAppPage({ agent: 'scout', did: self.did, zone: 'UTC', apps, slug: 'bluesky', title: 'Bluesky' }).body)
  assert.match(page, /<span>Kind<\/span><span class="aa-n">Items<\/span><span class="aa-g">Read<\/span><span class="aa-g">Write<\/span><span class="aa-g">Delete<\/span>/)
  assert.match(page, /<b>All Bluesky items<\/b><\/span><span class="aa-n">1,612\+<\/span><span class="aa-g inh">Always<\/span>/)
  assert.match(page, /<div class="aa-row aa-kind"><span class="aa-name"><a href="\/agents\/scout\/records\/repo\/did%3Aplc%3Ame\/app\.bsky\.feed\.post">Posts<\/a><code>app\.bsky\.feed\.post<\/code><\/span><span class="aa-n">1,000\+<\/span><span class="aa-g inh">Always<\/span>/)
  assert.doesNotMatch(page, /ing\.dasl\.masl/)
  assert.match(page, /@media\(max-width:47\.99rem\)\{\.aa-row\{/)

  const empty = String(accountAppPage({ agent: 'scout', did: self.did, apps: [], slug: 'bluesky', title: 'Bluesky' }).body)
  assert.match(empty, /<p class="k-empty">No items yet<\/p>/)
  const failed = String(accountAppsPage({ agent: 'scout', did: self.did, apps: [], error: "Couldn't read this account's apps." }).body)
  assert.match(failed, /Couldn&#39;t read this account&#39;s apps\.|Couldn't read this account's apps\./)
})
