// A new sign-in as an account replaces its tokens and its DPoP key. Calls made through a session fetched before it must
// use the new one, or every call fails with "Invalid DPoP key binding" (2026-12-03: Void after Allow re-signed it in).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { NodeOAuthClient } from '@atproto/oauth-client-node'
import { atprotoProtocol } from '../src/oauth.ts'

test('calls go through the latest sign-in’s session, not one fetched before it', async (t) => {
  const did = 'did:plc:voidvoidvoidvoidvoidvoid'
  let key = 1
  const used: number[] = []
  const restored: number[] = []
  // Each restore hands out a session bound to the key current at the time, as the real client does.
  const fakeSession = (k: number) => ({
    did,
    fetchHandler: async () => {
      used.push(k)
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    getTokenInfo: async () => ({ scope: 'atproto', aud: 'https://pds.invalid' }),
  })
  const proto = NodeOAuthClient.prototype as unknown as Record<string, unknown>
  const before = { restore: proto.restore, callback: proto.callback }
  proto.restore = async function () {
    restored.push(key)
    return fakeSession(key)
  }
  proto.callback = async function () {
    key++
    return { session: fakeSession(key), state: 's' }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oauth-'))
  t.after(() => {
    proto.restore = before.restore
    proto.callback = before.callback
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const p = atprotoProtocol({ origin: 'http://127.0.0.1:1', loopback: true, dir, resolver: 'http://127.0.0.1:1' })
  const agent = await p.agent!(did)
  const act = await p.act(did)
  await agent.call('com.atproto.repo.describeRepo', { params: { repo: did } })
  await act('com.atproto.repo.describeRepo', { params: { repo: did } })
  assert.deepEqual(used, [1, 1])
  assert.equal(restored.length, 1, 'one session per account until it signs in again')
  // The account signs in again (Allow → sign in): the agent and act made before it use the new key from now on.
  await p.callback(new URLSearchParams({ state: 's', code: 'c' }))
  await agent.call('com.atproto.repo.describeRepo', { params: { repo: did } })
  await act('com.atproto.repo.describeRepo', { params: { repo: did } })
  assert.deepEqual(used, [1, 1, 2, 2])
})
