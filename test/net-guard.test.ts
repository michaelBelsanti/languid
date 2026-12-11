// Outbound requests to hosts from outside (src/net-guard.ts): the address policy holds on the address the socket
// connects to, not on an earlier lookup, and on every redirect hop. DNS is stubbed, so nothing here needs the internet.

import assert from 'node:assert/strict'
import dns from 'node:dns'
import http from 'node:http'
import net from 'node:net'
import { mock, test } from 'node:test'
import { guardedFetch, isPrivateAddress } from '../src/atproto/identity.ts'
import { remoteXrpc } from '../src/groups.ts'
import { guardedLookup, safeFetch, UnsafeAddress } from '../src/net-guard.ts'
import { guardedWebGet } from '../src/web-search.ts'

type Answer = { address: string; family: number }[]

/** Stub dns.lookup: `answer` gives each name's addresses, called once per lookup. */
function stubDns(answer: (hostname: string, call: number) => Answer) {
  let calls = 0
  const m = mock.method(dns, 'lookup', (hostname: string, options: unknown, cb?: unknown) => {
    const done = (typeof options === 'function' ? options : cb) as (err: Error | null, a: Answer | string, f?: number) => void
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all
    // Address literals (servers listening here) resolve to themselves.
    const list = net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : answer(hostname, calls++)
    process.nextTick(() => (all ? done(null, list) : done(null, list[0].address, list[0].family)))
  })
  return { restore: () => m.mock.restore(), calls: () => calls }
}

async function server(handler: http.RequestListener): Promise<{ origin: string; hits: () => number; close: () => void }> {
  let hits = 0
  const s = http.createServer((req, res) => {
    hits++
    handler(req, res)
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return { origin: `http://127.0.0.1:${(s.address() as { port: number }).port}`, hits: () => hits, close: () => s.close() }
}

test('isPrivateAddress covers loopback, private, link-local, CGNAT, NAT64, unspecified, ULA and IPv4-mapped forms', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.254', '0.0.0.0', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1', '64:ff9b::808:808', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'not-an-ip']) {
    assert.equal(isPrivateAddress(a), true, a)
  }
  for (const a of ['8.8.8.8', '1.1.1.1', '100.128.0.1', '100.63.255.255', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(a), false, a)
  }
})

test('a name resolving to a private address is refused as the socket connects', async (t) => {
  const answers: Record<string, Answer> = {
    'loop.test': [{ address: '127.0.0.1', family: 4 }],
    'ten.test': [{ address: '10.0.0.7', family: 4 }],
    'meta.test': [{ address: '169.254.169.254', family: 4 }],
    'six.test': [{ address: '::1', family: 6 }],
    'mapped.test': [{ address: '::ffff:127.0.0.1', family: 6 }],
    // One bad address among good ones is enough to refuse.
    'mixed.test': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }],
  }
  const d = stubDns((h) => answers[h] ?? [{ address: '93.184.216.34', family: 4 }])
  t.after(d.restore)
  for (const host of Object.keys(answers)) {
    await assert.rejects(safeFetch(`https://${host}/x`), (e: unknown) => e instanceof UnsafeAddress && /private address/.test(e.message), host)
    await assert.rejects(guardedFetch(`https://${host}/xrpc/x`, []), /private address/, `identity: ${host}`)
    await assert.rejects(remoteXrpc(`https://${host}`, 'com.atproto.server.describeServer', { trusted: [] }), /private address/, `groups: ${host}`)
    await assert.rejects(guardedWebGet(`http://${host}/`), /private address/, `web fetch: ${host}`)
  }
})

test('a lookup that passed earlier does not let the connection through: it looks up and checks again (rebinding)', async (t) => {
  // Public for the first lookup, loopback after: a check before the fetch would have seen only the public one.
  const d = stubDns((_h, call) => (call === 0 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]))
  t.after(d.restore)
  await new Promise<void>((resolve, reject) => dns.lookup('rebind.test', { all: true }, (err) => (err ? reject(err) : resolve())))
  await assert.rejects(guardedFetch('https://rebind.test/.well-known/did.json', []), /refusing rebind\.test: it resolves to a private address/)
  assert.ok(d.calls() >= 2)
})

test('the lookup hands the socket exactly the addresses it checked', async (t) => {
  const d = stubDns(() => [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }])
  t.after(d.restore)
  const lookup = guardedLookup()
  const one = await new Promise<[string, number | undefined]>((resolve, reject) => lookup('pub.test', {}, (err, a, f) => (err ? reject(err) : resolve([a as string, f]))))
  assert.deepEqual(one, ['93.184.216.34', 4])
  const all = await new Promise<unknown>((resolve, reject) => lookup('pub.test', { all: true }, (err, a) => (err ? reject(err) : resolve(a))))
  assert.deepEqual(all, [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }])
})

