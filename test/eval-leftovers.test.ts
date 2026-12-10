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

test('the delete scope is covered by a sign-in that allows manage=delete, and only by one', async () => {
  const { grantCoversScope } = await import('../src/scope-cover.ts')
  assert.equal(grantCoversScope('atproto space:ai.languid.space.agent?action=read_self&manage=create&manage=update&manage=delete', TRIAL_DELETE_SCOPE), true)
  assert.equal(grantCoversScope('atproto space:ai.languid.space.agent?action=read_self&manage=create&manage=update', TRIAL_DELETE_SCOPE), false)
})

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

test('leftover trial spaces are worked out from eval runs and results, and kept only when they exist', async () => {
  const { findLeftoverTrials } = await import('../src/evals.ts')
  const { agentSpaceRef } = await import('../src/manager.ts')
  const crypto = await import('node:crypto')
  const entry = { name: 'void-comind-network', owner: DID, agent: { did: DID }, space: agentSpaceRef(DID, 'void-comind-network') } as never
  const hash = (u: string) => crypto.createHash('sha256').update(u).digest('hex').slice(0, 8)
  const home = agentSpaceRef(DID, 'void-comind-network')
  const runUri = `${home}/${DID}/ai.languid.eval.run/3n4bwbp5sl72q`
  const caseA = 'at://case/a'
  const caseB = 'at://case/b'
  const caseC = 'at://case/c'
  const exists = new Set([trial(hash(caseA)), trial(hash(caseC))])
  const asked: string[] = []
  const owner = {
    did: DID,
    call: async (nsid: string, o: { params: Record<string, string> }) => {
      if (nsid === 'com.atproto.space.listRecords') {
        if (o.params.collection === 'ai.languid.eval.run' && o.params.space === home) return { records: [{ collection: 'ai.languid.eval.run', rkey: '3n4bwbp5sl72q', cid: 'c', value: { trials: 1, gate: true, status: 'running', createdAt: '2026-12-10T03:20:00Z', cases: [{ uri: caseB }] } }, { collection: 'ai.languid.eval.run', rkey: '3n4newrun', cid: 'c', value: { trials: 1, createdAt: '2026-12-10T15:00:00Z', cases: [{ uri: caseA }] } }] }
        if (o.params.collection === 'ai.languid.eval.result' && o.params.space !== home) return { records: [{ collection: 'ai.languid.eval.result', rkey: 'r1', cid: 'c', value: { run: runUri, case: { uri: caseA } } }] }
        return { records: [] }
      }
      if (nsid === 'com.atproto.space.getSpace') {
        asked.push(o.params.space)
        if (exists.has(o.params.space)) return { space: o.params.space }
        throw new XrpcError(nsid, 400, 'SpaceNotFound', 'no such space')
      }
      throw new Error(`unexpected ${nsid}`)
    },
  }
  const found = await findLeftoverTrials(owner as never, entry, [{ uri: caseC } as never])
  assert.deepEqual(found.sort(), [trial(hash(caseA)), trial(hash(caseC))].sort())
  assert.equal(asked.length, 3)
  assert.ok(asked.every((x) => x.includes('/ai.languid.space.agent/void-comind-network.eval.3n4bwbp5sl72q-1-')))
})
