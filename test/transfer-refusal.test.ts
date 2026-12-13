// Who an agent can move to (src/transfer.ts transferRefusal): a person who runs their own account as an agent is
// still a person; an account Languid made for an agent, or a separate account run as one, is not.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transferRefusal } from '../src/transfer.ts'
import type { StateView } from '../src/state-access.ts'

const agent = (did: string, owner: string, extra: Record<string, unknown> = {}) => ({
  agent: { did, handle: `${did.slice(8)}.test`, password: 'pw' },
  owner,
  space: `at://${owner}/space/ai.languid.space.agent/x`,
  ...extra,
})

const state = {
  pds: 'http://127.0.0.1:2583',
  agents: {
    mover: agent('did:plc:mover', 'did:plc:alice'),
    bobself: { ...agent('did:plc:bob', 'did:plc:bob', { self: true }), agent: { did: 'did:plc:bob', handle: 'bob.test' } },
    bobhelper: agent('did:plc:bobhelper', 'did:plc:bob'),
    carolalt: { ...agent('did:plc:carolalt', 'did:plc:carol', { self: true }), agent: { did: 'did:plc:carolalt', handle: 'alt.test' } },
  },
} as unknown as StateView

test('a person who runs their own account as an agent can take an agent', () => {
  assert.equal(transferRefusal(state, 'mover', 'did:plc:alice', 'did:plc:bob'), undefined)
})

test('an account an agent runs as is refused', () => {
  assert.match(transferRefusal(state, 'mover', 'did:plc:alice', 'did:plc:bobhelper') ?? '', /is an agent/)
  assert.match(transferRefusal(state, 'mover', 'did:plc:alice', 'did:plc:carolalt') ?? '', /is an agent/)
})

test('a person with no agents can take an agent', () => {
  assert.equal(transferRefusal(state, 'mover', 'did:plc:alice', 'did:plc:dave'), undefined)
})
