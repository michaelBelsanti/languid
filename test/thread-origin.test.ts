// Threads someone outside writes in (src/thread-origin.ts): their runs never go on Allow all; Auto judges each call.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { outsideApproval, outsideThread } from '../src/thread-origin.ts'

const o = { owner: 'did:plc:owner', self: 'did:plc:agent' }
const turn = (author: string, via?: string, extra: { guest?: string; role?: string; thread?: string } = {}) => ({ value: { thread: extra.thread ?? 't', role: extra.role ?? 'user', author, ...(via ? { via } : {}), ...(extra.guest ? { guest: extra.guest } : {}) } })

test('the owner writing on the web is not outside', () => {
  assert.equal(outsideThread([turn(o.owner, 'web'), turn(o.self, undefined, { role: 'assistant' })], 't', o), false)
  // The agent's own task results and the owner's Discord DM aren't either.
  assert.equal(outsideThread([turn(o.self, 'task'), turn(o.owner, 'discord')], 't', o), false)
})

test('a Bluesky mention, a guest, or another account through an outside way in is outside', () => {
  assert.equal(outsideThread([turn('did:plc:someone', 'bluesky')], 't', o), true)
  // Even the owner's own mention: the public thread's other posts come with it.
  assert.equal(outsideThread([turn(o.owner, 'bluesky')], 't', o), true)
  assert.equal(outsideThread([turn(o.owner, 'telegram', { guest: 'Wolf on Telegram' })], 't', o), true)
  assert.equal(outsideThread([turn('did:plc:member', 'colibri')], 't', o), true)
  // Only this thread counts.
  assert.equal(outsideThread([turn('did:plc:someone', 'bluesky', { thread: 'other' })], 't', o), false)
})

test('Allow all becomes Auto; Auto, Ask and Deny stay', () => {
  assert.equal(outsideApproval('allow'), 'auto')
  assert.equal(outsideApproval('auto'), 'auto')
  assert.equal(outsideApproval('ask'), 'ask')
  assert.equal(outsideApproval('deny'), 'deny')
})

test("a thread someone outside wrote in never gets the maintainer's tools or product analytics", async () => {
  const { AgentStore } = await import('../src/store.ts')
  const excluded = (messages: ReturnType<typeof turn>[]) =>
    AgentStore.prototype.excludedTools.call({ threads: [{ rkey: 't', value: {} }], messages, entry: { owner: o.owner, agent: { did: o.self } } } as never, 't')
  for (const msgs of [[turn('did:plc:someone', 'bluesky')], [turn(o.owner, 'discord', { guest: 'Eve on Discord' })], [turn('did:plc:member', 'colibri')]]) {
    const ex = excluded(msgs)
    for (const t of ['feedback_inbox', 'feedback_triage', 'ops_log', 'ops_issue', 'product_analytics']) assert.ok(ex?.has(t), t)
  }
  // The owner's own thread keeps them.
  assert.equal(excluded([turn(o.owner, 'web')]), undefined)
})
