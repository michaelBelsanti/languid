// Sign-in (`languid login`) and per-owner scoping, with a fake OAuth protocol standing in for the
// owner's PDS. Against the dev stack, since agents are real accounts.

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

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('oauthOrigin accepts only loopback or HTTPS on 443', async () => {
  const { oauthOrigin, clientMetadata } = await import('../src/oauth.ts')
  assert.deepEqual(oauthOrigin('http://localhost:2590'), { origin: 'http://127.0.0.1:2590', loopback: true })
  assert.deepEqual(oauthOrigin('https://languid.ai/'), { origin: 'https://languid.ai', loopback: false })
  assert.ok('reason' in oauthOrigin('http://nimbus-host.example.ts.net:2590'))
  assert.ok('reason' in oauthOrigin('https://languid.ai:8443'))
  const loopbackId = new URL(clientMetadata('http://127.0.0.1:2590', true).client_id)
  assert.equal(loopbackId.origin + loopbackId.pathname, 'http://localhost/')
  assert.equal(loopbackId.searchParams.get('redirect_uri'), 'http://127.0.0.1:2590/oauth/callback')
  // An owner's sign-in: identity, plus creating and managing their own agent spaces. Nothing on their public repo.
  const { OAUTH_SCOPE, CLIENT_SCOPE } = await import('../src/oauth.ts')
  assert.equal(OAUTH_SCOPE, 'atproto space:ai.languid.space.agent?action=read_self&manage=create&manage=update&manage=delete space:ai.languid.space.agent?collection=ai.languid.tool.approval&action=create&action=update space:ai.languid.space.owner?skey=self&collection=ai.languid.owner.profile&action=read_self&action=create&action=update&manage=create&manage=update repo:ai.languid.owner.profile?action=delete')
  // The client may ask for more: what an account running as its own agent grants, and its error reports space.
  assert.equal(loopbackId.searchParams.get('scope'), CLIENT_SCOPE)
  assert.equal(clientMetadata('https://languid.ai', false).client_id, 'https://languid.ai/oauth/client-metadata.json')
})

