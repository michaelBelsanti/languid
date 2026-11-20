// The ops log: events are batched, repeats become one record with a count, old events are pruned,
// and the in-memory ring answers when the space can't be reached. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { EVENT_COLLECTION, errorEvent, OpsLog, reportEvent, type OpsEvent } from '../src/ops.ts'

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

test('problem reports: known steps only, facts in the message, output only when sent', () => {
  assert.equal(reportEvent({ step: 'nope', message: 'x' }, 'r-abc123'), undefined)
  assert.equal(reportEvent({ step: 'download' }, 'r-abc123'), undefined)
  const ev = reportEvent({ step: 'dependencies', message: 'installing dependencies failed', os: 'Microsoft Windows NT 10.0.22631.0', shell: 'PowerShell 5.1', node: 'node v22.18.0', version: 'client-1.2.3', name: 'System.Management.Automation.RuntimeException', extra: 'dropped' }, 'r-abc123', 'did:plc:owner')!
  assert.equal(ev.kind, 'report')
  assert.equal(ev.level, 'error')
  assert.equal(ev.method, 'install dependencies · r-abc123')
  assert.equal(ev.subject, 'did:plc:owner')
  assert.match(ev.message, /^installing dependencies failed \(Microsoft Windows NT 10\.0\.22631\.0, PowerShell 5\.1, node v22\.18\.0, client-1\.2\.3\)$/)
  assert.equal(ev.detail, undefined)
  assert.ok(!('extra' in ev))
  const more = reportEvent({ step: 'report', note: 'tray never showed up', log: '== runner.log ==\nok' }, 'r-abc124')!
  assert.equal(more.level, 'info')
  assert.equal(more.method, 'languid report · r-abc124')
  assert.equal(more.detail, 'Note: tray never showed up\n\n== runner.log ==\nok')
  assert.equal(reportEvent({ step: 'setup', message: 'boom' }, 'r-abc125')!.method, 'setup · r-abc125')
})
