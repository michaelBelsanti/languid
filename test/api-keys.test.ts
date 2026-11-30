// Settings → API keys: named sign-in keys an owner makes, uses as a Bearer key, and revokes.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('keys are listed by owner, capped, and revoked by id', async () => {
  const { createApiKey, listApiKeys, revokeApiKey, apiKeyName, MAX_API_KEYS } = await import('../src/api-keys.ts')
  const { hashToken } = await import('../src/hub.ts')
  const state = { agents: {} } as unknown as import('../src/state.ts').State
  const alice = { did: 'did:plc:alice', handle: 'alice.test' }
  assert.equal(apiKeyName('  '), undefined)
  assert.equal(apiKeyName('x'.repeat(41)), undefined)
  assert.equal(apiKeyName(' Nightly '), 'Nightly')
  const made = createApiKey(state, alice, 'Nightly')
  assert.ok(!('error' in made))
  assert.match(made.key, /^lgs_[A-Za-z0-9_-]{43}$/)
  assert.equal(made.view.hint, made.key.slice(-4))
  // Only the hash is kept.
  assert.ok(!JSON.stringify(state).includes(made.key))
  assert.ok(state.sessions?.[hashToken(made.key)])
  // CLI sessions and other owners' keys aren't listed.
  state.sessions!.cli = { did: alice.did, handle: alice.handle, createdAt: '', expiresAt: new Date(Date.now() + 60_000).toISOString() }
  createApiKey(state, { did: 'did:plc:bob', handle: 'bob.test' }, 'Bob')
  assert.deepEqual(listApiKeys(state, alice.did).map((k) => k.name), ['Nightly'])
  assert.equal(revokeApiKey(state, 'did:plc:bob', made.view.id), false)
  assert.equal(revokeApiKey(state, alice.did, made.view.id), true)
  assert.deepEqual(listApiKeys(state, alice.did), [])
  for (let i = 0; i < MAX_API_KEYS; i++) createApiKey(state, alice, `k${i}`)
  assert.ok('error' in createApiKey(state, alice, 'one more'))
})

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('an owner creates a key on Settings, signs in with it, and revokes it', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-api-keys-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ck${sfx}.test`)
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
    forget: async () => undefined,
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const logs: string[] = []
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth, log: (line) => logs.push(line) })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    await deleteAccount(pds, state.owner!.did).catch(() => undefined)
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

  const keys = (method: string, body?: unknown, origin = url) =>
    fetch(`${url}/api/keys`, { method, headers: { cookie, origin, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  assert.equal((await fetch(`${url}/api/keys`)).status, 401)
  const pageRes = await fetch(`${url}/settings/api-keys`, { headers: { cookie } })
  assert.equal(pageRes.status, 200)
  assert.match(await pageRes.text(), />API keys<\/h1>/)
  assert.equal((await keys('POST', { name: 'outside' }, 'https://elsewhere.example')).status, 403)
  assert.equal((await keys('POST', { name: '' })).status, 400)
  const create = await keys('POST', { name: 'Nightly report' })
  assert.equal(create.status, 200)
  assert.equal(create.headers.get('cache-control'), 'no-store')
  const { key, view } = await create.json()
  const me = (k: string) => fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${k}` } })
  const who = await me(key)
  assert.equal(who.status, 200)
  assert.equal((await who.json()).did, alice.did)
  assert.deepEqual((await (await keys('GET')).json()).keys.map((k: { name: string }) => k.name), ['Nightly report'])

  // A key can't make credentials that outlive it, or use admin methods (this owner is the admin); a CLI sign-in can.
  const xrpc = (k: string, nsid: string, body?: unknown) =>
    fetch(`${url}/xrpc/${nsid}`, body === undefined ? { headers: { authorization: `Bearer ${k}` } } : { method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  for (const [nsid, body] of [['ai.languid.computer.invite', {}], ['ai.languid.machine.invite', {}], ['ai.languid.agent.createAppPassword', { agent: 'x', name: 'n' }], ['ai.languid.admin.listOwners', undefined]] as const) {
    const r = await xrpc(key, nsid, body)
    assert.equal(r.status, 403, nsid)
    const j = await r.json()
    assert.equal(j.error, 'BrowserSessionRequired', nsid)
    assert.match(j.message, /sign in on the web/)
  }
  // Answering approvals and changing permissions stay open to keys: these fail on their input, not on the key.
  for (const nsid of ['ai.languid.approval.answer', 'ai.languid.agent.setPolicy', 'ai.languid.agent.setApproval']) {
    const r = await xrpc(key, nsid, { agent: 'nobody' })
    assert.notEqual((await r.json()).error, 'BrowserSessionRequired', nsid)
    assert.notEqual(r.status, 401, nsid)
  }
  const cli = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const withCli = loadState()
  withCli.sessions = { ...withCli.sessions, [hashToken(cli)]: { did: alice.did, handle: alice.handle, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } }
  saveState(withCli)
  assert.equal((await xrpc(cli, 'ai.languid.admin.listOwners')).status, 200)
  assert.equal((await xrpc(cli, 'ai.languid.computer.invite', {})).status, 200)
  assert.equal((await keys('DELETE', { id: view.id })).status, 200)
  assert.equal((await me(key)).status, 401)
  assert.ok(!logs.join('\n').includes(key))
  assert.ok(!fs.readFileSync(path.join(process.env.LANGUID_HOME!, 'state.json'), 'utf8').includes(key))
})
