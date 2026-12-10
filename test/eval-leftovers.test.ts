// Eval trials' scratch spaces whose delete failed (2026-12-10: a sign-in without manage=delete left 13 on Void's PDS)
// are kept and deleted at the authority's next eval; nothing but a trial space is ever deleted that way.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-leftovers-'))
process.env.LANGUID_HOME = home
const { isTrialSpace, keepLeftover, removeLeftoverTrials, TRIAL_DELETE_SCOPE } = await import('../src/evals.ts')
const { loadState, saveState } = await import('../src/state.ts')

const DID = 'did:plc:mxzuau6m53jtdsbqe6f4laov'
const trial = (k: string) => `at:space/${DID}/ai.languid.space.agent/void-comind-network.eval.3n4bwbp5sl72q-1-${k}`

test('only an agent space named <agent>.eval.<key> counts as a trial space', () => {
  assert.equal(isTrialSpace(trial('d3bbaa60')), true)
  assert.equal(isTrialSpace(`at:space/${DID}/ai.languid.space.agent/void-comind-network`), false)
  assert.equal(isTrialSpace(`at:space/${DID}/ai.languid.space.owner/self`), false)
  assert.equal(isTrialSpace(`at:space/${DID}/ai.languid.space.agent/void-comind-network.holdout`), false)
})

test('a refused delete is kept with the scope for the next sign-in, then deleted at the next eval', async () => {
  const state = loadState()
  saveState(state)
  keepLeftover(state, DID, trial('aaaa1111'), true)
  keepLeftover(state, DID, trial('bbbb2222'), true)
  keepLeftover(state, DID, `at:space/${DID}/ai.languid.space.agent/void-comind-network`, true)
  assert.deepEqual(loadState().leftoverTrials?.[DID], [trial('aaaa1111'), trial('bbbb2222')])
  assert.deepEqual(loadState().oauthScopes?.allowed?.[DID], [TRIAL_DELETE_SCOPE])

  // Still no scope: nothing goes, nothing is forgotten.
  const refused = { did: DID, call: async (nsid: string) => { if (nsid.endsWith('deleteSpace')) throw new XrpcError(nsid, 403, 'ScopeMissingError', 'Missing required scope'); return {} } }
  assert.deepEqual(await removeLeftoverTrials(loadState(), refused as never), [])
  assert.equal(loadState().leftoverTrials?.[DID]?.length, 2)

  // With it: one deleted, one already gone.
  const deleted: string[] = []
  const ok = {
    did: DID,
    call: async (nsid: string, o: { body: { space: string } }) => {
      if (!nsid.endsWith('deleteSpace')) return {}
      if (o.body.space === trial('bbbb2222')) throw new XrpcError(nsid, 400, 'SpaceNotFound', 'no such space')
      deleted.push(o.body.space)
      return {}
    },
  }
  assert.deepEqual(await removeLeftoverTrials(loadState(), ok as never), [trial('aaaa1111'), trial('bbbb2222')])
  assert.deepEqual(deleted, [trial('aaaa1111')])
  assert.equal(loadState().leftoverTrials?.[DID], undefined)
})
