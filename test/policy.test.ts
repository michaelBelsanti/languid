// XRPC policy decisions and the network guard. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guardedFetch, isPrivateAddress } from '../src/atproto/identity.ts'
import { decide, DEFAULT_POLICY, glob, parsePolicy, visible, withBuiltins, type Policy } from '../src/policy.ts'

const read = (method: string, collection?: string, repo: 'self' | 'network' = 'self') => ({ method, repo, collection, write: false })

test('glob matches whole NSIDs, * spanning dots', () => {
  assert.ok(glob('com.atproto.repo.*', 'com.atproto.repo.getRecord'))
  assert.ok(glob('*', 'anything.at.all'))
  assert.ok(!glob('com.atproto.repo.*', 'com.atproto.repository'))
  assert.ok(!glob('ai.languid.memory.block', 'ai.languid.memory.blocks'))
  assert.ok(!glob('a.b', 'aXb'), 'dots are literal')
})

test('default policy: read repos, edit own blocks, rename own threads, write other apps\' records after asking', () => {
  assert.equal(decide(DEFAULT_POLICY, read('com.atproto.repo.getRecord', 'ai.languid.memory.block')).effect, 'allow')
  assert.equal(decide(DEFAULT_POLICY, read('com.atproto.repo.listRecords', 'app.bsky.feed.post', 'network')).effect, 'allow')
  assert.equal(decide(DEFAULT_POLICY, { method: 'ai.languid.memory.appendBlock', repo: 'self', collection: 'ai.languid.memory.block', write: true }).effect, 'allow')
  const post = { method: 'com.atproto.repo.createRecord', repo: 'self' as const, collection: 'app.bsky.feed.post', write: true }
  assert.equal(decide(DEFAULT_POLICY, post).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, { ...post, repo: 'network' }).effect, 'approve', 'its own public repo')
  assert.equal(decide(DEFAULT_POLICY, { ...post, collection: 'ai.languid.memory.block' }).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, { ...post, repo: 'network', foreign: true }).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, read('com.atproto.repo.getRecord', 'app.bsky.feed.post', 'network')).effect, 'allow', 'reads still need no asking')
  assert.ok(visible(DEFAULT_POLICY, 'com.atproto.repo.getRecord'))
  assert.ok(visible(DEFAULT_POLICY, 'com.atproto.repo.createRecord', { collection: true, write: true, repos: ['self', 'network'] }))
  // Blob uploads name no collection; the floor lets them through, and the default allows them.
  const blob = { method: 'com.atproto.repo.uploadBlob', repo: 'network' as const, write: true }
  assert.equal(decide(DEFAULT_POLICY, blob).effect, 'allow')
  assert.ok(visible(DEFAULT_POLICY, 'com.atproto.repo.uploadBlob', { collection: false, write: true, repos: ['network'] }))
  // Reading a blob back (chat images, public blobs) is built in.
  assert.equal(decide(withBuiltins({ rules: [] }), { method: 'com.atproto.sync.getBlob', repo: 'self', write: false }).effect, 'allow')
  assert.equal(decide({ rules: [{ method: '*', effect: 'allow' }] }, { ...post, collection: undefined }).effect, 'deny', 'a record write with no collection is still refused')
  const rename = { method: 'ai.languid.thread.rename', repo: 'self' as const, collection: 'ai.languid.conversation.thread', write: true }
  assert.equal(decide(DEFAULT_POLICY, rename).effect, 'allow')
  assert.equal(decide(DEFAULT_POLICY, { ...rename, repo: 'network' }).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, { ...rename, collection: 'ai.languid.agent.config' }).effect, 'deny')
})

test('the hard floor holds against a policy that allows everything', () => {
  const all: Policy = { rules: [{ method: '*', effect: 'allow' }] }
  for (const m of ['com.atproto.server.getServiceAuth', 'com.atproto.server.deleteAccount', 'com.atproto.identity.updateHandle', 'com.atproto.space.getRecord', 'com.atproto.admin.getAccountInfo']) {
    assert.equal(decide(all, read(m)).effect, 'deny', m)
    assert.ok(!visible(all, m), m)
  }
  for (const collection of ['ai.languid.memory.block', 'ai.languid.agent.config', 'ai.languid.conversation.message', undefined]) {
    const d = decide(all, { method: 'com.atproto.repo.putRecord', repo: 'self', collection, write: true })
    assert.equal(d.effect, 'deny', String(collection))
    assert.match(d.reason, /never allowed/)
  }
  // Writes outside the service's collections are up to the policy.
  assert.equal(decide(all, { method: 'com.atproto.repo.createRecord', repo: 'self', collection: 'app.bsky.feed.post', write: true }).effect, 'allow')
})

