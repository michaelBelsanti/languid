// Web Tiles (src/tiles.ts): CIDs and DRISL as the tiles tools compute them, a tile's files and manifest, publishing through
// the account's gate for ing.dasl.masl (never in an eval), and reading a tile for the chat with its bytes checked. No dev stack.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withEvalRun } from '../src/eval-guard.ts'
import { methodByNsid } from '../src/methods.ts'
import { TOOL_EFFECTS } from '../src/tool-effects.ts'
import { drisl, drislCid, manifestOf, parseTileUri, rawCid, TileReader, tileFilesOf, tileMetaOf, tileRecord } from '../src/tiles.ts'
import type { AccountChange } from '../src/account-writes.ts'
import type { BlobRef } from '../src/sites.ts'

const HTML = '<!doctype html><title>x</title>hello'
// Both from @atcute/cid and @atcute/cbor, the libraries the tiles tools use.
const HTML_CID = 'bafkreifuzgbwxwmk2thrpntb3w5asto5dfeci4sdgxg4vq7jipk4ymqecu'

test('CIDs and DRISL match the tiles tools', () => {
  assert.equal(rawCid(Buffer.from(HTML)), HTML_CID)
  // A CID link is tag 42; keys sort shortest first.
  assert.equal(drisl({ a: { $link: HTML_CID } }).toString('hex').slice(0, 20), 'a16161d82a5825000155')
  assert.equal(drisl({ bb: 1, a: 2, c: 3 }).toString('hex'), 'a3616102616303626262' + '01')
  assert.throws(() => drisl({ n: 1.5 }), /whole numbers/)
  const blob = { $type: 'blob', ref: { $link: HTML_CID }, mimeType: 'application/octet-stream', size: 36 }
  assert.equal(drislCid({ name: 'Hello', resources: { '/': { src: blob, 'content-type': 'text/html' } } }), drislCid({ resources: { '/': { 'content-type': 'text/html', src: blob } }, name: 'Hello' }))
  assert.match(drislCid({ name: 'Hello' }), /^bafyrei[a-z2-7]{52}$/)
})

test("a tile's files: index.html runs at /, every file needs a path, and nothing outside the limits", () => {
  const files = tileFilesOf([{ path: 'index.html', data: HTML }, { path: 'js/app.js', data: 'console.log(1)' }])
  assert.deepEqual(files.map((f) => [f.path, f.contentType]), [['/', 'text/html; charset=utf-8'], ['/js/app.js', 'text/javascript; charset=utf-8']])
  assert.equal(files[0].cid, HTML_CID)
  assert.throws(() => tileFilesOf([{ path: 'app.js', data: '1' }]), /index\.html/)
  assert.throws(() => tileFilesOf([{ path: 'index.html', data: HTML }, { path: 'manifest.json', data: '{}' }]), /manifest\.json/)
  assert.throws(() => tileFilesOf([{ path: '../index.html', data: HTML }]), /"\.\."/)
  const meta = tileMetaOf({ name: ' Dice ', description: 'Roll.', sizing: { width: 480, height: 300.4, fit: 'height' }, icon: 'js/app.js' }, files.map((f) => f.path))
  assert.deepEqual(meta, { name: 'Dice', description: 'Roll.', icons: [{ src: '/js/app.js' }], sizing: { width: 480, height: 300, fit: 'height' } })
  assert.throws(() => tileMetaOf({ name: '' }, ['/']), /name is required/)
  assert.throws(() => tileMetaOf({ name: 'x', icon: 'nope.png' }, ['/']), /not one of the files/)
  assert.throws(() => tileMetaOf({ name: 'x', sizing: { height: 10 } }, ['/']), /48 to 4000/)
})

const self = { did: 'did:plc:me', handle: 'me.test' }

interface StoredTile {
  $type: string
  cid: string
  tile: { name: string; prev?: unknown; resources: Record<string, { src: BlobRef; 'content-type': string }> }
}

