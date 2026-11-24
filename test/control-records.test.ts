// computer.node and computer.permissions records are the service's to write: anyone with the agent's
// account (an agent app password) can write to its space, and those writes must not attach computers
// or let tools run unasked (store.ts controlTrusted). Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { chatProof } from '../src/chat-proof.ts'
import { loadState } from '../src/state.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('records written without the service proof neither attach computers nor allow tools', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`)
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const repo = new SpaceRepo(session, entry.space)
  const proof = chatProof('test-secret', entry.space, entry.agent.did)
  const open = async (adopt = false) => {
    const s = new AgentStore(state, entry, session)
    s.chatProof = proof
    s.adoptUnsignedControl = adopt
    await s.load()
    return s
  }
  const node = (name: string) => ({ name, hostname: name, os: 'linux', capabilities: ['posix-shell'], createdAt: 'x', lastSeenAt: 'x' })
  const bash = JSON.stringify({ command: 'ls' })

  // Records from before proofs existed are adopted once.
  await repo.put(NSID.computer, 'laptop', node('laptop'))
  await repo.put(NSID.computerPermissions, 'laptop', { alwaysAllow: ['bash'], updatedAt: 'x' })
  const first = await open(true)
  assert.ok(first.computers.has('laptop'))
  assert.equal(first.decideCall({ tool: 'bash', argumentsJson: bash, assignedComputer: 'laptop' }).effect, 'allow')

  // After that, a forged attachment is ignored and forged allow rules don't count; deny rules still do.
  await repo.put(NSID.computer, 'desktop', node('desktop'))
  await repo.put(NSID.computerPermissions, 'laptop', { alwaysAllow: ['bash', 'edit', 'write'], updatedAt: 'y' })
  const later = await open(false)
  assert.ok(!later.computers.has('desktop'))
  assert.equal(later.decideCall({ tool: 'bash', argumentsJson: bash, assignedComputer: 'laptop' }).effect, 'ask')
  await repo.put(NSID.computerPermissions, 'laptop', { alwaysAllow: [], deny: ['bash'], updatedAt: 'z' })
  assert.equal((await open(false)).decideCall({ tool: 'bash', argumentsJson: bash, assignedComputer: 'laptop' }).effect, 'deny')
  await later.refreshComputers()
  assert.ok(!later.computers.has('desktop'))

  // What the service writes itself counts.
  await later.setRules('laptop', { allow: ['edit'], deny: [], allowCommands: [], denyCommands: [] })
  await later.putComputer('desktop', node('desktop'))
  const again = await open(false)
  assert.ok(again.computers.has('desktop'))
  assert.equal(again.decideCall({ tool: 'edit', argumentsJson: '{"path":"a"}', assignedComputer: 'laptop' }).effect, 'allow')
})
