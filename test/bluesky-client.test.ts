// /bluesky, the owner's own Bluesky in the rail: rendering from AppView fixtures, facets both ways, the 60-second read
// cache and the 429 hold, the Reconnect state when a sign-in lacks the scopes, and the writes. No dev stack needed.

import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { XrpcError, type AgentSession } from '../src/atproto/xrpc.ts'
import { BSKY_CLIENT_SCOPES, BskyClient, bskyClientReady, noticesOf, repoCovers, timelineOf } from '../src/bluesky-client.ts'
import { bskyClientPage, richText } from '../src/bluesky-client-page.ts'
import { facetsOf } from '../src/bsky-post.ts'
import { CLIENT_SCOPE, OAUTH_SCOPE, OWN_ACCOUNT_SCOPE } from '../src/oauth.ts'
import { appFeed, backOf, bskyClientRoutes, BskyService } from '../src/routes/bluesky-client.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import { appRail } from '../src/web.ts'

const ME = 'did:plc:alice'
const author = (did: string, handle: string, name?: string) => ({ did, handle, ...(name ? { displayName: name } : {}), avatar: `https://cdn.bsky.app/img/avatar/plain/${did}/x@jpeg` })
const BOB = author('did:plc:bob', 'bob.test', 'Bob')
const post = (rkey: string, text: string, extra: Record<string, unknown> = {}) => ({
  uri: `at://did:plc:bob/app.bsky.feed.post/${rkey}`,
  cid: `bafyrei${rkey}aaaaaaaaaa`,
  author: BOB,
  record: { $type: 'app.bsky.feed.post', text, createdAt: '2026-12-14T08:00:00Z' },
  replyCount: 2,
  repostCount: 1,
  likeCount: 1234,
  indexedAt: '2026-12-14T08:00:01Z',
  ...extra,
})