/** An agent store with a repo and blob store in memory. */
function fakeStore(gate: 'always' | 'ask' | 'never') {
  const records = new Map<string, Record<string, unknown>>()
  const blobs = new Map<string, Buffer>()
  const calls: string[] = []
  const log = new Map<string, AccountChange>()
  const session = {
    call: async (nsid: string, opts?: { params?: Record<string, unknown>; body?: Record<string, unknown> }) => {
      calls.push(nsid)
      const repo = opts?.params?.repo ?? opts?.body?.repo
      if (repo !== self.did) throw new Error(`another repo: ${String(repo)}`)
      if (nsid === 'com.atproto.repo.getRecord') {
        const v = records.get(`${opts!.params!.collection}/${opts!.params!.rkey}`)
        if (!v) throw Object.assign(new Error('Could not locate record'), { error: 'RecordNotFound' })
        return { cid: 'bafyold', value: v }
      }
      if (nsid === 'com.atproto.repo.applyWrites') {
        for (const w of opts!.body!.writes as { collection: string; rkey: string; value: Record<string, unknown> }[]) records.set(`${w.collection}/${w.rkey}`, w.value)
        return { results: (opts!.body!.writes as unknown[]).map(() => ({ cid: 'bafynew' })) }
      }
      throw new Error(`unexpected ${nsid}`)
    },
    upload: async (_nsid: string, bytes: Uint8Array) => {
      calls.push('uploadBlob')
      const cid = rawCid(bytes)
      blobs.set(cid, Buffer.from(bytes))
      return { blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'application/octet-stream', size: bytes.length } as BlobRef }
    },
  }
  const store = {
    entry: { agent: self },
    session,
    accountGates: () => ({ rules: { 'ing.dasl.*': { write: gate } } }),
    accountChangeLog: () => ({ put: async (k: string, v: AccountChange) => void log.set(k, v), list: () => [...log].map(([rkey, value]) => ({ rkey, value })) }),
  }
  return { records, blobs, calls, log, store, ctx: { store: store as never, allowed: () => true } }
}

test('publishing a tile: the gate decides, the files go up as blobs, and the record is the tile’s own lexicon', async () => {
  const m = methodByNsid.get('ai.languid.account.publishTile')!
  assert.equal(TOOL_EFFECTS.tile_publish, 'external')
  const args = { name: 'Hello', description: 'Says hello.', files: [{ path: 'index.html', data: HTML }, { path: 'style.css', data: 'body{margin:0}' }], sizing: { height: 200 } }

  // Ask by default; Never refuses before anything is uploaded.
  assert.match(m.ask?.(args, fakeStore('ask').store as never) ?? '', /asks first/)
  assert.equal(m.ask?.(args, fakeStore('always').store as never), undefined)
  const never = fakeStore('never')
  await assert.rejects(m.run(args, never.ctx), /not allowed/)
  assert.deepEqual(never.calls, [])

  const f = fakeStore('always')
  // The index is asked to look at the account at once; never the real appmosphe.re from a test.
  const indexed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (u: string | URL, init?: RequestInit) => {
    indexed.push(`${String(u)} ${String(init?.body)}`)
    return new Response('{}')
  }) as typeof fetch
  let out: { uri: string; cid: string; url: string }
  try {
    out = (await m.run(args, f.ctx)) as typeof out
  } finally {
    globalThis.fetch = realFetch
  }
  assert.deepEqual(indexed, ['https://appmosphe.re/api/index {"actor":"did:plc:me"}'])
  assert.match(out.uri, /^at:\/\/did:plc:me\/ing\.dasl\.masl\/[a-z2-7]{13}$/)
  const rkey = out.uri.split('/').pop()!
  assert.equal(out.url, `https://appmosphe.re/@did:plc:me/${rkey}`)
  const rec = f.records.get(`ing.dasl.masl/${rkey}`) as unknown as StoredTile
  assert.equal(rec.$type, 'ing.dasl.masl')
  assert.equal(rec.tile.name, 'Hello')
  assert.deepEqual(Object.keys(rec.tile.resources).sort(), ['/', '/style.css'])
  assert.equal(rec.tile.resources['/'].src.ref.$link, HTML_CID)
  assert.equal(rec.tile.resources['/']['content-type'], 'text/html; charset=utf-8')
  assert.equal(rec.cid, drislCid(rec.tile))
  assert.equal(out.cid, rec.cid)
  assert.equal(f.calls.filter((c) => c === 'uploadBlob').length, 2)
  assert.equal([...f.log.values()][0].status, 'applied')

  // Publishing again with its rkey replaces it, naming the old manifest.
  globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch
  let again: { uri: string }
  try {
    // An index that doesn't answer leaves the publish standing.
    again = (await m.run({ ...args, name: 'Hello 2', rkey }, f.ctx)) as typeof again
  } finally {
    globalThis.fetch = realFetch
  }
  assert.equal(again.uri, out.uri)
  const rec2 = f.records.get(`ing.dasl.masl/${rkey}`) as unknown as StoredTile
  assert.equal(rec2.tile.name, 'Hello 2')
  assert.deepEqual(rec2.tile.prev, { $link: rec.cid })
  await assert.rejects(m.run({ ...args, rkey: 'nope' }, f.ctx), /no tile nope/)
})

