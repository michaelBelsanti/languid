// Reading other accounts' public repos: resolve a handle or DID to its PDS, then make
// unauthenticated XRPC queries there.
//
// The agent picks the repo, and a DID document can name any URL as its PDS, so every request to a
// host the operator didn't configure goes through guardedFetch: https only, no redirects, no private,
// loopback, link-local or tailnet (100.64/10) addresses, a timeout and a size cap. The addresses are
// checked as the socket connects (src/net-guard.ts), so a DNS answer that changes between a check
// and the connection (rebinding) can't get past it.

import dns from 'node:dns/promises'
import net from 'node:net'
import { safeFetch } from '../net-guard.ts'
import { dropped } from '../dropped.ts'
import { getEnv } from '../config.ts'
import { allowsResolved, privateHint } from '../private-hosts.ts'

const TIMEOUT_MS = 10_000
const MAX_BYTES = 4 * 1024 * 1024

const PUBLIC_PLC = 'https://plc.directory'
export const PLC_URL = () => getEnv('LANGUID_PLC') || PUBLIC_PLC

export class IdentityError extends Error {}

const blocked = new net.BlockList()
for (const [addr, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3], // multicast and reserved, up to 255.255.255.255
] as const) {
  blocked.addSubnet(addr, bits, 'ipv4')
}
for (const [addr, bits] of [
  ['::', 96], // unspecified (::/128), loopback (::1/128), and deprecated IPv4-compatible (::/96)
  ['::ffff:0:0:0', 96], // IPv4-translated (RFC 2765)
  ['100::', 64], // discard-only (RFC 6666)
  ['2001::', 32], // Teredo
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10], // deprecated site-local
  ['ff00::', 8],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48], // local-use IPv4/IPv6 translation (RFC 8215)
] as const) {
  blocked.addSubnet(addr, bits, 'ipv6')
}

/** Parse a valid IPv6 literal into its eight 16-bit groups. */
function parseIPv6(address: string): number[] | undefined {
  let addr = address.toLowerCase()
  const lastColon = addr.lastIndexOf(':')
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const parts = addr.slice(lastColon + 1).split('.').map(Number)
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined
    const hi = ((parts[0] << 8) | parts[1]).toString(16)
    const lo = ((parts[2] << 8) | parts[3]).toString(16)
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = addr.split('::')
  if (halves.length > 2) return undefined
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return undefined
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return undefined
  const nums = groups.map((g) => Number.parseInt(g, 16))
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return undefined
  return nums
}

/** Whether an IP address is one an agent must not reach. */
export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address)
  if (family === 4) return blocked.check(address, 'ipv4')
  if (family === 6) {
    const groups = parseIPv6(address)
    if (!groups) return true
    if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
      const ipv4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
      return blocked.check(ipv4, 'ipv4')
    }
    return blocked.check(address, 'ipv6')
  }
  return true
}

/**
 * Refuse hosts an agent must not reach, unless the operator configured them (`trusted` origins). An
 * early answer only: the connection itself must still go through src/net-guard.ts, which checks the
 * addresses it connects to.
 */
export async function checkHost(u: URL, trusted: string[]) {
  if (trusted.includes(u.origin)) return
  if (u.protocol !== 'https:') throw new IdentityError(`refusing ${u.origin}: only https hosts can be read`)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address)
  if (!addresses.length) throw new IdentityError(`cannot resolve ${host}`)
  if (!allowsResolved(host, addresses.filter(isPrivateAddress))) throw new IdentityError(`refusing ${host}: it resolves to a private address${privateHint(host)}`)
}

