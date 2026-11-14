// What still reads and answers under the old "machine" names after the rename to "computer" (Nov 15):
// the XRPC methods' old names, state files, tool records, and ai.languid.machine.node records,
// which move to ai.languid.computer.node when the agent is opened (that part needs the dev stack).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { hashToken } from '../src/hub.ts'
import { upgradeToolCall, upgradeToolJob, upgradeToolResult, type ToolCall, type ToolJob, type ToolResult } from '../src/records.ts'
import { createService, LEGACY_METHODS } from '../src/server.ts'
import { loadState, saveState } from '../src/state.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the computer methods still answer under their old machine names', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-rename-'))
  process.env.LANGUID_HOME = home
  const state = loadState()
  const alice = { did: 'did:plc:alice', handle: 'alice.test', password: 'unused' }
  state.owner = alice
  state.agents = { scout: { name: 'scout', agent: alice, owner: alice.did, space: 'at://alice/space/scout' } }
  state.runners = { clipper: { name: 'clipper', owner: alice.did, tokenHash: hashToken('runner-token'), registeredAt: new Date().toISOString() } }
  saveState(state)
  const svc = createService({ host: '127.0.0.1', port: 0, token: 'owner-token' })
  const server = await svc.listen()
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const auth = { authorization: 'Bearer owner-token', 'content-type': 'application/json' }
  const post = (nsid: string, body: unknown) => fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: auth, body: JSON.stringify(body) })

  // An old CLI lists computers by the old name and reads the old field; a new one, the new.
  for (const nsid of ['ai.languid.computer.list', LEGACY_METHODS.list]) {
    const res = await fetch(`${url}/xrpc/${nsid}`, { headers: auth })
    assert.equal(res.status, 200, nsid)
    const body = (await res.json()) as any
    assert.deepEqual(body.computers.map((c: any) => c.name), ['clipper'])
    assert.deepEqual(body.machines, body.computers)
  }
  // The old names reach the same handlers: the same validation errors, not "method not found".
  assert.equal((await post(LEGACY_METHODS.attach, {})).status, 400)
  assert.equal((await post(LEGACY_METHODS.remove, {})).status, 400)
  assert.equal((await post(LEGACY_METHODS.invite, { ttlMinutes: 0 })).status, 400)
  const register = (nsid: string) => fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'nope', name: 'x' }) })
  const now = await register('ai.languid.computer.register')
  const old = await register(LEGACY_METHODS.register)
  assert.notEqual(now.status, 404)
  assert.equal(old.status, now.status)
})

test("a state file's old machine entry reads as computer", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-rename-state-'))
  process.env.LANGUID_HOME = home
  try {
    const joined = { name: 'clipper', token: 't', serviceUrl: 'http://127.0.0.1:2590' }
    fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ pds: pds, agents: {}, runners: {}, machine: joined }))
    const state = loadState()
    assert.deepEqual(state.computer, joined)
    assert.equal('machine' in state, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('tool records from before the rename read with the new field names', () => {
  const old = { thread: 't', message: 'm', callId: 'c', index: 0, tool: 'bash', argumentsJson: '{"machine":"clipper"}', createdAt: 'x' }
  const call = upgradeToolCall({ ...old, placement: { mode: 'pinned', machines: ['clipper'] }, assignedMachine: 'clipper' } as unknown as ToolCall)
  assert.deepEqual(call, { ...old, placement: { mode: 'pinned', computers: ['clipper'] }, assignedComputer: 'clipper' })
  // New records pass through as they are.
  assert.deepEqual(upgradeToolCall(call), call)
  const result = upgradeToolResult({ thread: 't', call: 'r', callId: 'c', tool: 'bash', machine: 'clipper', output: '', isError: false, startedAt: 'x', finishedAt: 'y' } as unknown as ToolResult)
  assert.equal(result.computer, 'clipper')
  assert.equal('machine' in result, false)
  const job = upgradeToolJob({ thread: 't', call: 'r', callId: 'c', machine: 'clipper', command: 'sleep 9', logPath: '/l', status: 'running', startedAt: 'x' } as unknown as ToolJob)
  assert.equal(job.computer, 'clipper')
  assert.equal('machine' in job, false)
})

test('opening an agent moves its machine.node records to computer.node', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `r${sfx}`)
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const repo = new SpaceRepo(session, entry.space)
  const node = { name: 'oldbox', hostname: 'oldbox', os: 'linux', capabilities: ['posix-shell'], createdAt: 'x', lastSeenAt: 'x' }
  await repo.put(NSID.legacyMachine, 'oldbox', node)

  const store = new AgentStore(state, entry, session)
  await store.load()
  assert.deepEqual(store.computers.get('oldbox')?.value, node)
  assert.equal(store.computers.get('oldbox')?.collection, NSID.computer)
  const moved = await repo.get(NSID.computer, 'oldbox')
  assert.equal(moved?.value.$type, NSID.computer)
  assert.equal(moved?.value.hostname, 'oldbox')
  assert.equal(await repo.get(NSID.legacyMachine, 'oldbox'), null)
  assert.match(store.renderSystemPrompt(), /<computers>\n- oldbox \[offline\]: oldbox \(linux\)/)

  // Removing it later deletes it wherever it is, and opening again finds nothing to move.
  assert.equal(await store.removeComputer('oldbox'), true)
  const again = new AgentStore(state, entry, session)
  await again.load()
  assert.equal(again.computers.size, 0)
})
