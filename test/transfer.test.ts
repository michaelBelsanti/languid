// Moving an agent to another owner (src/transfer.ts): its space moves under the new owner's DID with every
// record, the owner's answers, its blobs and the public owner link; signed records are signed again for the new
// space, and only those. Against the dev stack (./dev/stack up).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('an agent moves to another owner with its records, answers, blobs and proofs', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-transfer-'))
  const { loadState } = await import('../src/state.ts')
  const m = await import('../src/manager.ts')
  const { transferAgent, transferRefusal } = await import('../src/transfer.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { NSID, now } = await import('../src/records.ts')
  const { chatProof, validChatProof } = await import('../src/chat-proof.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const a = await m.ensureOwner(state, `ta${sfx}.test`)
  const b = await m.createAccount(pds, `tb${sfx}.test`)
  const made: string[] = [a.did, b.did]
  t.after(async () => {
    for (const did of made) await m.deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const name = `t${sfx}`
  const entry = await m.createAgent(state, name, { model: { provider: 'faux', model: 'faux-1' } })
  made.push(entry.agent.did)
  const oldSpace = entry.space

  const agentSession = await Session.login(pds, entry.agent.did, entry.agent.password)
  const aSession = await Session.login(pds, a.did, a.password)
  const bSession = await Session.login(pds, b.did, b.password)
  const oldRepo = new SpaceRepo(agentSession, oldSpace)
  const secret = 'test-secret'
  const t0 = now()
  // A record the service signed, one with a forged proof, a note naming the owner and space, and a blob.
  const signedBody = { label: 'signed', description: 'd', value: `owner ${a.did} in ${oldSpace}`, limit: 5000, readOnly: false, inContext: true, updatedAt: t0 }
  await oldRepo.put(NSID.block, 'signed', { ...signedBody, serviceProof: chatProof(secret, oldSpace, entry.agent.did)(NSID.block, 'signed', signedBody) })
  await oldRepo.put(NSID.block, 'forged', { ...signedBody, label: 'forged', serviceProof: 'x'.repeat(43) })
  const up = await agentSession.upload('com.atproto.repo.uploadBlob', Buffer.from('hello blob'), 'text/plain')
  await oldRepo.put(NSID.block, 'withblob', { ...signedBody, label: 'withblob', file: up.blob })
  // The old owner's answer, in their own repo of the space.
  await new SpaceRepo(aSession, oldSpace).put(NSID.toolApproval, 'call1', { decision: 'allow', createdAt: t0 })
  const before = await oldRepo.list()

  assert.match(transferRefusal(state, name, a.did, a.did) ?? '', /account you’re signed in with/)
  assert.match(transferRefusal(state, name, b.did, a.did) ?? '', /no agent/)
  assert.match(transferRefusal(state, name, a.did, entry.agent.did) ?? '', /own itself/)

  const resign = (o: string, n: string) => (old: Record<string, unknown>, next: Record<string, unknown>, collection: string, rkey: string) => {
    if (!validChatProof(chatProof(secret, o, entry.agent.did), collection, rkey, old as { serviceProof?: string })) return next
    const { serviceProof: _p, ...body } = next
    return { ...body, serviceProof: chatProof(secret, n, entry.agent.did)(collection, rkey, body) }
  }
  const report = await transferAgent(state, name, { from: aSession, to: Object.assign(bSession, { handle: b.handle }), resign })
  const newSpace = m.agentSpaceRef(b.did, name)
  assert.equal(report.newSpace, newSpace)
  assert.equal(report.blobs, 1)

  const saved = loadState().agents[name]
  assert.equal(saved.owner, b.did)
  assert.equal(saved.space, newSpace)
  assert.deepEqual(saved.previousSpaces, [oldSpace])

  // The new owner governs the new space, with the agent as a member.
  const members = await bSession.call('com.atproto.memberspace.listMembers', { params: { space: newSpace } })
  assert.deepEqual(members.members.map((x: { did: string }) => x.did).sort(), [b.did, entry.agent.did].sort())

  const newRepo = new SpaceRepo(agentSession, newSpace)
  const after = await newRepo.list()
  assert.deepEqual(after.map((r) => `${r.collection}/${r.rkey}`).sort(), before.map((r) => `${r.collection}/${r.rkey}`).sort(), 'every record moved')
  const signed = after.find((r) => r.rkey === 'signed')!.value
  assert.equal(signed.value, `owner ${b.did} in ${newSpace}`, 'owner and space rewritten')
  assert.ok(validChatProof(chatProof(secret, newSpace, entry.agent.did), NSID.block, 'signed', signed), 'signed again for the new space')
  const forged = after.find((r) => r.rkey === 'forged')!.value
  assert.ok(!validChatProof(chatProof(secret, newSpace, entry.agent.did), NSID.block, 'forged', forged), 'a forged proof stays worthless')
  const blob = await agentSession.download('com.atproto.space.getBlob', { space: newSpace, repo: entry.agent.did, cid: up.blob.ref.$link })
  assert.equal(blob.data.toString(), 'hello blob')

  // The answer is now the new owner's.
  const answers = await new SpaceRepo(bSession, newSpace).list()
  assert.deepEqual(answers.map((r) => r.rkey), ['call1'])

  const pub = await agentSession.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: NSID.agentOwner, rkey: 'self' } })
  assert.equal(pub.value.owner, b.did)
  assert.equal(pub.value.space, newSpace)

  // It's B's now: A can't move it again.
  assert.match(transferRefusal(loadState(), name, a.did, b.did) ?? '', /no agent/)
})

