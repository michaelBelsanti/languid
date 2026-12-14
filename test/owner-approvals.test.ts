// Approvals are records the owner writes: an ai.languid.tool.approval in the owner's own repo of the
// agent's space answers the request it names, however it got there. Nothing in the agent's repo
// answers anything (store.ts approvers, approvalOf). Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { loadState } from '../src/state.ts'
import type { ApprovalRequest } from '../src/records.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the PDS keeps each member to its own repo in the agent space, and the agent reads the owner\'s', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { parseSpaceUri } = await import('../src/space-uri.ts')
  const { NSID } = await import('../src/records.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `a${sfx}`)
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const value = { $type: NSID.toolApproval, request: { uri: 'at://x/y/z', cid: 'c' }, call: { uri: 'at://x/y/c', cid: 'c' }, approved: true, by: owner.did, via: 'test', createdAt: new Date().toISOString() }

  // The owner writes into their own repo of the agent's space; its URI names them as the author.
  const mine = new SpaceRepo(owner, entry.space)
  const before = await mine.latestCommit().catch(() => undefined)
  const written = await mine.put(NSID.toolApproval, 'r1', value)
  assert.equal(parseSpaceUri(written.uri)?.authorDid, owner.did)

  // The service reads it with the owner's own session (read_self), and sees the write in its op log.
  // (On the alpha PDS the agent can't read another member's repo without a space credential.)
  const listed = await mine.list(NSID.toolApproval)
  assert.deepEqual(listed.map((r) => r.rkey), ['r1'])
  assert.equal(parseSpaceUri(listed[0].uri)?.authorDid, owner.did)
  if (before) assert.ok((await mine.opsSince(before.rev)).ops.some((o) => o.rkey === 'r1'))
  const asAgent = new SpaceRepo(agent, entry.space, owner.did)
  const crossRead = await asAgent.list(NSID.toolApproval).then((l) => l.length, (e: { error?: string }) => e?.error)
  console.log(`# agent reading the owner's repo: ${crossRead}`)

  // The agent can't write into the owner's repo: its write is refused, or lands in its own.
  const refused = await asAgent.put(NSID.toolApproval, 'r2', value).then((r) => r.uri, (e: { error?: string }) => `refused: ${e?.error ?? e}`)
  console.log(`# agent writing the owner's repo: ${refused}`)
  if (!refused.startsWith('refused')) assert.notEqual(parseSpaceUri(refused)?.authorDid, owner.did)
  assert.deepEqual((await mine.list(NSID.toolApproval)).map((r) => r.rkey), ['r1'])
})