test('rules match by collection and repo; the first match wins', () => {
  const p: Policy = {
    rules: [
      { method: 'com.atproto.repo.*', collection: 'ai.languid.memory.*', effect: 'deny' },
      { method: 'com.atproto.repo.getRecord', repo: 'self', effect: 'allow' },
      { method: 'com.atproto.repo.listRecords', collection: 'app.bsky.*', repo: 'network', effect: 'approve' },
    ],
  }
  assert.equal(decide(p, read('com.atproto.repo.getRecord', 'ai.languid.memory.block')).effect, 'deny')
  assert.equal(decide(p, read('com.atproto.repo.getRecord', 'ai.languid.conversation.message')).effect, 'allow')
  assert.equal(decide(p, read('com.atproto.repo.getRecord', 'app.bsky.feed.post', 'network')).effect, 'deny')
  assert.equal(decide(p, read('com.atproto.repo.listRecords', 'app.bsky.feed.post', 'network')).effect, 'approve')
  // A rule naming a collection never matches a request without one.
  assert.equal(decide(p, read('com.atproto.repo.listRecords', undefined, 'network')).effect, 'deny')
  assert.ok(visible(p, 'com.atproto.repo.getRecord'))
  assert.ok(visible(p, 'com.atproto.repo.listRecords'), 'a constrained approve makes it visible')
  assert.ok(!visible(p, 'com.atproto.repo.describeRepo'))
  assert.ok(!visible({ rules: [{ method: 'com.atproto.repo.*', effect: 'deny' }, { method: '*', effect: 'allow' }] }, 'com.atproto.repo.getRecord'))
})

test('visibility skips rules that cannot match the method', () => {
  const noCollection = { collection: false, repos: ['self', 'network'] as ('self' | 'network')[] }
  const selfOnly = { collection: true, repos: ['self'] as ('self' | 'network')[] }
  const byCollection: Policy = { rules: [{ method: 'com.atproto.repo.*', collection: 'app.bsky.*', effect: 'allow' }] }
  assert.ok(!visible(byCollection, 'com.atproto.repo.describeRepo', noCollection), 'describeRepo never names a collection')
  assert.ok(visible(byCollection, 'com.atproto.repo.getRecord'))
  assert.ok(!visible({ rules: [{ method: '*', repo: 'network', effect: 'allow' }] }, 'ai.languid.memory.searchRecords', selfOnly))
  // A repo rule covering every repo the method reaches decides outright.
  assert.ok(!visible({ rules: [{ method: '*', repo: 'self', effect: 'deny' }, { method: '*', effect: 'allow' }] }, 'ai.languid.memory.searchRecords', selfOnly))
  assert.ok(visible({ rules: [{ method: '*', repo: 'self', effect: 'deny' }, { method: '*', effect: 'allow' }] }, 'com.atproto.repo.getRecord'))
})

test('policies from config records are checked, not trusted', () => {
  assert.deepEqual(parsePolicy({ rules: [{ method: 'a.*', effect: 'allow', extra: 1 }] }), { rules: [{ method: 'a.*', effect: 'allow' }] })
  assert.throws(() => parsePolicy({}), /rules must be an array/)
  assert.throws(() => parsePolicy({ rules: [{ method: 'a.*', effect: 'permit' }] }), /effect/)
  assert.throws(() => parsePolicy({ rules: [{ method: 'a.*', effect: 'allow', repo: 'mine' }] }), /repo/)
  assert.throws(() => parsePolicy({ rules: [{ method: '', effect: 'allow' }] }), /method/)
})

test('private, loopback, link-local and tailnet addresses are refused', async () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '100.100.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', 'not-an-ip']) {
    assert.ok(isPrivateAddress(a), a)
  }
  for (const a of ['8.8.8.8', '100.128.0.1', '2606:4700::1111', '::ffff:1.1.1.1']) assert.ok(!isPrivateAddress(a), a)

  await assert.rejects(guardedFetch('http://example.com/x', []), /only https/)
  await assert.rejects(guardedFetch('https://localhost/x', []), /private address|local name/)
  await assert.rejects(guardedFetch('https://127.0.0.1/x', []), /private address/)
  await assert.rejects(guardedFetch('https://[::1]/x', []), /private address/)
})

