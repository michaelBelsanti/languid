// Owner app-password management, against the dev PDS and both service entry points.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('the CLI refuses to mint an app password and writes nothing to stdout', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-disabled-app-passwords-'))
  try {
    const result = spawnSync(process.execPath, ['src/cli.ts', 'agent', 'app-password', 'create', 'scout', 'Delvetown'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, LANGUID_HOME: home }, encoding: 'utf8', timeout: 15_000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /temporarily disabled for security/)
    assert.match(result.stderr, /tell us what you’re trying to do/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('only owners manage app passwords, and creation reveals the password once', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-app-passwords-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cp${sfx}.test`)
  const entry = await createAgent(state, `p${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }

  const { hashToken } = await import('../src/hub.ts')
  const strangerToken = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const stranger = { did: 'did:plc:anotherowner', handle: 'other.test', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
  const updated = loadState()
  updated.sessions = { ...updated.sessions, [hashToken(strangerToken)]: stranger }
  const strangerWebToken = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  updated.sessions = { ...updated.sessions, [hashToken(strangerWebToken)]: { ...stranger, kind: 'web' } }
  saveState(updated)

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
  const token = crypto.randomBytes(16).toString('hex')
  const logs: string[] = []
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, log: (line) => logs.push(line) })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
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

  const appPasswords = `${url}/api/agents/${entry.agent.handle}/app-passwords`
  const requestPassword = (method: string, name?: string, origin = url) => fetch(appPasswords, {
    method, headers: { cookie, origin, 'content-type': 'application/json' },
    ...(name !== undefined && { body: JSON.stringify({ name }) }),
  })
  assert.equal((await fetch(appPasswords)).status, 401)
  const strangerClient = new LanguidClient(url, strangerToken, entry.name)
  await assert.rejects(strangerClient.listAppPasswords(), { status: 404 })
  await assert.rejects(strangerClient.createAppPassword('unauthorized'), { status: 403 })
  await assert.rejects(strangerClient.revokeAppPassword('unauthorized'), { status: 404 })
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal((await fetch(appPasswords, {
      method, headers: { cookie: `languid_session=${strangerWebToken}`, origin: url, 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify({ name: 'unauthorized' }),
    })).status, 404)
  }
  assert.equal((await requestPassword('POST', 'outside', 'https://elsewhere.example')).status, 403)
  assert.equal((await requestPassword('POST', '')).status, 400)
  const create = await requestPassword('POST', 'Delvetown web test')
  assert.equal(create.status, 200)
  assert.equal(create.headers.get('cache-control'), 'no-store')
  const created = await create.json()
  assert.ok(typeof created.password === 'string' && created.password.length > 0)
  assert.deepEqual(await client.listAppPasswords(), { passwords: [{ name: created.name, createdAt: created.createdAt }] })
  const { Session } = await import('../src/atproto/xrpc.ts')
  assert.equal((await Session.login(pds, entry.agent.did, created.password)).did, entry.agent.did)
  assert.equal((await requestPassword('DELETE', created.name)).status, 200)
  await assert.rejects(Session.login(pds, entry.agent.did, created.password))
  const blocked = await fetch(`${url}/xrpc/ai.languid.agent.createAppPassword`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agent: entry.name, name: 'CLI test' }),
  })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.headers.get('cache-control'), 'no-store')
  const { APP_PASSWORD_CREATE_DISABLED } = await import('../src/app-passwords.ts')
  assert.deepEqual(await blocked.json(), { error: 'AppPasswordCreateDisabled', message: APP_PASSWORD_CREATE_DISABLED })
  assert.deepEqual(await client.listAppPasswords(), { passwords: [] })
  const listed = await requestPassword('GET')
  assert.equal(listed.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await listed.json(), { passwords: [] })
  const forRevoke = await (await requestPassword('POST', 'Revoke via CLI test')).json()
  await client.revokeAppPassword(forRevoke.name)
  assert.deepEqual(await client.listAppPasswords(), { passwords: [] })
  // Boolean checks keep assertion diagnostics from revealing the generated passwords.
  for (const password of [created.password, forRevoke.password]) {
    assert.ok(!logs.join('\n').includes(password))
    assert.ok(!fs.readFileSync(path.join(process.env.LANGUID_HOME!, 'state.json'), 'utf8').includes(password))
  }

})
