// Rate limits: the limiter itself, and the service applying it. Needs no dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { hostOrTailnet, isLoopback, RateLimiter } from '../src/limits.ts'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

const fakeReq = (remoteAddress: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress }, headers }) as any

test('buckets allow a burst, then refill at their rate', () => {
  let t = 0
  const l = new RateLimiter({ buckets: { signIn: { burst: 3, perMinute: 6 } } }, () => t)
  assert.deepEqual([l.take('signIn', 'a'), l.take('signIn', 'a'), l.take('signIn', 'a')], [0, 0, 0])
  assert.equal(l.take('signIn', 'a'), 10, 'one request every 10s at 6/min')
  assert.equal(l.take('signIn', 'b'), 0, 'other keys have their own bucket')
  t += 5_000
  assert.equal(l.wait('signIn', 'a'), 5)
  t += 5_000
  assert.equal(l.wait('signIn', 'a'), 0, 'wait does not take')
  assert.equal(l.take('signIn', 'a'), 0)
  assert.equal(l.take('signIn', 'a'), 10)
  t += 3_600_000
  assert.deepEqual([l.take('signIn', 'a'), l.take('signIn', 'a'), l.take('signIn', 'a'), l.take('signIn', 'a')], [0, 0, 0, 10], 'refills only up to the burst')
  l.close()
})

test('client keys: addresses, mapped IPv4, IPv6 by /64, and a proxy header only when configured', () => {
  const l = new RateLimiter()
  assert.equal(l.client(fakeReq('203.0.113.7')), '203.0.113.7')
  assert.equal(l.client(fakeReq('::ffff:203.0.113.7')), '203.0.113.7')
  assert.equal(l.client(fakeReq('2001:db8:aa:bb:1:2:3:4')), '2001:db8:aa:bb::/64')
  assert.equal(l.client(fakeReq('2001:db8:aa:bb::99')), '2001:db8:aa:bb::/64')
  assert.equal(l.client(fakeReq('2001:0DB8::1')), '2001:db8:0:0::/64')
  assert.equal(l.client(fakeReq('::1')), '0:0:0:0::/64')
  // Without a configured header, whatever the client sends is ignored.
  assert.equal(l.client(fakeReq('10.0.0.1', { 'fly-client-ip': '198.51.100.1' })), '10.0.0.1')
  l.close()
  const behind = new RateLimiter({ clientIpHeader: 'Fly-Client-IP' })
  assert.equal(behind.client(fakeReq('10.0.0.1', { 'fly-client-ip': '198.51.100.1' })), '198.51.100.1')
  assert.equal(behind.client(fakeReq('10.0.0.1', { 'fly-client-ip': 'not-an-ip' })), '10.0.0.1')
  assert.equal(behind.client(fakeReq('10.0.0.1')), '10.0.0.1')
  behind.close()
  const xff = new RateLimiter({ clientIpHeader: 'x-forwarded-for' })
  // Rightmost entry is the proxy-appended client IP; a spoofed leftmost entry cannot bypass limits.
  assert.equal(xff.client(fakeReq('10.0.0.1', { 'x-forwarded-for': '198.51.100.2, 10.0.0.9' })), '10.0.0.9')
  assert.equal(xff.client(fakeReq('10.0.0.1', { 'x-forwarded-for': '1.2.3.4, 2001:db8:aa:bb::7' })), '2001:db8:aa:bb::/64')
  assert.equal(xff.client(fakeReq('10.0.0.1', { 'x-forwarded-for': '198.51.100.2, bogus' })), '10.0.0.1')
  xff.close()
})

test('concurrent model streams are capped per owner', () => {
  const l = new RateLimiter({ modelStreams: 2 })
  const a = l.startStream('alice')
  const b = l.startStream('alice')
  assert.ok(a && b)
  assert.equal(l.startStream('alice'), false)
  assert.ok(l.startStream('bob'), 'per owner')
  a()
  a() // ending twice frees one slot, not two
  const c = l.startStream('alice')
  assert.ok(c)
  assert.equal(l.startStream('alice'), false)
  l.close()
})

test('helpers wait in line for a stream, first come first served', async () => {
  const l = new RateLimiter({ modelStreams: 1 })
  const first = l.startStream('o')
  assert.ok(first)
  const order: string[] = []
  const a = l.waitStream('o').then((end) => (order.push('a'), end))
  const gone = new AbortController()
  const b = l.waitStream('o', gone.signal)
  const c = l.waitStream('o').then((end) => (order.push('c'), end))
  assert.equal(l.waiting('o'), 3)
  assert.equal(l.startStream('o'), false, 'a chat can\'t jump the line')
  gone.abort()
  assert.equal(await b, false, 'a stopped waiter gives up')
  assert.equal(l.waiting('o'), 2)
  ;(first as () => void)()
  const endA = await a
  assert.ok(endA, 'the freed stream goes to the longest waiter')
  assert.equal(l.startStream('o'), false, 'and stays taken')
  ;(endA as () => void)()
  ;((await c) as () => void)()
  assert.deepEqual(order, ['a', 'c'])
  assert.equal(l.waiting('o'), 0)
  const again = l.startStream('o')
  assert.ok(again, 'all given back')
  ;(again as () => void)()
})

