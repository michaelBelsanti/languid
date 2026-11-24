// The op log the work index reads (com.atproto.space.listRepoOps, getLatestCommit), on a real Spaces PDS.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test("a space's op log names what changed since a rev, without values", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-work-index-e2e-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `wix${suffix}.test`)
  const a = await createAgent(state, `wi${suffix}`)
  t.after(async () => {
    for (const did of [a.agent.did, ...Object.values(state.authorities ?? {}).map((x) => x.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
  })
  const repo = new SpaceRepo(await agentSession(state, a), a.space)
  const start = await repo.latestCommit()
  assert.ok(start.rev)
  assert.deepEqual((await repo.opsSince(start.rev, { excludeValues: true })).ops, [])
  await repo.create('ai.languid.test.note', { text: 'secret words' }, 'n1')
  await repo.put('ai.languid.test.note', 'n1', { text: 'secret words, edited' })
  await repo.create('ai.languid.test.note', { text: 'doomed' }, 'n2')
  await repo.delete('ai.languid.test.note', 'n2')
  const { ops, commit, complete } = await repo.opsSince(start.rev, { excludeValues: true })
  assert.ok(complete)
  assert.deepEqual(ops.map((o) => [o.rkey, o.cid === null ? 'delete' : 'write']), [['n1', 'write'], ['n1', 'write'], ['n2', 'write'], ['n2', 'delete']])
  assert.ok(ops.every((o) => o.value === undefined), 'no values')
  assert.equal(commit.rev, (await repo.latestCommit()).rev)
  assert.deepEqual((await repo.opsSince(commit.rev, { excludeValues: true })).ops, [])
})
