// The sign-up funnel's rows for /admin: first time each step was reached, the last failed sign-in,
// and owners from before it was recorded. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { funnelRows, type FunnelEvent } from '../src/funnel.ts'

test('funnel rows: first time per step, last failure, older owners', () => {
  const ev = (step: FunnelEvent['step'], owner: string, createdAt: string, detail?: string): FunnelEvent => ({ step, owner, createdAt, ...(detail ? { detail } : {}) })
  const rows = funnelRows(
    [
      { did: 'did:a', handle: 'a.test', createdAt: '2026-11-19T10:00:00Z' },
      { did: 'did:b', handle: 'b.test', createdAt: '2026-11-18T10:00:00Z', agents: true },
    ],
    [
      ev('sign-in-started', 'did:a', '2026-11-19T10:01:00Z'),
      ev('sign-in-failed', 'did:a', '2026-11-19T10:02:00Z', 'first'),
      ev('sign-in-started', 'did:a', '2026-11-19T10:20:00Z'),
      ev('sign-in-failed', 'did:a', '2026-11-19T10:21:00Z', 'second'),
      ev('signed-in', 'did:a', '2026-11-19T10:22:00Z'),
      ev('first-chat', 'did:x', '2026-11-19T10:23:00Z'),
    ],
  )
  assert.deepEqual(rows.map((r) => r.handle), ['a.test', 'b.test'])
  assert.equal(rows[0].signInStarted, '2026-11-19T10:01:00Z')
  assert.equal(rows[0].signedIn, '2026-11-19T10:22:00Z')
  assert.deepEqual(rows[0].lastFailure, { at: '2026-11-19T10:21:00Z', detail: 'second' })
  assert.equal(rows[1].firstAgent, 'before')
  assert.equal(rows[1].signedIn, undefined)
})
