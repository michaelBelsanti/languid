// A write into an agent's space that its sign-in doesn't cover (ScopeMissingError, 2026-12-10: Void's ai.languid.file):
// the server is told which collections (so the owner gets one sign-in card), and the agent reads a plain error.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { AgentRepo, AgentStore, agentCollectionScope } from '../src/store.ts'
import { FILES_SPACE_SCOPE } from '../src/oauth.ts'
import { NSID } from '../src/records.ts'

function repoFor(self: boolean) {
  const session = {
    did: 'did:plc:agent',
    call: async () => {
      throw new XrpcError('com.atproto.space.putRecord', 403, 'ScopeMissingError', 'Missing required scope "space:ai.languid.space.agent?collection=ai.languid.file"')
    },
  }
  const entry = { name: 'void', self, space: 'at:space/did:plc:agent/ai.languid.space.agent/self', agent: { did: 'did:plc:agent', handle: 'void.test' } }
  return new AgentRepo(session as never, entry as never)
}

test('a refused write tells the server its collections and says the owner must sign in again', async (t) => {
  const told: string[][] = []
  const saved = AgentStore.onScopeMissing
  AgentStore.onScopeMissing = (_e, cs) => void told.push(cs)
  t.after(() => (AgentStore.onScopeMissing = saved))
  const err = await repoFor(true).put(NSID.file, 'k', { path: 'a.md' }).catch((e: unknown) => e)
  assert.ok(err instanceof XrpcError, 'still an XrpcError, so callers can tell what it was')
  assert.equal(err.error, 'ScopeMissingError')
  assert.match(err.message, /principal has to sign in to Languid again/)
  assert.deepEqual(told, [[NSID.file]])
  await repoFor(true).applyWrites([{ op: 'create', collection: 'ai.languid.x.one', rkey: 'a', value: {} }, { op: 'create', collection: 'ai.languid.x.one', rkey: 'b', value: {} }]).catch(() => 'refused')
  assert.deepEqual(told[1], ['ai.languid.x.one'])
})

test("an agent with its own password isn't asked to sign in", async (t) => {
  const told: string[][] = []
  const saved = AgentStore.onScopeMissing
  AgentStore.onScopeMissing = (_e, cs) => void told.push(cs)
  t.after(() => (AgentStore.onScopeMissing = saved))
  const err = await repoFor(false).create(NSID.file, { path: 'a.md' }).catch((e: unknown) => e)
  assert.ok(err instanceof XrpcError)
  assert.doesNotMatch(err.message, /sign in/)
  assert.equal(told.length, 0)
})

test("a collection's scope is the files scope's shape", () => {
  assert.equal(agentCollectionScope(NSID.file), FILES_SPACE_SCOPE)
})
