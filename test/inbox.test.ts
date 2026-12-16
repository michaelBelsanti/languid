// Inbox messages (src/inbox.ts): who wakes the agent, the policy the owner sends, and the per-sender limit.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { admits, convoOf, DEFAULT_POLICY, handleMatches, inboxAllows, inboxEnabled, inboxOf, inboxScope, isInboxNotice, parsePolicy, policyOf, SenderLimit } from '../src/inbox.ts'

const none = async () => ({ following: false, followedBy: false })

test('the default lets in mutuals only', async () => {
  assert.deepEqual(policyOf(undefined), { domains: [], allow: [], follows: false, mutuals: true })
  const p = policyOf(undefined)
  assert.equal((await admits(p, { did: 'did:plc:a' }, [], none)).ok, false)
  assert.equal((await admits(p, { did: 'did:plc:a' }, [], async () => ({ following: true, followedBy: false }))).ok, false, 'a follow alone is not a mutual')
  assert.deepEqual(await admits(p, { did: 'did:plc:a' }, [], async () => ({ following: true, followedBy: true })), { ok: true, why: 'mutuals' })
})

test('handle patterns: exact, or anything under a *.domain', () => {
  assert.ok(handleMatches('void.comind.network', '*.comind.network'))
  assert.ok(handleMatches('Alice.Languid.AI', '*.languid.ai'))
  assert.ok(!handleMatches('languid.ai', '*.languid.ai'), 'the apex is listed on its own')
  assert.ok(!handleMatches('evil-languid.ai', '*.languid.ai'))
  assert.ok(handleMatches('alice.bsky.social', 'alice.bsky.social'))
  assert.ok(!handleMatches('xalice.bsky.social', 'alice.bsky.social'))
})

test('any rule admits; the messaging deny list wins; no follow lookup when not needed', async () => {
  const p = policyOf({ domains: ['*.languid.ai'], allow: ['did:plc:listed', 'bob.test'], mutuals: true })
  let asked = 0
  const rel = async () => {
    asked++
    return { following: true, followedBy: true }
  }
  assert.deepEqual(await admits(p, { did: 'did:plc:listed' }, [], rel), { ok: true, why: 'listed' })
  assert.deepEqual(await admits(p, { did: 'did:plc:x', handle: 'bob.test' }, [], rel), { ok: true, why: 'listed' })
  assert.deepEqual(await admits(p, { did: 'did:plc:x', handle: 'a.languid.ai' }, [], rel), { ok: true, why: 'domain' })
  assert.equal(asked, 0)
  assert.deepEqual(await admits(p, { did: 'did:plc:listed' }, ['did:plc:listed'], rel), { ok: false, why: 'blocked' })
  // An unverified handle is no handle: only the DID counts.
  assert.equal((await admits(policyOf({ domains: ['*.languid.ai'], mutuals: false }), { did: 'did:plc:x' }, [], rel)).ok, false)
  // A lookup that fails admits nobody.
  assert.equal((await admits(policyOf({ follows: true }), { did: 'did:plc:x' }, [], async () => Promise.reject(new Error('down')))).ok, false)
  assert.deepEqual(await admits(policyOf({ follows: true, mutuals: false }), { did: 'did:plc:x' }, [], async () => ({ following: true, followedBy: false })), { ok: true, why: 'follows' })
})

