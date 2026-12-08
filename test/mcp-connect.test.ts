// Connecting an agent's own account to an app (src/mcp-connect.ts): the app's handle form, the PDS's
// authorization page read as a browser would, and, against the dev stack's real PDS, signing in and
// consenting as a hosted agent through the PDS's own API.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { authorizeDataOf, clientMatches, ConnectError, consent, CookieJar, connectApp, openAuthorize, pdsFetch, submitHandle } from '../src/mcp-connect.ts'
import type { McpFetch } from '../src/mcp-client.ts'
import { mcpPrincipal } from '../src/mcp-config.ts'
import { McpCredentials } from '../src/mcp-host.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the authorization page’s data, and which clients an app owns', () => {
  const data = { requestUri: 'urn:x', clientId: 'https://knotless.dev/mcp/client.json', clientMetadata: { client_name: 'knotless' }, scope: 'atproto include:dev.knotless.authFull', loginHint: 'a.test', permissionSets: { 'dev.knotless.authFull': { title: 'knotless', detail: 'Keep git repositories' } } }
  const html = `<script>window["__authorizeData"]=JSON.parse(${JSON.stringify(JSON.stringify(data))});document.currentScript.remove();</script>`
  const d = authorizeDataOf(html)!
  assert.equal(d.clientId, data.clientId)
  assert.equal(d.clientName, 'knotless')
  assert.equal(d.scope, data.scope)
  assert.deepEqual(d.permissionSets['dev.knotless.authFull'], { title: 'knotless', detail: 'Keep git repositories' })
  assert.equal(authorizeDataOf('<p>nothing</p>'), undefined)
  const app = connectApp('knotless')!
  assert.ok(clientMatches(app, 'https://knotless.dev/mcp/client-metadata.json'))
  for (const bad of ['https://knotless.dev.evil.com/x', 'http://knotless.dev/x', 'https://evil.com/?https://knotless.dev', 'not a url']) assert.ok(!clientMatches(app, bad), bad)
  const jar = new CookieJar()
  jar.take('https://a.test/x', new Response(null, { headers: [['set-cookie', 'a=1; Path=/'], ['set-cookie', 'b=2; HttpOnly']] }))
  assert.equal(jar.header('https://a.test/y'), 'a=1; b=2')
  assert.equal(jar.header('https://b.test/'), undefined)
})

test('a sign-in as the agent is kept apart from the owner’s', () => {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
  assert.equal(mcpPrincipal('did:plc:owner', 'did:plc:agent', {}), 'did:plc:owner')
  assert.equal(mcpPrincipal('did:plc:owner', 'did:plc:agent', { account: 'agent' }), 'agent:did:plc:agent')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-mcp-'))
  try {
    const creds = new McpCredentials(dir)
    creds.set('agent:did:plc:agent', { kind: 'key', resource: 'https://knotless.dev/mcp', header: 'authorization', value: 'Bearer a' })
    assert.equal(creds.get('did:plc:owner', 'https://knotless.dev/mcp'), undefined)
    assert.equal(creds.get('agent:did:plc:other', 'https://knotless.dev/mcp'), undefined)
    assert.equal(creds.get('agent:did:plc:agent', 'https://knotless.dev/mcp')?.kind, 'key')
    // Sealed at rest: the file holds no token.
    for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('Bearer a'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  }
})

test('the app’s handle form posts the handle and must lead to the PDS', async () => {
  const seen: { url: string; body?: string }[] = []
  const app: McpFetch = async (url, init) => {
    seen.push({ url, ...(init.body ? { body: init.body } : {}) })
    if (init.method === 'GET') return new Response('<form method=post action=/mcp/authorize><input type=hidden name=ask value="tok&amp;1"><input name=handle></form>', { headers: { 'content-type': 'text/html' } })
    return new Response(null, { status: 303, headers: { location: 'https://pds.test/oauth/authorize?client_id=x&request_uri=urn:y' } })
  }
  const to = await submitHandle(app, new CookieJar(), 'https://app.test/mcp/authorize?client_id=c', 'agent.test', 'https://pds.test')
  assert.equal(to, 'https://pds.test/oauth/authorize?client_id=x&request_uri=urn:y')
  assert.equal(seen[1].url, 'https://app.test/mcp/authorize')
  assert.equal(new URLSearchParams(seen[1].body).get('ask'), 'tok&1')
  assert.equal(new URLSearchParams(seen[1].body).get('handle'), 'agent.test')
  await assert.rejects(submitHandle(app, new CookieJar(), 'https://app.test/mcp/authorize', 'agent.test', 'https://other.test'), ConnectError)
})

test('a hosted agent signs in and consents on the dev PDS through its own API', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`, { model: { provider: 'faux', model: 'x' } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  // A loopback client's pushed request, as an app's sign-in starts one.
  const meta = await (await fetch(`${pds}/.well-known/oauth-authorization-server`)).json()
  const redirect = 'http://127.0.0.1/cb'
  const clientId = `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope: 'atproto transition:generic' })}`
  const verifier = crypto.randomBytes(32).toString('base64url')
  const par = await fetch(meta.pushed_authorization_request_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: 'atproto transition:generic', state: 's1', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', login_hint: entry.agent.did }),
  }).then((r) => r.json())
  assert.ok(par.request_uri, JSON.stringify(par))
  const jar = new CookieJar()
  const authorize = `${meta.authorization_endpoint}?${new URLSearchParams({ client_id: clientId, request_uri: par.request_uri })}`
  const { pageUrl, data } = await openAuthorize(pdsFetch, jar, authorize)
  assert.equal(data.clientId, clientId)
  assert.equal(data.scope, 'atproto transition:generic')
  // A wrong password is refused, and nothing comes back.
  await assert.rejects(consent(pdsFetch, jar, { pageUrl, did: entry.agent.did, identifier: entry.agent.did, password: 'wrong-password', scope: data.scope, stopAt: redirect, appOrigins: ['http://127.0.0.1'] }), /refused the sign-in/)
  const back = await consent(pdsFetch, jar, { pageUrl, did: entry.agent.did, identifier: entry.agent.did, password: entry.agent.password, scope: data.scope, stopAt: redirect, appOrigins: ['http://127.0.0.1'] })
  const q = new URL(back).searchParams
  assert.equal(q.get('state'), 's1')
  assert.ok(q.get('code'))
  // The code is good: the token endpoint takes it (DPoP-bound, so a proof goes with it).
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = key.publicKey.export({ format: 'jwk' })
  const proof = (nonce?: string) => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const head = b64({ typ: 'dpop+jwt', alg: 'ES256', jwk })
    const body = b64({ jti: crypto.randomUUID(), htm: 'POST', htu: meta.token_endpoint, iat: Math.floor(Date.now() / 1000), ...(nonce ? { nonce } : {}) })
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    return `${head}.${body}.${sig}`
  }
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: redirect, client_id: clientId, code_verifier: verifier })
  let tok = await fetch(meta.token_endpoint, { method: 'POST', headers: { dpop: proof() }, body: form })
  if (tok.status === 400 && tok.headers.get('dpop-nonce')) tok = await fetch(meta.token_endpoint, { method: 'POST', headers: { dpop: proof(tok.headers.get('dpop-nonce')!) }, body: form })
  const tokens = await tok.json()
  assert.equal(tokens.sub, entry.agent.did, JSON.stringify(tokens))
})