/** GET a URL, its host checked as it connects. Redirects are not followed. */
async function guardedGet(url: string, trusted: string[], signal?: AbortSignal): Promise<{ status: number; ok: boolean; text: string }> {
  const u = new URL(url)
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const res = await safeFetch(u, {
    trusted,
    error: (m) => new IdentityError(m),
    headers: { accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (res.status >= 300 && res.status < 400) throw new IdentityError(`${u.origin} answered with a redirect, which is not followed`)
  return { status: res.status, ok: res.ok, text: await readCapped(res) }
}

/**
 * GET a JSON document. `trusted` origins (the installation's own PDS and PLC) skip the address
 * checks: they're configured by the operator, and on a dev stack they're on localhost.
 */
export async function guardedFetch(url: string, trusted: string[], signal?: AbortSignal): Promise<any> {
  const { status, ok, text } = await guardedGet(url, trusted, signal)
  let data: any
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    const u = new URL(url)
    throw new IdentityError(`${u.origin}${u.pathname} did not return JSON (status ${status})`)
  }
  if (!ok) {
    const e = new IdentityError(`${new URL(url).pathname}: ${status} ${data.error ?? ''} ${data.message ?? ''}`.trim())
    ;(e as any).error = data.error
    throw e
  }
  return data
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      throw new IdentityError(`response larger than ${MAX_BYTES} bytes`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/

export interface ResolvedRepo {
  did: string
  /** Base URL of the account's PDS. */
  pds: string
}

/**
 * Resolve a handle or DID to its DID and PDS. Accounts on the installation's own PDS are found there
 * first, which is also how a dev stack's private PLC is handled.
 */
export async function resolveRepo(identifier: string, localPds: string, signal?: AbortSignal): Promise<ResolvedRepo> {
  const id = identifier.trim().replace(/^@/, '').replace(/^at:\/\//, '')
  const trusted = [new URL(localPds).origin, new URL(PLC_URL()).origin]
  let did: string
  if (DID.test(id)) did = id
  else if (HANDLE.test(id)) did = await resolveHandle(id.toLowerCase(), localPds, trusted, signal)
  else throw new IdentityError(`"${identifier}" is not a handle or DID`)

  try {
    await guardedFetch(xrpcUrl(localPds, 'com.atproto.repo.describeRepo', { repo: did }), trusted, signal)
    return { did, pds: new URL(localPds).origin }
  } catch (e) {
    dropped('Not an account on this PDS', e)
  }
  const doc = await didDocument(did, trusted, signal)
  const service = (doc.service ?? []).find((s: any) => typeof s?.id === 'string' && s.id.endsWith('#atproto_pds'))
  const endpoint = typeof service?.serviceEndpoint === 'string' ? service.serviceEndpoint : undefined
  if (!endpoint) throw new IdentityError(`${did} names no PDS in its DID document`)
  let pds: URL
  try {
    pds = new URL(endpoint)
  } catch {
    throw new IdentityError(`${did} has an invalid PDS endpoint`)
  }
  return { did, pds: pds.origin }
}

/**
 * The handle a DID claims, only if that handle resolves back to the same DID; undefined otherwise.
 * Accounts on the installation's own PDS are asked there (it checks the handle itself). Anyone can
 * put any handle in their DID document, so a one-way claim is never returned.
 */
export async function verifiedHandle(did: string, localPds: string, signal?: AbortSignal): Promise<string | undefined> {
  if (!DID.test(did)) return undefined
  const trusted = [new URL(localPds).origin, new URL(PLC_URL()).origin]
  try {
    const r = await guardedFetch(xrpcUrl(localPds, 'com.atproto.repo.describeRepo', { repo: did }), trusted, signal)
    if (r.did === did && r.handleIsCorrect === true && typeof r.handle === 'string' && HANDLE.test(r.handle)) return r.handle.toLowerCase()
  } catch (e) {
    dropped('Not an account on this PDS', e)
  }
  try {
    const doc = await didDocument(did, trusted, signal)
    const aka = (Array.isArray(doc.alsoKnownAs) ? doc.alsoKnownAs : []).find((a: unknown) => typeof a === 'string' && a.startsWith('at://'))
    const handle = typeof aka === 'string' ? aka.slice('at://'.length).toLowerCase() : ''
    if (!HANDLE.test(handle)) return undefined
    return (await resolveHandle(handle, localPds, trusted, signal)) === did ? handle : undefined
  } catch {
    return undefined
  }
}

/**
 * The DID a handle names, or null when it names nobody: the local PDS first, then the handle's own DNS TXT record and
 * https://<handle>/.well-known/atproto-did (guarded), and only when the DID's document names the handle back. A PDS
 * looks up handles under its own domain only among its accounts, so pds.languid.ai answered HandleNotFound for
 * cameron.pds-test.languid.ai, an account on another PDS (2026-12-14).
 */
export async function handleDid(handle: string, localPds: string, signal?: AbortSignal): Promise<string | null> {
  const h = handle.trim().toLowerCase()
  if (!HANDLE.test(h)) return null
  const trusted = [new URL(localPds).origin, new URL(PLC_URL()).origin]
  let did: string
  try {
    did = await resolveHandle(h, localPds, trusted, signal)
  } catch (e) {
    if (e instanceof IdentityError) return null
    throw e
  }
  return (await verifiedHandle(did, localPds, signal)) === h ? did : null
}

/** The atproto signing key (publicKeyMultibase of `#atproto`) in a DID's document; undefined if it lists none. */
export async function atprotoSigningKey(did: string, localPds: string, signal?: AbortSignal): Promise<string | undefined> {
  if (!DID.test(did)) return undefined
  const trusted = [new URL(localPds).origin, new URL(PLC_URL()).origin]
  const doc = await didDocument(did, trusted, signal)
  if (doc?.id !== did) throw new IdentityError(`the DID document for ${did} names ${doc?.id}`)
  const methods = Array.isArray(doc.verificationMethod) ? doc.verificationMethod : []
  const vm = methods.find((m: any) => m?.id === '#atproto' || m?.id === `${did}#atproto`)
  return typeof vm?.publicKeyMultibase === 'string' ? vm.publicKeyMultibase : undefined
}

async function resolveHandle(handle: string, localPds: string, trusted: string[], signal?: AbortSignal): Promise<string> {
  try {
    const r = await guardedFetch(xrpcUrl(localPds, 'com.atproto.identity.resolveHandle', { handle }), trusted, signal)
    if (typeof r.did === 'string' && DID.test(r.did)) return r.did
  } catch (e) {
    dropped('The PDS only knows its own handles unless it has an AppView to ask; resolve it ourselves', e)
  }
  try {
    const records = await dns.resolveTxt(`_atproto.${handle}`)
    for (const r of records) {
      const m = /^did=(did:[^\s]+)$/.exec(r.join(''))
      if (m && DID.test(m[1])) return m[1]
    }
  } catch (e) {
    dropped('No TXT record: try the well-known file', e)
  }
  const res = await guardedGet(`https://${handle}/.well-known/atproto-did`, trusted, signal).catch((e) => {
    console.warn(`identity: well-known lookup for ${handle} failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })
  const did = res?.ok ? res.text.trim().slice(0, 2048) : ''
  if (DID.test(did)) return did
  throw new IdentityError(`cannot resolve handle ${handle}`)
}

export async function didDocument(did: string, trusted: string[], signal?: AbortSignal): Promise<any> {
  if (did.startsWith('did:plc:')) {
    if (!/^did:plc:[a-z2-7]{24}$/.test(did)) throw new IdentityError(`malformed did:plc: ${did}`)
    // A dev stack's private PLC (LANGUID_PLC) knows only its own DIDs; everything else is on the public one.
    const directories = [...new Set([PLC_URL(), PUBLIC_PLC])]
    for (const [i, plc] of directories.entries()) {
      try {
        return await guardedFetch(`${plc}/${did}`, trusted, signal)
      } catch (e: any) {
        const unknown = e instanceof IdentityError && /: 404\b/.test(e.message)
        if (!unknown || i === directories.length - 1) throw new IdentityError(`${new URL(plc).host} cannot resolve ${did}: ${e.message}`)
      }
    }
  }
  if (did.startsWith('did:web:')) {
    let host: string
    try {
      host = decodeURIComponent(did.slice('did:web:'.length))
    } catch {
      throw new IdentityError(`malformed did:web: ${did}`)
    }
    if (host.length > 253 || !HANDLE.test(host)) throw new IdentityError(`invalid or unsupported did:web host: ${did}`)
    return guardedFetch(`https://${host}/.well-known/did.json`, trusted, signal)
  }
  throw new IdentityError(`unsupported DID method: ${did}`)
}

export function xrpcUrl(base: string, nsid: string, params: Record<string, unknown> = {}): string {
  const u = new URL(`/xrpc/${nsid}`, base)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
  return u.toString()
}