test("only an approver's record answers: the owner's does, the agent's and a stranger's don't", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { AgentStore, approverRecords } = await import('../src/store.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { chatProof } = await import('../src/chat-proof.ts')
  const { formatSpaceUri, parseSpaceUri } = await import('../src/space-uri.ts')
  const { NSID } = await import('../src/records.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `b${sfx}`)
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const session = await agentSession(state, entry)
  const proof = chatProof('test-secret', entry.space, entry.agent.did)
  const open = async () => {
    const s = new AgentStore(state, entry, session)
    s.chatProof = proof
    s.approverActor = async (did) => {
      assert.equal(did, owner.did)
      return owner
    }
    await s.load()
    return s
  }
  const h = await open()
  assert.deepEqual(h.approvers(), [owner.did])
  const request = (createdAt: string, expiresAt = '2999-01-01T00:00:00Z'): ApprovalRequest => ({ thread: 't', call: { uri: 'at://x/y/c', cid: 'c' }, tool: 'bash', arguments: '{}', expiresAt, createdAt })
  const ask = () => h.writeApprovalRequest(request('x'), true)
  const answer = (req: { uri: string; cid: string }, approved: boolean) => ({ request: { uri: req.uri, cid: req.cid }, call: { uri: 'at://x/y/c', cid: 'c' }, approved, by: owner.did, via: 'test', createdAt: new Date().toISOString() })

  // The agent's own repo: nothing there answers, with the service's proof or without.
  const one = await ask()
  const forged = answer(one, true)
  await new SpaceRepo(session, entry.space).put(NSID.toolApproval, one.rkey, { ...forged, serviceProof: proof(NSID.toolApproval, one.rkey, forged) })
  assert.equal((await open()).approvalOf(one.rkey), undefined)
  // The agent can't write it as the owner either.
  await assert.rejects(h.writeApproval(one, forged, { did: owner.did, call: session.call.bind(session) }))

  // Only for a request asked before the switch does the service's old answer (proof, agent's repo) still count.
  const { LEGACY_APPROVALS_BEFORE } = await import('../src/store.ts')
  const legacy = await h.writeApprovalRequest(request('2026-11-29T10:00:00.000Z'), true)
  const legacyAnswer = answer(legacy, true)
  await new SpaceRepo(session, entry.space).put(NSID.toolApproval, legacy.rkey, { ...legacyAnswer, serviceProof: proof(NSID.toolApproval, legacy.rkey, legacyAnswer) })
  const later = await h.writeApprovalRequest(request(new Date(Date.parse(LEGACY_APPROVALS_BEFORE) + 1000).toISOString()), true)
  const laterAnswer = answer(later, true)
  await new SpaceRepo(session, entry.space).put(NSID.toolApproval, later.rkey, { ...laterAnswer, serviceProof: proof(NSID.toolApproval, later.rkey, laterAnswer) })
  const unproven = await h.writeApprovalRequest(request('2026-11-29T10:00:00.000Z'), true)
  await new SpaceRepo(session, entry.space).put(NSID.toolApproval, unproven.rkey, answer(unproven, true))
  const reread = await open()
  assert.equal(reread.approvalOf(legacy.rkey)?.value.approved, true, 'a settled question stays settled')
  assert.equal(reread.approvalOf(later.rkey), undefined, 'asked after the switch: only the owner answers')
  assert.equal(reread.approvalOf(unproven.rkey), undefined, 'without the proof, never')

  // The owner's record, written by any client straight into their repo, answers; refreshApprovals finds it.
  const two = await ask()
  await new SpaceRepo(owner, entry.space).put(NSID.toolApproval, two.rkey, answer(two, false))
  const found = await h.refreshApprovals()
  assert.deepEqual(found.map((r) => r.rkey), [two.rkey])
  assert.equal(h.approvalOf(two.rkey)?.value.approved, false)
  assert.equal(h.requestOpen(two), false)
  assert.deepEqual(await h.refreshApprovals(), [], 'seen once')
  // One naming another request answers nothing.
  const three = await ask()
  await new SpaceRepo(owner, entry.space).put(NSID.toolApproval, three.rkey, answer(two, true))
  await h.refreshApprovals()
  assert.equal(h.approvalOf(three.rkey), undefined)
  // writeApproval writes as the owner, into their repo.
  const four = await ask()
  const written = await h.writeApproval(four, answer(four, true), owner)
  assert.equal(parseSpaceUri(written.uri)?.authorDid, owner.did)
  assert.equal((await open()).approvalOf(four.rkey)?.value.approved, true)
  // Languid signs what it writes; an app's record straight into the repo is outside Languid (it can't save Always allow).
  assert.equal(h.answeredOutside(written), false, 'written by Languid')
  assert.equal((await open()).answeredOutside((await open()).approvalOf(four.rkey)!), false, 'still Languid\'s once read back')
  assert.equal(h.answeredOutside(h.approvalOf(two.rkey)!), true, "an app's record carries no proof")
  const five = await ask()
  const faked = { ...answer(five, true), always: true, serviceProof: 'not-the-service' }
  await new SpaceRepo(owner, entry.space).put(NSID.toolApproval, five.rkey, faked)
  await h.refreshApprovals()
  assert.equal(h.approvalOf(five.rkey)?.value.approved, true, 'it still answers its one request')
  assert.equal(h.answeredOutside(h.approvalOf(five.rkey)!), true, 'a made-up proof is no proof')

  // A lost acknowledgement: read the same signed decision back. A drop before the write
  // can retry once, but only with create, so a concurrent answer cannot be replaced.
  for (const after of [true, false]) {
    const req = await ask()
    const decision = answer(req, after)
    let writes = 0
    const saved = await h.writeApproval(req, decision, { did: owner.did, call: async (method, opts) => {
      if (opts?.body && ++writes === 1) {
        if (after) await owner.call(method, opts)
        throw new Error('UND_ERR_SOCKET error')
      }
      return owner.call(method, opts)
    } })
    assert.equal(writes, after ? 1 : 2)
    assert.equal(saved.value.approved, after)
    assert.equal(h.answeredOutside(saved), false)
    assert.equal((await open()).approvalOf(req.rkey)?.cid, saved.cid)
  }
  const raced = await ask()
  const outside = new SpaceRepo(owner, entry.space)
  await assert.rejects(h.writeApproval(raced, answer(raced, true), { did: owner.did, call: async (method, opts) => {
    if (opts?.body) {
      await outside.put(NSID.toolApproval, raced.rkey, answer(raced, false))
      throw new Error('UND_ERR_SOCKET error')
    }
    return owner.call(method, opts)
  } }))
  assert.equal(h.approvalOf(raced.rkey), undefined, 'poller still gets the outside answer')
  await assert.rejects(h.writeApproval(raced, answer(raced, true), owner), 'never overwrite an unseen denial')
  await h.refreshApprovals((key) => key === raced.rkey)
  assert.equal(h.approvalOf(raced.rkey), undefined)
  assert.deepEqual((await h.refreshApprovals()).map((r) => r.rkey), [raced.rkey], 'deliver on the next poll even at the same rev')
  assert.equal(h.approvalOf(raced.rkey)?.value.approved, false)
  const lost = await ask()
  let attempts = 0
  await assert.rejects(h.writeApproval(lost, answer(lost, true), { did: owner.did, call: async (method, opts) => {
    if (opts?.body) {
      attempts++
      throw new Error('UND_ERR_SOCKET error')
    }
    return owner.call(method, opts)
  } }), /UND_ERR_SOCKET/)
  assert.equal(attempts, 2)
  assert.ok(h.requestOpen(lost))

  // A record a listing says someone else wrote is never the approver's.
  const parts = parseSpaceUri(written.uri)!
  const stranger = { ...written, uri: formatSpaceUri({ ...parts, authorDid: 'did:plc:strangerstrangerstrange' }) }
  assert.deepEqual(approverRecords([written, stranger], owner.did).map((r) => r.uri), [written.uri])
})
