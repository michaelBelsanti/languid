// Signing in to a remote MCP server (src/mcp-oauth.ts, src/mcp-host.ts) against a fake
// authorization server: discovery from the 401, registration, PKCE, the resource indicator, iss
// checks, sealed tokens, and a refresh when the server says 401. Also the SSRF guard.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { checkMcpUrl, guardedMcpFetch } from '../src/mcp-net.ts'
import { authServerMeta, clientFor, issProblem, parseWwwAuthenticate, pkce } from '../src/mcp-oauth.ts'
import { McpError } from '../src/mcp-client.ts'
import { McpCredentials, McpHost } from '../src/mcp-host.ts'

process.env.LANGUID_SECRET_KEY ??= crypto.randomBytes(32).toString('base64')

interface Fake {
  origin: string
  url: string
  valid: Set<string>
  challenge?: string
  registrations: number
  tokens: any[]
  /** Requests to the MCP endpoint. */
  calls: number
  /** The refresh token no longer works (the owner revoked Languid there). */
  revoked?: boolean
}

async function fakeServers(t: { after: (f: () => void) => void }, o: { cimd?: boolean } = {}): Promise<Fake> {
  const fake: Fake = { origin: '', url: '', valid: new Set(), registrations: 0, tokens: [], calls: 0 }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const u = new URL(req.url!, fake.origin)
      const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(body))
      }
      if (u.pathname === '/mcp' || u.pathname === '/mcp/') {
        fake.calls++
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
        if (!fake.valid.has(token)) return json(401, {}, { 'www-authenticate': `Bearer resource_metadata="${fake.origin}/.well-known/oauth-protected-resource/mcp", scope="read"` })
        const body = JSON.parse(raw)
        return json(200, { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'list_issues', annotations: { readOnlyHint: true } }] } })
      }
      if (u.pathname === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: `${fake.origin}/mcp`, authorization_servers: [fake.origin] })
      if (u.pathname === '/.well-known/oauth-authorization-server') {
        return json(200, {
          issuer: fake.origin,
          authorization_endpoint: `${fake.origin}/authorize`,
          token_endpoint: `${fake.origin}/token`,
          registration_endpoint: `${fake.origin}/register`,
          code_challenge_methods_supported: ['S256'],
          authorization_response_iss_parameter_supported: true,
          ...(o.cimd ? { client_id_metadata_document_supported: true } : {}),
        })
      }
      if (u.pathname === '/register') {
        fake.registrations++
        const b = JSON.parse(raw)
        assert.equal(b.application_type, 'web')
        return json(201, { client_id: 'c1' })
      }
      if (u.pathname === '/token') {
        const f = new URLSearchParams(raw)
        fake.tokens.push(Object.fromEntries(f))
        assert.equal(f.get('resource'), `${fake.origin}/mcp`)
        if (f.get('grant_type') === 'authorization_code') {
          const want = crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url')
          if (f.get('code') !== 'abc' || want !== fake.challenge) return json(400, { error: 'invalid_grant' })
          fake.valid.add('tok1')
          return json(200, { access_token: 'tok1', token_type: 'Bearer', refresh_token: 'r1', expires_in: 3600 })
        }
        if (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === 'r1' && !fake.revoked) {
          fake.valid.add('tok2')
          return json(200, { access_token: 'tok2', token_type: 'Bearer', expires_in: 3600 })
        }
        return json(400, { error: 'invalid_grant' })
      }
      json(404, {})
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  fake.origin = `http://127.0.0.1:${(server.address() as any).port}`
  fake.url = `${fake.origin}/mcp`
  return fake
}

function host(t: { after: (f: () => void) => void }, fake: Fake) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-mcp-auth-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const events: string[] = []
  const h = new McpHost({ creds: new McpCredentials(dir), fetch: guardedMcpFetch({ trusted: [fake.origin] }), origin: () => 'https://languid.example', ops: (e) => events.push(e.message) })
  return { h, dir, events }
}

