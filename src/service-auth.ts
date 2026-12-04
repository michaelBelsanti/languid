// Apps call Languid on a user's behalf through the user's PDS (atproto service proxying). The app
// signs the user in with atproto OAuth and asks for an `rpc:<method>?aud=did:web:<host>%23languid`
// scope; it sends the call to the PDS with `atproto-proxy: did:web:<host>#languid`; the PDS forwards
// it with a short-lived JWT for that one method, signed with the user's atproto key. Here: the DID
// document that names this service, and the check of those JWTs.

import crypto from 'node:crypto'

/** The only methods an app may call. Everything else needs a session from `languid login`. */
export const APP_METHODS = new Set([
  'ai.languid.agent.run',
  'ai.languid.agent.getRun',
  'ai.languid.agent.stopRun',
  'ai.languid.approval.list',
  'ai.languid.approval.answer',
  // Any atproto account messages an agent, and reads the reply (src/messaging.ts).
  'ai.languid.agent.message',
  'ai.languid.agent.getMessageReply',
])

/** The fragment of this service's entry in its DID document. */
export const SERVICE_ID = '#languid'

/** How far ahead a token may expire: the PDS gives proxied calls 60 seconds. */
const MAX_LIFETIME_S = 5 * 60
/** Clock difference tolerated between the PDS and this host. */
const SKEW_S = 30
const MAX_SEEN = 100_000

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const DID = /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+)$/

/** did:web for a public HTTPS origin; undefined for loopback or anything a PDS couldn't reach. */
export function serviceDid(origin: string | undefined): string | undefined {
  if (!origin) return undefined
  const u = new URL(origin)
  if (u.protocol !== 'https:' || u.port) return undefined
  return `did:web:${u.hostname}`
}

/** The document served at /.well-known/did.json: where PDSes forward proxied calls. */
export function didDocument(did: string, origin: string) {
  return {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: did,
    service: [{ id: SERVICE_ID, type: 'LanguidService', serviceEndpoint: origin }],
  }
}

export const looksLikeJwt = (token: string) => JWT.test(token)

export class ServiceAuthError extends Error {
  error: string
  constructor(error: string, message: string) {
    super(message)
    this.error = error
  }
}

/** The atproto signing key (publicKeyMultibase of `#atproto`) of a DID; `fresh` skips any cache. */
export type KeyResolver = (did: string, fresh: boolean) => Promise<string | undefined>

export class ServiceAuth {
  private seen = new Map<string, number>()
  private opts: { did: string; resolveKey: KeyResolver; now?: () => number }
  constructor(opts: { did: string; resolveKey: KeyResolver; now?: () => number }) {
    this.opts = opts
  }

  /** Check a proxied call's JWT for `nsid`; returns the user's DID, or throws ServiceAuthError. */
  async verify(token: string, nsid: string): Promise<string> {
    const parts = token.split('.')
    if (parts.length !== 3 || !looksLikeJwt(token)) throw new ServiceAuthError('BadJwt', 'malformed token')
    let header: any, payload: any
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    } catch {
      throw new ServiceAuthError('BadJwt', 'malformed token')
    }
    if (header?.alg !== 'ES256K' && header?.alg !== 'ES256') throw new ServiceAuthError('BadJwt', `unsupported alg ${header?.alg}`)
    // OAuth access, refresh and DPoP tokens carry their own typ; only a service token may pass.
    if (header.typ !== undefined && header.typ !== 'JWT') throw new ServiceAuthError('BadJwt', `a ${header.typ} token is not a service token`)
    const { iss, aud, exp, lxm, jti } = payload ?? {}
    // The PDS signs as the user's DID; a "#fragment" names a service of theirs, which isn't the user.
    if (typeof iss !== 'string' || !DID.test(iss)) throw new ServiceAuthError('BadJwtIssuer', 'the token must be issued by a user DID')
    if (aud !== this.opts.did && aud !== this.opts.did + SERVICE_ID) throw new ServiceAuthError('BadJwtAudience', `the token is for ${aud}, not ${this.opts.did}`)
    if (!APP_METHODS.has(nsid)) throw new ServiceAuthError('MethodNotAllowed', `apps can't call ${nsid || 'this path'}; they can call ${[...APP_METHODS].join(', ')}`)
    if (lxm !== nsid) throw new ServiceAuthError('BadJwtLexiconMethod', `the token is for ${lxm ?? 'any method'}, not ${nsid}`)
    const now = Math.floor((this.opts.now?.() ?? Date.now()) / 1000)
    if (typeof exp !== 'number' || exp + SKEW_S <= now) throw new ServiceAuthError('JwtExpired', 'the token has expired')
    if (exp > now + MAX_LIFETIME_S + SKEW_S) throw new ServiceAuthError('BadJwt', `the token lives too long (at most ${MAX_LIFETIME_S}s)`)
    if (typeof jti !== 'string' || !jti || jti.length > 256) throw new ServiceAuthError('BadJwt', 'the token has no jti')

