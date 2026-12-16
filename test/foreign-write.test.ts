// Record writes into another account's repo (a Tangled repository's, through its knot): collection-keyed Ask,
// Always and Never, the floor that keeps Bluesky and Languid's own records out, and the knot write itself.

import assert from 'node:assert/strict'
import http from 'node:http'
import type net from 'node:net'
import { test } from 'node:test'
import { ABILITIES, abilityChoice, setAbility } from '../src/abilities.ts'
import { resolveService } from '../src/atproto/service-proxy.ts'
import { Session } from '../src/atproto/xrpc.ts'
import { describeCall } from '../src/codemode.ts'
import { ATTESTATION_NSID, foreignWrite } from '../src/foreign-write.ts'
import { decide, DEFAULT_POLICY, parsePolicy, withBuiltins, writeRule, XRPC_CALL_METHOD, type Policy, type PolicyRequest } from '../src/policy.ts'

const ticket = (method = 'com.atproto.repo.createRecord', collection = 'org.tangled.track.ticket'): PolicyRequest => ({ method, repo: 'network', collection, write: true, foreign: true, target: 'did:plc:repo' })

test('a record in another account asks by default, keyed on its collection', () => {
  assert.equal(decide(DEFAULT_POLICY, ticket()).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, ticket('com.atproto.repo.putRecord', 'org.tangled.feed.comment')).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, ticket('com.atproto.repo.deleteRecord', 'org.tangled.review.patch')).effect, 'approve')
  // A saved policy that says nothing about record writes writes nowhere, as before.
  assert.equal(decide(withBuiltins(parsePolicy({ rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' }] })), ticket()).effect, 'deny')
})

test('an allow for the agent\'s own repos never reaches another account; Always for org.tangled.* does', () => {
  const own = withBuiltins({ rules: [{ method: '*', effect: 'allow' }] })
  assert.equal(decide(own, { ...ticket(), foreign: undefined }).effect, 'allow', 'its own public repo')
  assert.equal(decide(own, ticket()).effect, 'deny', 'not another account')
  assert.equal(decide({ rules: [{ method: 'com.atproto.repo.*Record', collection: 'app.bsky.*', effect: 'allow' }, ...DEFAULT_POLICY.rules] }, ticket()).effect, 'approve', 'an allow for other records falls through to the ask')
  const always = withBuiltins({ rules: [writeRule('org.tangled.*', '', 'other', 'allow'), ...DEFAULT_POLICY.rules] })
  assert.equal(decide(always, ticket()).effect, 'allow')
  assert.equal(decide(always, ticket('com.atproto.repo.createRecord', 'sh.tangled.repo.issue')).effect, 'approve', 'another namespace still asks')
  assert.equal(decide(always, { ...ticket(), foreign: undefined }).effect, 'approve', 'a rule for other accounts never covers its own repo')
  const exact = withBuiltins({ rules: [writeRule('org.tangled.track.ticket', '', 'other', 'allow'), ...DEFAULT_POLICY.rules] })
  assert.equal(decide(exact, ticket()).effect, 'allow')
  assert.equal(decide(exact, ticket('com.atproto.repo.createRecord', 'org.tangled.feed.comment')).effect, 'approve')
  // Never: an ask or deny rule of the agent's own repos covers other accounts too.
  const never = withBuiltins({ rules: [{ method: 'com.atproto.repo.*Record', collection: 'org.tangled.*', effect: 'deny' }] })
  assert.equal(decide(never, ticket()).effect, 'deny')
  const neverOther = withBuiltins({ rules: [{ ...writeRule('org.tangled.*', '', 'other', 'allow'), effect: 'deny' }] })
  assert.equal(decide(neverOther, ticket()).effect, 'deny')
  assert.deepEqual(parsePolicy({ rules: [writeRule('org.tangled.*', '', 'other', 'approve')] }).rules[0], { method: 'com.atproto.repo.*Record', collection: 'org.tangled.*', repo: 'network', foreign: true, effect: 'approve' })
  assert.throws(() => parsePolicy({ rules: [{ method: 'x', foreign: 'yes', effect: 'allow' }] }), /foreign must be true or false/)
})

test('Bluesky and Languid records never go into another account, and only record writes do', () => {
  const open: Policy = withBuiltins({ rules: [{ method: '*', collection: '*', repo: 'network', foreign: true, effect: 'allow' }, { method: '*', effect: 'allow' }] })
  assert.equal(decide(open, ticket('com.atproto.repo.createRecord', 'app.bsky.feed.post')).effect, 'deny')
  assert.equal(decide(open, ticket('com.atproto.repo.createRecord', 'APP.bsky.feed.like')).effect, 'deny')
  assert.equal(decide(open, ticket('com.atproto.repo.putRecord', 'ai.languid.agent.config')).effect, 'deny')
  assert.equal(decide(open, ticket('com.atproto.repo.applyWrites', 'org.tangled.track.ticket')).effect, 'deny')
  assert.equal(decide(open, { method: 'com.atproto.repo.uploadBlob', repo: 'network', write: true, foreign: true }).effect, 'deny')
  assert.throws(() => writeRule('app.bsky.feed.post', '', 'other', 'allow'), /own account/)
  assert.throws(() => writeRule('*', '', 'other', 'allow'), /never take every kind/)
  // Through xrpc.call: refused, with where to go instead.
  const via = decide(open, { method: XRPC_CALL_METHOD, repo: 'network', service: 'did:plc:repo', xrpc: 'com.atproto.repo.createRecord', write: true })
  assert.equal(via.effect, 'deny')
  assert.match(via.reason, /call com\.atproto\.repo\.createRecord directly, with `repo` the DID/)
})

test('the Tangled row on the Permissions tab is Ask until set, and Always allows only other accounts\' org.tangled.* records', () => {
  const row = ABILITIES.find((a) => a.id === 'tangled-write')!
  assert.equal(abilityChoice(DEFAULT_POLICY.rules, row), 'ask')
  const rules = setAbility(DEFAULT_POLICY.rules, row, 'always')
  assert.equal(abilityChoice(rules, row), 'always')
  assert.equal(decide({ rules }, ticket()).effect, 'allow')
  assert.equal(decide({ rules }, { ...ticket(), foreign: undefined }).effect, 'approve', 'its own repo keeps asking')
  assert.equal(decide({ rules: setAbility(DEFAULT_POLICY.rules, row, 'never') }, ticket()).effect, 'deny')
})

test('the approval card names the repo', () => {
  assert.equal(describeCall(ticket()), 'create a org.tangled.track.ticket record in the repo of did:plc:repo, through its knot')
  assert.equal(describeCall({ ...ticket(), foreign: undefined, target: undefined }), 'create a org.tangled.track.ticket record in the public repo')
})

test('a foreign write goes to the repo\'s knot with service auth for the repo DID, then attests in the agent\'s own repo', async (t) => {
  const agentDid = 'did:plc:agent1111111111111111111'
  const repoDid = 'did:plc:repoaaaaaaaaaaaaaaaaaaaa'
  const pdsOnlyDid = 'did:plc:pdsonlyaaaaaaaaaaaaaaaaa'
  const got: { where: string; url: string; auth?: string; body?: { repo?: string; collection?: string; rkey?: string; record?: Record<string, unknown> } }[] = []
  const listen = (handler: http.RequestListener) =>
    new Promise<{ server: http.Server; origin: string }>((resolve) => {
      const server = http.createServer(handler)
      server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}` }))
    })
  const body = async (req: http.IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    return text ? JSON.parse(text) : undefined
  }
  // The knot is served from the PLC's host, which the test trusts (a real one is https and passes the SSRF guard).
  const plc = await listen(async (req, res) => {
    if (!req.url?.startsWith('/xrpc/')) return plcDoc(req, res)
    const b = await body(req)
    got.push({ where: 'knot', url: req.url ?? '', auth: req.headers.authorization, body: b })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.endsWith('deleteRecord')) return res.end('{}')
    res.end(JSON.stringify({ uri: `at://${repoDid}/${b.collection}/${b.rkey ?? '3newkey'}`, cid: 'bafyreiknotcid', 'x-tngl-change': 'rev1' }))
  })
  function plcDoc(req: http.IncomingMessage, res: http.ServerResponse) {
    const docs: Record<string, unknown> = {
      [`/${repoDid}`]: { id: repoDid, service: [{ id: '#tangled_knot', type: 'TangledKnot', serviceEndpoint: `${plc.origin}/repo/p6djdxnyx7uoirb3anxlkc4kdq` }] },
      [`/${pdsOnlyDid}`]: { id: pdsOnlyDid, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: plc.origin }] },
    }
    const doc = docs[req.url ?? '']
    res.writeHead(doc ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(doc ?? { error: 'NotFound' }))
  }
  const pds = await listen(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    got.push({ where: 'pds', url: req.url ?? '', auth: req.headers.authorization, body: await body(req) })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (url.pathname.endsWith('getServiceAuth')) return res.end(JSON.stringify({ token: `svc:${url.searchParams.get('aud')}:${url.searchParams.get('lxm')}` }))
    res.end(JSON.stringify({ uri: `at://${agentDid}/${ATTESTATION_NSID}/x`, cid: 'bafyatt' }))
  })
  const prevPlc = process.env.LANGUID_PLC
  process.env.LANGUID_PLC = plc.origin
  t.after(() => {
    if (prevPlc === undefined) delete process.env.LANGUID_PLC
    else process.env.LANGUID_PLC = prevPlc
    for (const s of [plc, pds]) s.server.close()
  })
  const session = new Session(pds.origin, { did: agentDid, handle: 'a.test', accessJwt: 'jwt', refreshJwt: 'r' })
  const env = { session, agentDid, localPds: pds.origin, selfOrigins: [] }

  // A knot's endpoint names the repo in its path (https://knot1.tangled.sh/repo/<id>), but its XRPC is at the origin
  // (checked 2026-12-16: the path answers 404, the origin's createRecord takes `repo`), as thimble's client calls it.
  assert.equal((await resolveService({ kind: 'remote', did: repoDid, canonical: repoDid, fragment: '#tangled_knot' }, pds.origin, { trusted: [pds.origin, plc.origin] })).endpoint, plc.origin)

  const record = { $type: 'org.tangled.track.ticket', title: 'Bug', body: 'It breaks' }
  const out = await foreignWrite(env, 'com.atproto.repo.createRecord', repoDid, { collection: 'org.tangled.track.ticket', record })
  assert.deepEqual(out, { uri: `at://${repoDid}/org.tangled.track.ticket/3newkey`, cid: 'bafyreiknotcid' })
  const [auth, write, attest] = got
  assert.equal(auth.where, 'pds')
  assert.match(auth.url, /getServiceAuth\?aud=did%3Aplc%3Arepoaaaaaaaaaaaaaaaaaaaa&lxm=com\.atproto\.repo\.createRecord/)
  assert.equal(write.where, 'knot')
  assert.equal(write.url, '/xrpc/com.atproto.repo.createRecord')
  assert.equal(write.auth, `Bearer svc:${repoDid}:com.atproto.repo.createRecord`, "the agent's own service auth, for the repo")
  assert.deepEqual(write.body, { repo: repoDid, collection: 'org.tangled.track.ticket', record }, 'the record as the agent wrote it: no Languid field, which the knot would refuse')
  assert.equal(attest.where, 'pds')
  assert.equal(attest.url, '/xrpc/com.atproto.repo.putRecord')
  assert.equal(attest.body?.repo, agentDid)
  assert.equal(attest.body?.collection, ATTESTATION_NSID)
  assert.deepEqual(attest.body?.record?.subject, { uri: out.uri, cid: 'bafyreiknotcid' })
  assert.equal(attest.body?.record?.change, 'rev1')

  // A delete goes the same way and attests nothing.
  got.length = 0
  assert.deepEqual(await foreignWrite(env, 'com.atproto.repo.deleteRecord', repoDid, { collection: 'org.tangled.feed.comment', rkey: '3abc' }), {})
  assert.deepEqual(got.map((g) => g.where), ['pds', 'knot'])
  assert.deepEqual(got[1].body, { repo: repoDid, collection: 'org.tangled.feed.comment', rkey: '3abc' })

  // A repo on a plain PDS has no knot: refused, nothing sent.
  got.length = 0
  await assert.rejects(foreignWrite(env, 'com.atproto.repo.createRecord', pdsOnlyDid, { collection: 'org.tangled.track.ticket', record }), /has no knot/)
  assert.equal(got.length, 0)
  await assert.rejects(foreignWrite(env, 'com.atproto.repo.createRecord', agentDid, { collection: 'org.tangled.track.ticket', record }), /your own repo/)
})
