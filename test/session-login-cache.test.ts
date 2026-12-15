// Session.reuse reuses a recent login for the same account and password (src/atproto/xrpc.ts), against a fake PDS
// that counts createSession calls: never across accounts or passwords, and never after the password is set or a
// refresh is refused. Session.login never reuses, and only src/manager.ts, acting as accounts whose passwords only
// Languid holds, may call reuse: every sign-in and credential check goes to the PDS.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { forgetLogins, Session } from '../src/atproto/xrpc.ts'

type Account = { did: string; password: string }

async function fakePds(t: { after: (fn: () => unknown) => void }, accounts: Record<string, Account>) {
  const seen = { createSession: 0, refreshSession: 0 }
  let refusing = false
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const send = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    if (req.url?.startsWith('/xrpc/com.atproto.server.createSession')) {
      seen.createSession++
      const a = accounts[body.identifier]
      if (!a || a.password !== body.password) return send(401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' })
      return send(200, { did: a.did, handle: body.identifier, accessJwt: `access-${a.did}-${seen.createSession}`, refreshJwt: `refresh-${a.did}-${seen.createSession}` })
    }
    if (req.url?.startsWith('/xrpc/com.atproto.server.refreshSession')) {
      seen.refreshSession++
      return refusing ? send(400, { error: 'ExpiredToken', message: 'Token has been revoked' }) : send(200, { did: 'x', handle: 'x', accessJwt: 'a2', refreshJwt: 'r2' })
    }
    if (req.url?.startsWith('/xrpc/com.example.whoami')) return send(401, { error: 'ExpiredToken' })
    send(404, { error: 'NotFound' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => server.close(r)))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, refuse: () => (refusing = true) }
}

test('a recent login is reused for the same account and password, and only for them', async (t) => {
  const accounts = { 'alice.test': { did: 'did:plc:alice', password: 'pw-a' }, 'bob.test': { did: 'did:plc:bob', password: 'pw-b' } }
  const pds = await fakePds(t, accounts)
  const a1 = await Session.reuse(pds.url, 'alice.test', 'pw-a')
  const a2 = await Session.reuse(pds.url, 'alice.test', 'pw-a')
  assert.equal(pds.seen.createSession, 1, 'the second login is the first one reused')
  assert.equal(a2.data.accessJwt, a1.data.accessJwt)
  assert.notEqual(a1.data, a2.data, 'each Session has its own copy of the tokens')

  // Two owners never share one: another account is its own login.
  const b = await Session.reuse(pds.url, 'bob.test', 'pw-b')
  assert.equal(pds.seen.createSession, 2)
  assert.equal(b.did, 'did:plc:bob')
  assert.equal(a1.did, 'did:plc:alice')

  // Another password is another key: a wrong one is asked of the PDS (and refused), never answered from memory.
  await assert.rejects(Session.reuse(pds.url, 'alice.test', 'wrong'), /Invalid identifier or password/)
  assert.equal(pds.seen.createSession, 3)
  // A failed login isn't kept: trying again asks again.
  await assert.rejects(Session.reuse(pds.url, 'alice.test', 'wrong'))
  assert.equal(pds.seen.createSession, 4)
})

test('after a password is set or reset, the old password is never answered from memory', async (t) => {
  const accounts = { 'carol.test': { did: 'did:plc:carol', password: 'old' } }
  const pds = await fakePds(t, accounts)
  await Session.reuse(pds.url, 'carol.test', 'old')
  // setAccountPassword (an owner's reset) calls forgetLogins for the account.
  accounts['carol.test'].password = 'new'
  forgetLogins('did:plc:carol')
  await assert.rejects(Session.reuse(pds.url, 'carol.test', 'old'), /Invalid identifier or password/, 'the old password reaches the PDS, which refuses it')
  const fresh = await Session.reuse(pds.url, 'carol.test', 'new')
  assert.equal(fresh.did, 'did:plc:carol')
  assert.equal(pds.seen.createSession, 3)
})

test('a session whose refresh is refused is forgotten: the next login asks the PDS', async (t) => {
  const pds = await fakePds(t, { 'dave.test': { did: 'did:plc:dave', password: 'pw-d' } })
  const s = await Session.reuse(pds.url, 'dave.test', 'pw-d')
  pds.refuse()
  await assert.rejects(s.call('com.example.whoami'), /ExpiredToken/)
  assert.equal(pds.seen.refreshSession, 1)
  await Session.reuse(pds.url, 'dave.test', 'pw-d')
  assert.equal(pds.seen.createSession, 2, 'not reused after the refusal')
})

test('login never reuses: every sign-in and credential check reaches the PDS', async (t) => {
  const pds = await fakePds(t, { 'erin.test': { did: 'did:plc:erin', password: 'pw-e' } })
  await Session.reuse(pds.url, 'erin.test', 'pw-e')
  await Session.login(pds.url, 'erin.test', 'pw-e')
  await Session.login(pds.url, 'erin.test', 'pw-e')
  assert.equal(pds.seen.createSession, 3)
})

test('only src/manager.ts calls Session.reuse; sign-in routes and credential checks call login', () => {
  const src = path.join(import.meta.dirname, '..', 'src')
  const callers = (fs.readdirSync(src, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && f !== path.join('atproto', 'xrpc.ts') && /\bSession\.reuse\(/.test(fs.readFileSync(path.join(src, f), 'utf8')))
  assert.deepEqual(callers, ['manager.ts'])
  // The owner's password sign-in in manager.ts (signIn) checks a credential a person typed: it logs in.
  const manager = fs.readFileSync(path.join(src, 'manager.ts'), 'utf8')
  assert.match(manager, /session = await Session\.login\(state\.pds, did, password\)/)
})
