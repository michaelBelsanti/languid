// bsky.app post links drawn as the post (src/bsky-embed.ts): which links count, what's read, and the cache.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { embedOf, parsePostUrl, PostEmbeds } from '../src/bsky-embed.ts'

test('only bsky.app post links', () => {
  assert.deepEqual(parsePostUrl('https://bsky.app/profile/cameron.stream/post/3n3s6xkzn7q2n'), { actor: 'cameron.stream', rkey: '3n3s6xkzn7q2n' })
  assert.deepEqual(parsePostUrl('https://bsky.app/profile/did:plc:abc/post/3xyz/'), { actor: 'did:plc:abc', rkey: '3xyz' })
  assert.equal(parsePostUrl('https://bsky.app/profile/cameron.stream'), undefined)
  assert.equal(parsePostUrl('https://evil.example/profile/a.b/post/3x'), undefined)
  assert.equal(parsePostUrl('https://bsky.app/profile/a.b/post/3x?x=<script>'), undefined)
})

const post = {
  uri: 'at://did:plc:cam/app.bsky.feed.post/3x',
  author: { did: 'did:plc:cam', handle: 'cameron.stream', displayName: 'Cameron' },
  record: { text: 'damn', createdAt: '2026-12-03T18:00:00.000Z' },
  replyCount: 2,
  repostCount: 0,
  likeCount: 20,
  embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/x/y@jpeg', alt: 'a screenshot' }, { thumb: 'https://elsewhere.example/z.jpg', alt: '' }] },
}

test('the post as the embed shows it: author, text, time, counts, Bluesky CDN images only', () => {
  const e = embedOf('https://bsky.app/profile/cameron.stream/post/3x', post)!
  assert.deepEqual(e.author, { name: 'Cameron', handle: 'cameron.stream' })
  assert.equal(e.text, 'damn')
  assert.equal(e.at, '2026-12-03T18:00:00.000Z')
  assert.equal(e.likes, 20)
  assert.deepEqual(e.images, [{ thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/x/y@jpeg', alt: 'a screenshot' }])
  assert.equal(embedOf('u', { author: {}, record: {} }), undefined)
})

test('resolves the handle, reads the post once, and keeps it', async () => {
  const asked: string[] = []
  const embeds = new PostEmbeds({
    resolve: async (h) => (h === 'cameron.stream' ? 'did:plc:cam' : undefined),
    fetch: (async (u: string) => {
      asked.push(u)
      return new Response(JSON.stringify({ posts: [post] }))
    }) as typeof fetch,
  })
  const url = 'https://bsky.app/profile/Cameron.Stream/post/3x'
  assert.equal((await embeds.get(url))?.text, 'damn')
  assert.equal((await embeds.get(url))?.text, 'damn')
  assert.equal(asked.length, 1)
  assert.match(asked[0], /getPosts\?uris=at%3A%2F%2Fdid%3Aplc%3Acam%2Fapp\.bsky\.feed\.post%2F3x$/)
  assert.equal(await embeds.get('https://bsky.app/profile/nobody.test/post/3x'), undefined)
  assert.equal(await embeds.get('https://example.com'), undefined)
})
