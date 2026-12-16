// Profile pictures served from this service (src/avatars.ts, src/routes/avatars.ts): looked up on the account's
// PDS, kept on disk across restarts, served with long cache headers, 304s, and a transparent image when there's none.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { METHODS, type MethodContext } from '../src/methods.ts'
import { Avatars, imageType } from '../src/avatars.ts'
import { AVATAR_CACHE, AVATAR_IMMUTABLE, avatarPathDid, avatarRoutes } from '../src/routes/avatars.ts'
import type { PageCtx } from '../src/routes/ctx.ts'

const DID = 'did:plc:abcdefghijklmnopqrstuvwx'
const NOPIC = 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz'
const CID = 'bafkreia6dexf3tujhdxtbxqcek33nt6wcpfqboaxrzise27m53ttjsepym'
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])

/** A PDS with DID's profile (avatar CID) and NOPIC's (no avatar); counts blob fetches. */
async function fakePds(o: { blob?: Buffer; picture?: () => boolean } = {}) {
  const hits = { blob: 0, record: 0 }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (u.pathname === '/xrpc/com.atproto.repo.describeRepo') return json(200, { did: u.searchParams.get('repo') })
    if (u.pathname === '/xrpc/com.atproto.repo.getRecord') {
      hits.record++
      const repo = u.searchParams.get('repo')
      if (repo === DID && o.picture && !o.picture()) return json(200, { value: {} })
      if (repo === DID) return json(200, { uri: 'x', cid: 'y', value: { $type: 'app.bsky.actor.profile', avatar: { $type: 'blob', ref: { $link: CID }, mimeType: 'image/png', size: PNG.length } } })
      if (repo === NOPIC) return json(200, { uri: 'x', cid: 'y', value: { $type: 'app.bsky.actor.profile', displayName: 'No pic' } })
      return json(400, { error: 'RecordNotFound', message: 'no record' })
    }
    if (u.pathname === '/xrpc/com.atproto.sync.getBlob' && u.searchParams.get('cid') === CID) {
      hits.blob++
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      return res.end(o.blob ?? PNG)
    }
    json(404, { error: 'NotFound' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, hits, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'languid-avatars-'))

/** The route behind a real HTTP server; `signedIn` decides whether a request may make the service look an account up. */
async function routeServer(avatars: Avatars, signedIn: boolean, limited = false) {
  const ctx = { logins: {}, signIn: { origin: 'http://x' }, limit: () => (limited ? 30 : 0), webSession: () => (signedIn ? { did: 'did:plc:owner' } : undefined) } as unknown as PageCtx
  const [route] = avatarRoutes(ctx, { avatars })
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (!route.match(url, req)) {
      res.writeHead(404)
      return res.end()
    }
    void route.handle(url, req, res, '127.0.0.1')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('public profile putRecord refreshes a cached initial only after success, even with an older lookup pending', async (t) => {
  const pds = await fakePds({ picture: () => pds.hits.record >= 3 })
  const dir = tmpDir()
  const avatars = new Avatars({ dir, localPds: () => pds.url })
  t.after(async () => {
    await pds.close()
    avatars.flush()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await avatars.ready(DID, 5000)
  assert.equal(avatars.src(DID), undefined)
  let fail = true
  let refreshed: Promise<void> | undefined
  const ctx = { store: {
    entry: { agent: { did: DID } },
    session: { call: async () => { if (fail) throw new Error('rejected'); return { cid: 'ok' } } },
    onProfileChanged: (did: string) => { refreshed = avatars.profileChanged(did) },
  } } as unknown as MethodContext
  const put = () => METHODS.find(m => m.nsid === 'com.atproto.repo.putRecord')!.run({ repo: DID, collection: 'app.bsky.actor.profile', rkey: 'self', record: { avatar: { ref: { $link: CID } } } }, ctx)
  await assert.rejects(put(), /rejected/)
  assert.equal(refreshed, undefined)
  assert.equal(avatars.src(DID), undefined)
  fail = false
  const older = avatars.profileChanged(DID)
  await put()
  assert.equal(avatars.src(DID), `/avatar/${DID}`)
  await Promise.all([older, refreshed])
  assert.equal(avatars.src(DID), `/avatar/${DID}?v=${CID}`)
  assert.equal(pds.hits.record, 3)
})

test('imageType knows raster images by their bytes and refuses SVG and text', () => {
  assert.equal(imageType(PNG), 'image/png')
  assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg')
  assert.equal(imageType(Buffer.from('GIF89a......')), 'image/gif')
  assert.equal(imageType(Buffer.from('RIFF....WEBPVP8 ')), 'image/webp')
  assert.equal(imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), undefined)
  assert.equal(imageType(Buffer.from('hello')), undefined)
})

test('avatarPathDid takes plc and web DIDs and nothing else', () => {
  assert.equal(avatarPathDid(`/avatar/${DID}`), DID)
  assert.equal(avatarPathDid('/avatar/did%3Aplc%3Aabcdefghijklmnopqrstuvwx'), DID)
  assert.equal(avatarPathDid('/avatar/did:web:example.com'), 'did:web:example.com')
  for (const bad of ['/avatar/', '/avatar/cameron.stream', '/avatar/did:plc:short', '/avatar/did:plc:ABCDEFGHIJKLMNOPQRSTUVWX', '/avatar/did:web:../../etc', '/avatar/did:web:a/b', '/avatar/did:key:z6Mk', '/avatar/%E0%A4%A']) {
    assert.equal(avatarPathDid(bad), undefined, bad)
  }
})

test('a page gets an address at once, versioned by the cid once it is known, and nothing for an account with no picture', async (t) => {
  const pds = await fakePds()
  t.after(pds.close)
  const dir = tmpDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const avatars = new Avatars({ dir, localPds: () => pds.url })
  assert.equal(avatars.src(DID), `/avatar/${DID}`)
  assert.equal(avatars.src('cameron.stream'), undefined)
  await avatars.ready(DID, 5000)
  assert.equal(avatars.src(DID), `/avatar/${DID}?v=${CID}`)
  await avatars.ready(NOPIC, 5000)
  assert.equal(avatars.src(NOPIC), undefined)
  // Kept on disk: a restart (a new instance) has it before any lookup.
  avatars.flush()
  const again = new Avatars({ dir, localPds: () => pds.url, background: false })
  assert.equal(again.src(DID), `/avatar/${DID}?v=${CID}`)
  const pic = await again.get(DID, { fetch: false })
  assert.equal(pic?.type, 'image/png')
  assert.deepEqual(pic?.body, PNG)
  assert.equal(pds.hits.blob, 1)
})

test('the route: cache headers, ETag, 304, a bad DID refused, and a transparent image when there is no picture', async (t) => {
  const pds = await fakePds()
  t.after(pds.close)
  const dir = tmpDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const avatars = new Avatars({ dir, localPds: () => pds.url, background: false })
  const srv = await routeServer(avatars, true)
  t.after(srv.close)

  const first = await fetch(`${srv.base}/avatar/${DID}`)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/png')
  assert.equal(first.headers.get('etag'), `"${CID}"`)
  assert.equal(first.headers.get('cache-control'), AVATAR_CACHE)
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), PNG)

  const versioned = await fetch(`${srv.base}/avatar/${DID}?v=${CID}`)
  assert.equal(versioned.status, 200)
  assert.equal(versioned.headers.get('cache-control'), AVATAR_IMMUTABLE)
  await versioned.arrayBuffer()
  // An old version's address still gets the current picture, but not for good.
  const old = await fetch(`${srv.base}/avatar/${DID}?v=bafkreiold0000000000000000000`)
  assert.equal(old.headers.get('cache-control'), AVATAR_CACHE)
  await old.arrayBuffer()

  const revalidated = await fetch(`${srv.base}/avatar/${DID}?v=${CID}`, { headers: { 'if-none-match': `"${CID}"` } })
  assert.equal(revalidated.status, 304)
  assert.equal(revalidated.headers.get('etag'), `"${CID}"`)
  assert.equal(pds.hits.blob, 1, 'the blob is fetched once')

  const bad = await fetch(`${srv.base}/avatar/did:web:..%2F..%2Fetc`)
  assert.equal(bad.status, 400)
  await bad.arrayBuffer()

  const none = await fetch(`${srv.base}/avatar/${NOPIC}`)
  assert.equal(none.status, 200)
  assert.equal(none.headers.get('content-type'), 'image/svg+xml')
  assert.equal(none.headers.get('x-avatar'), 'none')
  assert.equal(none.headers.get('cache-control'), 'public, max-age=300')
  assert.doesNotMatch(await none.text(), /script/)
})

test('signed out, the route serves only what is cached and makes no lookups', async (t) => {
  const pds = await fakePds()
  t.after(pds.close)
  const dir = tmpDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const avatars = new Avatars({ dir, localPds: () => pds.url, background: false })
  const srv = await routeServer(avatars, false)
  t.after(srv.close)
  const cold = await fetch(`${srv.base}/avatar/${DID}`)
  assert.equal(cold.headers.get('x-avatar'), 'none')
  await cold.arrayBuffer()
  assert.equal(pds.hits.record, 0)
  await avatars.ready(DID, 5000)
  const warm = await fetch(`${srv.base}/avatar/${DID}`)
  assert.equal(warm.headers.get('content-type'), 'image/png')
  await warm.arrayBuffer()
})

test('signed in past the page rate, the route makes no lookups', async (t) => {
  const pds = await fakePds()
  t.after(pds.close)
  const dir = tmpDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const avatars = new Avatars({ dir, localPds: () => pds.url, background: false })
  const srv = await routeServer(avatars, true, true)
  t.after(srv.close)
  const cold = await fetch(`${srv.base}/avatar/${DID}`)
  assert.equal(cold.headers.get('x-avatar'), 'none')
  await cold.arrayBuffer()
  assert.equal(pds.hits.record, 0)
})

test('a blob that is not an image, or over 1 MB, is never stored or served', async (t) => {
  for (const blob of [Buffer.from('<svg><script>alert(1)</script></svg>'), Buffer.concat([PNG, Buffer.alloc(1_000_001)])]) {
    const pds = await fakePds({ blob })
    const dir = tmpDir()
    const lines: string[] = []
    const avatars = new Avatars({ dir, localPds: () => pds.url, background: false, log: (l) => lines.push(l) })
    await avatars.ready(DID, 5000)
    assert.equal(await avatars.get(DID, { fetch: false }), undefined)
    assert.equal(avatars.entry(DID)?.failed, true)
    assert.ok(lines.some((l) => l.includes(DID)), lines.join('\n'))
    await pds.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  t.diagnostic('refused')
})
