import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkIndex, indexAgent } from '../src/work-index.ts'
import { listWakeupInputs, reconcileWakeups, type OpLog } from '../src/wakeups.ts'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'

const SPACE = 'at://did:plc:owner/space/ai.languid.space.agent/blip'
const REPO = 'did:plc:agent'
const SECRET = 'the owner told the agent a secret: hunter2'

test('the index keeps revs and unfinished threads per space, and purges a space', () => {
  const ix = new WorkIndex(':memory:')
  assert.equal(ix.rev(SPACE, REPO), undefined)
  ix.setRev(SPACE, REPO, '3kaaa', 1)
  ix.setRev(SPACE, REPO, '3kbbb', 2)
  assert.equal(ix.rev(SPACE, REPO), '3kbbb')
  ix.touch(SPACE, REPO, 5)
  assert.equal(ix.checkedAt(SPACE, REPO), 5)
  ix.setThreads(SPACE, [{ thread: 't1', kind: 'user', head: 'm1', latency: 'now' }, { thread: 't2', kind: 'wakeup', head: 'w1', latency: 'soon' }], 10)
  ix.setThreads(SPACE, [{ thread: 't1', kind: 'user', head: 'm1', latency: 'now' }, { thread: 't3', kind: 'parked', head: 'm9', latency: 'now' }], 20)
  assert.deepEqual(ix.threads(SPACE), [
    { thread: 't1', kind: 'user', head: 'm1', latency: 'now', updatedAt: 10 },
    { thread: 't3', kind: 'parked', head: 'm9', latency: 'now', updatedAt: 20 },
  ])
  ix.setThreads('at://other', [{ thread: 'x', kind: 'calls', head: 'c', latency: 'now' }])
  assert.deepEqual(ix.spaces().sort(), [SPACE, 'at://other'].sort())
  ix.purge(SPACE)
  assert.equal(ix.rev(SPACE, REPO), undefined)
  assert.deepEqual(ix.threads(SPACE), [])
  assert.equal(ix.threads('at://other').length, 1)
})

test('the index file is derived: a broken one is replaced, and deleting it is safe', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-index-'))
  const file = path.join(dir, 'work-index.sqlite')
  fs.writeFileSync(file, 'not a database at all, just some bytes that sqlite will refuse')
  const ix = new WorkIndex(file)
  ix.setRev(SPACE, REPO, '3kaaa')
  assert.equal(ix.rev(SPACE, REPO), '3kaaa')
  ix.close()
  fs.rmSync(file)
  const again = new WorkIndex(file)
  assert.equal(again.rev(SPACE, REPO), undefined)
  again.close()
  fs.rmSync(dir, { recursive: true })
})

// A fake space repo with an op log. Each write bumps the rev.
function fakeRepo() {
  const records = new Map<string, any>()
  const log: { rev: string; collection: string; rkey: string; cid: string | null }[] = []
  let n = 0
  const rev = () => `3k${String(n).padStart(6, '0')}`
  const calls: string[] = []
  const repo: any = {
    space: SPACE,
    repo: REPO,
    opLogError: undefined as Error | undefined,
    put(collection: string, rkey: string, value: any) {
      n++
      const r = { uri: `${SPACE}/${REPO}/${collection}/${rkey}`, cid: `cid${n}`, collection, rkey, value }
      records.set(`${collection}/${rkey}`, r)
      log.push({ rev: rev(), collection, rkey, cid: r.cid })
    },
    del(collection: string, rkey: string) {
      n++
      records.delete(`${collection}/${rkey}`)
      log.push({ rev: rev(), collection, rkey, cid: null })
    },
    async list(c: string) {
      calls.push(`list ${c}`)
      return [...records.values()].filter((r) => r.collection === c).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
    },
    async get(c: string, k: string) {
      calls.push(`get ${c}/${k}`)
      return records.get(`${c}/${k}`) ?? null
    },
    async latestCommit() {
      calls.push('latestCommit')
      return { repo: REPO, space: SPACE, rev: rev() }
    },
    async opsSince(since: string, opts: any) {
      calls.push(`opsSince ${since}`)
      assert.equal(opts.excludeValues, true, 'the op log is read without values')
      if (repo.opLogError) throw repo.opLogError
      return { ops: log.filter((o) => o.rev > since), commit: { repo: REPO, space: SPACE, rev: rev() }, complete: true }
    },
  }
  return { repo, calls }
}