// The move-agent sign-in: the signed-in owner starts it for one agent; the account that signs in gets it, then a session.
test('a move-agent sign-in moves the agent, then signs the new account in', async () => {
  const { Logins, LoginError } = await import('../src/oauth.ts')
  const A = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
  const B = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
  const moved: [string, string, string][] = []
  let fail = false
  const logins = new Logins({
    protocol: {
      metadata: () => ({}),
      authorize: async (_input, state) => new URL(`https://host.invalid/oauth/authorize?state=${state}`),
      resolve: async () => B,
      callback: async (params) => ({ did: B, state: params.get('state') }),
      act: async () => {
        throw new Error('not used')
      },
      forget: async () => undefined,
    },
    origin: 'https://languid.example',
    allowed: () => true,
    moveAgent: async (who, owner, agent) => {
      if (fail) throw new LoginError(400, 'nope, not that one')
      moved.push([who.did, owner, agent])
      return `/agents/${agent}.languid.example`
    },
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  const move = async () => {
    const started = await logins.startWeb('b.example', 'https://languid.example', undefined, 'move-agent', A, undefined, undefined, 'scout')
    const flow = String(([] as string[]).concat(started.headers['set-cookie'] ?? [])[0]).split(';')[0]
    const state = new URL(String(started.headers.location)).searchParams.get('state')!
    return logins.callback(new URLSearchParams({ state, code: 'x', iss: 'https://host.invalid' }), flow)
  }
  await assert.rejects(logins.startWeb('b.example', 'https://languid.example', undefined, 'move-agent', A), /no agent to move/)
  const done = await move()
  assert.equal(done.status, 303)
  assert.equal(done.headers.location, 'https://languid.example/agents/scout.languid.example')
  assert.deepEqual(moved, [[B, A, 'scout']])
  assert.ok(([] as string[]).concat(done.headers['set-cookie'] ?? []).some((c) => c.startsWith('languid_session=')), 'the new owner is signed in')
  fail = true
  const refused = await move()
  assert.equal(refused.status, 400)
  assert.match(String(refused.body), /nope, not that one/i)
  assert.ok(!([] as string[]).concat(refused.headers['set-cookie'] ?? []).some((c) => c.startsWith('languid_session=')), 'no session when nothing moved')
})
