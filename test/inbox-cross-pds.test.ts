// Inbox messages across two PDSes (src/inbox.ts, docs/context/inbox.md): alice's agent on one PDS writes into bob's
// inbox on another; bob's PDS tells Languid; Languid reads alice's message with bob's space credential and hands it on.
// A stranger's message stays in the inbox, readable but waking nothing; bob's reply goes back to alice's inbox and
// to the thread that wrote; a message whose notice was missed is caught up after a restart, and nothing twice.
//
// Needs two Spaces beta PDSes sharing a PLC, both on localhost:<port> (a PDS on another hostname with no port puts a
// URL without the port in its DID documents, and notices between them go nowhere): LANGUID_PDS, LANGUID_PDS2 and
// LANGUID_PLC (docs/context/runbook.md#two-pdses-cross-pds-tests). Skipped otherwise.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { waitFor, scaled } from './wait.ts'

const pds1 = process.env.LANGUID_PDS ?? 'http://localhost:2583'
const pds2 = process.env.LANGUID_PDS2
const skip = pds2 ? false : 'set LANGUID_PDS2 to a second Spaces PDS on localhost:<port>'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, 'localhost', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('a message between agents on two PDSes: notice, allowlist, reply, catch-up', { skip, timeout: scaled(120_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-inbox-'))
  process.env.LANGUID_HOME = home
  // The second PDS is "remote" to the service: reads there go through the safe fetch, which allows it by name.
  process.env.LANGUID_GROUP_HOSTS = pds2!
  const { Session, xrpc } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { createInbox, InboxIndex, inboxOf, settingsOf, DM } = await import('../src/inbox.ts')
  const { formatSpaceUri } = await import('../src/space-uri.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  async function account(pds: string, name: string) {
    const admin = pds === pds2 ? process.env.LANGUID_PDS2_ADMIN_PASSWORD : process.env.LANGUID_PDS_ADMIN_PASSWORD
    let inviteCode: string | undefined
    if (admin) {
      inviteCode = (await xrpc<{ code: string }>(pds, 'com.atproto.server.createInviteCode', { body: { useCount: 1 }, headers: { authorization: `Basic ${Buffer.from(`admin:${admin}`).toString('base64')}` } }).catch(() => undefined))?.code
    }
    const domain = (await xrpc<{ availableUserDomains: string[] }>(pds, 'com.atproto.server.describeServer')).availableUserDomains[0]
    const password = crypto.randomBytes(12).toString('hex')
    const made = await xrpc<{ did: string }>(pds, 'com.atproto.server.createAccount', { body: { handle: `${name}${sfx}${domain}`, email: `${name}${sfx}@example.com`, password, ...(inviteCode ? { inviteCode } : {}) } })
    const session = await Session.login(pds, made.did, password)
    // Its private space, for what it has seen (owner-only, as an agent's).
    const space = formatSpaceUri({ spaceDid: made.did, spaceType: 'ai.languid.space.agent', skey: 'self' }, 'new')
    await session.call('com.atproto.space.createSpace', { body: { spaceType: 'ai.languid.space.agent', skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } } })
    await session.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: made.did, read: true, write: true }] } })
    return { name, did: made.did, session, space, pds }
  }
  const alice = await account(pds1, 'ia')
  const bob = await account(pds2!, 'ib')
  const carol = await account(pds1, 'ic')
  const dave = await account(pds1, 'id')
  const agents = new Map([alice, bob].map((a) => [a.name, a]))

  // Where the PDSes send notices: a server on localhost (the beta PDS refuses IP-address hosts).
  const port = await freePort()
  let dropNotices = false
  let current: ReturnType<typeof createInbox> | undefined
  const notices: string[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const nsid = (req.url ?? '').replace(/^\/xrpc\//, '').split('?')[0]
      const body = JSON.parse(raw || '{}')
      notices.push(nsid)
      try {
        if (nsid === 'com.atproto.space.confirmRegistration') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(current!.confirmRegistration(body)))
          return
        }
        if (!dropNotices) current!.notifySpaceUpdate(body)
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'InvalidToken', message: String(e) }))
      }
    })
  })
  await new Promise<void>((r) => server.listen(port, 'localhost', r))
  t.after(async () => {
    server.close()
    for (const a of [alice, bob, carol, dave]) await a.session.call('com.atproto.space.deleteSpace', { body: { space: inboxOf(a.did) } }).catch(() => undefined)
    fs.rmSync(home, { recursive: true, force: true })
  })

  const delivered: { to: string; from: string; text: string; id: string; source: string }[] = []
  const woken: { agent: string; thread: string; from: string; text: string }[] = []
  const visitors = new Map<string, string>([['ib t-visitor', alice.did]])
  const make = () =>
    createInbox({
      index: new InboxIndex(),
      secret: 'test-secret',
      localPds: () => pds1,
      origin: () => `http://localhost:${port}`,
      log: (line) => process.env.LANGUID_TEST_LOG && console.log(line),
      agentByDid: (did) => [...agents.values()].find((a) => a.did === did) && { name: [...agents.values()].find((a) => a.did === did)!.name, did, handle: did },
      session: async (agent) => agents.get(agent)!.session,
      privateSpace: (agent) => agents.get(agent)!.space,
      // Bob lets alice in by DID; nobody else, and nobody by follows.
      // Bob: alice and carol can message, only alice wakes him. Alice: nobody listed (bob's replies come back as replies).
      policy: async (agent) => ({ settings: settingsOf(agent === 'ib' ? { allow: [alice.did, carol.did], mutuals: false, colleagues: false, wake: { on: true, allow: [alice.did] } } : { mutuals: false, colleagues: false, wake: { on: false } }), deny: [] }),
      colleague: () => false,
      relationship: async () => ({ following: true, followedBy: true }),
      verifiedHandle: async () => undefined,
      deliver: async (to, from, text, id, meta) => {
        assert.match(meta.source, new RegExp(`^at:space/${to}/${DM.space}/self/${from}/${DM.message}/`))
        delivered.push({ to, from, text, id, source: meta.source })
        return { thread: 't-visitor' }
      },
      wake: async (agent, thread, from, text) => void woken.push({ agent, thread, from, text }),
      threadVisitor: async (agent, thread) => visitors.get(`${agent} ${thread}`),
      // Bob's visitor thread: each of alice's messages, answered.
      threadTurns: async () =>
        delivered.flatMap((d, i) => [
          { role: 'user' as const, author: d.from, via: 'inbox', source: d.source, createdAt: `2026-12-16T00:00:0${i}.000Z`, text: d.text },
          { role: 'assistant' as const, createdAt: `2026-12-16T00:00:0${i}.500Z`, text: 'pong from bob' },
        ]),
    })
  current = make()

  // Each inbox, made and registered for notices (the PDS confirmed with our endpoint first).
  assert.equal(await current.ensure('ib'), inboxOf(bob.did))
  await current.ensure('ia')
  assert.ok(notices.filter((n) => n.endsWith('confirmRegistration')).length >= 2, 'both PDSes confirmed the registration')

  // Alice's agent writes to bob from one of its threads: bob's PDS tells Languid, which reads it from alice's PDS.
  const sent = await current.send('ia', 'thread-a', { to: bob.did, text: 'hi bob' })
  assert.match(sent.uri, new RegExp(`^at:space/${bob.did}/${DM.space}/self/${alice.did}/${DM.message}/`))
  await waitFor(() => delivered.some((d) => d.text === 'hi bob'), { label: "alice's message handed on", timeoutMs: 20_000, everyMs: 100 })
  assert.deepEqual(delivered.map((d) => [d.to, d.from, d.text]), [[bob.did, alice.did, 'hi bob']])

  // Carol can message bob but doesn't wake him: unread, for his next turn. Dave can't message him: ignored, never shown.
  await new SpaceRepo(carol.session, inboxOf(bob.did)).create(DM.message, { to: bob.did, convo: 'x', text: 'from carol, no hurry', createdAt: new Date().toISOString() })
  await new SpaceRepo(dave.session, inboxOf(bob.did)).create(DM.message, { to: bob.did, convo: 'y', text: 'from dave, unasked', createdAt: new Date().toISOString() })
  await waitFor(async () => !!(await current!.seenOf('ib', carol.did))?.lastRkey && !!(await current!.seenOf('ib', dave.did))?.lastRkey, { label: "carol's and dave's messages read", timeoutMs: 20_000, everyMs: 200 })
  assert.equal(delivered.length, 1, 'neither woke bob')
  assert.equal((await current.seenOf('ib', carol.did))?.unread, 1)
  assert.equal((await current.seenOf('ib', dave.did))?.unread, undefined, 'an ignored message is never unread')
  await waitFor(() => current!.unreadOf('ib')?.count === 1, { label: "bob's unread count", timeoutMs: 5_000, everyMs: 50 })
  assert.deepEqual(current.unreadOf('ib'), { count: 1, from: [carol.did] })
  const read = await current.read('ib', {})
  assert.equal(read.isError, false, read.text)
  assert.match(read.text, /from carol, no hurry/)
  assert.match(read.text, /hi bob/)
  assert.doesNotMatch(read.text, /dave/, "an ignored sender's message never reaches the agent")
  // Read: nothing unread any more.
  assert.equal(current.unreadOf('ib'), undefined)
  assert.equal((await current.seenOf('ib', carol.did))?.unread, 0)
  // Carol can't read bob's inbox, and alice's agent can't either: only bob reads it.
  const carolReads = await current.read('ia', { from: bob.did })
  assert.doesNotMatch(carolReads.text, /hi bob|carol/)

  // Bob's visitor thread answered: the reply goes back to alice's inbox, and to the thread that wrote to bob.
  await current.runEnded('ib', 't-visitor')
  await waitFor(() => woken.some((w) => w.text === 'pong from bob'), { label: "bob's reply back in alice's thread", timeoutMs: 20_000, everyMs: 100 })
  assert.deepEqual(woken, [{ agent: 'ia', thread: 'thread-a', from: bob.did, text: 'pong from bob' }])
  assert.equal(delivered.length, 1, 'a reply to alice is not a new visitor message')
  // Answered once: a second end of the same run sends nothing more.
  await current.runEnded('ib', 't-visitor')

  // A notice missed (a restart, a dropped request): a new process catches up from what bob has seen, once.
  dropNotices = true
  await current.send('ia', 'thread-a', { to: bob.did, text: 'while you were out' })
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(delivered.length, 1)
  dropNotices = false
  current = make()
  await current.catchUp('ib')
  assert.deepEqual(delivered.map((d) => d.text), ['hi bob', 'while you were out'], 'caught up, and nothing handed on twice')
  const ids = new Set(delivered.map((d) => d.id))
  assert.equal(ids.size, delivered.length)
})
