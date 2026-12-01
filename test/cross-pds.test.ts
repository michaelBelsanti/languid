// An owner on another PDS (Spaces beta): their agent's account is on this installation's PDS, its
// space under the owner's DID on the owner's PDS (the space host). Each member's repo of the space
// lives on that member's own PDS, and the service reads each with its own author's session, so no
// space credential is needed. Needs two Spaces PDSes sharing a PLC, such as upstream's
// `start:multi-pds` fixture: LANGUID_PDS (agents) and LANGUID_PDS2 (the owner's). Skipped otherwise.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const pds2 = process.env.LANGUID_PDS2
const skip = pds2 ? false : 'set LANGUID_PDS2 to a second Spaces PDS (start:multi-pds)'

test('an owner on another PDS: space on theirs, agent on ours, approvals from their repo', { skip }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-xpds-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Session, xrpc } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { NSID } = await import('../src/records.ts')
  const { parseSpaceUri, spaceDidOf } = await import('../src/space-uri.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `xo${sfx}.test`)
  // The owner: an account on the other PDS, which this installation holds no password for. A
  // password session stands in for their OAuth sign-in (both are full sessions on their PDS).
  const domain = (await xrpc<{ availableUserDomains: string[] }>(pds2!, 'com.atproto.server.describeServer')).availableUserDomains[0]
  const password = crypto.randomBytes(12).toString('hex')
  const created = await xrpc<{ did: string; handle: string }>(pds2!, 'com.atproto.server.createAccount', {
    body: { handle: `xr${sfx}${domain}`, email: `xr${sfx}@example.com`, password },
  })
  const owner = await Session.login(pds2!, created.did, password)
  const ownerCall: import('../src/atproto/xrpc.ts').PdsCall = (nsid, opts) => owner.call(nsid, opts)

  const entry = await createAgent(state, `x${sfx}`, { owner: { did: owner.did, handle: created.handle, call: ownerCall } })
  t.after(async () => {
    await owner.call('com.atproto.space.deleteSpace', { body: { space: entry.space } }).catch(() => undefined)
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  assert.equal(spaceDidOf(entry.space), owner.did, 'the space is under the owner')
  assert.ok(entry.space.startsWith('at:space/'), `beta form: ${entry.space}`)

  // The space host is the owner's PDS: it knows the space and its members; ours doesn't host it.
  const space = await owner.call('com.atproto.space.getSpace', { params: { space: entry.space } })
  assert.equal(space.policy.$type, 'com.atproto.memberspace.policy')
  const members = await owner.call('com.atproto.memberspace.listMembers', { params: { space: entry.space } })
  assert.deepEqual(members.members.map((m: { did: string }) => m.did).sort(), [owner.did, entry.agent.did].sort())

  // The agent writes into its own repo of the space, on our PDS, and reads it back with its own session.
  const session = await agentSession(state, entry)
  const store = new AgentStore(state, entry, session)
  const owners = new Map([[owner.did, { did: owner.did, call: ownerCall }]])
  store.approverActor = async (did) => owners.get(did)!
  await store.load()
  const written = await new SpaceRepo(session, entry.space).put(NSID.toolApproval, 'probe', { request: { uri: 'at://x/y/z', cid: 'c' }, call: { uri: 'at://x/y/c', cid: 'c' }, approved: true, by: entry.agent.did, via: 'test', createdAt: new Date().toISOString() })
  assert.equal(parseSpaceUri(written.uri)?.authorDid, entry.agent.did)
  const agentRepo = await xrpc(pds, 'com.atproto.space.listRecords', { params: { space: entry.space, repo: entry.agent.did, collection: NSID.toolApproval }, headers: { authorization: `Bearer ${(session as InstanceType<typeof Session>).data.accessJwt}` } })
  assert.deepEqual(agentRepo.records.map((r: { rkey: string }) => r.rkey), ['probe'])
  // The owner's PDS has no repo of the agent's: it isn't the agent's repo host.
  const elsewhere = await owner.call('com.atproto.space.listRecords', { params: { space: entry.space, repo: entry.agent.did, collection: NSID.toolApproval } }).then((r) => r.records.length, (e: { error?: string }) => e.error)
  console.log(`# owner's PDS listing the agent's repo: ${elsewhere}`)

  // An approval request from the agent; the owner answers from their own repo, on their PDS.
  const req = await store.writeApprovalRequest({ thread: 't', call: { uri: 'at://x/y/c', cid: 'c' }, tool: 'bash', arguments: '{}', expiresAt: '2999-01-01T00:00:00Z', createdAt: new Date().toISOString() }, true)
  const answer = { request: { uri: req.uri, cid: req.cid }, call: { uri: 'at://x/y/c', cid: 'c' }, approved: true, by: owner.did, via: 'test', createdAt: new Date().toISOString() }
  const answered = await store.writeApproval(req, answer, { did: owner.did, call: ownerCall })
  assert.equal(parseSpaceUri(answered.uri)?.authorDid, owner.did)
  const reread = new AgentStore(state, entry, session)
  reread.approverActor = async (did) => owners.get(did)!
  await reread.load()
  assert.equal(reread.approvalOf(req.rkey)?.value.approved, true, 'the owner\'s answer, read from their PDS, counts')

  // Nobody writes another member's repo: the agent's PDS only has the agent's.
  const forged = await new SpaceRepo(session, entry.space, owner.did).put(NSID.toolApproval, 'forged', answer).then((r) => r.uri, (e: { error?: string }) => `refused: ${e.error}`)
  console.log(`# agent writing the owner's repo: ${forged}`)
  if (!forged.startsWith('refused')) assert.notEqual(parseSpaceUri(forged)?.authorDid, owner.did)
})