test('with signing keys, a public service is a confidential client and publishes only the public halves', async () => {
  const { execFileSync } = await import('node:child_process')
  const { clientMetadata, oauthKeysFromEnv, atprotoProtocol } = await import('../src/oauth.ts')
  const once = execFileSync(process.execPath, ['scripts/oauth-key.ts'], { input: '' }).toString()
  const twice = execFileSync(process.execPath, ['scripts/oauth-key.ts'], { input: once }).toString()
  const keys = oauthKeysFromEnv(twice)
  assert.equal(keys.length, 2, 'a new key goes first; the old one stays for the sign-ins made with it')
  assert.equal(keys[1].kid, oauthKeysFromEnv(once)[0].kid)
  assert.deepEqual(oauthKeysFromEnv(''), [])
  assert.throws(() => oauthKeysFromEnv('[{"kty":"EC"}]'))
  const m = clientMetadata('https://languid.ai', false, true)
  assert.equal(m.token_endpoint_auth_method, 'private_key_jwt')
  assert.equal((m as { jwks_uri?: string }).jwks_uri, 'https://languid.ai/oauth/jwks.json')
  assert.equal(clientMetadata('http://127.0.0.1:2590', true, true).token_endpoint_auth_method, 'none', 'a loopback client is always public')
  assert.equal(clientMetadata('https://languid.ai', false).token_endpoint_auth_method, 'none')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oauth-keys-'))
  try {
    const p = atprotoProtocol({ origin: 'https://languid.ai', loopback: false, dir, resolver: 'https://bsky.social', keys })
    const jwks = p.jwks!().keys
    assert.deepEqual(jwks.map((k) => k.kid), keys.map((k) => k.kid))
    assert.ok(jwks.every((k) => k.d === undefined && k.crv === 'P-256'), 'no private part is published')
    assert.equal((p.metadata() as { token_endpoint_auth_method: string }).token_endpoint_auth_method, 'private_key_jwt')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sign-in gives a session scoped to its owner', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oauth-'))
  process.env.LANGUID_MAX_AGENTS_PER_OWNER = '1'
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAccount, createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { LoginError } = await import('../src/oauth.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { NSID } = await import('../src/records.ts')
  const { register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `oa${sfx}.test`)
  const entry = await createAgent(state, `o${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }
  // Bob has an account of his own (here on the same PDS); the service holds no password for it.
  const bobAccount = await createAccount(pds, `ob${sfx}.test`)
  const bob = { handle: bobAccount.handle, did: bobAccount.did }
  const made: string[] = [bob.did]
  const mallory = { handle: 'mallory.test', did: 'did:plc:mallorymallorymallorym' }
  const fresh = loadState()
  fresh.allowedDids = [bob.did]
  saveState(fresh)

  // The fake PDS: "signs in" whoever the handle names and echoes the state back.
  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      handles.set(st, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const who = [alice, bob, mallory].find((p) => p.handle === handles.get(st))
      if (!who) throw new Error('unknown state')
      return { did: who.did, handle: who.handle, state: st }
    },
    // Stands in for bob's OAuth session: calls made as bob on his PDS.
    act: async (did: string) => {
      if (did !== bob.did || lapsed) throw new LoginError(401, 'your sign-in with your atproto account has lapsed; sign in again with: languid login')
      const s = await Session.login(pds, bobAccount.did, bobAccount.password)
      return (nsid: string, o?: any) => s.call(nsid, o)
    },
    forget: async (did: string) => void forgotten.push(did),
  }
  let lapsed = false
  const forgotten: string[] = []

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...made, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const post = async (p: string, body: unknown) => {
    const r = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as any }
  }
  const decide = (flow: string, cookie: string, origin: string | undefined, decision = 'approve') =>
    fetch(`${url}/oauth/login/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...(origin ? { origin } : {}) },
      body: new URLSearchParams({ flow, decision }),
    })
  /** Everything the owner's browser does up to the confirmation page. */
  async function browse(started: any) {
    const first = await fetch(started.url, { redirect: 'manual' })
    assert.equal(first.status, 302)
    const cookie = first.headers.get('set-cookie')!.split(';')[0]
    assert.match(first.headers.get('set-cookie')!, /HttpOnly; SameSite=Lax/)
    const st = new URL(first.headers.get('location')!).searchParams.get('state')!
    return { cookie, st, flow: new URL(started.url).searchParams.get('flow')! }
  }
  async function signIn(who: { handle: string }) {
    const started = (await post('/oauth/login/start', { handle: who.handle })).body
    const b = await browse(started)
    const page = await fetch(`${url}/oauth/callback?state=${b.st}&code=x`, { headers: { cookie: b.cookie } })
    return { started, ...b, page, text: await page.text() }
  }

  // A bad handle is refused; nothing is signed in before the browser steps.
  assert.equal((await post('/oauth/login/start', { handle: 'not a handle' })).status, 400)
  const a = await signIn(alice)
  assert.equal(a.page.status, 200)
  assert.ok(a.text.includes(a.started.code), 'the confirmation page shows the code the terminal shows')
  // With no-referrer, browsers send "Origin: null" on the approval form, and approval would always fail.
  assert.equal(a.page.headers.get('referrer-policy'), 'same-origin')
  assert.equal((await post('/oauth/login/poll', { login: a.started.login, secret: a.started.secret })).body.status, 'pending')
  assert.equal((await post('/oauth/login/poll', { login: a.started.login, secret: 'wrong' })).status, 403)
  // Approval must come from the browser that signed in, on this origin.
  assert.equal((await decide(a.flow, 'languid_login=someone-else', url)).status, 403)
  assert.equal((await decide(a.flow, a.cookie, 'https://evil.example')).status, 403)
  assert.equal((await decide(a.flow, a.cookie, undefined)).status, 403)
  assert.equal((await post('/oauth/login/poll', { login: a.started.login, secret: a.started.secret })).body.status, 'pending')
  assert.equal((await decide(a.flow, a.cookie, url)).status, 200)
  const done = (await post('/oauth/login/poll', { login: a.started.login, secret: a.started.secret })).body
  assert.equal(done.status, 'done')
  assert.equal(done.did, alice.did)
  assert.match(done.token, /^lgs_/)
  // The token is handed over once, and only its hash is kept.
  assert.equal((await post('/oauth/login/poll', { login: a.started.login, secret: a.started.secret })).status, 404)
  assert.ok(!JSON.stringify(loadState()).includes(done.token))

  // A callback from a browser that didn't open the link is refused.
  const stray = (await post('/oauth/login/start', { handle: alice.handle })).body
  const strayBrowser = await browse(stray)
  // The first time, without the flow cookie, the callback loads itself again from this origin (iOS Safari holds the
  // cookie back on the cross-site return); with no cookie the second time either, it's refused.
  const bounce = await fetch(`${url}/oauth/callback?state=${strayBrowser.st}&code=x`)
  assert.equal(bounce.status, 200)
  const again = /content="0;url=([^"]+)"/.exec(await bounce.text())![1]!.replaceAll('&#38;', '&')
  assert.match(again, /^\/oauth\/callback\?state=.+&code=x&languid_retry=1$/)
  assert.equal((await fetch(`${url}${again}`)).status, 400)
  // A browser that does send its cookie on that second load signs in: the bounce loses nothing.
  const lateBrowser = await browse((await post('/oauth/login/start', { handle: alice.handle })).body)
  const late = await fetch(`${url}/oauth/callback?state=${lateBrowser.st}&code=x&languid_retry=1`, { headers: { cookie: lateBrowser.cookie } })
  assert.equal(late.status, 200)
  assert.ok((await late.text()).includes('code'), 'the retried callback reaches the confirmation page')

  // Someone not invited can't sign in, and their terminal is told why.
  const m = await signIn(mallory)
  assert.equal(m.page.status, 403)
  const refused = (await post('/oauth/login/poll', { login: m.started.login, secret: m.started.secret })).body
  assert.equal(refused.status, 'denied')
  assert.match(refused.message, /not invited/)

  // Denying in the browser ends it.
  const d = await signIn(bob)
  assert.equal((await decide(d.flow, d.cookie, url, 'deny')).status, 200)
  assert.equal((await post('/oauth/login/poll', { login: d.started.login, secret: d.started.secret })).body.status, 'denied')

  // Bob signs in. He sees his own (empty) world, not alice's.
  const b = await signIn(bob)
  await decide(b.flow, b.cookie, url)
  const bobToken = (await post('/oauth/login/poll', { login: b.started.login, secret: b.started.secret })).body.token
  const get = async (tok: string, nsid: string, params = '') => {
    const r = await fetch(`${url}/xrpc/${nsid}${params}`, { headers: { authorization: `Bearer ${tok}` } })
    return { status: r.status, body: (await r.json()) as any }
  }
  assert.deepEqual((await get(done.token, 'ai.languid.session.get')).body, { did: alice.did, handle: alice.handle, via: 'session', agents: [entry.name], agentHandles: { [entry.name]: entry.agent.handle }, agentLabels: { [entry.name]: entry.name } })
  assert.deepEqual((await get(bobToken, 'ai.languid.session.get')).body.agents, [])
  assert.equal((await get(token, 'ai.languid.session.get')).body.via, 'token')

  const aliceClient = new LanguidClient(url, done.token, entry.name)
  const bobClient = new LanguidClient(url, bobToken, entry.name)
  assert.equal((await aliceClient.describe()).did, entry.agent.did)
  await assert.rejects(bobClient.describe(), /AgentNotFound/)
  await assert.rejects(bobClient.createThread('x'), /AgentNotFound/)
  await assert.rejects(bobClient.listThreads(), /AgentNotFound/)
  await assert.rejects(bobClient.inviteComputer([entry.name]), /AgentNotFound/)
  const model = await fetch(`${url}/xrpc/ai.languid.model.stream`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bobToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agent: entry.name, thread: 'x' }),
  })
  assert.equal(model.status, 404)

  // Computers belong to whoever invited them.
  const invite = await aliceClient.inviteComputer([entry.name])
  await register(url, invite.code, 'box')
  assert.deepEqual((await aliceClient.listComputers()).map((x) => x.name), ['box'])
  assert.deepEqual(await bobClient.listComputers(), [])
  assert.deepEqual(await bobClient.removeComputer('box'), { removedFrom: 0, hadRunner: false })
  assert.ok(loadState().runners.box, "bob can't remove alice's computer")
  // Names are unique per owner: bob can have a "box" too, under another key, and alice's is untouched.
  const bobInvite = await bobClient.inviteComputer([])
  const bobBox = await register(url, bobInvite.code, 'box')
  assert.equal(bobBox.name, 'box')
  assert.deepEqual((await bobClient.listComputers()).map((x) => x.name), ['box'])
  assert.deepEqual((await aliceClient.listComputers()).map((x) => x.name), ['box'])
  const boxes = Object.entries(loadState().runners).filter(([, r]) => r.name === 'box')
  assert.equal(boxes.length, 2)
  assert.equal(loadState().runners.box.owner ?? alice.did, alice.did, "alice's box keeps its key")
  assert.deepEqual((await bobClient.removeComputer('box')).hadRunner, true)
  assert.ok(loadState().runners.box, "removing bob's box leaves alice's")
  assert.deepEqual((await aliceClient.describe()).computers, ['box'])

  // Bob creates an agent. Its space is his: the service makes it as him, through his sign-in.
  lapsed = true
  await assert.rejects(bobClient.createAgent({ name: `bb${sfx}` }), /OwnerSignInRequired/)
  lapsed = false
  await assert.rejects(bobClient.createAgent({ name: entry.name }), /AgentNameTaken/)
  await assert.rejects(bobClient.createAgent({ name: 'Not A Name' }), /AgentNotCreated/)
  const bobAgent = await bobClient.createAgent({ name: `bb${sfx}` })
  made.push(bobAgent.did)
  assert.equal(bobAgent.space, `at:space/${bob.did}/${NSID.spaceAgent}/bb${sfx}`)
  assert.equal(loadState().authorities, undefined, 'no authority account is made')
  assert.deepEqual((await get(bobToken, 'ai.languid.session.get')).body.agents, [`bb${sfx}`])
  const bobs = new LanguidClient(url, bobToken, `bb${sfx}`)
  assert.equal((await bobs.describe()).space, bobAgent.space)
  assert.ok(await bobs.createThread('hello'))
  await assert.rejects(new LanguidClient(url, done.token, `bb${sfx}`).describe(), /AgentNotFound/)
  const bobSession = await Session.login(pds, bobAccount.did, bobAccount.password)
  const members = await bobSession.call('com.atproto.memberspace.listMembers', { params: { space: bobAgent.space } })
  assert.deepEqual(members.members.map((x: any) => x.did).sort(), [bob.did, bobAgent.did].sort())
  await assert.rejects(bobClient.createAgent({ name: `bc${sfx}` }), /AgentLimit/)
  // The installation's own token creates agents for the installation owner, with no limit.
  const own = await new LanguidClient(url, token, '').createAgent({ name: `oc${sfx}` })
  made.push(own.did)
  assert.equal(own.space, `at:space/${alice.did}/${NSID.spaceAgent}/oc${sfx}`)

  // Signing out ends the session; the installation token can't be signed out.
  const out = await fetch(`${url}/xrpc/ai.languid.session.delete`, { method: 'POST', headers: { authorization: `Bearer ${bobToken}` }, body: '{}' })
  assert.equal(out.status, 200)
  assert.equal((await get(bobToken, 'ai.languid.session.get')).status, 401)
  assert.equal((await get(done.token, 'ai.languid.session.get')).status, 200)
  assert.deepEqual(forgotten, [bob.did], "bob's last session ended, so his grant is dropped")

  // An expired session is refused.
  const st = loadState()
  for (const s of Object.values(st.sessions!)) s.expiresAt = new Date(Date.now() - 1000).toISOString()
  saveState(st)
  assert.equal((await get(done.token, 'ai.languid.session.get')).status, 401)
})

