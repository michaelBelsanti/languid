// Daily visits: route templates keep nothing an owner typed, counts merge per owner per day (also
// with a record from before a restart), and old days are pruned. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { routeTemplate, VISIT_COLLECTION, visitKey, Visits, type Visit } from '../src/visits.ts'

const html = 'text/html,application/xhtml+xml'

test('visits: route templates', () => {
  assert.equal(routeTemplate('GET', '/', html), '/')
  assert.equal(routeTemplate('GET', '/inbox', html), '/inbox')
  assert.equal(routeTemplate('GET', '/agents/my-secret-project', html), '/agents/:name')
  assert.equal(routeTemplate('GET', '/agents/scout/settings', html), '/agents/:name/settings')
  assert.equal(routeTemplate('GET', '/agents/scout/threads/3lbcd2x7k2s2a', html), '/agents/:name/threads/:id')
  assert.equal(routeTemplate('POST', '/agents/scout/send'), '/agents/:name/send')
  assert.equal(routeTemplate('POST', '/agents/new'), '/agents/new')
  assert.equal(routeTemplate('GET', '/admin/owners/robin.languid.ai', html), '/admin/owners/:handle')
  assert.equal(routeTemplate('GET', '/docs/getting-started', html), '/docs/:page')
  // Not pages: polling, scripts, XRPC, sign-in.
  assert.equal(routeTemplate('GET', '/agents/scout/events', 'application/json'), undefined)
  assert.equal(routeTemplate('GET', '/chat.js', '*/*'), undefined)
  assert.equal(routeTemplate('POST', '/xrpc/ai.languid.agent.run'), undefined)
  assert.equal(routeTemplate('GET', '/oauth/callback', html), undefined)
  assert.equal(routeTemplate('DELETE', '/agents/scout', html), undefined)
})

function fakeRepo(seed: Visit[] = []) {
  const records = new Map<string, Visit>(seed.map((v) => [visitKey(v.owner, v.day), v]))
  const repo = {
    get: async (c: string, rkey: string) => (assert.equal(c, VISIT_COLLECTION), records.has(rkey) ? { rkey, value: structuredClone(records.get(rkey)) } : null),
    put: async (c: string, rkey: string, value: any) => (assert.equal(c, VISIT_COLLECTION), void records.set(rkey, structuredClone(value))),
    list: async () => [...records].map(([rkey, value]) => ({ rkey, value })),
    delete: async (_c: string, rkey: string) => void records.delete(rkey),
  } as unknown as SpaceRepo
  return { repo, records }
}

test('visits: one record per owner per day, merged across flushes and restarts, pruned after 90 days', async () => {
  let t = Date.parse('2026-11-20T09:00:00Z')
  const { repo, records } = fakeRepo([
    { owner: 'did:a', handle: 'a.test', day: '2026-11-20', firstAt: '2026-11-20T08:00:00.000Z', lastAt: '2026-11-20T08:30:00.000Z', routes: { '/': 2 }, count: 2 },
    { owner: 'did:a', handle: 'a.test', day: '2026-08-01', firstAt: '2026-08-01T08:00:00.000Z', lastAt: '2026-08-01T08:00:00.000Z', routes: { '/': 1 }, count: 1 },
  ])
  const visits = new Visits(() => {}, () => t)
  visits.note('did:a', 'a.test', '/')
  t += 60_000
  visits.note('did:a', 'a.test', '/agents/:name')
  visits.note('did:b', 'b.test', '/inbox')
  await visits.flush(repo)
  const a = records.get(visitKey('did:a', '2026-11-20'))!
  // Merged with the record an earlier process wrote.
  assert.deepEqual(a.routes, { '/': 3, '/agents/:name': 1 })
  assert.equal(a.count, 4)
  assert.equal(a.firstAt, '2026-11-20T08:00:00.000Z')
  assert.equal(a.lastAt, '2026-11-20T09:01:00.000Z')
  assert.equal(records.get(visitKey('did:b', '2026-11-20'))!.count, 1)
  // The old day was pruned.
  assert.ok(!records.has(visitKey('did:a', '2026-08-01')))
  // A second flush adds to this process's total, not to the record twice.
  visits.note('did:a', 'a.test', '/')
  await visits.flush(repo)
  assert.equal(records.get(visitKey('did:a', '2026-11-20'))!.count, 5)
  // Nothing new: nothing written.
  await visits.flush(repo)
  assert.equal(records.get(visitKey('did:a', '2026-11-20'))!.count, 5)
  // A new day is a new record.
  t = Date.parse('2026-11-21T00:01:00Z')
  visits.note('did:a', 'a.test', '/')
  await visits.flush(repo)
  assert.equal(records.get(visitKey('did:a', '2026-11-21'))!.count, 1)
})
