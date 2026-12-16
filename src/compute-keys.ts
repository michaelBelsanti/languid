// Settings → Compute: an owner's own Modal and Fly.io tokens. Stored exactly like model keys (model-keys.ts
// KeyConnections): checked with the provider, sealed with LANGUID_SECRET_KEY before they touch disk, refused
// without that key, shown back only as their last four characters, never logged. Each owner's tokens live in
// <home>/compute-auth/<sha256 of their DID>/<provider>.json.
//
// Only the token is kept for now (Cameron, 2026-12-16): agent sandboxes still run on Languid's own Modal account
// (sandboxes.ts). Running them on an owner's own account is not built yet; see docs/context/computers.md.

import crypto from 'node:crypto'
import path from 'node:path'
import { ModalClient, NotFoundError } from 'modal'
import { dropped } from './dropped.ts'
import { type KeyCheck, KeyConnections } from './model-keys.ts'
import { home } from './state.ts'

export type ComputeProvider = 'modal' | 'fly'

const dirOf = (did: string) => path.join(home(), 'compute-auth', crypto.createHash('sha256').update(did).digest('hex'))

/** Modal's token id and secret, as one string: `ak-…:as-…`. */
export const MODAL_TOKEN = /^ak-[A-Za-z0-9]{8,64}:as-[A-Za-z0-9]{8,64}$/
/** A Fly.io token: an access token (`fo1_…`) or a macaroon (`FlyV1 fm2_…`, one or more joined by commas). */
export const FLY_TOKEN = /^(?:FlyV1 )?(?:fo1_|fm1[ar]_|fm2_)[A-Za-z0-9+/=_,-]{20,8000}$/

/** gRPC's UNAUTHENTICATED and PERMISSION_DENIED, as nice-grpc's ClientError carries them. */
const REFUSED = new Set([16, 7])

/** Ask Modal whether a token works: look up a volume by a name nobody uses. Not found means the token was accepted. */
export async function checkModalToken(token: string): Promise<KeyCheck> {
  const [tokenId, tokenSecret] = token.split(':')
  let client: ModalClient | undefined
  try {
    client = new ModalClient({ tokenId, tokenSecret, timeoutMs: 10_000, maxRetries: 0, logLevel: 'error' })
    await client.volumes.fromName(`languid-token-check-${crypto.randomBytes(4).toString('hex')}`)
    return 'ok'
  } catch (e) {
    if (e instanceof NotFoundError) return 'ok'
    const code = (e as { code?: unknown })?.code
    if (typeof code === 'number' && REFUSED.has(code)) return 'invalid'
    if (/unauthenticated|permission denied|invalid token|token.*(?:invalid|not found)/i.test(String((e as Error)?.message ?? ''))) return 'invalid'
    return 'unreachable'
  } finally {
    try {
      client?.close()
    } catch (e) {
      dropped('closing a Modal token check client', e)
    }
  }
}

/** The header a Fly.io token goes in: a macaroon names its own scheme, an access token is a Bearer token. */
export const flyAuthorization = (token: string) => (token.startsWith('FlyV1 ') ? token : /^fm[12]/.test(token) ? `FlyV1 ${token}` : `Bearer ${token}`)

/**
 * Ask Fly.io whether a token works: list the personal organization's apps on the Machines API. Only a 401 means the
 * token is wrong; a deploy token scoped to one app may not list the personal organization's apps and still be good.
 */
export async function checkFlyToken(token: string, fetcher: typeof fetch = fetch): Promise<KeyCheck> {
  try {
    const res = await fetcher('https://api.machines.dev/v1/apps?org_slug=personal', { headers: { authorization: flyAuthorization(token) }, signal: AbortSignal.timeout(10_000) })
    await res.body?.cancel().catch((e) => dropped("cancelling a Fly token check's response body", e))
    if (res.status === 401) return 'invalid'
    return res.status >= 500 ? 'unreachable' : 'ok'
  } catch {
    return 'unreachable'
  }
}

export interface ComputeKeyOptions {
  dir?: (did: string) => string
  check?: (key: string) => Promise<KeyCheck>
}

/** An owner's own Modal token. */
export const modalKeys = (o: ComputeKeyOptions = {}) =>
  new KeyConnections({ provider: 'modal', vendor: 'Modal', pattern: MODAL_TOKEN, check: checkModalToken }, { dir: o.dir ?? dirOf, check: o.check })

/** An owner's own Fly.io token. */
export const flyKeys = (o: ComputeKeyOptions & { fetcher?: typeof fetch } = {}) =>
  new KeyConnections({ provider: 'fly', vendor: 'Fly.io', pattern: FLY_TOKEN, check: (k) => checkFlyToken(k, o.fetcher) }, { dir: o.dir ?? dirOf, check: o.check })

export type ComputeKeys = Record<ComputeProvider, KeyConnections>