    const data = Buffer.from(`${parts[0]}.${parts[1]}`)
    const sig = Buffer.from(parts[2], 'base64url')
    let ok = await this.check(iss, header.alg, data, sig, false)
    // The user may have rotated their key since it was cached.
    if (!ok) ok = await this.check(iss, header.alg, data, sig, true)
    if (!ok) throw new ServiceAuthError('BadJwtSignature', "the token isn't signed with the issuer's atproto key")

    // Each token is good for one call. Checked after the signature, so others can't burn a jti.
    const key = `${iss} ${jti}`
    this.prune(now)
    if (this.seen.has(key)) throw new ServiceAuthError('BadJwt', 'the token was already used')
    this.seen.set(key, exp + SKEW_S)
    return iss
  }

  private async check(iss: string, alg: string, data: Buffer, sig: Buffer, fresh: boolean): Promise<boolean> {
    let multibase: string | undefined
    try {
      multibase = await this.opts.resolveKey(iss, fresh)
    } catch (e: any) {
      throw new ServiceAuthError('BadJwtIssuer', `cannot resolve ${iss}: ${e?.message ?? e}`)
    }
    if (!multibase) throw new ServiceAuthError('BadJwtIssuer', `${iss} has no atproto signing key`)
    const key = keyFromMultibase(multibase)
    if (key.alg !== alg) return false
    return sig.length === 64 && crypto.verify('sha256', data, { key: key.key, dsaEncoding: 'ieee-p1363' }, sig)
  }

  private prune(now: number) {
    if (this.seen.size < 1000) return
    for (const [k, until] of this.seen) if (until <= now) this.seen.delete(k)
    // Still full of live tokens: drop the oldest. Such a token would then be refused as expired soon anyway.
    while (this.seen.size >= MAX_SEEN) this.seen.delete(this.seen.keys().next().value!)
  }
}

// A compressed EC point wrapped as SubjectPublicKeyInfo, for each curve atproto uses.
const SPKI_PREFIX = {
  ES256K: Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex'),
  ES256: Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'),
}

/** A did:key-style multibase key (secp256k1 or P-256) as a Node key. */
export function keyFromMultibase(multibase: string): { alg: 'ES256K' | 'ES256'; key: crypto.KeyObject } {
  if (!multibase.startsWith('z')) throw new ServiceAuthError('BadJwtIssuer', 'unsupported key encoding')
  const bytes = base58btc(multibase.slice(1))
  let alg: 'ES256K' | 'ES256'
  // Multicodec varints: secp256k1-pub 0xe7, p256-pub 0x1200.
  if (bytes[0] === 0xe7 && bytes[1] === 0x01) alg = 'ES256K'
  else if (bytes[0] === 0x80 && bytes[1] === 0x24) alg = 'ES256'
  else throw new ServiceAuthError('BadJwtIssuer', 'unsupported key type')
  const point = bytes.subarray(2)
  if (point.length !== 33 || (point[0] !== 2 && point[0] !== 3)) throw new ServiceAuthError('BadJwtIssuer', 'malformed key')
  try {
    return { alg, key: crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX[alg], point]), format: 'der', type: 'spki' }) }
  } catch {
    throw new ServiceAuthError('BadJwtIssuer', 'malformed key')
  }
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function base58btc(s: string): Buffer {
  if (s.length > 128) throw new ServiceAuthError('BadJwtIssuer', 'malformed key')
  let n = 0n
  for (const c of s) {
    const i = ALPHABET.indexOf(c)
    if (i < 0) throw new ServiceAuthError('BadJwtIssuer', 'malformed key')
    n = n * 58n + BigInt(i)
  }
  const hex = n === 0n ? '' : n.toString(16)
  const body = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex')
  const zeros = s.match(/^1*/)![0].length
  return Buffer.concat([Buffer.alloc(zeros), body])
}

/** Encode a public key as a multibase key, as a DID document would list it (used by tests). */
export function multibaseFromKey(key: crypto.KeyObject): string {
  const jwk = key.export({ format: 'jwk' }) as { crv?: string; x?: string; y?: string }
  const x = Buffer.from(jwk.x!, 'base64url')
  const y = Buffer.from(jwk.y!, 'base64url')
  const prefix = jwk.crv === 'secp256k1' ? [0xe7, 0x01] : [0x80, 0x24]
  const bytes = Buffer.from([...prefix, 2 + (y[y.length - 1] & 1), ...x])
  let n = BigInt(`0x${bytes.toString('hex')}`)
  let out = ''
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = `1${out}`
  }
  return `z${out}`
}
