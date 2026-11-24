// Joining with an invite: the cloud sandbox's name is reserved. Needs no PDS (the owner has no agents).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createService } from '../src/server.ts'
import { loadState, saveState } from '../src/state.ts'

test('a joining computer cannot take the cloud sandbox name', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-register-'))
  process.env.LANGUID_HOME = home
  const state = loadState()
  const alice = { did: 'did:plc:alice', handle: 'alice.test', password: 'unused' }
  state.owner = alice
  state.agents = {}
  const expiresAt = new Date(Date.now() + 600_000).toISOString()
  state.invites = { code1: { expiresAt, agents: [], owner: alice.did }, code2: { expiresAt, agents: [], owner: alice.did } }
  saveState(state)
  const svc = createService({ host: '127.0.0.1', port: 0, token: 'owner-token' })
  const server = await svc.listen()
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const register = (body: unknown) => fetch(`${url}/xrpc/ai.languid.computer.register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const taken = await register({ code: 'code1', name: 'languid-cloud', hostname: 'x' })
  assert.equal(taken.status, 400, await taken.text())
  assert.ok(loadState().invites?.code1, 'a refused join keeps its invite')
  const ok = await register({ code: 'code2', name: 'laptop', hostname: 'laptop' })
  assert.equal(ok.status, 200, await ok.text())
  assert.equal(Object.values(loadState().runners).find((r) => r.name === 'laptop')?.owner, alice.did)
})
