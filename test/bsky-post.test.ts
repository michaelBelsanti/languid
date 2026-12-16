// Bluesky posts through createRecord (src/bsky-post.ts): the length check, record types called as
// methods, and mention and link facets with UTF-8 byte offsets.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPostLength, facetsOf, finishPost, graphemes, recordTypeError } from '../src/bsky-post.ts'

const resolve = async (h: string) => ({ 'alice.test': 'did:plc:alice', 'void.comind.network': 'did:plc:void' })[h]

test('graphemes count emoji and accents as one each; over 300 is refused with the cut', () => {
  assert.equal(graphemes('👩‍👩‍👧é'), 2)
  checkPostLength('a'.repeat(300))
  assert.throws(() => checkPostLength('a'.repeat(379)), /this one is 379\. Cut at least 79/)
})

test('a record type called as a method says to use createRecord', () => {
  assert.match(recordTypeError('app.bsky.feed.post')!, /com\.atproto\.repo\.createRecord/)
  assert.equal(recordTypeError('app.bsky.feed.getTimeline'), undefined)
})

test('mentions and links become facets at byte offsets; unknown handles stay plain', async () => {
  const text = 'héllo @alice.test and @nobody.test (see https://example.com/a).'
  const f = await facetsOf(text, resolve)
  assert.equal(f.length, 2)
  const buf = Buffer.from(text)
  assert.equal(buf.subarray(f[0].index.byteStart, f[0].index.byteEnd).toString(), '@alice.test')
  assert.deepEqual(f[0].features, [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice' }])
  assert.equal(buf.subarray(f[1].index.byteStart, f[1].index.byteEnd).toString(), 'https://example.com/a')
  const end = await facetsOf('list me last: @void.comind.network.', resolve)
  assert.equal(Buffer.from('list me last: @void.comind.network.').subarray(end[0].index.byteStart, end[0].index.byteEnd).toString(), '@void.comind.network')
})

test('finishPost adds createdAt and facets, and keeps facets the agent gave', async () => {
  const out = await finishPost({ text: 'hi @alice.test' }, resolve)
  assert.equal(typeof out.createdAt, 'string')
  assert.equal((out.facets as unknown[]).length, 1)
  const kept = await finishPost({ text: 'hi @alice.test', facets: [], createdAt: '2026-12-08T00:00:00Z' }, resolve)
  assert.deepEqual(kept.facets, [])
  assert.equal(kept.createdAt, '2026-12-08T00:00:00Z')
  await assert.rejects(finishPost({ text: 'x'.repeat(301) }, resolve), /at most 300 graphemes/)
})

test('a Bluesky record goes where repo says; with no repo, nothing is written and the agent is told to choose', async () => {
  // 2026-12-08: Void wrote its post into its space and the PDS refused it. 2026-12-16: routing it to the public repo was
  // "trying to be too clever" (Cameron): the agent names the repo, and is told when it doesn't.
  const { methodByNsid } = await import('../src/methods.ts')
  const self = { did: 'did:plc:void', handle: 'void.comind.network' }
  for (const nsid of ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord']) {
    const m = methodByNsid.get(nsid)!
    assert.throws(() => m.target!({ collection: 'app.bsky.feed.post', rkey: 'x', record: { text: 'hi' } }, self as never), /Nothing was written\. app\.bsky\.feed\.post belongs to another app[^]*repo: "did:plc:void"[^]*repo: "self"/, nsid)
    const post = m.target!({ repo: 'did:plc:void', collection: 'app.bsky.feed.post', rkey: 'x', record: { text: 'hi' } }, self as never)
    assert.equal(post.repo, 'network', nsid)
    assert.equal(post.foreign, undefined, nsid)
    assert.equal(m.target!({ repo: 'self', collection: 'app.bsky.feed.post', rkey: 'x', record: { text: 'hi' } }, self as never).repo, 'self', nsid)
    assert.equal(m.target!({ collection: 'ai.languid.file', rkey: 'x', record: {} }, self as never).repo, 'self', nsid)
  }
})
