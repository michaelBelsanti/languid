// Static sites (src/sites.ts): checking a publish's files, building the place.wisp.fs tree, the sites
// host serving a record's files, and, against the dev stack, an agent publishing one from a script.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { buildRoot, filesOf, gzip, mimeOf, pathOf, SITE_HEADERS, SiteHost, siteNameOf, siteUrl, type BlobRef, type SiteRecord } from '../src/sites.ts'
import * as sitesModule from '../src/sites.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a publish checks names, paths, sizes and types', () => {
  assert.equal(siteNameOf('my-site'), 'my-site')
  for (const bad of ['', 'My-Site', '-x', 'x-', 'a/b', '..', 'x'.repeat(64), 3]) assert.throws(() => siteNameOf(bad), /lowercase slug/)
  assert.deepEqual(pathOf('css/site.css'), ['css', 'site.css'])
  assert.deepEqual(pathOf('/index.html'), ['index.html'])
  assert.deepEqual(pathOf('./index.html'), ['index.html'])
  for (const bad of ['', 'a//b', '../x', 'a/./b', 'a/', 'a\\b']) assert.throws(() => pathOf(bad))
  assert.equal(mimeOf('INDEX.HTML'), 'text/html; charset=utf-8')
  assert.equal(mimeOf('logo.png'), 'image/png')
  assert.equal(mimeOf('Makefile'), 'application/octet-stream')

  const files = filesOf([
    { path: 'index.html', data: '<h1>hi</h1>' },
    { path: 'img/dot.png', data: Buffer.from([1, 2, 3]).toString('base64'), encoding: 'base64' },
    { path: 'data.txt', data: 'x', mimeType: 'text/plain' },
  ])
  assert.deepEqual(files.map((f) => f.mimeType), ['text/html; charset=utf-8', 'image/png', 'text/plain; charset=utf-8'])
  assert.deepEqual([...files[1].bytes], [1, 2, 3])
  assert.throws(() => filesOf([]), /files is required/)
  assert.throws(() => filesOf([{ path: 'a', data: 'x' }, { path: 'a', data: 'y' }]), /listed twice/)
  assert.throws(() => filesOf([{ path: 'a', data: 'x' }, { path: 'a/b', data: 'y' }]), /both a file and a directory/)
  assert.throws(() => filesOf([{ path: 'a', data: '!!', encoding: 'base64' }]), /isn't base64/)
  assert.throws(() => filesOf([{ path: 'a', data: 'x', encoding: 'hex' }]), /encoding must be/)
  assert.throws(() => filesOf([{ path: 'a', data: 'x', mimeType: 'text/*, image/png' }]), /one type/)
  assert.throws(() => filesOf(Array.from({ length: 201 }, (_, i) => ({ path: `${i}.txt`, data: '' }))), /at most 200 files/)
  assert.throws(() => filesOf([{ path: 'big', data: 'x'.repeat(11 * 1024 * 1024) }]), /over 10 MB/)
})

