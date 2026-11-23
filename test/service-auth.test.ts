import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { ServiceAuth, ServiceAuthError, didDocument, keyFromMultibase, multibaseFromKey, serviceDid } from '../src/service-auth.ts'

const SERVICE = 'did:web:languid.ai'
const USER = 'did:plc:abcdefghijklmnopqrstuvwx'

function keys(curve: 'secp256k1' | 'prime256v1') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: curve })
  return { privateKey, multibase: multibaseFromKey(publicKey), alg: curve === 'secp256k1' ? 'ES256K' : 'ES256' }
}

function sign(k: { privateKey: crypto.KeyObject; alg: string }, payload: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const h = Buffer.from(JSON.stringify({ alg: k.alg, typ: 'JWT', ...header })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.sign('sha256', Buffer.from(`${h}.${p}`), { key: k.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  return `${h}.${p}.${sig}`
}

const claims = (over: Record<string, unknown> = {}) => ({
  iss: USER,
  aud: SERVICE,
  lxm: 'ai.languid.agent.run',
  exp: Math.floor(Date.now() / 1000) + 60,
  iat: Math.floor(Date.now() / 1000),
  jti: crypto.randomBytes(16).toString('hex'),
  ...over,
})

const auth = (multibase: string | (() => string)) =>
  new ServiceAuth({ did: SERVICE, resolveKey: async () => (typeof multibase === 'function' ? multibase() : multibase) })

const refused = async (p: Promise<unknown>, error: string) => {
  await assert.rejects(p, (e: any) => e instanceof ServiceAuthError && e.error === error)
}

test('multibase keys round-trip on both curves', () => {
  for (const curve of ['secp256k1', 'prime256v1'] as const) {
    const k = keys(curve)
    assert.equal(keyFromMultibase(k.multibase).alg, k.alg)
  }
  assert.throws(() => keyFromMultibase('zQ3sh'), (e: any) => e instanceof ServiceAuthError)
})

test('a proxied token for an app method passes, on both curves, with or without the service fragment', async () => {
  for (const curve of ['secp256k1', 'prime256v1'] as const) {
    const k = keys(curve)
    const a = auth(k.multibase)
    assert.equal(await a.verify(sign(k, claims()), 'ai.languid.agent.run'), USER)
    assert.equal(await a.verify(sign(k, claims({ aud: `${SERVICE}#languid`, lxm: 'ai.languid.approval.answer' })), 'ai.languid.approval.answer'), USER)
  }
})

test('refuses wrong audience, method, expiry, lifetime, issuer and reuse', async () => {
  const k = keys('secp256k1')
  const a = auth(k.multibase)
  await refused(a.verify(sign(k, claims({ aud: 'did:web:evil.example' })), 'ai.languid.agent.run'), 'BadJwtAudience')
  await refused(a.verify(sign(k, claims({ lxm: 'ai.languid.agent.getRun' })), 'ai.languid.agent.run'), 'BadJwtLexiconMethod')
  await refused(a.verify(sign(k, claims({ lxm: undefined })), 'ai.languid.agent.run'), 'BadJwtLexiconMethod')
  await refused(a.verify(sign(k, claims({ lxm: 'ai.languid.agent.delete' })), 'ai.languid.agent.delete'), 'MethodNotAllowed')
  await refused(a.verify(sign(k, claims({ lxm: 'ai.languid.tool.stream' })), 'ai.languid.tool.stream'), 'MethodNotAllowed')
  await refused(a.verify(sign(k, claims({ exp: Math.floor(Date.now() / 1000) - 120 })), 'ai.languid.agent.run'), 'JwtExpired')
  await refused(a.verify(sign(k, claims({ exp: Math.floor(Date.now() / 1000) + 3600 })), 'ai.languid.agent.run'), 'BadJwt')
  await refused(a.verify(sign(k, claims({ jti: undefined })), 'ai.languid.agent.run'), 'BadJwt')
  await refused(a.verify(sign(k, claims({ iss: `${USER}#atproto_labeler` })), 'ai.languid.agent.run'), 'BadJwtIssuer')
  await refused(a.verify(sign(k, claims(), { typ: 'at+jwt' }), 'ai.languid.agent.run'), 'BadJwt')
  const once = sign(k, claims())
  assert.equal(await a.verify(once, 'ai.languid.agent.run'), USER)
  await refused(a.verify(once, 'ai.languid.agent.run'), 'BadJwt')
})

test("refuses a token signed with someone else's key, and picks up a rotated key", async () => {
  const mine = keys('secp256k1')
  const other = keys('secp256k1')
  await refused(auth(mine.multibase).verify(sign(other, claims()), 'ai.languid.agent.run'), 'BadJwtSignature')
  await refused(auth(mine.multibase).verify(sign(keys('prime256v1'), claims()), 'ai.languid.agent.run'), 'BadJwtSignature')
  // Cached key is stale; the fresh lookup finds the new one.
  const a = new ServiceAuth({ did: SERVICE, resolveKey: async (_did, fresh) => (fresh ? other.multibase : mine.multibase) })
  assert.equal(await a.verify(sign(other, claims()), 'ai.languid.agent.run'), USER)
})

test('the DID document names the service at the public origin only', () => {
  assert.equal(serviceDid('https://languid.ai'), SERVICE)
  assert.equal(serviceDid('http://127.0.0.1:8080'), undefined)
  assert.deepEqual(didDocument(SERVICE, 'https://languid.ai').service, [{ id: '#languid', type: 'LanguidService', serviceEndpoint: 'https://languid.ai' }])
})
