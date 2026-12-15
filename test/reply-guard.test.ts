// Replies go only to posts that exist (Cameron, 2026-12-10: "Refuse unresolvable reply targets").

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { configureReplyGuard, guardReplyTargets, ReplyTargetRefused, replyTargetsIn } from '../src/reply-guard.ts'

test('which writes carry a reply target: posts with a reply, by createRecord, putRecord or applyWrites; nothing else', () => {
  const reply = { root: { uri: 'at://a/app.bsky.feed.post/r', cid: 'c' }, parent: { uri: 'at://a/app.bsky.feed.post/p', cid: 'c' } }
  assert.equal(replyTargetsIn('com.atproto.repo.createRecord', { collection: 'app.bsky.feed.post', record: { text: 'x', reply } }).length, 1)
  assert.equal(replyTargetsIn('com.atproto.repo.putRecord', { collection: 'app.bsky.feed.post', record: { text: 'x', reply } }).length, 1)
  assert.equal(replyTargetsIn('com.atproto.repo.createRecord', { collection: 'app.bsky.feed.post', record: { text: 'x' } }).length, 0, 'a top-level post')
  assert.equal(replyTargetsIn('com.atproto.repo.createRecord', { collection: 'app.bsky.feed.like', record: { subject: {} } }).length, 0)
  assert.equal(replyTargetsIn('com.atproto.repo.getRecord', undefined).length, 0)
  const writes = [
    { $type: 'com.atproto.repo.applyWrites#create', collection: 'app.bsky.feed.post', value: { text: 'a', reply } },
    { $type: 'com.atproto.repo.applyWrites#create', collection: 'app.bsky.feed.post', value: { text: 'b' } },
    { $type: 'com.atproto.repo.applyWrites#delete', collection: 'app.bsky.feed.post', rkey: 'x' },
  ]
  assert.equal(replyTargetsIn('com.atproto.repo.applyWrites', { writes }).length, 1)
})

test('a malformed target is refused without a lookup; a lookup that cannot be done lets the reply go, reported', async () => {
  const seen: { refused: boolean; message: string }[] = []
  configureReplyGuard({ report: (r) => void seen.push(r) })
  const body = (parent: string) => ({ collection: 'app.bsky.feed.post', record: { text: 'x', reply: { root: { uri: parent, cid: 'c' }, parent: { uri: parent, cid: 'c' } } } })
  await assert.rejects(guardReplyTargets('com.atproto.repo.createRecord', body('at://did:plc:QwZu/app.bsky.feed.post/3x')), ReplyTargetRefused, 'a malformed did:plc')
  await assert.rejects(guardReplyTargets('com.atproto.repo.createRecord', body('not a uri')), ReplyTargetRefused)
  await assert.rejects(guardReplyTargets('com.atproto.repo.createRecord', { collection: 'app.bsky.feed.post', record: { text: 'x', reply: { parent: { uri: 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3x' } } } }), ReplyTargetRefused, 'no root')
  assert.equal(seen.filter((s) => s.refused).length, 3)
  // Every lookup fails at the network: the reply goes, and the skipped check is reported.
  const real = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed')
  }) as typeof fetch
  try {
    await guardReplyTargets('com.atproto.repo.createRecord', body('at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3x'), 'https://pds.example')
  } finally {
    globalThis.fetch = real
  }
  assert.ok(seen.some((s) => !s.refused && /not checked, sent anyway/.test(s.message)))
  configureReplyGuard({})
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('on a PDS: a reply to a real post goes; an invented rkey, an unknown DID or a wrong cid is refused before it is written', { skip: skipWithoutStack(up) }, async (t) => {
  const { createAccount, deleteAccount } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const acct = await createAccount(pds, `rg${crypto.randomBytes(3).toString('hex')}.test`)
  t.after(() => deleteAccount(pds, acct.did).catch(() => undefined))
  configureReplyGuard({ pds })
  const s = await Session.login(pds, acct.handle, acct.password)
  const post = (record: Record<string, unknown>) => s.call('com.atproto.repo.createRecord', { body: { repo: acct.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', createdAt: new Date().toISOString(), ...record } } })
  const top = await post({ text: 'a real post' })
  const ref = { uri: top.uri, cid: top.cid }
  const ok = await post({ text: 'a reply', reply: { root: ref, parent: ref } })
  assert.match(ok.uri, /app\.bsky\.feed\.post/)
  const count = async () => (await s.call('com.atproto.repo.listRecords', { params: { repo: acct.did, collection: 'app.bsky.feed.post' } })).records.length
  const before = await count()
  const invented = { uri: `at://${acct.did}/app.bsky.feed.post/3zzzzzzzzzzzz`, cid: top.cid }
  await assert.rejects(post({ text: 'x', reply: { root: ref, parent: invented } }), /parent post .* doesn't exist/)
  const unknownDid = { uri: 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/3x', cid: top.cid }
  await assert.rejects(post({ text: 'x', reply: { root: unknownDid, parent: ref } }), ReplyTargetRefused, 'an account nobody has')
  await assert.rejects(post({ text: 'x', reply: { root: ref, parent: { uri: top.uri, cid: ok.cid } } }), /has cid/)
  assert.equal(await count(), before, 'nothing refused was written')
  configureReplyGuard({})
})