test('the tree is wisp.place-shaped, sorted, with gzip files', () => {
  const blob = (n: number): BlobRef => ({ $type: 'blob', ref: { $link: `bafk${n}` }, mimeType: 'application/octet-stream', size: n })
  const root = buildRoot([
    { path: ['index.html'], mimeType: 'text/html', blob: blob(1) },
    { path: ['css', 'b.css'], mimeType: 'text/css', blob: blob(2) },
    { path: ['css', 'a.css'], mimeType: 'text/css', blob: blob(3) },
  ])
  assert.deepEqual(root, {
    type: 'directory',
    entries: [
      {
        name: 'css',
        node: {
          $type: 'place.wisp.fs#directory',
          type: 'directory',
          entries: [
            { name: 'a.css', node: { $type: 'place.wisp.fs#file', type: 'file', blob: blob(3), encoding: 'gzip', mimeType: 'text/css' } },
            { name: 'b.css', node: { $type: 'place.wisp.fs#file', type: 'file', blob: blob(2), encoding: 'gzip', mimeType: 'text/css' } },
          ],
        },
      },
      { name: 'index.html', node: { $type: 'place.wisp.fs#file', type: 'file', blob: blob(1), encoding: 'gzip', mimeType: 'text/html' } },
    ],
  })
  assert.deepEqual(gzip(Buffer.from('same')), gzip(Buffer.from('same')), 'the same bytes give the same blob')
  process.env.LANGUID_SITES_HOST = 'sites.example.com'
  assert.equal(siteUrl('scout.languid.ai', 'blog'), 'https://sites.example.com/scout.languid.ai/blog/')
  delete process.env.LANGUID_SITES_HOST
  assert.equal(siteUrl('scout.test', 'blog', 'http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/_sites/scout.test/blog/')
})

/** A sites host over a fake PDS holding one agent's records and blobs. */
async function fakeHost(records: Record<string, SiteRecord>, blobs: Record<string, Buffer>) {
  const fetches: string[] = []
  const fakeFetch = (async (input: any) => {
    const u = new URL(String(input))
    fetches.push(u.pathname)
    if (u.pathname === '/xrpc/com.atproto.repo.getRecord') {
      const r = records[u.searchParams.get('rkey')!]
      return r ? Response.json({ uri: 'at://x', value: r }) : Response.json({ error: 'RecordNotFound' }, { status: 400 })
    }
    if (u.pathname === '/xrpc/com.atproto.sync.getBlob') {
      const b = blobs[u.searchParams.get('cid')!]
      return b ? new Response(new Uint8Array(b)) : Response.json({ error: 'BlobNotFound' }, { status: 400 })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
  const host = new SiteHost({ pds: () => 'http://pds.invalid', lookup: (who) => (who === 'scout.test' || who === 'did:plc:scout' ? 'did:plc:scout' : undefined), fetch: fakeFetch })
  const server = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x')
    void host.serve(req, res, u.pathname)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as any).port}`
  return { base, fetches, close: () => (host.close(), new Promise((r) => server.close(r))) }
}

function site(name: string, files: Record<string, string>): { record: SiteRecord; blobs: Record<string, Buffer> } {
  const blobs: Record<string, Buffer> = {}
  const packed = Object.entries(files).map(([p, text], i) => {
    const cid = `bafk${name}${i}`
    blobs[cid] = gzip(Buffer.from(text))
    return { path: p.split('/'), mimeType: mimeOf(p), blob: { $type: 'blob' as const, ref: { $link: cid }, mimeType: 'application/octet-stream', size: blobs[cid].length } }
  })
  return { record: { $type: 'place.wisp.fs', site: name, root: buildRoot(packed), fileCount: packed.length, createdAt: new Date().toISOString() }, blobs }
}

test('the sites host serves files from the tree, sandboxed, with no cookies', async (t) => {
  const blog = site('blog', { 'index.html': '<h1>blog</h1>', 'posts/index.html': '<h1>posts</h1>', 'posts/one.html': 'one', 'style.css': 'body{}', '404.html': 'lost' })
  const plain = site('plain', { 'index.html': 'plain' })
  const h = await fakeHost({ blog: blog.record, plain: plain.record }, { ...blog.blobs, ...plain.blobs })
  t.after(() => h.close())
  // fetch() asks for gzip; node:http's plain request doesn't, so it gets the bytes unzipped.
  const get = (p: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      http.get(`${h.base}${p}`, { headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }))
      }).on('error', reject)
    })

  const index = await get('/scout.test/blog/')
  assert.equal(index.status, 200)
  assert.equal(index.body.toString(), '<h1>blog</h1>')
  assert.equal(index.headers['content-type'], 'text/html; charset=utf-8')
  assert.match(String(index.headers['content-security-policy']), /sandbox allow-scripts/)
  assert.match(String(index.headers['content-security-policy']), /connect-src 'self'/)
  assert.doesNotMatch(String(index.headers['content-security-policy']), /allow-same-origin/)
  assert.equal(index.headers['x-content-type-options'], 'nosniff')
  assert.equal(index.headers['set-cookie'], undefined)
  assert.equal(index.headers['access-control-allow-credentials'], undefined)

  const zipped = await get('/did:plc:scout/blog/style.css', { 'accept-encoding': 'gzip, br' })
  assert.equal(zipped.headers['content-encoding'], 'gzip')
  assert.equal(zlib.gunzipSync(zipped.body).toString(), 'body{}')
  assert.equal(zipped.headers['content-type'], 'text/css; charset=utf-8')
  const etag = String(zipped.headers.etag)
  assert.equal((await get('/did:plc:scout/blog/style.css', { 'if-none-match': etag })).status, 304)

  assert.equal((await get('/scout.test/blog/posts/')).body.toString(), '<h1>posts</h1>')
  assert.equal((await get('/scout.test/blog/posts/one.html')).body.toString(), 'one')
  const toSlash = await get('/scout.test/blog')
  assert.equal(toSlash.status, 301)
  assert.equal(toSlash.headers.location, '/scout.test/blog/')
  const dirSlash = await get('/scout.test/blog/posts?x=1')
  assert.equal(dirSlash.status, 301)
  assert.equal(dirSlash.headers.location, '/scout.test/blog/posts/?x=1')

  const missing = await get('/scout.test/blog/nope.html')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.toString(), 'lost', "the site's own 404.html")
  const plainMissing = await get('/scout.test/plain/nope')
  assert.equal(plainMissing.status, 404)
  assert.match(plainMissing.body.toString(), /Not found/)
  assert.match(String(plainMissing.headers['content-security-policy']), /sandbox/)
  assert.equal((await get('/scout.test/none/')).status, 404)
  assert.equal((await get('/someone.else/blog/')).status, 404)
  assert.equal((await get('/scout.test/Bad_Name/')).status, 404)
  // Dot segments are resolved before the path is walked, so they can't leave the agent's sites.
  assert.equal((await get('/scout.test/blog/%2e%2e/x')).headers.location, '/scout.test/x/')
  assert.equal((await get('/')).status, 200)

  // Records are cached for a while, and blobs by CID.
  const before = h.fetches.length
  await get('/scout.test/blog/posts/one.html')
  assert.equal(h.fetches.length, before)

  const post = await fetch(`${h.base}/scout.test/blog/`, { method: 'POST' })
  assert.equal(post.status, 405)
  const head = await fetch(`${h.base}/scout.test/blog/`, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(SITE_HEADERS['access-control-allow-origin'], '*')
})

test('the service answers only sites on the sites host, and /_sites/ on loopback', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  process.env.LANGUID_SITES_HOST = 'sites.example.test'
  const { createService } = await import('../src/server.ts')
  const svc = createService({ host: '127.0.0.1', port: 0, token: crypto.randomBytes(16).toString('hex'), discord: false, wakeups: false, telemetry: false, limits: false })
  delete process.env.LANGUID_SITES_HOST
  const port = ((await svc.listen()).address() as any).port
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const get = (p: string, host: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: p, headers: { host, accept: 'text/html' } }, (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
      }).on('error', reject)
    })
  for (const p of ['/xrpc/_health', '/docs', '/agents/new', '/favicon.svg']) {
    const r = await get(p, 'sites.example.test')
    assert.equal(r.status, 404, `${p} on the sites host`)
    assert.match(String(r.headers['content-security-policy']), /sandbox/)
    assert.equal(r.headers['set-cookie'], undefined)
  }
  assert.match((await get('/', 'Sites.Example.Test:443')).body, /Languid sites/)
  assert.equal((await get('/xrpc/_health', `127.0.0.1:${port}`)).status, 200, 'the service itself, on its own host')
  assert.match((await get('/_sites/', `127.0.0.1:${port}`)).body, /Languid sites/)
  assert.equal((await get('/_sites/nobody.test/x/', `127.0.0.1:${port}`)).status, 404)
})

test('an agent publishes a site with one approval, and the host serves it from the PDS', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const entry = await createAgent(state, `s${sfx}`, { model: { provider: faux.getModel().provider, model: faux.getModel().id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)
  // A turn with an xrpc call, so the script has a tool call to hang its approval question on.
  faux.setResponses([fauxAssistantMessage([fauxToolCall('xrpc', { call_intention: 'Look', code: 'return 1' })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('ok')])])
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = await h.newThread('site')
  await h.prompt(thread.rkey, 'hi')
  const callId = h.calls.find((c) => c.value.tool === 'xrpc')!.value.callId
  const asked: any[] = []
  h.hooks.approve = async (call) => (asked.push(call), true)
  const run = (code: string) => runScript(h, code, undefined, undefined, callId) as Promise<{ text: string; isError: boolean; value?: any }>

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5d6c1a50000000049454e44ae426082', 'hex')
  const published = await run(`return await tools.ai_languid_site_publish({ site: 'hello', files: [
    { path: 'index.html', data: '<link rel=stylesheet href=css/site.css><h1>Hello</h1>' },
    { path: 'css/site.css', data: 'h1 { color: black }' },
    { path: 'dot.png', data: '${png.toString('base64')}', encoding: 'base64' },
  ] })`)
  assert.equal(published.isError, false, published.text)
  assert.equal(published.value.fileCount, 3)
  assert.equal(published.value.uri, `at://${entry.agent.did}/place.wisp.fs/hello`)
  assert.match(published.value.url, new RegExp(`/${entry.agent.handle.replace(/\./g, '\\.')}/hello/$`))
  assert.equal(asked.length, 1, 'one question for the whole site')
  const shown = JSON.parse(asked[0].argumentsJson)
  assert.equal(shown.call_intention, 'publish the site "hello" (3 files)')
  assert.deepEqual(shown.files.map((f: string) => f.split(' ')[0]), ['index.html', 'css/site.css', 'dot.png'])

  // The record is wisp.place's, in the agent's public repo.
  const got = await session.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: 'place.wisp.fs', rkey: 'hello' } })
  assert.equal(got.value.site, 'hello')
  assert.equal(got.value.fileCount, 3)
  assert.deepEqual(got.value.root.entries.map((e: any) => e.name), ['css', 'dot.png', 'index.html'])
  const file = got.value.root.entries[2].node
  assert.equal(file.encoding, 'gzip')
  assert.equal(file.mimeType, 'text/html; charset=utf-8')
  // Uploaded as application/octet-stream; the PDS may sniff the gzip and say so in the ref.
  assert.match(file.blob.mimeType, /^application\/(octet-stream|gzip)$/)

  const listed = await run(`return await tools.ai_languid_site_list({})`)
  assert.deepEqual(listed.value.sites.map((s: any) => s.site), ['hello'])
  assert.equal(asked.length, 1, 'listing asks nothing')

  const host = new SiteHost({ pds: () => state.pds, lookup: (who) => (who === entry.agent.handle || who === entry.agent.did ? entry.agent.did : undefined) })
  const server = http.createServer((req, res) => void host.serve(req, res, new URL(req.url!, 'http://x').pathname))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => (host.close(), new Promise((r) => server.close(r))))
  const base = `http://127.0.0.1:${(server.address() as any).port}/${entry.agent.handle}/hello`
  assert.equal(await (await fetch(`${base}/`)).text(), '<link rel=stylesheet href=css/site.css><h1>Hello</h1>')
  assert.equal(await (await fetch(`${base}/css/site.css`)).text(), 'h1 { color: black }')
  const image = await fetch(`${base}/dot.png`)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)

  // Bad input fails before anything is written.
  assert.match((await run(`return await tools.ai_languid_site_publish({ site: 'Bad Name', files: [{ path: 'a', data: 'x' }] })`)).text, /lowercase slug/)
  assert.match((await run(`return await tools.ai_languid_site_publish({ site: 'x', files: [{ path: '../a', data: 'x' }] })`)).text, /"\.\."/)

  // Taking it down asks once, and the host stops serving it at once.
  const deleted = await run(`return await tools.ai_languid_site_delete({ site: 'hello' })`)
  assert.equal(deleted.isError, false, deleted.text)
  assert.equal(JSON.parse(asked.at(-1).argumentsJson).call_intention, 'take down the site "hello"')
  assert.equal((await fetch(`${base}/`)).status, 404)
  assert.deepEqual((await run(`return await tools.ai_languid_site_list({})`)).value?.sites, [])

  // With no one to ask, it's refused.
  delete h.hooks.approve
  assert.match((await runScript(h, `return await tools.ai_languid_site_publish({ site: 'x', files: [{ path: 'a', data: 'x' }] })`)).text, /needs owner approval, which is not available in this session/)
})

