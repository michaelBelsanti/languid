// Batched space writes (Modal v2 phase 0): SpaceRepo.applyWrites with deletes and the cids it returns,
// the reply-and-calls transaction, deleteThread in one transaction, approvals read only when the
// approver's repo moved, and the PDS fetch route (bypass key, private URL, DPoP left alone).
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { pdsFetch, PRIVATE_REST_MS } from '../src/pds-bypass.ts'
import { NSID } from '../src/records.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('applyWrites returns the uri and cid a read gives, and deletes in one transaction', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-batch-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `b${sfx}`, { model: { provider: 'anthropic', model: 'claude-sonnet-4-5' } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const repo = new SpaceRepo(await agentSession(state, entry), entry.space)
  const writes = Array.from({ length: 5 }, (_, i) => ({ op: 'create' as const, collection: 'org.example.batch', rkey: `r${i}`, value: { $type: 'org.example.batch', n: i } }))
  const refs = await repo.applyWritesChunked(writes, 2)
  assert.equal(refs.length, 5)
  for (const [i, ref] of refs.entries()) {
    const got = await repo.get('org.example.batch', `r${i}`)
    assert.equal(ref.uri, got?.uri)
    assert.equal(ref.cid, got?.cid)
  }
  await repo.applyWrites([...writes.slice(0, 4).map((w) => ({ op: 'delete' as const, collection: w.collection, rkey: w.rkey }))])
  assert.deepEqual((await repo.list('org.example.batch')).map((r) => r.rkey), ['r4'])
})

test('a reply with tool calls is one transaction, and deleteThread one more', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-batch-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `c${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const seen: string[] = []
  const counted = { did: session.did, call: ((nsid: string, o?: unknown) => (seen.push(nsid), session.call(nsid, o as never))) as typeof session.call }
  const h = new Harness(state, entry, counted as never, models, { approve: async () => true })
  await h.load()
  const thread = (await h.newThread('batch')).rkey
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('block_list', { call_intention: 'a' }), fauxToolCall('block_list', { call_intention: 'b' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('done')]),
  ])
  seen.length = 0
  await h.prompt(thread, 'list your blocks twice', { from: { did: entry.owner, via: 'api' } })
  // The reply and both its calls went in one applyWrites; no createRecord for a tool call.
  assert.ok(seen.includes('com.atproto.space.applyWrites'), seen.join(' '))
  const calls = h.calls.filter((c) => c.value.thread === thread)
  assert.equal(calls.length, 2)
  const reply = h.messages.find((m) => m.value.thread === thread && m.value.role === 'assistant' && calls[0].value.message === m.rkey)
  assert.ok(reply, 'the calls name their reply')
  const again = await h.repo.get(NSID.toolCall, calls[1].rkey)
  assert.equal(again?.cid, calls[1].cid)
  assert.equal(again?.uri, calls[1].uri)

  seen.length = 0
  await h.deleteThread(thread)
  assert.deepEqual(seen.filter((n) => n.includes('deleteRecord')), [])
  assert.ok(seen.includes('com.atproto.space.applyWrites'))
  assert.equal(await h.repo.get(NSID.thread, thread), null)
  assert.equal(await h.repo.get(NSID.toolCall, calls[0].rkey), null)
})

test('pdsFetch: bypass key, private route without DPoP, public route with it, fallback only when never sent', async () => {
  const sent: { url: string; headers: Headers }[] = []
  let refuse: string | undefined
  const inner = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (refuse && url.startsWith('http://pds.internal')) throw Object.assign(new TypeError('fetch failed'), { cause: { code: refuse } })
    sent.push({ url, headers: new Headers(init?.headers) })
    return new Response('{}')
  }) as typeof fetch
  let t = 0
  const f = pdsFetch(inner, { pds: 'https://pds.example', key: 'k', privateUrl: 'http://pds.internal:3000', now: () => t })!
  await f('https://pds.example/xrpc/com.atproto.space.getRecord?a=1', { headers: { authorization: 'Bearer x' } })
  assert.equal(sent[0].url, 'http://pds.internal:3000/xrpc/com.atproto.space.getRecord?a=1')
  assert.equal(sent[0].headers.get('x-ratelimit-bypass'), 'k')
  assert.equal(sent[0].headers.get('accept-encoding'), 'identity')
  await f('https://pds.example/xrpc/x', { headers: { dpop: 'proof', authorization: 'DPoP y' } })
  assert.equal(sent[1].url, 'https://pds.example/xrpc/x')
  assert.equal(sent[1].headers.get('x-ratelimit-bypass'), 'k')
  await f('https://other.example/xrpc/x')
  assert.equal(sent[2].url, 'https://other.example/xrpc/x')
  assert.equal(sent[2].headers.get('x-ratelimit-bypass'), null)
  // Refused before sending: the public URL, and the private route rests.
  refuse = 'ECONNREFUSED'
  await f('https://pds.example/xrpc/y')
  assert.equal(sent[3].url, 'https://pds.example/xrpc/y')
  refuse = undefined
  await f('https://pds.example/xrpc/z')
  assert.equal(sent[4].url, 'https://pds.example/xrpc/z')
  t += PRIVATE_REST_MS
  await f('https://pds.example/xrpc/z')
  assert.equal(sent[5].url, 'http://pds.internal:3000/xrpc/z')
  // Failed after it may have reached the PDS: thrown, never sent twice.
  refuse = 'ECONNRESET'
  await assert.rejects(f('https://pds.example/xrpc/w', { method: 'POST', body: '{}' }))
  assert.equal(sent.length, 6)
  // Nothing to do: no wrapper.
  assert.equal(pdsFetch(inner, { pds: 'https://pds.example' }), undefined)
})

test('openTrial copies the fork in applyWrites of 100, with no putRecord per record', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-batch-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { openTrial } = await import('../src/evals.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `t${sfx}`, { model: { provider: 'anthropic', model: 'claude-sonnet-4-5' } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const at = new Date().toISOString()
  await new SpaceRepo(session, entry.space).applyWritesChunked(
    Array.from({ length: 150 }, (_, i) => ({ op: 'create' as const, collection: NSID.block, rkey: `b${i}`, value: { $type: NSID.block, label: `b${i}`, description: 'x', value: `v${i}`, limit: 5000, readOnly: false, pinned: false, updatedAt: at } })),
  )
  const seen: string[] = []
  const counted = { did: session.did, call: ((nsid: string, o?: unknown) => (seen.push(nsid), session.call(nsid, o as never))) as typeof session.call, upload: session.upload.bind(session), download: session.download.bind(session) }
  const fork = await openTrial(await installationAuthority(state), entry, counted as never, 'batch', { blocks: [{ label: 'b3', value: 'changed' }] })
  try {
    assert.equal(seen.filter((n) => n === 'com.atproto.space.putRecord' || n === 'com.atproto.space.createRecord').length, 0, seen.join(' '))
    const writes = seen.filter((n) => n === 'com.atproto.space.applyWrites').length
    // 150 blocks plus the agent's own config and blocks: two or three transactions, never one per record.
    assert.ok(writes >= 2 && writes <= 3, `${writes} applyWrites`)
    const copied = await new SpaceRepo(session, fork.entry.space).list(NSID.block)
    assert.ok(copied.length >= 150)
    assert.equal(copied.find((r) => r.rkey === 'b3')?.value.value, 'changed')
  } finally {
    await fork.close()
  }
})
