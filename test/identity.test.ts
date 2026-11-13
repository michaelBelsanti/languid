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