test('the service applies the limits', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-limits-'))
  const { saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  saveState({ pds: 'http://127.0.0.1:9', owner: { ...alice, password: 'unused' }, agents: {}, runners: {} } as any)
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (_handle: string, st: string) => new URL(`https://pds.invalid/oauth/authorize?state=${st}`),
    callback: async () => ({ did: alice.did, state: null }),
    act: async () => {
      throw new Error('unused')
    },
    forget: async () => {},
  }
  const token = 'install-token'
  const services: { close(): Promise<void> }[] = []
  t.after(async () => {
    for (const s of services) await s.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  async function service(limits: any) {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const svc = createService({ host: '127.0.0.1', port, token, url, oauth, limits })
    await svc.listen()
    services.push(svc)
    return url
  }
  const one = { burst: 1, perMinute: 1 }
  const two = { burst: 2, perMinute: 1 }

  // Starting sign-ins, CLI and browser, share one bucket per address; client metadata isn't limited.
  {
    const url = await service({ buckets: { signIn: two } })
    const start = () => fetch(`${url}/oauth/login/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: 'alice.test' }) })
    assert.equal((await start()).status, 200)
    assert.equal((await start()).status, 200)
    const refused = await start()
    assert.equal(refused.status, 429)
    assert.equal(refused.headers.get('retry-after'), '60')
    assert.equal(((await refused.json()) as any).error, 'RateLimitExceeded')
    const web = await fetch(`${url}/oauth/web/start`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
      body: new URLSearchParams({ handle: 'alice.test' }),
    })
    assert.equal(web.status, 429)
    assert.match(await web.text(), /role="alert">Too many sign-in attempts from this address; try again in \d+s/)
    for (let i = 0; i < 5; i++) assert.equal((await fetch(`${url}/oauth/client-metadata.json`)).status, 200)
  }

  // The landing page.
  {
    const url = await service({ buckets: { pages: two } })
    assert.equal((await fetch(url)).status, 200)
    assert.equal((await fetch(url)).status, 200)
    const slow = await fetch(url)
    assert.equal(slow.status, 429)
    assert.match(await slow.text(), /Too many requests from this address/)
    for (let i = 0; i < 5; i++) assert.equal((await fetch(`${url}/favicon.svg`)).status, 200, 'files held in memory are never limited')
  }

  // Wrong tokens: after the burst, the address gets nothing at all for a while. Missing tokens don't count.
  {
    const url = await service({ buckets: { authFailures: two } })
    for (let i = 0; i < 5; i++) assert.equal((await fetch(`${url}/favicon.ico`)).status, 401)
    const wrong = () => fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: 'Bearer nope' } })
    assert.equal((await wrong()).status, 401)
    const runner = await fetch(`${url}/xrpc/ai.languid.runner.poll`, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' })
    assert.equal(runner.status, 401, 'a wrong runner token counts too')
    assert.equal((await wrong()).status, 429)
    assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${token}` } })).status, 429)
    assert.equal((await fetch(url)).status, 429)
    assert.equal((await fetch(`${url}/xrpc/_health`)).status, 200, 'health checks are never limited')
  }

  // Per owner: every call, and a tighter bucket for model calls and runs.
  {
    const url = await service({ buckets: { owner: { burst: 3, perMinute: 1 }, model: one } })
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    const model = () => fetch(`${url}/xrpc/ai.languid.model.stream`, { method: 'POST', headers: auth, body: '{}' })
    assert.notEqual((await model()).status, 429)
    const refused = await model()
    assert.equal(refused.status, 429)
    assert.ok(Number(refused.headers.get('retry-after')) > 0)
    assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: auth })).status, 200)
    assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: auth })).status, 429)
  }

  // Creating agents: each is a permanent account and DID, via both XRPC and POST /agents/new.
  {
    const url = await service({ buckets: { createAgent: one } })
    const create = () => fetch(`${url}/xrpc/ai.languid.agent.create`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })
    assert.equal((await create()).status, 400)
    assert.equal((await create()).status, 429)
  }
  {
    const { hashToken } = await import('../src/hub.ts')
    const { loadState } = await import('../src/state.ts')
    const webToken = `lgs_${'w'.repeat(43)}`
    const st = loadState()
    st.sessions = { [hashToken(webToken)]: { did: alice.did, handle: alice.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } }
    saveState(st)
    const url = await service({ buckets: { createAgent: one } })
    const postNew = (name: string) =>
      fetch(`${url}/agents/new`, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: `languid_session=${webToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ name }),
      })
    // First attempt consumes the single createAgent token (and fails inside createAgent/PDS).
    assert.equal((await postNew('first-try')).status, 303)
    // Second attempt is rate-limited inside makeAgent.
    const limited = await postNew('second-try')
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get('retry-after')) > 0)
  }

  // Computer registration.
  {
    const url = await service({ buckets: { register: one } })
    const register = () => fetch(`${url}/xrpc/ai.languid.computer.register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'guess', name: 'box' }) })
    assert.equal((await register()).status, 403)
    assert.equal((await register()).status, 429)
  }

  // Off.
  {
    const url = await service(false)
    for (let i = 0; i < 15; i++) assert.equal((await fetch(`${url}/oauth/login/start`, { method: 'POST', body: '{"handle":"alice.test"}' })).status, 200)
  }
})