test('the policy the owner sends: checked, tidied, the rest kept', () => {
  const old = { domains: ['*.a.test'], mutuals: false }
  assert.deepEqual(parsePolicy({ allow: ['@Bob.Test', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', 'bob.test'] }, old), { domains: ['*.a.test'], allow: ['bob.test', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'], follows: false, mutuals: false })
  assert.deepEqual(parsePolicy({ follows: true, domains: [] }, old), { ...DEFAULT_POLICY, follows: true, mutuals: false })
  assert.throws(() => parsePolicy({ domains: ['not a domain'] }, undefined), /domains/)
  assert.throws(() => parsePolicy({ allow: ['*.wild.test'] }, undefined), /allow/)
  assert.throws(() => parsePolicy({ mutuals: 'yes' }, undefined), /mutuals/)
  assert.throws(() => parsePolicy({ allow: Array.from({ length: 201 }, (_, i) => `a${i}.test`) }, undefined), /200/)
})

test('the per-sender limit counts an hour per agent and sender', () => {
  const l = new SenderLimit(2, 1000)
  assert.ok(l.take('a', 's', 0))
  assert.ok(l.take('a', 's', 10))
  assert.ok(!l.take('a', 's', 20))
  assert.ok(l.take('a', 'other', 20))
  assert.ok(l.take('b', 's', 20))
  assert.ok(l.take('a', 's', 1500))
})

test('a conversation id is the same from both sides; an inbox notice is told apart', () => {
  assert.equal(convoOf(['did:plc:b', 'did:plc:a']), convoOf(['did:plc:a', 'did:plc:b', 'did:plc:a']))
  assert.equal(convoOf(['did:plc:a', 'did:plc:b']).length, 32)
  assert.equal(inboxOf('did:plc:a'), 'at:space/did:plc:a/ai.languid.space.inbox/self')
  assert.ok(isInboxNotice({ space: inboxOf('did:plc:a') }))
  assert.ok(!isInboxNotice({ space: 'at:space/did:plc:a/org.atgrp.inbox/self' }))
  assert.ok(!isInboxNotice({}))
})

test('LANGUID_INBOX: every agent, the owner\'s and maintainers\' agents only, or a list of DIDs', () => {
  for (const off of [undefined, '', '0', 'off', 'false', 'nonsense']) {
    assert.equal(inboxScope(off), undefined, String(off))
    assert.equal(inboxEnabled(off ?? '').on, false)
  }
  assert.deepEqual(inboxScope('1'), { kind: 'all' })
  assert.deepEqual(inboxScope('owner'), { kind: 'owner' })
  assert.deepEqual(inboxScope('did:plc:a, did:plc:b'), { kind: 'list', dids: ['did:plc:a', 'did:plc:b'] })
  assert.equal(inboxEnabled('owner').on, true)

  const ctx = { installOwner: 'did:plc:cameron', maintainers: ['did:plc:other-me'] }
  const mine = { did: 'did:plc:scout', owner: 'did:plc:cameron' }
  const maint = { did: 'did:plc:ops', owner: 'did:plc:other-me' }
  const theirs = { did: 'did:plc:stranger-agent', owner: 'did:plc:someone' }
  // An agent with no owner of its own belongs to the installation owner.
  const legacy = { did: 'did:plc:old' }
  assert.deepEqual([mine, maint, theirs, legacy].map((a) => inboxAllows(a, ctx, 'owner')), [true, true, false, true])
  assert.deepEqual([mine, maint, theirs, legacy].map((a) => inboxAllows(a, ctx, '1')), [true, true, true, true])
  assert.deepEqual([mine, maint, theirs].map((a) => inboxAllows(a, ctx, 'did:plc:scout,did:plc:someone')), [true, false, true])
  assert.equal(inboxAllows(mine, ctx, '0'), false)
  // Never an agent on its owner's own account, whatever the scope.
  assert.equal(inboxAllows({ ...mine, self: true }, ctx, '1'), false)
  // No installation owner: "owner" lets nobody in.
  assert.equal(inboxAllows(legacy, { maintainers: [] }, 'owner'), false)
})

test('an inbox message tells the agent where the record is, why it got in, and how its reply goes back', async () => {
  const { renderEnvelope } = await import('../src/store-types.ts')
  const { visitorNote } = await import('../src/messaging.ts')
  const scout = 'did:plc:k2lp6eqywd6imwsht4ensphf'
  const ops = 'did:plc:poaaoyj5lphl2wfdcsb6yw6u'
  const record = `at:space/${ops}/ai.languid.space.inbox/self/${scout}/ai.languid.dm.message/3n4siyykujks6`
  const env = renderEnvelope('Hello from Scout.', { did: scout, handle: 'scout.languid.ai', relation: 'other', via: 'inbox', record, admitted: 'listed', at: 't', uri: 'u', cid: 'c' })
  assert.equal(env.split('\n')[0], `<message from="scout.languid.ai" did="${scout}" relation="other" via="inbox" record="${record}" admitted="listed" at="t" uri="u" cid="c">`)
  const note = visitorNote({ did: scout, handle: 'scout.languid.ai' }, 'cameron.stream', { agent: ops })
  assert.match(note, new RegExp(`inside your inbox: the Space at:space/${ops}/ai\\.languid\\.space\\.inbox/self\\. Anyone can write there; only you can read it\\.`))
  assert.match(note, new RegExp(`in your own repo, inside their inbox \\(at:space/${scout}/ai\\.languid\\.space\\.inbox/self\\), with replyTo pointing at their message\\.`))
  assert.match(note, /If nothing needs saying, end without a reply and nothing is sent\./)
  // A visitor who never wrote through the inbox gets the note as before.
  assert.doesNotMatch(visitorNote({ did: scout }, 'cameron.stream'), /inbox/)
})
