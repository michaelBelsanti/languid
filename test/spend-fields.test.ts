// An agent never sees what it spent (src/spend-fields.ts): the cost fields the service writes on its replies, runs and
// eval runs are taken out of every method's answer, and a search can't find records by them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isSpendField, withoutSpend } from '../src/spend-fields.ts'
import { callMethod } from '../src/codemode.ts'
import { NSID } from '../src/records.ts'

test('spend fields, at any depth, and nothing else', () => {
  for (const k of ['costUsdMicros', 'chargedUsdMicros', 'costUsd', 'chargedUsd', 'maxUsd', 'spentUsd', 'usd', 'spent', 'maxCost', 'languidCharge']) assert.ok(isSpendField(k), k)
  for (const k of ['usage', 'input', 'output', 'model', 'thread', 'Usd', 'status', 'customer', 'costume']) assert.ok(!isSpendField(k), k)
  const v = { text: 'hi', costUsdMicros: 1200, usage: { input: 5, output: 2 }, runs: [{ kind: 'chat', chargedUsdMicros: 3, costUsd: 0.1 }], nested: { deep: { spentUsd: 4, keep: true } } }
  assert.deepEqual(withoutSpend(v), { text: 'hi', usage: { input: 5, output: 2 }, runs: [{ kind: 'chat' }], nested: { deep: { keep: true } } })
  assert.equal(v.costUsdMicros, 1200, 'the original is left alone')
  assert.equal(withoutSpend('text'), 'text')
  assert.equal(withoutSpend(null), null)
})

test("an agent's own record reads and search never show cost, and a search can't find records by it", async () => {
  const space = 'at://did:plc:owner/ai.languid.space.agent/scout'
  const reply = { uri: `${space}/${NSID.message}/m1`, cid: 'c1', collection: NSID.message, rkey: 'm1', value: { thread: 't1', role: 'assistant', parts: [], model: 'qwen', usage: { input: 10, output: 3, cacheRead: 0, cacheWrite: 0 }, costUsdMicros: 1680000, chargedUsdMicros: 2000000, createdAt: '2026-12-16T00:00:00Z' } }
  const run = { uri: `${space}/${NSID.run}/r1`, cid: 'c2', collection: NSID.run, rkey: 'r1', value: { thread: 't1', kind: 'wakeup', status: 'done', costUsdMicros: 1680000, chargedUsdMicros: 0, startedAt: '2026-12-16T00:00:00Z' } }
  const records = new Map<string, unknown[]>([[NSID.message, [reply]], [NSID.run, [run]]])
  const store = {
    entry: { name: 'scout', agent: { did: 'did:plc:scout', handle: 'scout.test' }, owner: 'did:plc:owner', space },
    state: { pds: 'http://pds.invalid' },
    policy: () => ({ rules: [{ method: '*', repo: 'self', effect: 'allow' }] }),
    spaceRecords: () => records,
    hydratePicked: async () => true,
    hydrateRecords: async () => true,
  }
  const call = async (nsid: string, args: unknown) => {
    const r = await callMethod(store as never, nsid, args, 'call-1')
    assert.equal(r.error, undefined, String(r.error))
    return JSON.stringify(r.value)
  }
  for (const [nsid, args] of [
    ['com.atproto.repo.getRecord', { collection: NSID.message, rkey: 'm1' }],
    ['com.atproto.repo.getRecord', { collection: NSID.run, rkey: 'r1' }],
    ['com.atproto.repo.listRecords', { collection: NSID.message }],
    ['com.atproto.repo.listRecords', { collection: NSID.run }],
    ['ai.languid.memory.searchRecords', { where: { thread: 't1' } }],
  ] as const) {
    const out = await call(nsid, args)
    assert.match(out, /"thread":"t1"/, `${nsid} still answers`)
    assert.doesNotMatch(out, /UsdMicros|1680000|2000000/, `${nsid} shows no cost`)
  }
  assert.match(await call('com.atproto.repo.getRecord', { collection: NSID.message, rkey: 'm1' }), /"usage":\{"input":10/, 'tokens stay')
  const probe = JSON.parse(await call('ai.languid.memory.searchRecords', { where: { costUsdMicros: 1680000 } }))
  assert.deepEqual(probe.records, [], 'searching by cost finds nothing')
})