test('a sign-in server error on the callback shows its own words', async () => {
  const { hostError } = await import('../src/oauth.ts')
  assert.equal(hostError(new URLSearchParams({ code: 'x', state: 'y' })), undefined)
  const msg = hostError(new URLSearchParams({ iss: 'https://bsky.social', state: 'x', error: 'invalid_scope', error_description: 'Unable to retrieve space declarations' }))
  assert.equal(msg, 'The sign-in at bsky.social ended with an error: “Unable to retrieve space declarations” (invalid_scope). Try again.')
  assert.match(hostError(new URLSearchParams({ error: 'server_error' }))!, /^The sign-in at your account's server ended with an error: server_error\./)
})

test('parseServer takes a host or an https URL and gives its origin', async () => {
  const { parseServer } = await import('../src/oauth.ts')
  assert.equal(parseServer('bsky.social'), 'https://bsky.social')
  assert.equal(parseServer(' https://pds.example.com/xrpc '), 'https://pds.example.com')
  for (const bad of ['', 'http://pds.example.com', 'localhost', 'https://u:p@pds.example.com', 'not a server', 42]) assert.throws(() => parseServer(bad), /Enter a server address/, String(bad))
  assert.equal(parseServer('http://127.0.0.1:2583', true), 'http://127.0.0.1:2583')
})
