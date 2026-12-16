// Joining Tangled: the account's org.tangled.actor.profile/self, which Tangled needs before it shows the account.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { XrpcError, type AgentSession } from '../src/atproto/xrpc.ts'
import { tangledSections } from '../src/tangled-page.ts'
import { hasTangledProfile, joinTangled, TANGLED_PROFILE_NSID } from '../src/tangled-profile.ts'

/** A session whose repo holds `records`, by "collection/rkey"; `broken` fails every read. */
type Body = { repo: string; collection: string; rkey: string; record: Record<string, unknown> }
function fakeSession(records: Map<string, unknown>, broken = false) {
  const writes: { nsid: string; body: Body }[] = []
  const session = {
    did: 'did:plc:agentaaaaaaaaaaaaaaaaaaaa',
    async call(nsid: string, opts: { params?: Record<string, string>; body?: Body } = {}) {
      if (nsid === 'com.atproto.repo.getRecord') {
        if (broken) throw new XrpcError(nsid, 502, 'UpstreamFailure', 'down')
        const v = records.get(`${opts.params!.collection}/${opts.params!.rkey}`)
        if (v === undefined) throw new XrpcError(nsid, 400, 'RecordNotFound', 'Could not locate record')
        return { value: v }
      }
      const body = opts.body!
      writes.push({ nsid, body })
      records.set(`${body.collection}/${body.rkey}`, body.record)
      return { uri: 'at://x', cid: 'y' }
    },
  } as unknown as AgentSession
  return { session, writes }
}

test("joining writes the agent account's Tangled profile once, with the bot label and the agent marker", async () => {
  const { session, writes } = fakeSession(new Map())
  assert.equal(await hasTangledProfile(session), false)
  assert.equal(await joinTangled(session, { self: false }), true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].nsid, 'com.atproto.repo.putRecord')
  assert.deepEqual(writes[0].body, {
    repo: 'did:plc:agentaaaaaaaaaaaaaaaaaaaa',
    collection: TANGLED_PROFILE_NSID,
    rkey: 'self',
    record: {
      $type: TANGLED_PROFILE_NSID,
      labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'bot' }] },
      'ai.languid.agent': { did: 'did:plc:agentaaaaaaaaaaaaaaaaaaaa', op: 'create' },
    },
  })
  assert.equal(await hasTangledProfile(session), true)
  assert.equal(await joinTangled(session, { self: false }), false, 'a profile there already is kept as it is')
  assert.equal(writes.length, 1)
})

test("a self agent's account is its owner's: no bot label, no marker; an unreadable repo writes nothing", async () => {
  const { session, writes } = fakeSession(new Map())
  await joinTangled(session, { self: true })
  assert.deepEqual(writes[0].body.record, { $type: TANGLED_PROFILE_NSID })
  const down = fakeSession(new Map(), true)
  assert.equal(await hasTangledProfile(down.session), undefined)
  await assert.rejects(joinTangled(down.session, { self: false }), /couldn't read/)
  assert.equal(down.writes.length, 0)
})

test('the Tangled page offers Join Tangled until the profile exists, then links it', () => {
  const base = { name: 'blip', handle: 'blip.languid.ai', on: true, who: 'collaborators' as const, watch: [] }
  const before = tangledSections({ ...base, joined: false })
  assert.match(before, /name="join" value="1"/)
  assert.match(before, />Join Tangled</)
  const after = tangledSections({ ...base, joined: true })
  assert.doesNotMatch(after, /Join Tangled/)
  assert.match(after, /href="https:\/\/tangled\.org\/blip\.languid\.ai"/)
  assert.doesNotMatch(tangledSections(base), /Tangled profile/, 'nothing shown when the repo could not be read')
})
