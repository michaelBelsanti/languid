// Threads someone outside writes in (src/thread-origin.ts): their runs ask first, never Allow all or Auto.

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

test('Allow all and Auto become Ask first; Ask and Deny stay', () => {
  assert.equal(outsideApproval('allow'), 'ask')
  assert.equal(outsideApproval('auto'), 'ask')
  assert.equal(outsideApproval('ask'), 'ask')
  assert.equal(outsideApproval('deny'), 'deny')
})
