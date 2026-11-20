import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { FeedbackTriageJournal, TRIAGE_COLLECTION, triageFilter, triageKey } from '../src/feedback-triage.ts'
import { adminFeedbackPage } from '../src/admin.ts'

function fakeRepo() {
  const records = new Map<string, any>()
  const repo = {
    put: async (collection: string, rkey: string, value: any) => void records.set(`${collection}/${rkey}`, structuredClone(value)),
    list: async (collection: string) => [...records].filter(([k]) => k.startsWith(collection + '/')).map(([k, value]) => ({ rkey: k.slice(collection.length + 1), value })),
  } as unknown as SpaceRepo
  return { repo, records }
}
const uri = (did: string) => `at://${did}/space/ai.languid.space.telemetry/self/${did}/ai.languid.telemetry.feedback/same-key`

test('private triage preserves all changes, distinguishes full URIs, and survives reload', async () => {
  const { repo, records } = fakeRepo()
  const journal = new FeedbackTriageJournal(async () => repo)
  const a = { uri: uri('did:plc:a'), cid: 'original-a' }
  const b = { uri: uri('did:plc:b'), cid: 'original-b' }
  assert.notEqual(triageKey(a.uri), triageKey(b.uri))
  assert.equal((await journal.latest()).size, 0)
  await journal.record(a, 'did:plc:maintainer', { status: 'resolved', note: 'private <note>', fix: 'https://example.org/commit/abc' })
  await journal.record(b, 'did:plc:maintainer', { status: 'resolved' })
  await journal.record(a, 'did:plc:maintainer', { status: 'open', note: 'reopened' })
  const latest = await new FeedbackTriageJournal(async () => repo).latest()
  assert.equal(latest.get(a.uri)?.status, 'open')
  assert.equal(latest.get(a.uri)?.cid, 'original-a')
  assert.equal(latest.get(a.uri)?.actor, 'did:plc:maintainer')
  assert.equal(latest.get(b.uri)?.status, 'resolved')
  assert.equal(records.size, 3, 'resolution and reopen are separate retained events')
  assert.ok([...records.keys()].every((key) => key.startsWith(TRIAGE_COLLECTION + '/')), 'writes only private ops records, never originals or fake inbox messages')
})

test('triage validates status, bounded notes and safe fix links before writing', async () => {
  const { repo, records } = fakeRepo()
  const journal = new FeedbackTriageJournal(async () => repo)
  const original = { uri: uri('did:plc:a'), cid: 'cid' }
  for (const input of [{ status: 'sent' }, { status: 'open', note: 5 }, { status: 'resolved', note: 'a'.repeat(4001) }, { status: 'open', fix: 'javascript:alert(1)' }]) {
    await assert.rejects(journal.record(original, 'did:plc:m', input))
  }
  assert.equal(records.size, 0)
  assert.equal(triageFilter(undefined), undefined)
  assert.equal(triageFilter('all'), undefined)
  assert.equal(triageFilter('open'), 'open')
  assert.throws(() => triageFilter('sent'))
})

test('feedback page escapes notes/references, filters open/resolved, and never promises delivery', () => {
  const feedback = [
    { kind: 'bug' as const, text: '<script>report</script>', createdAt: '2026-11-20T00:00:00Z', handle: 'a.test', uri: uri('did:plc:a'), cid: 'cid' },
    { kind: 'idea' as const, text: 'resolved-report', createdAt: '2026-11-20T00:00:00Z', handle: 'b.test', uri: uri('did:plc:b'), triage: { feedback: uri('did:plc:b'), cid: 'cid', status: 'resolved' as const, note: '</textarea><script>note</script>', fix: '', actor: 'did:plc:m', updatedAt: '' } },
  ]
  const base = { feedback, sharing: 2, notSharing: 1, destination: 'ops.test' }
  const open = adminFeedbackPage({ ...base, status: 'open' }).body
  assert.ok(open.includes('&#60;script&#62;report'))
  assert.doesNotMatch(open, /resolved-report/)
  assert.match(open, /name="feedback"/)
  const resolved = adminFeedbackPage({ ...base, status: 'resolved', kind: 'idea' }).body
  assert.match(resolved, /resolved-report/)
  assert.ok(resolved.includes('&#60;/textarea&#62;&#60;script&#62;note'))
  assert.doesNotMatch(resolved, /<script>note/)
  assert.ok(resolved.includes('kind=idea&#38;status=open'))
  assert.match(resolved, /resolving does not send a message/)
  assert.doesNotMatch(resolved, /name="reply"/)
})
