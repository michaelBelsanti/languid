// The ops log: events are batched, repeats become one record with a count, old events are pruned,
// and the in-memory ring answers when the space can't be reached. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { EVENT_COLLECTION, errorEvent, OpsLog, type OpsEvent } from '../src/ops.ts'

function fakeRepo() {
  const records = new Map<string, OpsEvent>()
  const repo = {
    put: async (collection: string, rkey: string, value: any) => {
      assert.equal(collection, EVENT_COLLECTION)
      records.set(rkey, structuredClone(value))
    },
    list: async () => [...records].map(([rkey, value]) => ({ uri: `at://x/${rkey}`, collection: EVENT_COLLECTION, rkey, value })),
    delete: async (_c: string, rkey: string) => void records.delete(rkey),
  } as unknown as SpaceRepo
  return { repo, records }
}

test('ops log: batches, merges repeats, prunes old events', async () => {
  const { repo, records } = fakeRepo()
  let t = Date.parse('2026-11-19T12:00:00Z')
  const log = new OpsLog(async () => repo, () => {}, () => t)
  log.event({ level: 'info', kind: 'boot', message: 'started' })
  log.event(errorEvent('error', 'bug', new TypeError('boom token=sk-abcdefghijklmnopqrstuvwxyz'), { method: 'ai.languid.x' }))
  assert.equal(records.size, 0, 'nothing written before a flush')
  await log.flush()
  assert.equal(records.size, 2)
  const bug = [...records.values()].find((e) => e.kind === 'bug')!
  assert.equal(bug.name, 'TypeError')
  assert.ok(!bug.message.includes('sk-abcdefghijklmnopqrstuvwxyz'), 'scrubbed')

  // A repeat within five minutes updates the same record.
  t += 60_000
  log.event(errorEvent('error', 'bug', new TypeError('boom token=sk-abcdefghijklmnopqrstuvwxyz'), { method: 'ai.languid.x' }))
  await log.flush()
  assert.equal(records.size, 2)
  assert.equal([...records.values()].find((e) => e.kind === 'bug')!.count, 2)

  // After five minutes it's a new record.
  t += 10 * 60_000
  log.event(errorEvent('error', 'bug', new TypeError('boom token=sk-abcdefghijklmnopqrstuvwxyz')))
  await log.flush()
  assert.equal(records.size, 3)

  // A day later, anything past 90 days goes.
  records.set('old', { level: 'info', kind: 'boot', message: 'ancient', createdAt: '2026-01-01T00:00:00Z' })
  t += 25 * 3600_000
  await log.flush()
  assert.ok(!records.has('old'))
  assert.equal(records.size, 3)

  const { events, fromMemory } = await log.list()
  assert.equal(fromMemory, false)
  assert.ok(events[0].createdAt >= events[events.length - 1].createdAt, 'newest first')
})

test('ops log: unreachable space falls back to memory', async () => {
  const lines: string[] = []
  const log = new OpsLog(async () => Promise.reject(new Error('down')), (l) => lines.push(l))
  log.event({ level: 'warn', kind: 'pds', message: 'unreachable' })
  await log.flush()
  assert.ok(lines.some((l) => l.includes('not written')))
  const { events, fromMemory } = await log.list()
  assert.equal(fromMemory, true)
  assert.equal(events[0].message, 'unreachable')
})
