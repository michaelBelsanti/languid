// /admin/signups: the window, the step counts, where each owner stopped, and that the page shows
// counts but no text. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { funnelRows, type FunnelEvent } from '../src/funnel.ts'
import { newOwnerInvite } from '../src/owners.ts'
import { adminSignupsPage, after, type AgentActivity, signupSteps, signupWindow, type SignupOwner, stoppedAt } from '../src/signups.ts'

const agent = (name: string, x: Partial<AgentActivity> = {}): AgentActivity => ({ name, loaded: true, messages: 0, threads: 0, via: {}, failedReplies: 0, machines: 0, machinesOn: 0, ...x })
const owner = (did: string, x: Partial<SignupOwner> = {}): SignupOwner => ({ did, handle: `${did.slice(4)}.test`, createdAt: '2026-11-30T04:30:00.000Z', spentUsd: 0, agents: [], ...x })
const ev = (step: FunnelEvent['step'], o: string, createdAt: string, detail?: string): FunnelEvent => ({ step, owner: o, createdAt, ...(detail ? { detail } : {}) })

test('signup window: a named window, a typed time, else the last 24 hours', () => {
  const now = Date.parse('2026-11-30T05:00:00Z')
  assert.deepEqual(signupWindow(new URLSearchParams('window=3h'), now), { since: '2026-11-30T02:00:00.000Z', window: '3h' })
  assert.deepEqual(signupWindow(new URLSearchParams('since=2026-11-30T04:29Z'), now), { since: '2026-11-30T04:29:00.000Z', window: '' })
  assert.deepEqual(signupWindow(new URLSearchParams('window=nope'), now), { since: '2026-11-29T05:00:00.000Z', window: '24h' })
  assert.deepEqual(signupWindow(new URLSearchParams('since=garbage'), now).window, '24h')
})

test('signup steps and where each owner stopped', () => {
  const owners = [
    owner('did:a'),
    owner('did:b', { agents: [agent('pip')] }),
    owner('did:c', { agents: [agent('moss', { messages: 6, threads: 2, via: { web: 6 }, machines: 1, machinesOn: 1 })], lastSeenAt: '2026-11-30T06:00:00.000Z' }),
  ]
  const rows = funnelRows(owners.map((o) => ({ did: o.did, handle: o.handle, createdAt: o.createdAt, agents: o.agents.length > 0 })), [
    ev('sign-in-started', 'did:a', '2026-11-30T04:31:00Z'),
    ev('sign-in-failed', 'did:a', '2026-11-30T04:32:00Z', 'bad password'),
    ev('signed-in', 'did:b', '2026-11-30T04:31:00Z'),
    ev('first-agent', 'did:b', '2026-11-30T04:35:00Z'),
    ev('first-chat-failed', 'did:b', '2026-11-30T04:36:00Z', 'model refused'),
    ev('signed-in', 'did:c', '2026-11-30T04:31:00Z'),
  ])
  const steps = Object.fromEntries(signupSteps(owners, rows).map((s) => [s.label, s.n]))
  assert.deepEqual(steps, { 'Signed up': 3, 'Signed in': 2, 'Made an agent': 2, 'Sent a message': 1, 'Sent 5+ messages': 1, 'Made a Machine': 1, 'Came back an hour later': 1 })
  const row = (did: string) => rows.find((r) => r.owner === did)
  assert.equal(stoppedAt(owners[0], row('did:a')), 'Sign-in failed')
  assert.equal(stoppedAt(owners[1], row('did:b')), 'Agent; first message failed')
  assert.equal(stoppedAt(owners[2], row('did:c')), 'Made a Machine')
  assert.equal(after('2026-11-30T04:30:00Z', '2026-11-30T04:42:00Z'), '+12m')
  assert.equal(after('2026-11-30T04:30:00Z', '2026-11-30T07:30:00Z'), '+3h')
})

test('signups page: counts, the invite each came in on, failures; no failure text beyond the funnel reason', () => {
  const owners = [owner('did:c', { invite: 'abcdef123456', agents: [agent('moss', { messages: 3, threads: 1, via: { web: 3 }, failedReplies: 1 })] })]
  const p = adminSignupsPage({
    since: '2026-11-30T04:00:00.000Z', window: '', owners,
    funnel: funnelRows([{ did: 'did:c', handle: 'c.test', createdAt: owners[0].createdAt, agents: true }], []),
    failed: [ev('sign-up-failed', 'invite:abcdef123456', '2026-11-30T04:40:00Z', 'c.languid.ai is taken.')],
    invites: [{ ref: 'abcdef123456', label: 'Bluesky', expiresAt: '2026-12-07T00:00:00.000Z', left: 4, total: 10, budgetUsd: 5 }],
    events: [{ level: 'error', kind: 'bug', message: 'model call failed', subject: 'moss', createdAt: '2026-11-30T04:50:00Z' }],
    feedback: [{ agent: 'moss', kind: 'bug', createdAt: '2026-11-30T04:55:00Z' }],
  })
  const html = String(p.body)
  assert.match(html, /<h1[^>]*>Sign-ups<\/h1>/)
  assert.match(html, /<code>abcdef<\/code> Bluesky/)
  assert.match(html, /1 <span class="muted">of 10<\/span>/)
  assert.match(html, /c\.languid\.ai is taken\./)
  assert.match(html, /model call failed/)
  assert.match(html, /<a href="\/admin\/feedback">Read it<\/a>/)
})

test('a new invite remembers when it was made, how many it began with, and its label', () => {
  const state = { ownerInvites: {} } as unknown as Parameters<typeof newOwnerInvite>[0]
  const { invite } = newOwnerInvite(state, { uses: 10, budgetUsd: 5, label: 'Bluesky, Nov 30' })
  assert.equal(invite.total, 10)
  assert.equal(invite.label, 'Bluesky, Nov 30')
  assert.ok(invite.createdAt && !Number.isNaN(Date.parse(invite.createdAt)))
})