test('signs in: discovery from the 401, registration, PKCE S256, resource indicator, state tied to the owner, iss checked', async (t) => {
  const fake = await fakeServers(t)
  const { h, dir, events } = host(t, fake)
  const owner = 'did:plc:owner'
  assert.equal((await h.probe(owner, fake.url)).status, 'auth')
  const go = new URL(await h.startSignIn(owner, 'scout', fake.url))
  assert.equal(go.origin + go.pathname, `${fake.origin}/authorize`)
  assert.equal(go.searchParams.get('client_id'), 'c1')
  assert.equal(go.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(go.searchParams.get('resource'), fake.url)
  assert.equal(go.searchParams.get('redirect_uri'), 'https://languid.example/mcp/oauth/callback')
  assert.equal(go.searchParams.get('scope'), 'read')
  fake.challenge = go.searchParams.get('code_challenge')!
  const state = go.searchParams.get('state')!

  await assert.rejects(h.finishSignIn('did:plc:someone-else', new URLSearchParams({ state, code: 'abc', iss: fake.origin })), /someone else/)
  const go2 = new URL(await h.startSignIn(owner, 'scout', fake.url))
  fake.challenge = go2.searchParams.get('code_challenge')!
  await assert.rejects(h.finishSignIn(owner, new URLSearchParams({ state: go2.searchParams.get('state')!, code: 'abc', iss: 'https://evil.example' })), /different authorization server/)
  const go3 = new URL(await h.startSignIn(owner, 'scout', fake.url))
  fake.challenge = go3.searchParams.get('code_challenge')!
  assert.deepEqual(await h.finishSignIn(owner, new URLSearchParams({ state: go3.searchParams.get('state')!, code: 'abc', iss: fake.origin })), { agent: 'scout', url: fake.url, principal: owner, clientId: 'c1' })
  // The state is used up.
  await assert.rejects(h.finishSignIn(owner, new URLSearchParams({ state: go3.searchParams.get('state')!, code: 'abc', iss: fake.origin })), /expired or was already used/)

  // Tokens are sealed on disk: never in plain text.
  const files = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('')
  assert.ok(!files.includes('tok1') && !files.includes('r1"'))
  assert.equal(h.signedIn(owner, fake.url), 'oauth')
  assert.deepEqual((await h.tools(owner, fake.url, { fresh: true })).map((x) => x.name), ['list_issues'])

  // The server stops taking the token: the host refreshes once and tries again.
  fake.valid.delete('tok1')
  assert.deepEqual((await h.tools(owner, fake.url, { fresh: true })).map((x) => x.name), ['list_issues'])
  assert.equal(fake.tokens.at(-1).grant_type, 'refresh_token')
  // Ops hear hosts, counts, latency and error classes: no tokens.
  assert.ok(events.length && events.every((m) => !/tok\d|r1/.test(m)))
  assert.ok(events.some((m) => /host=127\.0\.0\.1:\d+ tools=1/.test(m)))

  assert.ok(h.signOut(owner, fake.url))
  assert.equal(h.signedIn(owner, fake.url), undefined)
})

test('a server that takes client metadata documents gets Languid\'s URL as its client id, with no registration', async (t) => {
  const fake = await fakeServers(t, { cimd: true })
  const f = guardedMcpFetch({ trusted: [fake.origin] })
  const as = await authServerMeta(f, fake.origin)
  const c = await clientFor(f, as, { metadataUrl: 'https://languid.example/oauth/mcp-client.json', redirectUri: 'https://languid.example/mcp/oauth/callback' })
  assert.deepEqual(c, { clientId: 'https://languid.example/oauth/mcp-client.json', via: 'cimd' })
  assert.equal(fake.registrations, 0)
})

test('authorization server metadata must name the issuer asked for', async (t) => {
  const fake = await fakeServers(t)
  await assert.rejects(authServerMeta(guardedMcpFetch({ trusted: [fake.origin] }), `${fake.origin}/other`), /different issuer|couldn't find/)
})

test('iss, PKCE and WWW-Authenticate details', () => {
  const as = { issuer: 'https://as.example', authorization_endpoint: 'https://as.example/a', token_endpoint: 'https://as.example/t' }
  assert.equal(issProblem(as, 'https://as.example'), undefined)
  assert.match(issProblem(as, 'https://other.example')!, /different/)
  assert.equal(issProblem(as, null), undefined)
  assert.match(issProblem({ ...as, authorization_response_iss_parameter_supported: true }, null)!, /without saying/)
  const p = pkce()
  assert.equal(p.challenge, crypto.createHash('sha256').update(p.verifier).digest('base64url'))
  assert.deepEqual(parseWwwAuthenticate('Bearer error="invalid_token", resource_metadata="https://x/.well-known/oauth-protected-resource", scope=files:read'), {
    error: 'invalid_token',
    resource_metadata: 'https://x/.well-known/oauth-protected-resource',
    scope: 'files:read',
  })
})

test('the SSRF guard refuses http, private and local addresses, credentials in URLs and Languid itself', async () => {
  for (const bad of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'https://10.0.0.5/mcp', 'https://[::1]/mcp', 'https://localhost/mcp', 'https://box.local/mcp', 'https://pc.tail1234.ts.net/mcp', 'https://u:p@example.com/mcp', 'https://intranet/mcp', 'ftp://example.com']) {
    assert.throws(() => checkMcpUrl(bad), Error, bad)
  }
  assert.throws(() => checkMcpUrl('https://languid.ai/mcp', { selfOrigins: ['https://languid.ai'] }), /Languid itself/)
  assert.equal(checkMcpUrl('https://mcp.linear.app/mcp').host, 'mcp.linear.app')
  // A public name that resolves to a private address is refused as the socket connects.
  await assert.rejects(guardedMcpFetch()('https://localtest.me/mcp', { method: 'POST', headers: {}, body: '{}' }), /private address|cannot resolve|ENOTFOUND|EAI_AGAIN/)
})

test('a sign-in the server stops taking: the refresh failure is logged, turns stop asking with it, and a new sign-in works at once', async (t) => {
  const fake = await fakeServers(t)
  const { h, events } = host(t, fake)
  const owner = 'did:plc:owner'
  const signIn = async () => {
    const go = new URL(await h.startSignIn(owner, 'scout', fake.url))
    fake.challenge = go.searchParams.get('code_challenge')!
    await h.finishSignIn(owner, new URLSearchParams({ state: go.searchParams.get('state')!, code: 'abc', iss: fake.origin }))
  }
  await signIn()
  assert.equal((await h.tools(owner, fake.url, { fresh: true })).length, 1)

  // Revoked at the server: the token and the refresh token both stop working.
  fake.valid.clear()
  fake.revoked = true
  await assert.rejects(h.tools(owner, fake.url, { fresh: true }), (e: unknown) => e instanceof McpError && e.kind === 'auth')
  assert.ok(events.some((m) => /mcp refresh host=\S+ error=invalid_grant/.test(m)), 'the failed refresh is in the ops log')
  assert.ok(events.every((m) => !/tok\d|r1/.test(m)))
  // A sign-in is stored, but the server refuses it: the owner is asked to sign in again.
  assert.equal(h.signedIn(owner, fake.url), 'oauth')
  assert.equal(h.needsSignIn(owner, fake.url), true)

  // Later turns (past the tool cache and the first minute) don't ask the server again with the same dead sign-in.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const calls = fake.calls
  t.mock.timers.tick(15 * 60_000)
  await assert.rejects(h.tools(owner, fake.url), (e: unknown) => e instanceof McpError && e.kind === 'auth')
  assert.equal(fake.calls, calls, 'no request with the refused credential')
  t.mock.timers.reset()

  // The owner signs in again: the next turn uses it straight away.
  fake.revoked = false
  await signIn()
  assert.deepEqual((await h.tools(owner, fake.url)).map((x) => x.name), ['list_issues'])
  assert.equal(h.needsSignIn(owner, fake.url), false)
})

test('a server that refuses the stored sign-in puts up one Inbox card, which goes when the owner signs in again', async (t) => {
  const { AgentMcp } = await import('../src/mcp-host.ts')
  const { cardsFor, setCard, clearCard } = await import('../src/mcp-signin-cards.ts')
  const { inboxPage } = await import('../src/inbox-page.ts')
  const fake = await fakeServers(t)
  const { h } = host(t, fake)
  const owner = 'did:plc:owner'
  // A store the test owns, standing in for host.sqlite's kv_state.
  const kv = new Map<string, unknown>()
  const store = {
    allKv: <T,>() => Object.fromEntries(kv) as Record<string, T>,
    getKv: <T,>(_: string, k: string) => kv.get(k) as T | undefined,
    setKv: (_: string, k: string, v: unknown) => void kv.set(k, v),
    deleteKv: (_: string, k: string) => void kv.delete(k),
  }
  let record: unknown
  const refused: string[] = []
  const m = new AgentMcp({
    owner,
    agentDid: 'did:plc:agent',
    secret: 'test-secret',
    host: h,
    runners: () => ({ online: () => false }) as never,
    record: () => record,
    write: async (r) => void (record = r),
    subject: 'scout',
    signInRefused: (s, principal) => {
      refused.push(s.slug)
      setCard({ owner, principal, url: s.url!, agent: 'scout', slug: s.slug, cred: h.credentialMark(principal, s.url!) }, store)
    },
    signInWorks: (s, principal) => clearCard(owner, principal, s.url!, store),
  })
  await m.save([{ slug: 'linear', url: fake.url, tools: {} }])
  const current = (c: { principal: string; url: string }) => ({ cred: h.credentialMark(c.principal, c.url), hasServer: true })

  // Never signed in: the agent hears it waits on a sign-in, but there's no stored sign-in to call dead.
  await m.prepare()
  assert.deepEqual(refused, [])

  const signIn = async () => {
    const go = new URL(await h.startSignIn(owner, 'scout', fake.url))
    fake.challenge = go.searchParams.get('code_challenge')!
    await h.finishSignIn(owner, new URLSearchParams({ state: go.searchParams.get('state')!, code: 'abc', iss: fake.origin }))
  }
  await signIn()
  await m.prepare()
  assert.equal(m.specs().length, 1)

  // Revoked at the server: the refresh fails, and one card goes up however many turns fail.
  fake.valid.clear()
  fake.revoked = true
  await h.tools(owner, fake.url, { fresh: true }).catch(() => undefined)
  for (let i = 0; i < 3; i++) await m.prepare()
  assert.equal(refused.length, 3)
  const cards = cardsFor(owner, current, store)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].slug, 'linear')
  assert.deepEqual(cardsFor('did:plc:someone-else', current, store), [], 'only its owner sees it')

  // The Inbox shows the server and Sign in again, which starts the sign-in from the agent's Tools settings.
  const html = inboxPage({ items: [], mcp: [{ agent: 'scout', slug: 'linear', name: 'linear.app' }], now: Date.now() }).body
  assert.match(html, /<p class="q">linear\.app<\/p>/)
  assert.match(html, /action="\/agents\/scout\/settings"><input type="hidden" name="action" value="mcp-signin"><input type="hidden" name="slug" value="linear"><button class="yes">Sign in again<\/button>/)
  assert.doesNotMatch(html, /Inbox zero/)

  // Signing in again takes it down (a new sign-in), and so does a working listing.
  fake.revoked = false
  await signIn()
  assert.deepEqual(cardsFor(owner, current, store), [])
  setCard({ owner, principal: owner, url: fake.url, agent: 'scout', slug: 'linear', cred: h.credentialMark(owner, fake.url) }, store)
  await m.prepare()
  assert.equal(kv.size, 0)
  // A card for a server the agent no longer has goes too.
  setCard({ owner, principal: owner, url: fake.url, agent: 'scout', slug: 'linear', cred: h.credentialMark(owner, fake.url) }, store)
  assert.deepEqual(cardsFor(owner, (c) => ({ ...current(c), hasServer: false }), store), [])
  assert.equal(kv.size, 0)
})

test("a refresh asks for the resource the sign-in was granted for, not the server URL as Languid keys it (lhc-executor, 2026-12-14: every refresh 400)", async (t) => {
  const fake = await fakeServers(t)
  const { h, events } = host(t, fake)
  const owner = 'did:plc:owner'
  // Added with a trailing slash: Languid keys it as …/mcp/, the server's metadata names …/mcp, and the token endpoint
  // takes only that (the fake asserts resource on every token request).
  const url = `${fake.url}/`
  const go = new URL(await h.startSignIn(owner, 'scout', url))
  assert.equal(go.searchParams.get('resource'), fake.url)
  fake.challenge = go.searchParams.get('code_challenge')!
  await h.finishSignIn(owner, new URLSearchParams({ state: go.searchParams.get('state')!, code: 'abc', iss: fake.origin }))
  fake.valid.delete('tok1')
  assert.deepEqual((await h.tools(owner, url, { fresh: true })).map((x) => x.name), ['list_issues'])
  assert.equal(fake.tokens.at(-1).grant_type, 'refresh_token')
  assert.equal(fake.tokens.at(-1).resource, fake.url)
  assert.ok(!events.some((m) => /mcp refresh/.test(m)), 'no failed refresh')
})