test('never published from an eval', async () => {
  const m = methodByNsid.get('ai.languid.account.publishTile')!
  const f = fakeStore('always')
  await assert.rejects(withEvalRun({ kind: 'trial' } as never, () => m.run({ name: 'x', files: [{ path: 'index.html', data: HTML }] }, f.ctx)), /eval/i)
  assert.deepEqual(f.calls, [])
})

test('reading a tile for the chat: its manifest, and bytes that match their CIDs', async () => {
  assert.deepEqual(parseTileUri('at://did:plc:abc/ing.dasl.masl/3m1'), { did: 'did:plc:abc', rkey: '3m1' })
  assert.equal(parseTileUri('at://alice.test/ing.dasl.masl/3m1'), undefined)
  assert.equal(parseTileUri('at://did:plc:abc/app.bsky.feed.post/3m1'), undefined)

  const files = tileFilesOf([{ path: 'index.html', data: HTML }])
  const blob: BlobRef = { $type: 'blob', ref: { $link: HTML_CID }, mimeType: 'application/octet-stream', size: Buffer.byteLength(HTML) }
  const record = tileRecord({ name: 'Hello', sizing: { height: 200 } }, files, new Map([['/', blob]]))
  assert.equal(manifestOf(record).resources[0].contentType, 'text/html; charset=utf-8')
  assert.throws(() => manifestOf({ tile: { name: 'x', resources: {} } }), /no "\/" resource/)

  const pds = 'http://127.0.0.1:1'
  const served = (body: string) => {
    const fetcher = (async (u: URL) => {
      const url = new URL(u)
      if (url.pathname.endsWith('describeRepo')) return new Response('{}', { status: 200 })
      if (url.pathname.endsWith('getRecord')) return new Response(JSON.stringify({ cid: 'bafyrec', value: record }))
      if (url.pathname.endsWith('getBlob')) return new Response(body)
      return new Response('', { status: 404 })
    }) as typeof fetch
    // resolveRepo asks the local PDS with the global fetch: answer there too.
    return fetcher
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = served(HTML)
  try {
    const good = await new TileReader({ localPds: () => pds, fetch: served(HTML) }).get('at://did:plc:me/ing.dasl.masl/3m1')
    assert.equal(good?.name, 'Hello')
    assert.equal(Buffer.from(good!.resources['/'].data, 'base64').toString(), HTML)
    assert.equal(good?.page, 'https://appmosphe.re/@did:plc:me/3m1')
    const lines: string[] = []
    const bad = await new TileReader({ localPds: () => pds, fetch: served(HTML.replace('hello', 'HELLO')), log: (l) => lines.push(l) }).get('at://did:plc:me/ing.dasl.masl/3m1')
    assert.equal(bad, undefined)
    assert.match(lines.join('\n'), /don't match its CID/)
  } finally {
    globalThis.fetch = realFetch
  }
})
