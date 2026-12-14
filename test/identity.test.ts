// Resolving other accounts for xrpc network reads. Uses the real PLC directory and bsky.app's PDS,
// so it skips without internet.

import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'

const online = await fetch('https://plc.directory/_health', { signal: AbortSignal.timeout(5000) }).then((r) => r.ok).catch(() => false)
const BSKY = 'did:plc:z72i7hdynmk6r22z27h6tvur'

test('a private PLC that lacks a DID falls back to plc.directory', { skip: !online && 'plc.directory unreachable' }, async (t) => {
  // Stands in for a dev stack: its PDS knows no outside accounts, its PLC no outside DIDs.
  const seen: string[] = []
  const stub = http.createServer((req, res) => {
    seen.push(req.url ?? '')
    res.writeHead(req.url?.startsWith('/xrpc/') ? 400 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'NotFound', message: `DID not registered: ${req.url}` }))
  })
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r))
  const local = `http://127.0.0.1:${(stub.address() as any).port}`
  process.env.LANGUID_PLC = local
  t.after(() => {
    delete process.env.LANGUID_PLC
    stub.close()
  })
  const { guardedFetch, resolveRepo, xrpcUrl } = await import('../src/atproto/identity.ts')

  const { did, pds } = await resolveRepo(BSKY, local)
  assert.equal(did, BSKY)
  assert.ok(seen.includes(`/${BSKY}`), 'the configured PLC is asked first')
  assert.match(pds, /^https:\/\//)

  // The resolved PDS is public, so the guard lets the read through.
  const profile = await guardedFetch(xrpcUrl(pds, 'com.atproto.repo.getRecord', { repo: did, collection: 'app.bsky.actor.profile', rkey: 'self' }), [local])
  assert.equal(profile.value.$type, 'app.bsky.actor.profile')

  await assert.rejects(resolveRepo('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', local), /plc\.directory cannot resolve/)
  await assert.rejects(resolveRepo('did:plc:../../etc', local), /not a handle or DID|malformed/)
})

test('isPrivateAddress and guardedFetch block IPv4-mapped IPv6 hex forms and reserved IPv6 ranges', async () => {
  const { guardedFetch, isPrivateAddress } = await import('../src/atproto/identity.ts')

  const blocked = [
    // IPv4-mapped IPv6 in dotted-quad and hex forms (compressed, expanded, uppercase)
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:7f00:0001',
    '::FFFF:7F00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '0000:0000:0000:0000:0000:ffff:127.0.0.1',
    '::ffff:a00:1', // 10.0.0.1
    '::ffff:a9fe:a9fe', // 169.254.169.254
    '::ffff:6440:1', // 100.64.0.1 (tailnet/CGNAT)
    '::ffff:c0a8:101', // 192.168.1.1
    '::ffff:0:0', // 0.0.0.0
    // Additional reserved/translation IPv6 prefixes
    '::127.0.0.1', // ::/96 IPv4-compatible
    '::7f00:1', // ::/96
    '::ffff:0:0:1', // ::ffff:0:0:0/96 IPv4-translated
    'fec0::1', // fec0::/10 deprecated site-local
    '64:ff9b:1::7f00:1', // 64:ff9b:1::/48 local-use NAT64
    '2002:7f00:0001::1', // 2002::/16 6to4
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', // 2001::/32 Teredo
  ]
  for (const addr of blocked) assert.equal(isPrivateAddress(addr), true, `expected ${addr} to be blocked`)

  const allowed = ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '::ffff:1.1.1.1', '::ffff:101:101', '2001:4860:4860::8888']
  for (const addr of allowed) assert.equal(isPrivateAddress(addr), false, `expected ${addr} to be allowed`)

  for (const url of [
    'https://[::ffff:127.0.0.1]/x',
    'https://[::ffff:7f00:1]/x',
    'https://[::ffff:169.254.169.254]/latest/meta-data/',
    'https://[::127.0.0.1]/x',
    'https://[fec0::1]/x',
    'https://[64:ff9b:1::1]/x',
    'https://[2002:7f00:1::1]/x',
  ]) {
    await assert.rejects(guardedFetch(url, []), /private address/, url)
  }
})

test('did:web rejects hosts with delimiters, ports, paths, whitespace, or invalid percent-encoding', async () => {
  const { resolveRepo } = await import('../src/atproto/identity.ts')
  // Local PDS is unreachable so resolveRepo falls through to didDocument().
  const local = 'http://127.0.0.1:1'

  const badDids = [
    'did:web:example.com%3Ffoo', // ?
    'did:web:example.com%23frag', // #
    'did:web:attacker.com%40victim.com', // @
    'did:web:example.com%5Cpath', // \
    'did:web:example.com%20extra', // whitespace
    'did:web:example.com%3A8080', // encoded port
    'did:web:example.com%2Fpath', // encoded path
    'did:web:example.com:user:alice', // path segments
    'did:web:localhost', // no dot / not a HANDLE
    'did:web:127.0.0.1', // IP literal, not a HANDLE
    'did:web:example.com%ZZ', // malformed percent-encoding
  ]
  for (const did of badDids) {
    await assert.rejects(resolveRepo(did, local), /invalid or unsupported did:web host|malformed did:web/, did)
  }
})

test("a handle the service's PDS doesn't know resolves through its own DNS or well-known file", { skip: !online && 'plc.directory unreachable' }, async (t) => {
  // As pds.languid.ai answers for a *.languid.ai handle hosted on another PDS (2026-12-14): HandleNotFound.
  const stub = http.createServer((_req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'HandleNotFound', message: 'Unable to resolve handle' }))
  })
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r))
  t.after(() => stub.close())
  const local = `http://127.0.0.1:${(stub.address() as { port: number }).port}`
  const { handleDid } = await import('../src/atproto/identity.ts')
  const { handleResolverFor } = await import('../src/oauth.ts')
  assert.equal(await handleDid('bsky.app', local), BSKY)
  assert.equal(await handleDid('BSKY.app', local), BSKY)
  assert.equal(await handleResolverFor(local).resolve('bsky.app'), BSKY)
  assert.equal(await handleDid('nobody-here-7f3k.languid.ai', local), null)
  assert.equal(await handleDid('not a handle', local), null)
})