test('record keys and foreign repos', () => {
  const p: Policy = { rules: [{ method: 'com.atproto.repo.putRecord', collection: 'app.bsky.actor.profile', rkey: 'self', effect: 'allow' }, { method: '*', effect: 'allow' }] }
  const put = { method: 'com.atproto.repo.putRecord', repo: 'network' as const, collection: 'app.bsky.actor.profile', rkey: 'self', write: true }
  assert.equal(decide(p, put).effect, 'allow')
  assert.match(decide(p, put).reason, /app\.bsky\.actor\.profile\/self/)
  assert.equal(decide({ rules: [p.rules[0]] }, { ...put, rkey: 'other' }).effect, 'deny')
  assert.equal(decide({ rules: [p.rules[0]] }, { ...put, rkey: undefined }).effect, 'deny', 'a key rule never matches a request without a key')
  const foreign = decide(p, { ...put, foreign: true })
  assert.equal(foreign.effect, 'deny')
  assert.match(foreign.reason, /only to the agent's own public repo/, 'Bluesky records never go into another account')
  assert.ok(visible({ rules: [p.rules[0]] }, 'com.atproto.repo.putRecord', { collection: true, repos: ['self', 'network'] }))
  assert.deepEqual(parsePolicy({ rules: [p.rules[0]] }), { rules: [p.rules[0]] })
  assert.throws(() => parsePolicy({ rules: [{ method: 'x', rkey: '', effect: 'allow' }] }), /rkey must be a non-empty string/)
})

test('uploadBlob takes base64 or a data: URL, one mime type, at most 1 MB', async () => {
  const { blobOf, MAX_BLOB_BYTES } = await import('../src/methods.ts')
  assert.deepEqual(blobOf({ data: 'aGk=', mimeType: 'text/plain' }), { bytes: Buffer.from('hi'), mimeType: 'text/plain' })
  assert.deepEqual(blobOf({ data: 'data:image/png;base64,aGk=' }), { bytes: Buffer.from('hi'), mimeType: 'image/png' })
  assert.throws(() => blobOf({ data: 'aGk=' }), /mimeType is required/)
  assert.throws(() => blobOf({ data: 'aGk=', mimeType: '*/*' }), /one type/)
  assert.throws(() => blobOf({ data: 'aGk=', mimeType: 'image/*' }), /one type/)
  assert.throws(() => blobOf({ data: 'not base64!', mimeType: 'image/png' }), /must be base64/)
  assert.throws(() => blobOf({ data: '', mimeType: 'image/png' }), /data is required/)
  assert.equal(blobOf({ data: Buffer.alloc(MAX_BLOB_BYTES).toString('base64'), mimeType: 'image/png' }).bytes.length, MAX_BLOB_BYTES)
  assert.throws(() => blobOf({ data: Buffer.alloc(MAX_BLOB_BYTES + 1).toString('base64'), mimeType: 'image/png' }), /at most 1048576/)
})

test("scripts can't write approval requests or answers, whatever the policy says", async () => {
  const { writeRule } = await import('../src/policy.ts')
  const { NSID } = await import('../src/records.ts')
  const everything: Policy = { rules: [{ method: '*', effect: 'allow' }] }
  for (const collection of [NSID.approvalRequest, NSID.toolApproval]) {
    for (const method of ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord', 'com.atproto.repo.applyWrites']) {
      for (const repo of ['self', 'network'] as const) {
        assert.equal(decide(everything, { method, repo, collection, write: true }).effect, 'deny', `${method} ${collection} (${repo})`)
      }
    }
    assert.throws(() => writeRule(collection, '', 'self', 'allow'), /can't be written by scripts/)
  }
})

test('ai.languid.* floor, writeRule, store guards, and NSID authority validation are case-safe', async () => {
  const { writeRule } = await import('../src/policy.ts')
  const { methodByNsid } = await import('../src/methods.ts')
  const { AgentStore } = await import('../src/store.ts')

  const all: Policy = { rules: [{ method: '*', effect: 'allow' }] }
  for (const collection of ['Ai.languid.agent.config', 'AI.LANGUID.memory.block', 'ai.Languid.approval.request']) {
    for (const method of ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord']) {
      assert.equal(decide(all, { method, repo: 'self', collection, write: true }).effect, 'deny', `${method} ${collection}`)
      assert.equal(decide(all, { method, repo: 'network', collection, write: true }).effect, 'deny', `${method} ${collection} (network)`)
    }
    assert.throws(() => writeRule(collection, '', 'self', 'allow'), /can't be written by scripts/)
  }
  assert.throws(() => writeRule('AI.LANGUID.*', '', 'self', 'allow'), /can't be written by scripts/)
  assert.equal(
    visible({ rules: [{ method: 'com.atproto.repo.putRecord', collection: 'Ai.languid.*', effect: 'allow' }] }, 'com.atproto.repo.putRecord', { collection: true, write: true, repos: ['self'] }),
    false,
  )

  // NSID_RE rejects uppercase authority segments on record writes while keeping camelCase name segments valid.
  const put = methodByNsid.get('com.atproto.repo.putRecord')!
  const fakeCtx = { store: { entry: { agent: { did: 'did:plc:fake', handle: 'fake.test' } }, putOtherRecord: async () => ({ uri: 'u', cid: 'c' }) } } as any
  await assert.rejects(put.run({ repo: 'self', collection: 'Ai.languid.agent.config', rkey: 'self', record: {} }, fakeCtx), /collection must be an NSID/)
  await assert.rejects(put.run({ repo: 'self', collection: 'App.bsky.feed.post', rkey: 'self', record: {} }, fakeCtx), /collection must be an NSID/)
  await assert.doesNotReject(put.run({ repo: 'self', collection: 'com.example.feed.myCustomPost', rkey: 'self', record: {} }, fakeCtx))

  // Store-level guards also refuse mixed-case ai.languid.* writes/deletes.
  await assert.rejects(AgentStore.prototype.putOtherRecord.call({} as any, 'Ai.languid.agent.config', 'self', {}, false), /written only by languid/)
  await assert.rejects(AgentStore.prototype.deleteOtherRecord.call({} as any, 'AI.LANGUID.memory.block', 'notes'), /written only by languid/)
})

test('unauthenticated GETs to Bluesky\'s public AppView never ask; signed-in calls and other hosts still do', async () => {
  const { narrow, withBuiltins, XRPC_CALL_METHOD } = await import('../src/policy.ts')
  const { methodByNsid } = await import('../src/methods.ts')
  const m = methodByNsid.get(XRPC_CALL_METHOD)!
  const agent = { did: 'did:plc:a', handle: 'a.test' }
  const req = (args: Record<string, unknown>) => ({ method: XRPC_CALL_METHOD, ...m.target(args, agent) })
  const p = withBuiltins(DEFAULT_POLICY)
  const feed = { nsid: 'app.bsky.feed.getFeed', service: 'public.api.bsky.app', auth: 'none', params: { feed: 'x' } }
  assert.equal(decide(p, req(feed)).effect, 'allow')
  assert.equal(decide(p, req({ ...feed, service: 'api.bsky.app' })).effect, 'allow')
  assert.equal(decide(p, req({ ...feed, auth: undefined })).effect, 'approve', 'signed in: sends the agent\'s identity')
  assert.equal(decide(p, req({ ...feed, service: 'api.delve.town' })).effect, 'approve')
  assert.equal(decide(p, req({ nsid: 'app.bsky.notification.updateSeen', service: 'public.api.bsky.app', body: {} })).effect, 'approve')
  // A Machine allowed to call services gets it too; one that isn't doesn't.
  assert.equal(decide(narrow(p, [{ method: XRPC_CALL_METHOD, effect: 'allow' }]), req(feed)).effect, 'allow')
  assert.equal(decide(narrow(p, []), req(feed)).effect, 'deny')
  // An owner's own rule for the service decides instead.
  const denied = withBuiltins(parsePolicy({ rules: [{ method: XRPC_CALL_METHOD, service: 'did:web:public.api.bsky.app', effect: 'deny' }, ...DEFAULT_POLICY.rules] }))
  assert.equal(decide(denied, req(feed)).effect, 'deny')
  assert.equal(parsePolicy({ rules: [{ method: XRPC_CALL_METHOD, public: true, effect: 'allow' }] }).rules[0].public, true)
})