test('address literals are refused without a lookup, and only https by default', async () => {
  for (const u of ['https://127.0.0.1/', 'https://10.0.0.1/', 'https://169.254.169.254/latest/meta-data/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fd00::1]/', 'https://[fe80::1]/', 'https://0.0.0.0/', 'https://100.100.100.100/']) {
    await assert.rejects(safeFetch(u), /private address/, u)
  }
  await assert.rejects(safeFetch('http://example.com/'), /only https/)
  await assert.rejects(safeFetch('https://user:pw@example.com/'), /user name or password/)
})

test('a redirect to a private address is refused on that hop; trusted origins still work', async (t) => {
  const d = stubDns((h) => (h === 'inside.test' ? [{ address: '10.0.0.5', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]))
  t.after(d.restore)
  const target = await server((_req, res) => res.end('secret'))
  t.after(target.close)
  const hop = await server((req, res) => {
    const to = new URL(req.url ?? '/', 'http://x').searchParams.get('to') ?? '/'
    if (to === 'ok') return res.end('hello')
    res.writeHead(302, { location: to })
    res.end()
  })
  t.after(hop.close)
  const trusted = [hop.origin]

  // The configured origin itself is let through.
  const ok = await safeFetch(`${hop.origin}/?to=ok`, { trusted })
  assert.equal(ok.status, 200)
  assert.equal(await ok.text(), 'hello')
  // Same-origin redirects on a trusted origin are followed.
  const same = await safeFetch(`${hop.origin}/?to=${encodeURIComponent('/?to=ok')}`, { trusted, redirect: 'follow' })
  assert.equal(await same.text(), 'hello')

  // Off the trusted origin, every hop is checked again: a name, a literal, a mapped literal, the metadata address.
  const http127 = target.origin
  for (const to of ['https://inside.test/admin', `${http127}/`, `https://[::ffff:127.0.0.1]:${new URL(http127).port}/`, 'https://169.254.169.254/latest/meta-data/']) {
    await assert.rejects(safeFetch(`${hop.origin}/?to=${encodeURIComponent(to)}`, { trusted, redirect: 'follow' }), /private address|only https/, to)
  }
  assert.equal(target.hits(), 0, 'no redirect reached the private server')

  // Without 'follow', the 3xx comes back as it is.
  const manual = await safeFetch(`${hop.origin}/?to=${encodeURIComponent('https://inside.test/')}`, { trusted })
  assert.equal(manual.status, 302)
  assert.equal(manual.headers.get('location'), 'https://inside.test/')

  // Too many hops.
  const loop = await server((_req, res) => {
    res.writeHead(302, { location: '/' })
    res.end()
  })
  t.after(loop.close)
  await assert.rejects(safeFetch(loop.origin, { trusted: [loop.origin], redirect: 'follow', maxRedirects: 3 }), /more than 3 redirects/)
})

test('local and cloud-private names are refused by name, before any lookup', async (t) => {
  const dnsStub = stubDns(() => [{ address: '93.184.216.34', family: 4 }])
  t.after(dnsStub.restore)
  for (const host of ['localhost', 'a.localhost', 'metadata.google.internal', 'languid-pds.internal', 'languid-pds.flycast', 'printer.local', 'metadata', 'router.home.arpa']) {
    await assert.rejects(safeFetch(`https://${host}/x`), (e: unknown) => e instanceof UnsafeAddress && /local name/.test((e as Error).message), host)
  }
  assert.equal(dnsStub.calls(), 0)
})

test('the OAuth client fetch: private names, literals and redirect hops are refused; trusted origins go through', async (t) => {
  const { oauthFetch } = await import('../src/oauth.ts')
  const dnsStub = stubDns((h) => (h === 'evil.example' ? [{ address: '10.0.0.7', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]))
  t.after(dnsStub.restore)
  const inside = await server((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
  t.after(inside.close)
  const bounce = await server((_req, res) => res.writeHead(302, { location: `${inside.origin}/secret` }).end())
  t.after(bounce.close)
  const f = oauthFetch([bounce.origin])
  // A PDS or authorization server named by someone's DID document, resolving to a private address.
  await assert.rejects(f('https://evil.example/.well-known/oauth-protected-resource', { redirect: 'manual' }))
  await assert.rejects(f('https://169.254.169.254/latest/meta-data/', { redirect: 'manual' }))
  await assert.rejects(f('https://[::ffff:7f00:1]/', { redirect: 'manual' }))
  // A trusted origin answers; its redirect is handed back, not followed to the private address.
  const hitsBefore = inside.hits()
  const r = await f(`${bounce.origin}/go`, { redirect: 'follow' })
  assert.equal(r.status, 302)
  assert.equal(inside.hits(), hitsBefore, 'the private address was never reached')
  const direct = await oauthFetch([inside.origin])(`${inside.origin}/ok`)
  assert.deepEqual(await direct.json(), { ok: true })
})
