import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REPLY_IS_SEND, sendTools, sendsOf } from '../src/outbound-sends.ts'
import { canonical, recordedResult, stubFor, stubResult } from '../src/tool-stubs.ts'

test('sends: Colibri posts and threads send; joins, reactions and reads do not', () => {
  assert.equal(sendsOf('colibri_send', { action: 'post', text: 'hi' }), 1)
  assert.equal(sendsOf('colibri_send', { action: 'thread', message: 'at://x', text: 'hi' }), 1)
  assert.equal(sendsOf('colibri_send', { action: 'react', message: 'at://x' }), 0)
  assert.equal(sendsOf('colibri_send', JSON.stringify({ action: 'post', text: 'hi' })), 1, 'arguments as JSON text too')
  assert.equal(sendsOf('colibri', { action: 'read' }), 0)
  assert.equal(sendsOf('group_post', { text: 'done' }), 1)
  assert.equal(sendsOf('message_agent', { to: 'a.example', text: 'hi' }), 1)
  assert.equal(sendsOf('block_append', { label: 'x', text: 'y' }), 0)
})

test('sends: an xrpc script counts each write of an outbound collection', () => {
  const post = "return await tools.com_atproto_repo_createRecord({ repo: 'me', collection: 'app.bsky.feed.post', record: { text: 'hi' } })"
  assert.equal(sendsOf('xrpc', { code: post }), 1)
  const two = `${post}; await tools.com_atproto_repo_createRecord({ collection: "app.bsky.feed.post", record: {} })`
  assert.equal(sendsOf('xrpc', { code: two }), 2)
  assert.equal(sendsOf('xrpc', { code: "return await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.like', record: {} })" }), 0, 'a like is no send')
  assert.equal(sendsOf('xrpc', { code: "return await tools.app_bsky_feed_getPostThread({ uri })" }), 0)
  assert.equal(sendsOf('xrpc', { code: "const c = 'app.bsky.feed.post'; return await tools.com_atproto_repo_listRecords({ collection: c })" }), 0, 'naming the collection without writing it')
  assert.equal(sendsOf('xrpc', {}), 0)
})

test('sends: Discord and Telegram answers go through send_message; the final text reaches no one outside', () => {
  assert.equal(sendsOf('send_message', { text: 'hi' }), 1)
  assert.equal(sendsOf('send_message', { text: '', attachments: [{ ref: 'a' }] }), 1)
  assert.equal(sendsOf('dismiss', {}), 0)
  assert.equal(REPLY_IS_SEND.size, 0, 'plain text on Discord or Telegram is private notes (src/inbound/follow.ts)')
  assert.deepEqual(sendTools(['block_read', 'colibri_send', 'send_message', 'xrpc', 'web_search']), ['colibri_send', 'send_message', 'xrpc'])
})

test('stubs: a repeated call gets the recorded result, whatever the key order', () => {
  const recorded = [{ name: 'web_fetch', args: { url: 'https://a.example', max: 5 }, text: 'page text' }, { name: 'colibri', args: { action: 'read' }, text: 'denied', isError: true }]
  assert.deepEqual(recordedResult({ id: 'c1', name: 'web_fetch', args: { max: 5, url: 'https://a.example' } }, recorded), { text: 'page text', from: 'recorded' })
  assert.deepEqual(stubResult({ id: 'c2', name: 'colibri', args: { action: 'read' } }, { recorded }), { text: 'denied', isError: true, from: 'recorded' })
  assert.equal(recordedResult({ id: 'c3', name: 'web_fetch', args: { url: 'https://b.example' } }, recorded), undefined)
  assert.equal(canonical({ b: [1, { d: 1, c: 2 }], a: null }), '{"a":null,"b":[1,{"c":2,"d":1}]}')
})

test('stubs: anything else is a made-up success; sends get a URI, named ids echo back', () => {
  const send = JSON.parse(stubFor({ id: 'x', name: 'colibri_send', args: { action: 'post', channel: 'general', text: 'hi' } }, { name: 'colibri_send', parameters: { properties: { action: {}, channel: {}, text: {} } } }).text)
  assert.equal(send.ok, true)
  assert.match(send.uri, /^at:\/\/did:plc:replay\/colibri_send\//)
  assert.equal(send.channel, 'general')
  assert.equal(send.text, undefined, 'only identifiers echo back')
  const other = stubResult({ id: 'y', name: 'block_read', args: { label: 'notes' } }, { tools: [{ name: 'block_read', parameters: { properties: { label: {} } } }] })
  assert.deepEqual(JSON.parse(other.text), { ok: true, label: 'notes' })
  assert.equal(other.from, 'stub')
})
