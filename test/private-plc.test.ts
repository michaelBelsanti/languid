import assert from 'node:assert/strict'
import test from 'node:test'

// Andy's self-host trial (2026-12-03): his DIDs lived only in a private PLC, Languid asked plc.directory, and sign-in said
// "We couldn't find andyp.test", blaming the spelling of a handle that resolved fine.

const DID = 'did:plc:abcdefghijklmnopqrstuvwx'

function logins(missingDid?: (did: string) => Promise<string | undefined>, resolved: string | null = DID) {
  return import('../src/oauth.ts').then(
    ({ Logins }) =>
      new Logins({
        protocol: {
          metadata: () => ({}),
          // As @atproto/oauth-client-node fails when the PLC directory has no document for the DID.
          authorize: async () => {
            throw new Error(`Failed to resolve identity: ${DID}`)
          },
          resolve: async () => resolved,
          ...(missingDid ? { missingDid } : {}),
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
      }),
  )
}

test('a handle whose DID the PLC directory lacks names the DID, the directory and LANGUID_PLC', async () => {
  const l = await logins(async () => 'plc.directory')
  await assert.rejects(l.startWeb('andy.test', 'https://languid.example'), (e: Error & { code?: string }) => {
    assert.equal(e.code, 'not-found')
    assert.equal(e.message, `andy.test resolves to ${DID}, but plc.directory has no record of it. A PDS on a private PLC directory needs LANGUID_PLC set to that directory's address.`)
    return true
  })
})

test('a handle that resolves to nobody still gets the spelling hint', async () => {
  const l = await logins(async () => 'plc.directory', null)
  await assert.rejects(l.startWeb('andy.test', 'https://languid.example'), /We couldn't find andy\.test\. Check the spelling/)
})

test('a DID the directory knows, or a directory that is down, keeps the old answer', async () => {
  for (const missing of [async () => undefined, async () => Promise.reject(new Error('down'))]) {
    const l = await logins(missing)
    await assert.rejects(l.startWeb('andy.test', 'https://languid.example'), /We couldn't find andy\.test\. Check the spelling/)
  }
})

test('atprotoProtocol asks the configured PLC directory and reports its host on a 404', async () => {
  const http = await import('node:http')
  const os = await import('node:os')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { atprotoProtocol } = await import('../src/oauth.ts')
  const srv = http.createServer((req, res) => {
    res.writeHead(req.url === `/${DID}` ? 404 : 200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as { port: number }).port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-plc-'))
  try {
    const p = atprotoProtocol({ origin: 'http://127.0.0.1:2590', loopback: true, dir, resolver: 'http://127.0.0.1:1', plc: `http://127.0.0.1:${port}`, allowHttp: true })
    assert.equal(await p.missingDid!(DID), `127.0.0.1:${port}`)
    assert.equal(await p.missingDid!('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'), undefined)
  } finally {
    srv.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