function harness(repo: any) {
  const h: any = Object.create(AgentStore.prototype)
  Object.assign(h, { repo, messages: [], threads: [], calls: [], results: [], summaries: [], removed: 0, otherRecords: new Map(), approverAnswers: new Map(), config: {}, entry: { owner: 'did:plc:owner', space: SPACE } })
  return h
}

test('a timed repair reads the op log: nothing new skips the re-list, changes fetch only those records', async () => {
  const { repo, calls } = fakeRepo()
  repo.put(NSID.thread, 't1', { title: 'One', createdAt: '2026-11-24T00:00:00Z' })
  repo.put(NSID.message, 'm1', { thread: 't1', role: 'user', parts: [{ type: 'text', text: SECRET }], createdAt: '2026-11-24T00:00:00Z' })
  const h = harness(repo)
  const index = new WorkIndex(':memory:')
  const fallbacks: string[] = []
  const opLog: OpLog = { index, onFallback: (r) => fallbacks.push(r) }

  // No rev yet: the whole history, then the rev it read to.
  await reconcileWakeups(h, Date.now(), await listWakeupInputs(h, undefined, opLog), opLog)
  assert.ok(calls.includes(`list ${NSID.message}`))
  assert.equal(h.messages.length, 1)
  const rev1 = index.rev(SPACE, REPO)
  assert.ok(rev1)

  // Nothing written since: no listing of messages or threads, no getRecord.
  calls.length = 0
  const quiet = await listWakeupInputs(h, undefined, opLog)
  assert.ok(!calls.some((c) => c === `list ${NSID.message}` || c === `list ${NSID.thread}` || c.startsWith('get ')), calls.join(', '))
  assert.equal(quiet.messages, undefined)
  assert.equal(index.rev(SPACE, REPO), rev1)

  // A write the harness missed (its response was lost), plus a delete and a record of another collection.
  repo.put(NSID.message, 'm2', { thread: 't1', role: 'assistant', parts: [], createdAt: '2026-11-24T00:01:00Z' })
  repo.put(NSID.block, 'b1', { label: 'x', value: 'y' })
  repo.put(NSID.message, 'gone', { thread: 't1', role: 'user', parts: [], createdAt: '2026-11-24T00:01:00Z' })
  repo.del(NSID.message, 'gone')
  const early = await listWakeupInputs(h, undefined, opLog)
  assert.equal(early.messages, undefined, 'not due yet: the timer gates it')
  // Due: a fresh harness object (sharing the repo) has never been checked.
  const h2 = harness(repo)
  h2.messages = [...h.messages]
  h2.threads = [...h.threads]
  calls.length = 0
  const listing = await listWakeupInputs(h2, undefined, opLog)
  assert.ok(!calls.includes(`list ${NSID.message}`), 'no full re-list')
  assert.deepEqual(calls.filter((c) => c.startsWith('get ')), [`get ${NSID.message}/m2`], 'only the changed message is fetched')
  await reconcileWakeups(h2, Date.now(), listing, opLog)
  assert.deepEqual(h2.messages.map((m: any) => m.rkey), ['m1', 'm2'])
  assert.notEqual(index.rev(SPACE, REPO), rev1)
  assert.deepEqual(fallbacks, [])
})

