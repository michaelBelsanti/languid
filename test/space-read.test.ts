// Reading any Space as the agent (src/space-read.ts): a delegation token from its own PDS, a credential from the
// Space's host, signed reads of the writer set and each writer's repo. Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { accountOf, credentialHeaders, runSpaceRead, spaceReadScope } from '../src/space-read.ts'
import { credentialKey } from '../src/groups.ts'
import { describeScope } from '../src/scope-change.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the grant and its words name the Space\'s authority', async () => {
  const did = 'did:plc:7kvbrbemel65hjadm4efbsxx'
  assert.equal(spaceReadScope(did), `space:*?authority=${did}&action=read`)
  assert.equal(describeScope(spaceReadScope(did)), `Read the Spaces of ${did}`)
  assert.equal(await accountOf(`https://delve.town/groups/${did}`, pds), did)
  assert.equal(await accountOf(`at:space/${did}/org.atgrp.members/self`, pds), did)
  // The signature covers the credential and the audience, in RFC 9421's form.
  const k = credentialKey()
  const h = credentialHeaders('a.b.c', k.privateKey, did)
  assert.equal(h.authorization, 'Atproto-Space-Credential a.b.c')
  assert.equal(h['signature-input'], 'sig=("authorization" "atproto-space-audience");tag="atproto-space-credential"')
  assert.match(h.signature, /^sig=:[A-Za-z0-9+/]{86}==:$/)
})

test('a member reads another member\'s records in a Space on its host', { skip: skipWithoutStack(up) }, async () => {
  const { createAccount, deleteAccount } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { NSID } = await import('../src/records.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const carolAccount = await createAccount(pds, `rc${sfx}.test`)
  const daveAccount = await createAccount(pds, `rd${sfx}.test`)
  const erinAccount = await createAccount(pds, `re${sfx}.test`)
  try {
    const carol = await Session.login(pds, carolAccount.did, carolAccount.password)
    const dave = await Session.login(pds, daveAccount.did, daveAccount.password)
    const erin = await Session.login(pds, erinAccount.did, erinAccount.password)
    const { space } = await carol.call('com.atproto.space.createSpace', { body: { spaceType: NSID.spaceAgent, skey: `read${sfx}`, policy: { $type: 'com.atproto.memberspace.policy' } } })
    await carol.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: carolAccount.did, read: true, write: true }, { did: daveAccount.did, read: true, write: false }] } })
    await carol.call('com.atproto.space.createRecord', { body: { space, repo: carolAccount.did, collection: NSID.block, record: { $type: NSID.block, label: 'hello', value: 'hi everyone', createdAt: new Date().toISOString() } } })

    // Dave reads it: Carol's record, by her handle.
    const read = await runSpaceRead(dave, { space }, { localPds: pds, oauth: false })
    assert.equal(read.isError, false, read.text)
    assert.match(read.text, /from 1 writer/)
    assert.match(read.text, new RegExp(`${carolAccount.handle.replace(/\./g, '\\.')}`))
    assert.match(read.text, /hello|hi everyone/)
    // Again, with the credential kept in memory.
    assert.equal((await runSpaceRead(dave, { space, repo: carolAccount.did }, { localPds: pds, oauth: false })).isError, false)
    // Listing Carol's Spaces finds nothing for Dave (he writes in none, and she's no group), and says so.
    const list = await runSpaceRead(dave, { space: carolAccount.handle }, { localPds: pds, oauth: false })
    assert.equal(list.isError, false, list.text)
    // Erin isn't a member: the host won't say whether the Space exists.
    const refused = await runSpaceRead(erin, { space }, { localPds: pds, oauth: false })
    assert.equal(refused.isError, true)
    assert.match(refused.text, /doesn't exist or doesn't let you read it/)
  } finally {
    for (const a of [carolAccount, daveAccount, erinAccount]) await deleteAccount(pds, a.did).catch(() => undefined)
  }
})

test('an own-account agent reads where its owner is: a read request is the read grant, and the card says so plainly', async () => {
  const { accessCard, readsAsGrants, cardOf } = await import('../src/scope-change.ts')
  const g = 'did:plc:7kvbrbemel65hjadm4efbsxx'
  // cameron.stream's request, 2026-12-10: both group Spaces, to read.
  const asked = { reason: 'Read the Deep space group.', requests: [{ kind: 'space' as const, space: `at:space/${g}/org.atgrp.members/self`, access: 'read' as const }, { kind: 'space' as const, space: `at:space/${g}/org.atgrp.meta/self`, access: 'read' as const }] }
  const change = readsAsGrants(asked)
  assert.deepEqual(change.requests, [{ kind: 'oauth-scope', scope: spaceReadScope(g) }])
  // Writing still asks to join.
  assert.equal(readsAsGrants({ reason: 'x', requests: [{ kind: 'space', space: `at:space/${g}/app.example.chat/k`, access: 'write' }] }).requests[0].kind, 'space')
  const names = { [g]: { name: 'Deep space', handle: 'deep-space.groups.delve.town' } }
  const card = accessCard('cameron.stream', change, names)
  assert.deepEqual(card, {
    q: 'Let cameron.stream read Deep space?',
    what: ['Everything you can read at deep-space.groups.delve.town'],
    next: 'You’ll sign in again to allow it.',
    details: ['Why: Read the Deep space group.', spaceReadScope(g)],
  })
  // No DID or URI outside the details; no line twice.
  assert.ok(![card.q, ...card.what, card.next].some((x) => /did:|at:space/.test(x)))
  assert.deepEqual(cardOf(JSON.stringify({ ...change, card })), card)
  // A join, for an agent with its own account: who decides, once.
  const join = accessCard('basil.languid.ai', asked, names)
  assert.equal(join.q, 'Let basil.languid.ai ask to join Deep space?')
  assert.equal(join.next, 'The group’s admins decide in the group’s app.')
  assert.equal(accessCard('basil.languid.ai', { reason: 'x', requests: [asked.requests[0]] }, names).q, 'Let basil.languid.ai ask to join Deep space?')
})
