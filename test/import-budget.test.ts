// Imports spend only a share of an account's PDS write budget (src/import-budget.ts), and importRecords answers
// 429 with a wait instead of writing past it (src/import-run.ts writeImportRecords).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ImportBudget, pointsOf } from '../src/import-budget.ts'
import { writeImportRecords } from '../src/import-run.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'

const limits = { hourPoints: 5000, dayPoints: 35_000, share: 0.35 }

test('the hour window: over the share waits until the oldest spending leaves it', () => {
  let now = Date.parse('2026-12-11T00:00:00Z')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'budget-')), 'b.json')
  const b = new ImportBudget({ file, now: () => now, limits })
  b.spend('did:a', 600)
  now += 10 * 60_000
  b.spend('did:a', 600)
  // 1,200 spent; 600 more is 1,800, over 1,750: wait for the first 600 to leave the hour.
  const wait = b.waitFor('did:a', 600)
  assert.ok(wait > 49 * 60_000 && wait <= 51 * 60_000, `waits ${wait / 60_000} min`)
  // Another account isn't held back.
  assert.equal(b.waitFor('did:b', 600), 0)
  // A restart remembers.
  const again = new ImportBudget({ file, now: () => now, limits })
  assert.equal(again.waitFor('did:a', 600), wait)
  now += wait
  assert.equal(again.waitFor('did:a', 600), 0)
})

test('the day window: an hour under its share still stops at the day\'s', () => {
  let now = Date.parse('2026-12-11T00:00:00Z')
  const b = new ImportBudget({ now: () => now, limits })
  // 1,700 an hour for 7 hours: 11,900; the day's share is 12,250.
  for (let h = 0; h < 7; h++) {
    assert.equal(b.waitFor('did:a', 1700), 0)
    b.spend('did:a', 1700)
    now += 3600_000
  }
  assert.ok(b.waitFor('did:a', 600) > 3600_000, 'waits for the day')
})

test('a PDS 429 pauses that account', () => {
  const now = Date.parse('2026-12-11T00:00:00Z')
  const b = new ImportBudget({ now: () => now, limits })
  b.pause('did:a', 90_000)
  assert.equal(b.pausedUntil('did:a'), now + 90_000)
  assert.equal(b.waitFor('did:a', 3), 90_000)
  assert.equal(pointsOf([{ op: 'create' }, { op: 'update' }, { op: 'delete' }]), 6)
})

function fakeStore(o: { fail?: (n: number) => unknown } = {}) {
  const have = new Map<string, unknown>()
  let n = 0
  return {
    have,
    entry: { name: 'a', agent: { did: 'did:plc:a' }, self: true as const },
    repo: {
      async applyWrites(ws: { collection: string; rkey: string }[]) {
        const e = o.fail?.(n++)
        if (e) throw e
        for (const w of ws) have.set(`${w.collection}/${w.rkey}`, w)
        return ws.map((w) => ({ uri: `at://x/${w.collection}/${w.rkey}`, cid: 'c' }))
      },
      async put() {
        throw new Error('not used')
      },
    },
    threads: [],
    calls: [],
    historyRecord: (c: string, k: string) => (have.has(`${c}/${k}`) ? ({ uri: '', cid: '', collection: c, rkey: k, value: {} } as never) : undefined),
    isStubRecord: () => false,
    absorbImported: () => undefined,
  }
}

const recs = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ collection: 'ai.languid.conversation.message', rkey: `k${from + i}`, value: { thread: 't' } }))
const withLock = <T>(_a: string, fn: () => Promise<T>) => fn()

test('importRecords: records already there cost nothing; over the budget answers 429 RateLimited with a wait', async () => {
  const budget = new ImportBudget({ limits: { hourPoints: 1000, dayPoints: 100_000, share: 0.5 } })
  const h = fakeStore()
  assert.deepEqual(await writeImportRecords(h, recs(100), { budget, paced: true, withLock }), { written: 100, unchanged: 0 })
  // 300 spent of 500: the next 100 (300 points) don't fit.
  const e = await writeImportRecords(h, recs(100, 100), { budget, paced: true, withLock }).catch((x) => x)
  assert.equal(e.status, 429)
  assert.ok(e.retryAfter > 3000)
  // A rerun of the first batch writes nothing and spends nothing.
  assert.deepEqual(await writeImportRecords(h, recs(100), { budget, paced: true, withLock }), { written: 0, unchanged: 100 })
  // Unpaced (an agent on this installation's PDS) goes on.
  assert.deepEqual(await writeImportRecords(h, recs(100, 100), { budget, paced: false, withLock }), { written: 100, unchanged: 0 })
})

test('importRecords: a PDS 429 pauses the account and answers 429, never writing one by one', async () => {
  const budget = new ImportBudget({ limits })
  const limited = Object.assign(new XrpcError('com.atproto.space.applyWrites', 429, 'RateLimitExceeded'), { retryAfterMs: 120_000 })
  const h = fakeStore({ fail: (n) => (n === 0 ? limited : undefined) })
  const e = await writeImportRecords(h, recs(10), { budget, paced: false, withLock }).catch((x) => x)
  assert.equal(e.status, 429)
  assert.equal(e.retryAfter, 120)
  assert.ok(budget.pausedUntil('did:plc:a'))
  // Paused, it doesn't even try.
  const again = await writeImportRecords(h, recs(10), { budget, paced: false, withLock }).catch((x) => x)
  assert.equal(again.status, 429)
  assert.equal(h.have.size, 0)
})