test('an op-log error falls back to the full listing and resets the rev', async () => {
  const { repo, calls } = fakeRepo()
  repo.put(NSID.message, 'm1', { thread: 't1', role: 'user', parts: [], createdAt: '2026-11-24T00:00:00Z' })
  const index = new WorkIndex(':memory:')
  index.setRev(SPACE, REPO, '3k000000')
  const fallbacks: string[] = []
  const opLog: OpLog = { index, onFallback: (r) => fallbacks.push(r) }
  repo.opLogError = Object.assign(new Error('since is too old'), { error: 'InvalidRequest' })
  const h = harness(repo)
  const listing = await listWakeupInputs(h, undefined, opLog)
  assert.ok(calls.includes(`opsSince 3k000000`))
  assert.ok(calls.includes(`list ${NSID.message}`), 'the whole history is listed instead')
  assert.equal(listing.messages?.length, 1)
  assert.deepEqual(fallbacks, ['error'])
  await reconcileWakeups(h, Date.now(), listing, opLog)
  assert.equal(index.rev(SPACE, REPO), '3k000001', "the rev comes from getLatestCommit, read before the listing")
})

test('a listing that went stale (a deletion since) does not move the rev', async () => {
  const { repo } = fakeRepo()
  repo.put(NSID.message, 'm1', { thread: 't1', role: 'user', parts: [], createdAt: '2026-11-24T00:00:00Z' })
  const index = new WorkIndex(':memory:')
  const opLog: OpLog = { index }
  const h = harness(repo)
  const listing = await listWakeupInputs(h, undefined, opLog)
  h.removed++
  await reconcileWakeups(h, Date.now(), listing, opLog)
  assert.equal(index.rev(SPACE, REPO), undefined, 'not taken in, so not marked read')
})

test('the index stores pointers only, never record values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-index-'))
  const file = path.join(dir, 'work-index.sqlite')
  const index = new WorkIndex(file)
  const { repo } = fakeRepo()
  const h = harness(repo)
  h.threads = [{ uri: 'u', cid: 'c', collection: NSID.thread, rkey: 't1', value: { title: SECRET, createdAt: '2026-11-24T00:00:00Z' } }]
  h.messages = [{ uri: 'u', cid: 'c', collection: NSID.message, rkey: 'm1', value: { thread: 't1', role: 'user', parts: [{ type: 'text', text: SECRET }], createdAt: '2026-11-24T00:00:00Z' } }]
  assert.equal(indexAgent(index, h), true)
  assert.equal(indexAgent(index, h), false, 'nothing changed: not worked out again')
  assert.deepEqual(index.threads(SPACE).map(({ updatedAt, ...t }) => t), [{ thread: 't1', kind: 'user', head: 'm1', latency: 'now' }])
  index.setRev(SPACE, REPO, '3kaaa')
  index.close()
  const bytes = fs.readFileSync(file).toString('latin1')
  assert.ok(!bytes.includes('hunter2'), 'no record text on disk')
  for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f)).toString('latin1').includes('hunter2'))
  fs.rmSync(dir, { recursive: true })
})

test('the sweep loads an agent that is not in memory only when its index row says so', () => {
  const ix = new WorkIndex(':memory:')
  assert.equal(ix.sweepDue(SPACE, 100), true, 'no row yet: look')
  ix.setSweep(SPACE, { at: 500, always: false }, 100)
  assert.equal(ix.sweepDue(SPACE, 200), false)
  assert.equal(ix.sweepDue(SPACE, 500), true, 'its time has come')
  ix.setThreads(SPACE, [{ thread: 't1', kind: 'wakeup', head: 'w1', latency: 'soon' }])
  assert.equal(ix.sweepDue(SPACE, 200), true, 'unfinished work')
  ix.setThreads(SPACE, [])
  ix.setSweep(SPACE, { at: 10_000, always: true })
  assert.equal(ix.sweepDue(SPACE, 200), true, 'triggers no time can be worked out for')
  assert.deepEqual(ix.sweep(SPACE), { at: 10_000, always: true })
  assert.deepEqual(ix.spaces(), [SPACE])
  ix.purge(SPACE)
  assert.equal(ix.sweep(SPACE), undefined)
})
