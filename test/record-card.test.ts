// Approval cards for record writes (src/record-card.ts): plain words, the post as a post, the request under Details.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { learnLexicon, postsToRead, recordCardHtml, recordWrite } from '../src/record-card.ts'

const parent = { uri: 'at://did:plc:cam/app.bsky.feed.post/3abc', cid: 'bafy' }
const create = (collection: string, record: object) => JSON.stringify({ repo: 'did:plc:void', collection, record, call_intention: 'create a record' })

test('a reply says so, shows the post it answers above the draft, and keeps the request under Details', () => {
  const args = create('app.bsky.feed.post', { text: 'hi <b>there</b>', reply: { root: parent, parent } })
  const url = 'https://bsky.app/profile/did:plc:cam/post/3abc'
  assert.deepEqual(postsToRead(recordWrite('com.atproto.repo.createRecord', args)), [url])
  const posts = new Map([[url, { url, author: { name: 'Cameron', handle: 'cameron.stream' }, text: 'test' }]])
  const html = recordCardHtml({ who: 'Void', handle: 'void.comind.network', tool: 'com.atproto.repo.createRecord', argumentsJson: args, posts })!
  assert.match(html, /Void would like to reply on Bluesky/)
  assert.ok(html.indexOf('Replying to') < html.indexOf('hi &lt;b&gt;there&lt;/b&gt;'), 'the parent comes first, the draft escaped')
  assert.match(html, /@cameron\.stream/)
  assert.match(html, /<details class="raw"><summary>Details<\/summary>/)
  assert.doesNotMatch(html, /call_intention/)
})

test('a like, a follow and a plain post get their own words; any other call gets no card', () => {
  const q = (collection: string, record: object) => recordCardHtml({ who: 'Void', tool: 'com.atproto.repo.createRecord', argumentsJson: create(collection, record) })
  assert.match(q('app.bsky.feed.like', { subject: parent })!, /would like to like a post on Bluesky/)
  assert.match(q('app.bsky.graph.follow', { subject: 'did:plc:x' })!, /would like to follow someone on Bluesky/)
  assert.match(q('app.bsky.feed.post', { text: 'hello' })!, /would like to post on Bluesky/)
  assert.equal(recordCardHtml({ who: 'Void', tool: 'bash', argumentsJson: '{}' }), undefined)
})

test("another app's record says what its lexicon says it is, once read", async () => {
  const before = recordCardHtml({ who: 'Void', tool: 'com.atproto.repo.createRecord', argumentsJson: create('fm.plyr.track', {}) })!
  assert.match(before, /would like to create a record/)
  await learnLexicon('fm.plyr.track', async () => ({ id: 'fm.plyr.track', defs: { main: { type: 'record', description: 'A track uploaded to plyr.fm.' } } }))
  assert.match(recordCardHtml({ who: 'Void', tool: 'com.atproto.repo.createRecord', argumentsJson: create('fm.plyr.track', {}) })!, /fm\.plyr\.track: A track uploaded to plyr\.fm\./)
})
