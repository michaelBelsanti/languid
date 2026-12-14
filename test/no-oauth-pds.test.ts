// A handle that resolves to a PDS without OAuth (a test PDS, 2026-12-14: cameron.pds-test.languid.ai answered 501) gets
// that said at sign-in, not "We couldn't find" the handle.

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

const DID = 'did:plc:abcdefghijklmnopqrstuvwx'

async function logins(opts: { noOAuth?: (did: string) => Promise<string | undefined>; resolved?: string | null }) {
  const { Logins } = await import('../src/oauth.ts')
  return new Logins({
    protocol: {
      metadata: () => ({}),
      // As @atproto/oauth-client-node fails when the PDS has no OAuth metadata.
      authorize: async () => {
        throw new Error('Failed to resolve OAuth server metadata for issuer')
      },
      resolve: async () => (opts.resolved === undefined ? DID : opts.resolved),
      missingDid: async () => undefined,
      ...(opts.noOAuth ? { noOAuth: opts.noOAuth } : {}),
      callback: async () => {
        throw new Error('not used')
      },
      act: async () => {
        throw new Error('not used')
      },
      forget: async () => undefined,
    },
    origin: 'https://languid.example',
    allowed: () => true,
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
}

test("a PDS without OAuth is named, and the handle isn't called missing", async () => {
  const l = await logins({ noOAuth: async () => 'pds.example' })
  await assert.rejects(l.startWeb('me.example', 'https://languid.example'), (e: Error & { code?: string }) => {
    assert.equal(e.message, "me.example is on pds.example, which doesn't support OAuth sign-in yet, so Languid can't sign you in with it.")
    assert.notEqual(e.code, 'not-found')
    return true
  })
})

test('a PDS that has OAuth, or a check that fails, keeps the old answer', async () => {
  for (const noOAuth of [async () => undefined, async () => Promise.reject(new Error('down'))]) {
    const l = await logins({ noOAuth })
    await assert.rejects(l.startWeb('me.example', 'https://languid.example'), /We couldn't find me\.example/)
  }
})

test('noOAuth reads the PDS protected-resource metadata: 501 or 404 is no OAuth, 200 is', async (t) => {
  let status = 501
  const pds = http.createServer((req, res) => {
    if (req.url === `/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(DID)}`) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ did: DID }))
    } else if (req.url === '/.well-known/oauth-protected-resource') res.writeHead(status).end('{}')
    else res.writeHead(404).end()
  })
  await new Promise<void>((r) => pds.listen(0, '127.0.0.1', r))
  t.after(() => pds.close())
  const url = `http://127.0.0.1:${(pds.address() as { port: number }).port}`
  const { atprotoProtocol } = await import('../src/oauth.ts')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oauth-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const p = atprotoProtocol({ origin: 'http://127.0.0.1:1', loopback: true, dir, resolver: url, allowHttp: true })
  assert.equal(await p.noOAuth!(DID), `127.0.0.1:${(pds.address() as { port: number }).port}`)
  status = 404
  assert.ok(await p.noOAuth!(DID))
  status = 200
  assert.equal(await p.noOAuth!(DID), undefined)
})
