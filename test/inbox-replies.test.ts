// Inbox replies (src/inbox.ts readOnce): a message gets past the owner's allowlist as a reply only when its replyTo names
// a message the agent actually wrote into that sender's inbox and that wasn't answered yet; each such message buys one
// reply. A forged or reused replyTo goes through the allowlist like any message. Skipped messages cost one seen write
// per pass, not one per message. One dev-stack PDS; readWriter is called directly (no notices).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const pds = process.env.LANGUID_PDS ?? 'http://localhost:2583'

test('a reply wakes the thread that wrote only for a message the agent sent, once; skipped messages are one write', { timeout: 120_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-inbox-replies-'))
  process.env.LANGUID_HOME = home
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { createAccount, deleteAccount } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { createInbox, InboxIndex, inboxOf, settingsOf, DM } = await import('../src/inbox.ts')
  const { formatSpaceUri } = await import('../src/space-uri.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  async function account(name: string) {
    const made = await createAccount(pds, `${name}${sfx}.test`)
    const session = await Session.login(pds, made.did, made.password)
    const space = formatSpaceUri({ spaceDid: made.did, spaceType: 'ai.languid.space.agent', skey: 'self' }, 'new')
    await session.call('com.atproto.space.createSpace', { body: { spaceType: 'ai.languid.space.agent', skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } } })
    await session.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: made.did, read: true, write: true }] } })
    return { name, did: made.did, session, space }
  }
  const alice = await account('ra')
  const mallory = await account('rm')
  const agents = new Map([alice, mallory].map((a) => [a.name, a]))
  t.after(async () => {
    for (const a of [alice, mallory]) await a.session.call('com.atproto.space.deleteSpace', { body: { space: inboxOf(a.did) } }).catch(() => undefined)
    for (const a of [alice, mallory]) await deleteAccount(pds, a.did).catch(() => undefined)
    fs.rmSync(home, { recursive: true, force: true })
  })

  // Alice's agent's seen writes, counted.
  let seenWrites = 0
  const call = alice.session.call.bind(alice.session)
  alice.session.call = ((nsid: string, opts?: { body?: { collection?: string } }) => {
    if (nsid === 'com.atproto.space.putRecord' && opts?.body?.collection === DM.seen) seenWrites++
    return call(nsid, opts as never)
  }) as typeof alice.session.call

  const delivered: string[] = []
  const woken: { thread: string; text: string }[] = []
  const inbox = createInbox({
    index: new InboxIndex(),
    secret: 'test-secret',
    localPds: () => pds,
    origin: () => undefined,
    log: (line) => process.env.LANGUID_TEST_LOG && console.log(line),
    agentByDid: (did) => {
      const a = [...agents.values()].find((x) => x.did === did)
      return a && { name: a.name, did, handle: did }
    },
    session: async (agent) => agents.get(agent)!.session,
    privateSpace: (agent) => agents.get(agent)!.space,
    // Nobody is on alice's list: mallory gets in only by a genuine reply.
    policy: async () => ({ settings: settingsOf({ mutuals: false, colleagues: false, wake: { on: true } }), deny: [] }),
    colleague: () => false,
    relationship: async () => ({ following: false, followedBy: false }),
    verifiedHandle: async () => undefined,
    deliver: async (_to, _from, text) => {
      delivered.push(text)
      return {}
    },
    wake: async (_agent, thread, _from, text) => void woken.push({ thread, text }),
    threadVisitor: async () => undefined,
    threadTurns: async () => [],
  })
  await inbox.ensure('ra')
  await inbox.ensure('rm')

  const mine = (rkey: string) => `at:space/${mallory.did}/${DM.space}/self/${alice.did}/${DM.message}/${rkey}`
  const write = (text: string, replyTo?: string) =>
    new SpaceRepo(mallory.session, inboxOf(alice.did)).create(DM.message, { to: alice.did, convo: 'x', text, ...(replyTo ? { replyTo } : {}), createdAt: new Date().toISOString() })
  const read = () => inbox.readWriter('ra', mallory.did)

  // A forged reply before alice ever wrote: the right shape, a made-up record. Not on the list: it stays in the inbox.
  await write('forged, nothing sent yet', mine('3lzzzzzzzzzzz'))
  await read()
  assert.deepEqual([delivered, woken], [[], []])

  // Alice's agent writes to mallory from the owner's thread.
  const sent = await inbox.send('ra', 'owner-thread', { to: mallory.did, text: 'hello' })
  const sentKey = sent.uri.split('/').pop()!
  assert.deepEqual((await inbox.seenOf('ra', mallory.did))?.sent, { [sentKey]: 'owner-thread' })

  // A reply naming another record of alice's, and one naming alice's real record in another inbox: neither is a reply.
  await write('forged rkey', mine('3lzzzzzzzzzzy'))
  await write('wrong inbox', `at:space/${alice.did}/${DM.space}/self/${alice.did}/${DM.message}/${sentKey}`)
  await read()
  assert.deepEqual([delivered, woken], [[], []])

  // The genuine reply wakes the thread that wrote, once; a second "reply" to the same message is a normal message.
  await write('genuine reply', sent.uri)
  await write('second reply to the same message', sent.uri)
  await read()
  assert.deepEqual(woken, [{ thread: 'owner-thread', text: 'genuine reply' }])
  assert.deepEqual(delivered, [])
  assert.equal((await inbox.seenOf('ra', mallory.did))?.sent, undefined, 'answered: no longer awaiting a reply')
  await write('third try', sent.uri)
  await read()
  assert.equal(woken.length, 1)

  // Spam: 30 messages that stay in the inbox cost one seen write for the pass, not one each.
  for (let i = 0; i < 30; i++) await write(`spam ${i}`)
  const before = seenWrites
  await read()
  assert.equal(seenWrites - before, 1)
  assert.deepEqual([delivered, woken.length], [[], 1])
  // Read through: nothing is read again.
  const last = (await inbox.seenOf('ra', mallory.did))?.lastRkey
  await read()
  assert.equal((await inbox.seenOf('ra', mallory.did))?.lastRkey, last)
  assert.equal(seenWrites - before, 1)
})
