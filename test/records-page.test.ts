// The record navigator at /agents/<name>/records: its link helpers on their own, then the pages
// for a real agent on the dev stack, signed in through a fake OAuth protocol.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { backlinksOf, jsonHtml, refTarget, uriHref, type Listing, type Members } from '../src/records-page.ts'
import { skipWithoutStack } from './stack.ts'

const m: Members = {
  agent: 'pal',
  space: 'at://did:plc:owner/space/ai.languid.space.agent/pal',
  agentRepo: { did: 'did:plc:agent', handle: 'pal.test' },
  ownerRepo: { did: 'did:plc:owner', handle: 'me.test' },
}

test('AT URIs go to the space, the public repos, or nowhere', () => {
  assert.equal(uriHref(m, `${m.space}/did:plc:agent/ai.languid.memory.block/persona`), '/agents/pal/records/space/did%3Aplc%3Aagent/ai.languid.memory.block/persona')
  assert.equal(uriHref(m, `${m.space}/pal.test`), '/agents/pal/records/space/did%3Aplc%3Aagent')
  assert.equal(uriHref(m, m.space), '/agents/pal/records')
  assert.equal(uriHref(m, 'at://me.test/ai.languid.agent.link/x'), '/agents/pal/records/repo/did%3Aplc%3Aowner/ai.languid.agent.link/x')
  assert.equal(uriHref(m, 'at://did:plc:agent'), '/agents/pal/records/repo/did%3Aplc%3Aagent')
  assert.equal(uriHref(m, 'at://did:plc:stranger/app.bsky.feed.post/1'), undefined)
  assert.equal(uriHref(m, 'at://did:plc:owner/space/ai.languid.space.agent/other/did:plc:agent/x/y'), undefined)
})

test('at:space/ URIs of the same space link the same way', () => {
  const s = 'at:space/did:plc:owner/ai.languid.space.agent/pal'
  assert.equal(uriHref(m, `${s}/did:plc:agent/ai.languid.memory.block/persona`), '/agents/pal/records/space/did%3Aplc%3Aagent/ai.languid.memory.block/persona')
  assert.equal(uriHref(m, `${s}/pal.test`), '/agents/pal/records/space/did%3Aplc%3Aagent')
  assert.equal(uriHref(m, s), '/agents/pal/records')
  assert.equal(uriHref(m, 'at:space/did:plc:owner/ai.languid.space.agent/other/did:plc:agent/x/y'), undefined)
})

test('rkey fields link to their records, and records list what points at them', () => {
  const agent = { where: 'space' as const, did: 'did:plc:agent', handle: 'pal.test', role: 'agent' as const }
  const listing: Listing = [
    {
      repo: agent,
      rows: [
        { collection: 'ai.languid.conversation.thread', rkey: 't1', value: { title: 'Hello' } },
        { collection: 'ai.languid.conversation.message', rkey: 'm1', value: { thread: 't1', role: 'user', content: 'hi' } },
        { collection: 'ai.languid.tool.call', rkey: 'c1', value: { thread: 't1', message: 'm1' } },
        { collection: 'ai.languid.run.wakeup', rkey: 'w1', value: { source: { uri: `${m.space}/did:plc:agent/ai.languid.tool.call/c1`, cid: 'x' } } },
      ],
    },
  ]
  assert.equal(refTarget(listing, agent, 'thread', 't1')?.row.rkey, 't1')
  assert.equal(refTarget(listing, agent, 'thread', 'nope'), undefined)
  assert.deepEqual(
    backlinksOf(listing, { uri: `${m.space}/did:plc:agent/ai.languid.conversation.thread/t1`, collection: 'ai.languid.conversation.thread', rkey: 't1' }).map((b) => b.row.rkey),
    ['m1', 'c1'],
  )
  assert.deepEqual(
    backlinksOf(listing, { uri: `${m.space}/did:plc:agent/ai.languid.tool.call/c1`, collection: 'ai.languid.tool.call', rkey: 'c1' }).map((b) => b.row.rkey),
    ['w1'],
  )
  const html = jsonHtml({ thread: 't1', n: 2, s: '<b>' }, (s, k) => (k === 'thread' ? `/x/${s}` : undefined))
  assert.match(html, /<a href="\/x\/t1">&#34;t1&#34;<\/a>/)
  assert.match(html, /&#60;b&#62;/)
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('owners browse an agent\'s records', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-records-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cr${sfx}.test`)
  const entry = await createAgent(state, `r${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }
  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      handles.set(st, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      if (handles.get(st) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  const get = (p: string) => fetch(`${url}${p}`, { redirect: 'manual', headers: { cookie, accept: 'text/html' } })

  const base = `/agents/${entry.agent.handle}/records`
  assert.equal((await fetch(`${url}${base}`, { redirect: 'manual' })).status, 303)
  assert.equal((await get(`/agents/nobody${sfx}/records`)).status, 404)

  // The index: the agent's space has its memory, its public repo its profile.
  const index = await (await get(base)).text()
  const agentDid = encodeURIComponent(entry.agent.did)
  assert.match(index, new RegExp(`href="${base}/space/${agentDid}/ai\\.languid\\.memory\\.block"`))
  assert.match(index, new RegExp(`href="${base}/repo/${agentDid}/ai\\.languid\\.agent\\.owner"`))

  // A collection, a record with its JSON, and the raw JSON.
  const blocks = await (await get(`${base}/space/${agentDid}/ai.languid.memory.block`)).text()
  const rkey = /records\/space\/[^/]+\/ai\.languid\.memory\.block\/([^"]+)"/.exec(blocks)![1]
  const rec = await get(`${base}/space/${agentDid}/ai.languid.memory.block/${rkey}`)
  assert.equal(rec.status, 200)
  assert.match(await rec.text(), /<pre class="json">/)
  const raw = await (await get(`${base}/space/${agentDid}/ai.languid.memory.block/${rkey}?format=json`)).json()
  assert.equal(raw.uri, `${entry.space}/${entry.agent.did}/ai.languid.memory.block/${decodeURIComponent(rkey)}`)

  // Public records, and jumping by AT URI.
  assert.equal((await get(`${base}/repo/${agentDid}/ai.languid.agent.owner/self`)).status, 200)
  const jump = await get(`${base}?uri=${encodeURIComponent(raw.uri)}`)
  assert.equal(jump.status, 303)
  assert.equal(jump.headers.get('location'), `${base}/space/${agentDid}/ai.languid.memory.block/${rkey}`)
  assert.match(await (await get(`${base}?uri=at%3A%2F%2Fdid%3Aplc%3Anobody%2Fx%2Fy`)).text(), /isn&#39;t one of/)
  assert.equal((await get(`${base}/space/did%3Aplc%3Astranger`)).status, 404)
})
