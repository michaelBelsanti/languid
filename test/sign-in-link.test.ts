// One-time sign-in links on a self-hosted install (ai.languid.admin.signInLink, /oauth/web/link), with a
// fake OAuth protocol: no dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

const oauth = {
  metadata: () => ({ client_id: 'fake' }),
  authorize: async () => new URL('https://pds.invalid/'),
  callback: async () => ({ did: 'did:plc:x', state: null }),
  act: async () => {
    throw new Error('unused')
  },
  forget: async () => undefined,
}

/** A request as a browser on the network would send it: its own Host and Origin. */
const req = (port: number, method: string, p: string, headers: Record<string, string>, body?: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let text = ''
      res.on('data', (d) => (text += d))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
    })
    r.on('error', reject)
    r.end(body)
  })

test('a sign-in link signs the owner in once, from the LAN address, and only on a self-hosted install', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-link-'))
  const { saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  saveState({ pds: 'http://127.0.0.1:9', owner: { ...alice, password: 'unused' }, agents: {}, runners: {} } as unknown as Parameters<typeof saveState>[0])
  const port = await freePort()
  const lan = `http://192.168.1.5:${port}`
  const before = { selfhost: process.env.LANGUID_SELFHOST, lan: process.env.LANGUID_LAN_URL }
  process.env.LANGUID_SELFHOST = '1'
  process.env.LANGUID_LAN_URL = lan
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url: `http://127.0.0.1:${port}`, oauth })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    if (before.selfhost === undefined) delete process.env.LANGUID_SELFHOST
    else process.env.LANGUID_SELFHOST = before.selfhost
    if (before.lan === undefined) delete process.env.LANGUID_LAN_URL
    else process.env.LANGUID_LAN_URL = before.lan
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const host = `192.168.1.5:${port}`
  const make = async (body = '{}') => {
    const r = await fetch(`http://127.0.0.1:${port}/xrpc/ai.languid.admin.signInLink`, { method: 'POST', headers: { authorization: 'Bearer install-token', 'content-type': 'application/json' }, body })
    return { status: r.status, json: (await r.json()) as { url: string } }
  }

  // Signed out on the LAN address: how to get a link, never the atproto form.
  const front = await req(port, 'GET', '/', { host })
  assert.equal(front.status, 200)
  assert.match(front.text, /languid admin sign-in-link/)
  assert.doesNotMatch(front.text, /oauth\/web\/start/)

  const { json } = await make()
  assert.ok(json.url.startsWith(`${lan}/oauth/web/link?t=`), json.url)
  const token = new URL(json.url).searchParams.get('t')!
  const post = (t: string, origin: string) => req(port, 'POST', '/oauth/web/link', { host, origin, 'content-type': 'application/x-www-form-urlencoded' }, `t=${encodeURIComponent(t)}`)

  const shown = await req(port, 'GET', `/oauth/web/link?t=${token}`, { host })
  assert.equal(shown.status, 200)
  assert.match(shown.text, new RegExp(`name="t" value="${token}"`))
  assert.doesNotMatch(shown.text, /<script/)
  assert.equal((await req(port, 'GET', '/oauth/web/link?t=%3Cx%3E', { host })).status, 404)
  assert.equal((await post(token, 'http://evil.example')).status, 403, 'another site posts it')
  const ok = await post(token, lan)
  assert.equal(ok.status, 303)
  const cookie = String(ok.headers['set-cookie']).split(';')[0]
  assert.match(String(ok.headers['set-cookie']), /HttpOnly; SameSite=Lax/)
  assert.equal((await post(token, lan)).status, 403, 'a link works once')
  assert.equal((await post('x'.repeat(43), lan)).status, 403)

  // Signed in on the LAN address: the app, not a redirect to 127.0.0.1.
  const home = await req(port, 'GET', '/', { host, cookie })
  assert.equal(home.status, 200)
  assert.match(home.text, /Sign out/)

  // Only the owner and admins; and off without LANGUID_SELFHOST.
  assert.equal((await make(JSON.stringify({ handle: 'did:plc:bobbobbobbobbobbobbobbob' }))).status, 403)
  delete process.env.LANGUID_SELFHOST
  assert.equal((await make()).status, 404)
  assert.equal((await req(port, 'GET', '/oauth/web/link', { host: `127.0.0.1:${port}` })).status, 404)
})
