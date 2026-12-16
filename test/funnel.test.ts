// The sign-up funnel's rows for /admin: first time each step was reached, the last failed sign-in,
// and owners from before it was recorded. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failedSignups, firstSessionOf, Funnel, funnelRows, inModelSetup, type FunnelEvent } from '../src/funnel.ts'

test('model setup counts the first view, submission and connected return, not ordinary settings changes', async () => {
  const f = new Funnel(async () => ({ list: async () => [], put: async () => undefined }) as never)
  const who = 'did:plc:test'
  const submit = () => f.record('model-setup-attempted', who, { when: inModelSetup })
  await submit()
  assert.deepEqual(await f.list(), [])
  for (let i = 0; i < 2; i++) {
    await f.record('model-setup-opened', who)
    await submit()
    await f.record('model-setup-connected', who, { when: inModelSetup })
  }
  const events = await f.list()
  assert.deepEqual(events.map((e) => e.step), ['model-setup-opened', 'model-setup-attempted', 'model-setup-connected'])
  const [row] = funnelRows([{ did: who, handle: 'user.test' }], events)
  assert.equal(row.modelSetupAttempted, events[1].createdAt)
  assert.equal(row.modelSetupConnected, events[2].createdAt)
  await f.record('first-agent-form-opened', who)
  assert.equal(inModelSetup(await f.list()), false)
})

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

test('funnel rows: sign-in derived from sessions, steps from before recording, failures, screens', () => {
  const rows = funnelRows(
    [
      { did: 'did:old', handle: 'old.test', createdAt: '2026-11-18T10:00:00Z', firstSession: '2026-11-18T10:05:00Z', lastSeenAt: '2026-11-20T08:00:00Z' },
      { did: 'did:new', handle: 'new.test', createdAt: '2026-11-21T10:00:00Z' },
      { did: 'did:bf', handle: 'bf.test', createdAt: '2026-11-18T11:00:00Z' },
    ],
    [
      { step: 'signed-in', owner: 'did:bf', createdAt: '2026-11-18T11:02:00Z', detail: 'backfill' },
      { step: 'onboarding-opened', owner: 'did:new', createdAt: '2026-11-21T10:01:00Z' },
      { step: 'onboarding-step', owner: 'did:new', createdAt: '2026-11-21T10:01:00Z', detail: 'use' },
      { step: 'onboarding-step', owner: 'did:new', createdAt: '2026-11-21T10:02:00Z', detail: 'work' },
      { step: 'first-agent-failed', owner: 'did:new', createdAt: '2026-11-21T10:03:00Z', detail: 'AgentNotCreated: no' },
      { step: 'first-chat-failed', owner: 'did:new', createdAt: '2026-11-21T10:04:00Z', detail: 'run: out of credit' },
    ],
  )
  const [neu, bf, old] = rows
  assert.equal(old.signedIn, '2026-11-18T10:05:00Z')
  assert.equal(old.signedInDerived, true)
  assert.equal(old.lastSeenAt, '2026-11-20T08:00:00Z')
  // Signed up before recording began: empty steps are unknown, not "not reached".
  assert.ok(old.unrecorded?.includes('onboarded'))
  assert.ok(old.unrecorded?.includes('firstChat'))
  assert.ok(!old.unrecorded?.includes('signedIn'))
  assert.equal(bf.signedIn, '2026-11-18T11:02:00Z')
  assert.equal(bf.signedInDerived, true)
  // Signed up after the original funnel, but before it counted model setup.
  assert.deepEqual(neu.unrecorded, ['modelSetupOpened', 'modelSetupAttempted', 'modelSetupConnected'])
  assert.equal(neu.signedIn, undefined)
  assert.deepEqual(neu.screens, ['use', 'work'])
  assert.deepEqual(neu.lastAgentFailure, { at: '2026-11-21T10:03:00Z', detail: 'AgentNotCreated: no' })
  assert.deepEqual(neu.lastChatFailure, { at: '2026-11-21T10:04:00Z', detail: 'run: out of credit' })
})

test('funnel record: once, once per screen, repeats spaced, guarded, backdated, sign-ups per handle', async () => {
  const written: FunnelEvent[] = []
  const repo = { list: async () => [], put: async (_c: string, _k: string, v: FunnelEvent) => void written.push(v) }
  const funnel = new Funnel(async () => repo as any)
  await funnel.record('onboarding-opened', 'did:a')
  await funnel.record('onboarding-opened', 'did:a')
  await funnel.record('onboarding-step', 'did:a', { detail: 'use' })
  await funnel.record('onboarding-step', 'did:a', { detail: 'use' })
  await funnel.record('onboarding-step', 'did:a', { detail: 'work' })
  await funnel.record('first-agent-failed', 'did:a', { detail: 'one' })
  await funnel.record('first-agent-failed', 'did:a', { detail: 'two' })
  await funnel.record('first-agent', 'did:a')
  const until = (step: FunnelEvent['step']) => (mine: FunnelEvent[]) => !mine.some((e) => e.step === step)
  await funnel.record('first-agent-failed', 'did:b', { when: until('first-agent') })
  await funnel.record('first-agent-failed', 'did:a', { when: until('first-agent') })
  await funnel.record('signed-in', 'did:c', { detail: 'backfill', at: '2026-11-18T00:00:00.000Z' })
  await funnel.record('sign-up-failed', 'invite:abc', { handle: 'x', detail: 'taken' })
  await funnel.record('sign-up-failed', 'invite:abc', { handle: 'x', detail: 'taken' })
  await funnel.record('sign-up-failed', 'invite:abc', { handle: 'y', detail: 'taken' })
  assert.deepEqual(
    written.map((e) => `${e.step}:${e.owner}:${e.detail ?? e.handle ?? ''}`),
    ['onboarding-opened:did:a:', 'onboarding-step:did:a:use', 'onboarding-step:did:a:work', 'first-agent-failed:did:a:one', 'first-agent:did:a:', 'first-agent-failed:did:b:', 'signed-in:did:c:backfill', 'sign-up-failed:invite:abc:taken', 'sign-up-failed:invite:abc:taken'],
  )
  assert.equal(written.find((e) => e.owner === 'did:c')!.createdAt, '2026-11-18T00:00:00.000Z')
  assert.deepEqual(failedSignups(written).map((e) => e.handle), ['y', 'x'])
  assert.equal(firstSessionOf({ sessions: { a: { did: 'd', createdAt: '2026-02-01', kind: 'web' }, b: { did: 'd', createdAt: '2026-01-01', kind: 'mcp' }, c: { did: 'd', createdAt: '2026-01-15' } } }, 'd'), '2026-01-15')
})