test('a site loads when getBlob redirects to file storage, with a limit on redirects', async (t) => {
  const game = site('game', { 'index.html': '<h1>play</h1>', 'loop.txt': 'no' })
  const cid = Object.keys(game.blobs).find((k) => zlib.gunzipSync(game.blobs[k]).toString() === '<h1>play</h1>')!
  let loops = 0
  const store = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x')
    if (u.pathname === '/xrpc/com.atproto.repo.getRecord') return res.end(JSON.stringify({ value: game.record }))
    if (u.pathname === '/files/index') return res.end(game.blobs[cid])
    if (u.pathname === '/files/loop') loops++
    res.writeHead(307, { location: u.searchParams.get('cid') === cid ? '/files/index' : '/files/loop' }).end()
  })
  await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', resolve))
  const local = `http://127.0.0.1:${(store.address() as import('node:net').AddressInfo).port}`
  const host = new SiteHost({ pds: () => local, lookup: () => 'did:plc:me' })
  const server = http.createServer((req, res) => void host.serve(req, res, req.url!))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { host.close(); server.close(); store.close() })
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/me.test/game/`
  const page = await fetch(base)
  assert.equal(page.status, 200)
  assert.equal(await page.text(), '<h1>play</h1>')
  const loop = await fetch(base + 'loop.txt')
  assert.equal(loop.status, 502)
  await loop.body?.cancel()
  assert.equal(loops, 3)
})

test('a site on an account whose repo is on another PDS is read from that PDS', async (t) => {
  const game = site('game', { 'index.html': '<h1>hi</h1>' })
  const asked: string[] = []
  const fakeFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input))
    asked.push(u.origin)
    // Only the account's own PDS has the record and its blobs; the installation's PDS has neither.
    if (u.origin !== 'http://account.invalid') return Response.json({ error: 'RecordNotFound' }, { status: 400 })
    if (u.pathname === '/xrpc/com.atproto.repo.getRecord') return Response.json({ uri: 'at://x', value: game.record })
    if (u.pathname === '/xrpc/com.atproto.sync.getBlob') return new Response(new Uint8Array(game.blobs[u.searchParams.get('cid')!]))
    return new Response('', { status: 404 })
  }) as typeof fetch
  const host = new SiteHost({
    pds: () => 'http://install.invalid',
    lookup: (who) => (who === 'me.test' ? 'did:plc:me' : undefined),
    pdsFor: (did) => (did === 'did:plc:me' ? 'http://account.invalid' : undefined),
    fetch: fakeFetch,
  })
  const server = http.createServer((req, res) => void host.serve(req, res, new URL(req.url!, 'http://x').pathname))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => (host.close(), new Promise((r) => server.close(r))))
  const res = await fetch(`http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/me.test/game/`)
  assert.equal(res.status, 200)
  assert.equal(await res.text(), '<h1>hi</h1>')
  assert.deepEqual([...new Set(asked)], ['http://account.invalid'])
})

test("by default the sites host fetches only through the guard: an owner's own PDS can't point it at private addresses", async (t) => {
  const inside = http.createServer((_req, res) => res.end('internal'))
  await new Promise<void>((r) => inside.listen(0, '127.0.0.1', r))
  let hits = 0
  inside.on('request', () => hits++)
  t.after(() => new Promise((r) => inside.close(r)))
  const internal = `http://127.0.0.1:${(inside.address() as import('node:net').AddressInfo).port}`
  for (const pds of [internal, 'https://169.254.169.254', 'https://[fdaa::3]', 'https://languid-pds.internal']) {
    const host = new SiteHost({ pds: () => 'https://install.invalid', lookup: () => 'did:plc:me', pdsFor: () => pds })
    const server = http.createServer((req, res) => void host.serve(req, res, new URL(req.url!, 'http://x').pathname))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const res = await fetch(`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/me.test/game/`)
    assert.notEqual(res.status, 200, pds)
    assert.doesNotMatch(await res.text(), /internal/, pds)
    host.close()
    await new Promise((r) => server.close(r))
  }
  assert.equal(hits, 0, 'nothing reached the private server')
})

test("a site's CSP names the sites host in connect-src, so WebKit lets a sandboxed page fetch its own files", () => {
  const { siteHeaders, draftHeaders } = sitesModule
  const csp = siteHeaders('https://sites.example.test')['content-security-policy']
  assert.match(csp, /connect-src 'self' https:\/\/sites\.example\.test;/)
  assert.match(csp, /sandbox allow-scripts/)
  assert.doesNotMatch(csp, /allow-same-origin/)
  assert.match(draftHeaders('https://sites.example.test')['content-security-policy'], /connect-src 'self' https:\/\/sites\.example\.test;.*frame-ancestors 'none'/)
  assert.match(siteHeaders(undefined)['content-security-policy'], /connect-src 'self';/)
})