const TIMELINE = {
  cursor: 'next-1',
  feed: [
    { post: post('one', 'hello <world> https://example.com', { record: { text: 'hello <world> https://example.com', createdAt: '2026-12-14T08:00:00Z', facets: [{ index: { byteStart: 14, byteEnd: 33 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com' }] }] }, viewer: { like: `at://${ME}/app.bsky.feed.like/l1` } }) },
    { post: post('two', 'with a picture', { embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/x/y@jpeg', alt: 'a cat' }, { thumb: 'https://evil.example/x.jpg', alt: 'no' }] } }), reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: author('did:plc:carol', 'carol.test', 'Carol') } },
    { post: post('three', 'quoting', { embed: { $type: 'app.bsky.embed.record#view', record: { $type: 'app.bsky.embed.record#viewRecord', uri: 'at://did:plc:dan/app.bsky.feed.post/q', author: author('did:plc:dan', 'dan.test'), value: { text: 'the quoted post' } } } }), reply: { parent: { author: author('did:plc:dan', 'dan.test') } } },
    { post: post('four', 'a link card', { embed: { $type: 'app.bsky.embed.external#view', external: { uri: 'https://news.example/story', title: 'A story', description: 'about things' } } }) },
    { post: { uri: 'broken' } },
  ],
}

const NOTIFICATIONS = {
  cursor: 'n-2',
  notifications: [
    { uri: `at://did:plc:bob/app.bsky.feed.like/k1`, cid: 'bafyreilike', author: BOB, reason: 'like', reasonSubject: `at://${ME}/app.bsky.feed.post/mine`, record: {}, isRead: false, indexedAt: '2026-12-14T07:00:00Z' },
    { uri: `at://did:plc:bob/app.bsky.feed.post/r1`, cid: 'bafyreireply1', author: BOB, reason: 'reply', reasonSubject: `at://${ME}/app.bsky.feed.post/mine`, record: { text: 'nice post', createdAt: '2026-12-14T07:10:00Z', reply: { root: { uri: `at://${ME}/app.bsky.feed.post/mine`, cid: 'bafyreimine' }, parent: { uri: `at://${ME}/app.bsky.feed.post/mine`, cid: 'bafyreimine' } } }, isRead: true, indexedAt: '2026-12-14T07:10:00Z' },
    { uri: `at://did:plc:carol/app.bsky.graph.follow/f1`, cid: 'bafyreifollow', author: author('did:plc:carol', 'carol.test', 'Carol'), reason: 'follow', record: {}, isRead: false, indexedAt: '2026-12-14T06:00:00Z' },
  ],
}

function fakeSession(answers: Record<string, unknown | ((opts: unknown) => unknown)> = {}) {
  const calls: { nsid: string; opts: { params?: Record<string, unknown>; body?: unknown; headers?: Record<string, string> } }[] = []
  const s: AgentSession = {
    did: ME,
    async call(nsid: string, opts: Record<string, unknown> = {}) {
      calls.push({ nsid, opts: opts as never })
      const a = answers[nsid]
      if (a instanceof Error) throw a
      return (typeof a === 'function' ? (a as (o: unknown) => unknown)(opts) : a ?? {}) as never
    },
    upload: async () => ({}) as never,
    download: async () => ({ data: Buffer.alloc(0), contentType: '' }),
  }
  return { s, calls }
}

test('timeline fixtures become posts: CDN images only, reposts, replies, quotes, link cards; broken items dropped', () => {
  const p = timelineOf(TIMELINE)
  assert.equal(p.cursor, 'next-1')
  assert.equal(p.items.length, 4)
  assert.equal(p.items[0].liked, `at://${ME}/app.bsky.feed.like/l1`)
  assert.deepEqual(p.items[1].images, [{ thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/x/y@jpeg', alt: 'a cat' }])
  assert.equal(p.items[1].repostedBy?.handle, 'carol.test')
  assert.equal(p.items[2].replyTo?.handle, 'dan.test')
  assert.equal(p.items[2].quote?.text, 'the quoted post')
  assert.equal(p.items[3].external?.title, 'A story')
  assert.deepEqual(p.items[0].root, { uri: p.items[0].uri, cid: p.items[0].cid }, 'a post that starts its thread is its own root')
})

test('the Following page renders posts, the composer and Load more, with no @ before handles', () => {
  const p = timelineOf(TIMELINE)
  const html = bskyClientPage({ view: 'following', handle: 'alice.test', posts: p.items, cursor: p.cursor, now: Date.parse('2026-12-14T09:00:00Z') }).body
  assert.match(html, /<h1[^>]*>Bluesky<\/h1>/)
  assert.match(html, /<a href="\/bluesky" aria-current="page">Following<\/a>/)
  assert.match(html, /data-max-graphemes="300"/)
  assert.match(html, /hello &#60;world&#62; <a href="https:\/\/example.com"/, 'text is escaped, the link facet is a link')
  assert.match(html, /Reposted by Carol/)
  assert.match(html, /Reply to dan.test/)
  assert.match(html, /<span class="h">bob.test<\/span>/)
  assert.doesNotMatch(html, /@bob\.test/)
  assert.match(html, />1h<\/time>/)
  assert.match(html, /1.2k/)
  assert.match(html, /name="action" value="unlike"/, 'a liked post offers Unlike with its like record')
  assert.match(html, /href="\/bluesky\?cursor=next-1">Load more/)
  assert.doesNotMatch(html, /evil\.example/)
  assert.equal((html.match(/class="k-primary"/g) ?? []).length, 1, 'one filled button: Post')
})

test('a reply opens its form under the post at its own address, and the top composer steps aside', () => {
  const p = timelineOf(TIMELINE)
  const html = bskyClientPage({ view: 'following', handle: 'alice.test', posts: p.items, reply: p.items[0].uri }).body
  assert.match(html, /placeholder="Reply to bob.test"/)
  assert.match(html, /name="parent" value="at:\/\/did:plc:bob\/app.bsky.feed.post\/one"/)
  assert.doesNotMatch(html, /placeholder="What’s up\?"/)
  assert.doesNotMatch(html, /<details/, 'no accordion')
  assert.equal((html.match(/class="k-primary"/g) ?? []).length, 1, 'one filled button: Reply')
})

test('notifications: reasons in words, the liked post’s text, unread marked, reply form for replies', () => {
  const subjects = new Map([[`at://${ME}/app.bsky.feed.post/mine`, { text: 'my own post' } as never]])
  const p = noticesOf(NOTIFICATIONS, subjects)
  assert.deepEqual(p.items.map((n) => n.reason), ['like', 'reply', 'follow'])
  const html = bskyClientPage({ view: 'notifications', handle: 'alice.test', notices: p.items }).body
  assert.match(html, /<b>Bob<\/b> liked your post/)
  assert.match(html, /my own post/)
  assert.match(html, /<b>Carol<\/b> followed you/)
  assert.match(html, /nice post/)
  assert.equal((html.match(/class="unread"/g) ?? []).length, 2)
})

test('facets: mentions and links get UTF-8 byte offsets, and render back as links', async () => {
  const text = 'héllo @bob.test see https://x.example/a.'
  const facets = await facetsOf(text, async (h) => (h === 'bob.test' ? 'did:plc:bob' : undefined))
  assert.equal(facets.length, 2)
  assert.deepEqual(facets[0].index, { byteStart: 7, byteEnd: 16 })
  const html = richText(text, facets)
  assert.match(html, /<a href="https:\/\/bsky.app\/profile\/did%3Aplc%3Abob"[^>]*>@bob.test<\/a>/)
  assert.match(html, /<a href="https:\/\/x.example\/a"[^>]*>https:\/\/x.example\/a<\/a>\./)
  assert.equal(richText('a <b>', [{ index: { byteStart: 0, byteEnd: 1 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'javascript:alert(1)' }] } as never]), 'a &#60;b&#62;', 'only http(s) links')
})

test('reads are kept 60 seconds per account; a write drops them; a 429 holds reads with the host named', async () => {
  let now = 1_000_000
  const client = new BskyClient({ now: () => now })
  const { s, calls } = fakeSession({ 'app.bsky.feed.getTimeline': TIMELINE })
  await client.timeline(s)
  await client.timeline(s)
  assert.equal(calls.length, 1, 'cached')
  assert.equal(calls[0].opts.headers?.['atproto-proxy'], 'did:web:api.bsky.app#bsky_appview')
  now += 61_000
  await client.timeline(s)
  assert.equal(calls.length, 2, 'stale after a minute')
  await client.like(s, { uri: 'at://did:plc:bob/app.bsky.feed.post/one', cid: 'bafyreione' })
  await client.timeline(s)
  assert.equal(calls.filter((c) => c.nsid === 'app.bsky.feed.getTimeline').length, 3, 'a write drops the cache')

  const limited = new XrpcError('app.bsky.feed.getTimeline', 429, 'RateLimitExceeded')
  limited.host = 'pds.example'
  const busy = fakeSession({ 'app.bsky.feed.getTimeline': limited })
  const c2 = new BskyClient({ now: () => now })
  await assert.rejects(c2.timeline(busy.s), XrpcError)
  await assert.rejects(c2.timeline(busy.s, 'other'), /pds.example is rate-limiting requests/)
  assert.equal(busy.calls.length, 1, 'held: no second call')
  now += 61_000
  await assert.rejects(c2.timeline(busy.s), XrpcError)
  assert.equal(busy.calls.length, 2, 'asks again after the hold')
})

test('writes use Bluesky’s own record types in the account’s repo; undo only its own records', async () => {
  const client = new BskyClient()
  const { s, calls } = fakeSession()
  await client.post(s, 'hi https://example.com', { root: { uri: 'at://did:plc:bob/app.bsky.feed.post/r', cid: 'bafyreiroot' }, parent: { uri: 'at://did:plc:bob/app.bsky.feed.post/p', cid: 'bafyreiparent' } })
  const created = calls[0].opts.body as { repo: string; collection: string; record: Record<string, unknown> }
  assert.equal(calls[0].nsid, 'com.atproto.repo.createRecord')
  assert.equal(created.repo, ME)
  assert.equal(created.collection, 'app.bsky.feed.post')
  assert.equal(created.record.$type, 'app.bsky.feed.post')
  assert.ok(Array.isArray(created.record.facets))
  assert.deepEqual((created.record.reply as { parent: { cid: string } }).parent.cid, 'bafyreiparent')
  await assert.rejects(client.post(s, 'x'.repeat(301)), /300 graphemes/)
  await client.repost(s, { uri: 'at://did:plc:bob/app.bsky.feed.post/p', cid: 'bafyreiparent' })
  assert.equal((calls.at(-1)!.opts.body as { collection: string }).collection, 'app.bsky.feed.repost')
  await client.undo(s, `at://${ME}/app.bsky.feed.like/l1`, 'app.bsky.feed.like')
  assert.deepEqual(calls.at(-1)!.opts.body, { repo: ME, collection: 'app.bsky.feed.like', rkey: 'l1' })
  await assert.rejects(client.undo(s, 'at://did:plc:bob/app.bsky.feed.like/l1', 'app.bsky.feed.like'), /not your own/)
})

test('scopes: what /bluesky needs, what covers it, and that the client metadata declares it', () => {
  assert.equal(bskyClientReady(OAUTH_SCOPE), false)
  assert.equal(bskyClientReady(OWN_ACCOUNT_SCOPE), true, 'an own-account sign-in (repo:* and the AppView) covers it')
  assert.equal(bskyClientReady([OAUTH_SCOPE, ...BSKY_CLIENT_SCOPES].join(' ')), true)
  assert.equal(bskyClientReady([OAUTH_SCOPE, ...BSKY_CLIENT_SCOPES.slice(0, 2)].join(' ')), false)
  assert.equal(repoCovers('repo:app.bsky.feed.like', 'app.bsky.feed.like', 'delete'), true, 'no actions named means all')
  assert.equal(repoCovers('repo?collection=app.bsky.feed.post&action=create', 'app.bsky.feed.post', 'create'), true)
  assert.equal(repoCovers('repo:app.bsky.feed.post?action=create', 'app.bsky.feed.post', 'delete'), false)
  for (const x of BSKY_CLIENT_SCOPES) assert.ok(CLIENT_SCOPE.split(' ').includes(x), `${x} is declared`)
})

test('back addresses stay on /bluesky', () => {
  assert.deepEqual(backOf('/bluesky?view=notifications#p-abc'), { path: '/bluesky?view=notifications', hash: '#p-abc' })
  assert.deepEqual(backOf('https://evil.example/'), { path: '/bluesky', hash: '' })
  assert.deepEqual(backOf('/blueskyx'), { path: '/bluesky', hash: '' })
  assert.deepEqual(backOf('/bluesky#"><x'), { path: '/bluesky', hash: '' })
})

test('the rail has Bluesky, marked on /bluesky', () => {
  const rail = appRail({ path: '/bluesky', agents: [], handle: 'alice.test' } as never)
  assert.match(rail, /<a class="rb" href="\/bluesky" title="Bluesky" data-nav="bluesky" aria-current="page">/)
})

async function serve(t: { after: (fn: () => void) => void }, o: { scope: string; answers?: Record<string, unknown> }) {
  const notices: string[] = []
  const kept: string[][] = []
  const started: string[] = []
  const fake = fakeSession(o.answers)
  const alice = { did: ME, handle: 'alice.test' }
  const ctx = {
    log: () => undefined,
    logins: { sameOrigin: () => true, startWeb: async (h: string, _o: string, next: string) => (started.push(`${h} ${next}`), { status: 303, headers: { location: 'https://pds.example/authorize' }, body: '' }) },
    signedInPage: () => alice,
    readText: (req: http.IncomingMessage) =>
      new Promise<string>((resolve) => {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => resolve(body))
      }),
    writePage: (_req: http.IncomingMessage, res: http.ServerResponse, p: { status: number; headers?: Record<string, string>; body: string }) => res.writeHead(p.status, { 'content-type': 'text/html', ...p.headers }).end(p.body),
    seeOther: (res: http.ServerResponse, location: string) => res.writeHead(303, { location }).end(),
    issueNotice: (_d: string, _p: string, _k: string, text: string) => void notices.push(text),
    takeNotice: (_did: string, _path: string, _kind: string, text: string | null | undefined) => text ?? undefined,
  } as unknown as PageCtx
  const [route] = bskyClientRoutes(ctx, { session: async () => fake.s, granted: async () => ({ scope: o.scope }), keepScopes: (_d, s) => void kept.push(s) })
  const server = http.createServer((req, res) => void route.handle(new URL(req.url ?? '/', 'http://x'), req, res, '127.0.0.1'))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const send = (body: string) => fetch(`${base}/bluesky`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body })
  return { base, send, notices, kept, started, calls: fake.calls }
}

test('a sign-in without the scopes shows Reconnect, which keeps them and starts a sign-in back to /bluesky', async (t) => {
  const { base, send, kept, started, calls } = await serve(t, { scope: OAUTH_SCOPE })
  const html = await (await fetch(`${base}/bluesky`)).text()
  assert.match(html, /Reconnect alice.test/)
  assert.match(html, /name="action" value="reconnect"/)
  assert.equal(calls.length, 0, 'nothing read')
  const r = await send('action=reconnect')
  assert.equal(r.status, 303)
  assert.equal(r.headers.get('location'), 'https://pds.example/authorize')
  assert.deepEqual(kept, [BSKY_CLIENT_SCOPES])
  assert.deepEqual(started, [`${ME} /bluesky`])
  assert.equal((await send('action=post&text=hi')).headers.get('location'), '/bluesky', 'no writes without the scopes')
  assert.equal(calls.length, 0)
})

test('the route reads, posts, marks notifications seen, and says a 429 plainly', async (t) => {
  const limited = new XrpcError('app.bsky.feed.getTimeline', 429, 'RateLimitExceeded')
  limited.host = 'pds.example'
  const { base, send, notices, calls } = await serve(t, { scope: OWN_ACCOUNT_SCOPE, answers: { 'app.bsky.notification.listNotifications': NOTIFICATIONS, 'app.bsky.feed.getPosts': { posts: [] }, 'app.bsky.feed.getTimeline': limited } })
  const n = await (await fetch(`${base}/bluesky?view=notifications`)).text()
  assert.match(n, /followed you/)
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(calls.some((c) => c.nsid === 'app.bsky.notification.updateSeen'), 'seen once shown')
  const r = await send(`action=post&back=${encodeURIComponent('/bluesky?view=notifications#p-r1')}&text=${encodeURIComponent('replying')}&parent=${encodeURIComponent('at://did:plc:bob/app.bsky.feed.post/r1')}&parentCid=bafyreireply1&root=${encodeURIComponent(`at://${ME}/app.bsky.feed.post/mine`)}&rootCid=bafyreimine`)
  assert.equal(r.status, 303)
  assert.equal(r.headers.get('location'), '/bluesky?view=notifications&done=Replied.#p-r1')
  assert.deepEqual(notices, ['Replied.'])
  const body = calls.find((c) => c.nsid === 'com.atproto.repo.createRecord')?.opts.body as { record: { reply: { root: { uri: string } } } }
  assert.equal(body.record.reply.root.uri, `at://${ME}/app.bsky.feed.post/mine`)

  const f = await fetch(`${base}/bluesky`)
  assert.equal(f.status, 200)
  assert.match(await f.text(), /pds.example is rate-limiting requests. Try again in a minute./)
  assert.equal((await send('action=like&uri=at%3A%2F%2Fdid%3Aplc%3Abob%2Fapp.bsky.feed.post%2Fr1&cid=bafyreireply1')).headers.get('location'), `/bluesky?${new URLSearchParams({ error: 'pds.example is rate-limiting requests. Try again in a minute.' })}`, 'writes wait out the hold too')
})

test('apps get the same feed worked out: times, links, words; Reconnect and errors as values', async () => {
  const now = Date.parse('2026-12-14T09:00:00Z')
  const f = appFeed({ posts: timelineOf(TIMELINE).items, cursor: 'next-1' }, now) as { posts: Record<string, unknown>[]; cursor: string }
  assert.equal(f.cursor, 'next-1')
  assert.equal(f.posts[0].time, '1h')
  assert.equal(f.posts[0].url, 'https://bsky.app/profile/bob.test/post/one')
  assert.equal(f.posts[1].context, 'Reposted by Carol')
  assert.equal(f.posts[2].replyTo, 'Reply to dan.test')
  assert.deepEqual(f.posts[3].external, { url: 'https://news.example/story', title: 'A story', host: 'news.example' })
  const n = appFeed({ notices: noticesOf(NOTIFICATIONS, new Map([[`at://${ME}/app.bsky.feed.post/mine`, { text: 'my own post' } as never]])).items }, now) as { notices: Record<string, unknown>[] }
  assert.deepEqual(n.notices.map((x) => x.words), ['liked your post', 'replied', 'followed you'])
  assert.equal(n.notices[0].subject, 'my own post')
  assert.equal((n.notices[1].post as { text: string }).text, 'nice post')
  assert.deepEqual(appFeed({ reconnect: true }), { reconnect: '/bluesky' })
  assert.deepEqual(appFeed({ error: 'x' }), { error: 'x' })
})

test('the service: one cache for the page and apps, Reconnect without the scopes, actions checked', async () => {
  const fake = fakeSession({ 'app.bsky.feed.getTimeline': TIMELINE })
  let scope = OAUTH_SCOPE
  const svc = new BskyService({ session: async () => fake.s, granted: async () => ({ scope }), keepScopes: () => undefined }, () => undefined)
  assert.deepEqual(await svc.feed(ME, 'following'), { reconnect: true })
  assert.deepEqual(await svc.act(ME, { action: 'post', text: 'hi' }), { reconnect: true })
  scope = OWN_ACCOUNT_SCOPE
  await svc.feed(ME, 'following')
  await svc.feed(ME, 'following')
  assert.equal(fake.calls.length, 1)
  assert.deepEqual(await svc.act(ME, { action: 'like', uri: 'not a uri', cid: 'x' }), { text: 'That post can’t be found.', error: true })
  assert.deepEqual(await svc.act(ME, { action: 'post', text: '   ' }), { text: 'Write something to post.', error: true })
  assert.deepEqual(await svc.act(ME, { action: 'post', text: 'x'.repeat(301) }), { text: 'Posts are at most 300 characters. Nothing was posted.', error: true })
  assert.deepEqual(await svc.act(ME, { action: 'post', text: 'hello' }), { text: 'Posted.' })
})
