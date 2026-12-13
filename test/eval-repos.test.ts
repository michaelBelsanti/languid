// Which repos an agent's eval cases are read from (src/evals.ts evalRepos): a self agent's owner and agent are one
// account, so its one repo is read once; read twice, startRun ran each case twice.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evalRepos, type Readers } from '../src/evals.ts'
import type { AgentEntry } from '../src/state.ts'

const actor = (did: string) => ({ did, pds: 'http://127.0.0.1:2583' }) as unknown as Readers['agent']
const entry = (agent: string, owner: string) => ({ name: 'a', owner, agent: { did: agent, handle: 'a.test' }, space: `at://${owner}/space/ai.languid.space.agent/a` }) as unknown as AgentEntry

test("a self agent's cases are read once, as the owner's", () => {
  const repos = evalRepos({ owner: actor('did:plc:me'), agent: actor('did:plc:me') }, entry('did:plc:me', 'did:plc:me'))
  assert.deepEqual(repos.map((r) => r.author), ['owner'])
  assert.deepEqual(evalRepos({ agent: actor('did:plc:me') }, entry('did:plc:me', 'did:plc:me')).map((r) => r.author), ['owner'])
})

test("an agent with its own account reads the owner's repo and its own", () => {
  assert.deepEqual(evalRepos({ owner: actor('did:plc:me'), agent: actor('did:plc:bot') }, entry('did:plc:bot', 'did:plc:me')).map((r) => r.author), ['owner', 'agent'])
  assert.deepEqual(evalRepos({ agent: actor('did:plc:bot') }, entry('did:plc:bot', 'did:plc:me')).map((r) => r.author), ['agent'])
})
