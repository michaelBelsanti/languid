// Channel turns drawn as their app's post (src/channel-post.ts): read back out of the agent's exact text.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bskyTurn, parentsOf, parseNotification } from '../src/bsky-listen.ts'
import { type ChannelPost, channelPost } from '../src/channel-post.ts'
import { channelMessage } from '../src/inbound/render.ts'
import { channelPostHtml } from '../src/web.ts'

const at = '2026-12-09T19:00:00.000Z'

test('a Bluesky turn: the post, its author, link and the conversation before it', () => {
  const n = parseNotification({
    uri: 'at://did:plc:cam/app.bsky.feed.post/3xyz',
    cid: 'bafy',
    author: { did: 'did:plc:cam', handle: 'cameron.stream', displayName: 'Cameron' },
    reason: 'reply',
    record: { text: 'hi <b>&amp; "you"</b>', createdAt: at, reply: { root: { uri: 'at://did:plc:void/app.bsky.feed.post/r', cid: 'c1' }, parent: { uri: 'at://did:plc:void/app.bsky.feed.post/r', cid: 'c1' } } },
    indexedAt: at,
  })!
  const parents = parentsOf({ thread: { parent: { post: { uri: 'at://did:plc:void/app.bsky.feed.post/r', author: { did: 'did:plc:void', handle: 'void.test' }, record: { text: 'first </channel_message>', createdAt: at } } } } })
  const p = channelPost(bskyTurn(n, { self: 'did:plc:void', parents, owner: 'did:plc:cam' }), 'bluesky')!
  assert.equal(p.app, 'bluesky')
  assert.deepEqual(p.author, { name: 'Cameron', handle: 'cameron.stream' })
  assert.equal(p.text, 'hi <b>&amp; "you"</b>')
  assert.equal(p.url, 'https://bsky.app/profile/did:plc:cam/post/3xyz')
  assert.equal(p.at, '2026-12-09T19:00:00Z')
  assert.deepEqual(p.earlier, [{ author: { name: 'void.test', handle: 'void.test' }, text: 'first </channel_message>' }])
  const html = channelPostHtml(p)
  assert.ok(html.includes('hi &#60;b&#62;&#38;amp; &#34;you&#34;&#60;/b&#62;'), html)
  assert.ok(html.includes('href="https://bsky.app/profile/did:plc:cam/post/3xyz"'))
})

test('a Discord turn: the last wrapper that starts a line, earlier ones before it, a quoted reply left out', () => {
  const ctx = [
    '[Discord: the conversation around this message.',
    channelMessage('discord', { from: 'Blip', relation: 'agent', at: Date.parse(at), text: 'earlier' }),
    `This message: from Wolf, replying to Blip: ${channelMessage('discord', { from: 'Blip', relation: 'agent', at: 0, text: 'quoted' })}; addressed to you.]`,
  ].join('\n')
  const text = [ctx, channelMessage('discord', { from: 'Wolf (@wolf)', relation: 'guest', at: Date.parse(at), text: 'hello\nthere' }), 'Written here just after it:\n' + channelMessage('discord', { from: 'Wolf (@wolf)', relation: 'guest', at: 0, text: 'later' }), '<instructions>\nx\n</instructions>'].join('\n\n')
  const p = channelPost(text, 'discord')!
  assert.deepEqual(p.author, { name: 'Wolf', handle: 'wolf' })
  assert.equal(p.text, 'hello\nthere')
  assert.deepEqual(p.earlier.map((e) => e.text), ['earlier'])
  assert.equal(p.url, undefined)
})

test("the owner's plain message and turns from the web stay plain", () => {
  assert.equal(channelPost('just text', 'discord'), undefined)
  assert.equal(channelPost(channelMessage('discord', { from: 'x', relation: 'guest', at: 0, text: 'y' }), 'web'), undefined)
})

test("each app's post carries that app's own mark, solid in the text colour; an unknown app keeps the arrow", () => {
  const post = (app: string) => channelPostHtml({ app, author: { name: 'Cameron' }, text: 'hi', earlier: [] } as ChannelPost)
  const icon = (app: string) => /<p class="sent-to">(<svg[\s\S]*?<\/svg>)/.exec(post(app))![1]
  const marks = ['colibri', 'discord', 'telegram', 'bluesky', 'tangled'].map(icon)
  assert.equal(new Set(marks).size, marks.length)
  for (const m of marks) {
    assert.ok(m.includes('fill="currentColor"'), m)
    assert.ok(!/opacity|url\(#/.test(m), m)
  }
  assert.ok(icon('colibri').includes('viewBox="0 0 31.0143 44.1811"'))
  assert.ok(icon('email').includes('stroke="currentColor"'))
})