test('host and tailnet addresses', () => {
  for (const a of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '100.64.0.1', '100.127.255.255', '::ffff:100.100.1.1', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12:4843:cd96:625b:e016']) {
    assert.ok(hostOrTailnet(a), a)
  }
  for (const a of [undefined, '', '100.63.255.255', '100.128.0.1', '10.0.0.1', '172.19.0.2', '203.0.113.7', 'fdaa::1', 'fd7a:115c:a1e1::1', '::', 'not an ip']) {
    assert.ok(!hostOrTailnet(a), String(a))
  }
  for (const a of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) assert.ok(isLoopback(a), a)
  for (const a of [undefined, '', '100.64.0.1', '::ffff:100.100.1.1', 'fd7a:115c:a1e0::1', 'fdaa::1', '10.0.0.1', 'not an ip']) {
    assert.ok(!isLoopback(a), String(a))
  }
})

test('on a public service, the installation token works only from this host (and the tailnet with --tailnet)', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-token-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  saveState({ pds: 'http://127.0.0.1:9', owner: { ...alice, password: 'unused' }, agents: {}, runners: {} } as any)
  const cliToken = `lgs_${'b'.repeat(43)}`
  const st = loadState()
  st.sessions = { [hashToken(cliToken)]: { did: alice.did, handle: alice.handle, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  saveState(st)
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async () => new URL('https://pds.invalid/'),
    callback: async () => ({ did: alice.did, state: null }),
    act: async () => {
      throw new Error('unused')
    },
    forget: async () => {},
  }
  const token = 'install-token'
  const services: { close(): Promise<void> }[] = []
  t.after(async () => {
    for (const s of services) await s.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  async function service(url: string, tailnet = false) {
    const port = await freePort()
    const svc = createService({ host: '127.0.0.1', port, token, url, tailnet, oauth, limits: { clientIpHeader: 'fly-client-ip' } })
    await svc.listen()
    services.push(svc)
    return `http://127.0.0.1:${port}`
  }
  const whoami = async (base: string, bearer: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${bearer}`, ...headers } })
    return { status: r.status, body: (await r.json()) as any }
  }

  // Public: from this host it works; through the proxy it doesn't, whatever address the header claims.
  const pub = await service('https://languid.example')
  assert.equal((await whoami(pub, token)).body.via, 'token')
  const proxied = await whoami(pub, token, { 'fly-client-ip': '198.51.100.1' })
  assert.equal(proxied.status, 401)
  assert.match(proxied.body.message, /works only from this service's host; sign in/)
  const pubTailnet = await service('https://languid.example', true)
  assert.match((await whoami(pubTailnet, token, { 'fly-client-ip': '198.51.100.1' })).body.message, /works only from this service's host or its tailnet/)
  assert.equal((await whoami(pub, token, { 'fly-client-ip': '100.64.0.1' })).status, 401)
  // Signed-in owners are unaffected.
  assert.equal((await whoami(pub, cliToken, { 'fly-client-ip': '198.51.100.1' })).body.via, 'session')

  // Not public (loopback, or no sign-in): the token works as before, from anywhere.
  const local = await service('http://127.0.0.1:2590')
  assert.equal((await whoami(local, token, { 'fly-client-ip': '198.51.100.1' })).body.via, 'token')
  const tailnetOnly = await service('http://nimbus-host.example.ts.net:2590')
  assert.equal((await whoami(tailnetOnly, token, { 'fly-client-ip': '198.51.100.1' })).body.via, 'token')
})
