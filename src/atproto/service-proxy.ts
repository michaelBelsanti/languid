// Authenticated XRPC calls as the agent's own atproto account:
//   - PDS-native methods (service omitted or "pds"): direct call to the agent's own PDS session.
//   - PDS service proxying (default for remote services): call the agent's own PDS with an
//     `atproto-proxy: <did>#<fragment>` header; the PDS mints a 60s service-auth JWT signed with
//     the agent's #atproto key and forwards the request.
//   - Direct service auth (`auth: "service-auth"`): mint a short-lived service-auth JWT via
//     `com.atproto.server.getServiceAuth` on the PDS and send it directly to the resolved service
//     endpoint, never exposing the token to scripts or logs.
//
// Before any remote call reaches the PDS or the service, its DID document is resolved and its
// serviceEndpoint is checked against the SSRF guard (https only, no private/loopback/tailnet/6PN
// addresses, and never back into this Languid service itself).

import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { checkHost, didDocument, IdentityError, isPrivateAddress, PLC_URL, xrpcUrl } from './identity.ts'
import { XrpcError, type AgentSession } from './xrpc.ts'

const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
const PLC_DID = /^did:plc:[a-z2-7]{24}$/
const FRAGMENT = /^[a-zA-Z0-9._:-]{1,128}$/
export const XRPC_TIMEOUT_MS = 30_000
export const MAX_XRPC_BODY_BYTES = 256 * 1024
export const MAX_XRPC_RESPONSE_BYTES = 4 * 1024 * 1024

export type ServiceTarget =
  | { kind: 'pds'; canonical: 'pds' }
  | { kind: 'remote'; did: string; canonical: string; fragment?: string }

export interface ResolvedService {
  did: string
  fragment: string
  proxyHeader: string
  endpoint: string
}

/** Bluesky's AppView, as a proxy target: where app.bsky.* calls go when no service is named. */
export const BSKY_APPVIEW = 'did:web:api.bsky.app#bsky_appview'

/**
 * Parse and normalize a service target into a canonical key for policy matching and resolution.
 * Accepts "pds" (or empty/omitted), a DID with optional #fragment (did:web:api.delve.town#bsky_appview),
 * or a hostname / https URL (api.delve.town, https://api.delve.town).
 */
export function parseServiceTarget(raw: unknown): ServiceTarget {
  if (raw === undefined || raw === null) return { kind: 'pds', canonical: 'pds' }
  if (typeof raw !== 'string') throw new IdentityError('service must be a string (a hostname, did:web, did:plc, or "pds")')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'pds' || trimmed.toLowerCase() === 'self') return { kind: 'pds', canonical: 'pds' }

  const hash = trimmed.indexOf('#')
  const base = hash >= 0 ? trimmed.slice(0, hash) : trimmed
  let fragment: string | undefined
  if (hash >= 0) {
    const rawFrag = trimmed.slice(hash + 1)
    if (!FRAGMENT.test(rawFrag)) throw new IdentityError(`invalid service fragment "#${rawFrag}"`)
    fragment = `#${rawFrag}`
  }

  let did: string
  if (base.startsWith('did:')) {
    if (base.startsWith('did:plc:')) {
      if (!PLC_DID.test(base)) throw new IdentityError(`malformed did:plc: ${base}`)
      did = base
    } else if (base.startsWith('did:web:')) {
      const host = base.slice('did:web:'.length).toLowerCase()
      if (!host || host.length > 253 || !HANDLE.test(host)) throw new IdentityError(`invalid or unsupported did:web host: ${base}`)
      did = `did:web:${host}`
    } else {
      throw new IdentityError(`unsupported DID method: ${base}`)
    }
  } else if (base.includes('://')) {
    let u: URL
    try {
      u = new URL(base)
    } catch {
      throw new IdentityError(`invalid service URL: ${base}`)
    }
    if (u.protocol !== 'https:') throw new IdentityError(`refusing ${base}: only https services are supported`)
    if (u.username || u.password || u.port || u.search || (u.pathname && u.pathname !== '/')) {
      throw new IdentityError(`service URL must be an origin without path, port or credentials (got ${base})`)
    }
    const host = u.hostname.toLowerCase()
    if (!HANDLE.test(host)) throw new IdentityError(`invalid service host: ${host}`)
    did = `did:web:${host}`
  } else {
    const host = base.toLowerCase()
    if (!HANDLE.test(host)) throw new IdentityError(`"${raw}" is not a service hostname or DID (use e.g. "api.delve.town", "did:web:api.delve.town#bsky_appview", or "pds")`)
    did = `did:web:${host}`
  }

  return { kind: 'remote', did, canonical: did, ...(fragment ? { fragment } : {}) }
}

/** Human-readable name for a canonical service key ("api.delve.town" for did:web:api.delve.town). */
export function serviceLabel(canonical: string): string {
  if (canonical === 'pds') return "the agent's own account"
  if (canonical.startsWith('did:web:')) return canonical.slice('did:web:'.length)
  return canonical
}

/** Normalize a DID document service entry id ("#bsky_appview" or "did:...#bsky_appview") to "#bsky_appview". */
function serviceFragment(id: unknown, did: string): string | undefined {
  if (typeof id !== 'string' || !id) return undefined
  if (id.startsWith('#')) return FRAGMENT.test(id.slice(1)) ? id : undefined
  if (id.startsWith(`${did}#`)) {
    const f = id.slice(did.length)
    return FRAGMENT.test(f.slice(1)) ? f : undefined
  }
  return undefined
}

/**
 * Resolve a remote service DID to its verified fragment and SSRF-checked HTTPS endpoint.
 * `selfOrigins` (this Languid service's own origin, if known) are always refused so an agent
 * cannot proxy back into Languid itself.
 */
export async function resolveService(
  target: Extract<ServiceTarget, { kind: 'remote' }>,
  localPds: string,
  opts: { signal?: AbortSignal; trusted?: string[]; selfOrigins?: string[] } = {},
): Promise<ResolvedService> {
  const trusted = opts.trusted ?? [new URL(localPds).origin, new URL(PLC_URL()).origin]
  const doc = await didDocument(target.did, trusted, opts.signal)
  if (doc?.id !== target.did) throw new IdentityError(`the DID document for ${target.did} names ${doc?.id}`)
  const rawServices: any[] = Array.isArray(doc.service) ? doc.service : []
  const entries: { fragment: string; endpoint: string }[] = []
  for (const s of rawServices) {
    const fragment = serviceFragment(s?.id, target.did)
    const endpoint = typeof s?.serviceEndpoint === 'string' ? s.serviceEndpoint : undefined
    if (fragment && endpoint) entries.push({ fragment, endpoint })
  }

  if (!entries.length) throw new IdentityError(`${target.did} lists no services in its DID document`)

  let picked: { fragment: string; endpoint: string }
  if (target.fragment) {
    const found = entries.find((e) => e.fragment === target.fragment)
    if (!found) {
      throw new IdentityError(`${target.did} has no service ${target.fragment}; available: ${entries.map((e) => e.fragment).join(', ')}`)
    }
    picked = found
  } else {
    const nonPds = entries.filter((e) => e.fragment !== '#atproto_pds')
    // A host with several services and an AppView among them (api.bsky.app: #bsky_notif, #bsky_appview) means the AppView.
    const appview = nonPds.filter((e) => e.fragment === '#bsky_appview')
    const pool = appview.length === 1 ? appview : nonPds.length ? nonPds : entries
    if (pool.length !== 1) {
      throw new IdentityError(
        `${target.did} lists multiple services (${pool.map((e) => e.fragment).join(', ')}); pass e.g. "${target.did}${pool[0].fragment}"`,
      )
    }
    picked = pool[0]
  }

  let endpoint: URL
  try {
    endpoint = new URL(picked.endpoint)
  } catch {
    throw new IdentityError(`${target.did}${picked.fragment} has an invalid serviceEndpoint`)
  }
  if (endpoint.username || endpoint.password) throw new IdentityError(`${target.did}${picked.fragment} serviceEndpoint has credentials`)
  const selfOrigins = (opts.selfOrigins ?? []).map((u) => {
    try { return new URL(u).origin } catch { return '' }
  }).filter(Boolean)
  if (selfOrigins.includes(endpoint.origin)) {
    throw new IdentityError(`refusing ${target.did}${picked.fragment}: agents cannot proxy calls to Languid itself`)
  }
  await checkHost(endpoint, trusted)
  return { did: target.did, fragment: picked.fragment, proxyHeader: `${target.did}${picked.fragment}`, endpoint: endpoint.origin }
}

/** Socket-level DNS check for direct service-auth calls (prevents DNS rebinding, like web-search.ts). */
function guardedLookup(hostname: string, options: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, '')
    const list = addresses as dns.LookupAddress[]
    if (!list.length) return cb(new IdentityError(`cannot resolve ${hostname}`) as any, '')
    if (list.some((a) => isPrivateAddress(a.address))) return cb(new IdentityError(`refusing ${hostname}: it resolves to a private address`) as any, '')
    if ((options as any).all) return cb(null, list)
    cb(null, list[0].address, list[0].family)
  })
}

/**
 * Direct XRPC call (with an optional bearer token for service-auth JWTs), without following
 * redirects and with socket-level SSRF checks unless the origin is explicitly trusted (dev/test).
 */
async function directServiceCall(
  endpoint: string,
  nsid: string,
  opts: {
    method: 'GET' | 'POST'
    params?: Record<string, unknown>
    body?: string
    token?: string
    trusted: string[]
    signal?: AbortSignal
  },
): Promise<unknown> {
  const url = new URL(xrpcUrl(endpoint, nsid, {}))
  for (const [k, v] of Object.entries(opts.params ?? {})) {
    if (Array.isArray(v)) {
      for (const item of v) if (item !== undefined && item !== null) url.searchParams.append(k, String(item))
    } else if (v !== undefined && v !== null) {
      url.searchParams.set(k, String(v))
    }
  }
  const isTrusted = opts.trusted.includes(url.origin)
  await checkHost(url, opts.trusted)

  const timeout = AbortSignal.timeout(XRPC_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout

  const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    }
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(Buffer.byteLength(opts.body))
    }
    const req = mod.request(
      url,
      {
        method: opts.method,
        ...(isTrusted ? {} : { lookup: guardedLookup as any }),
        headers,
        signal,
      },
      (res) => {
        const code = res.statusCode ?? 0
        if (code >= 300 && code < 400) {
          res.resume()
          return reject(new IdentityError(`${url.origin} answered with a redirect, which is not followed`))
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_XRPC_RESPONSE_BYTES) {
            res.destroy()
            return reject(new IdentityError(`response larger than ${MAX_XRPC_RESPONSE_BYTES} bytes`))
          }
          chunks.push(c)
        })
        res.on('end', () => resolve({ status: code, text: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })

  let data: any = {}
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      if (status >= 200 && status < 300) throw new IdentityError(`${url.origin}${url.pathname} did not return JSON (status ${status})`)
      data = { message: text.slice(0, 500) }
    }
  }
  if (status < 200 || status >= 300) throw new XrpcError(nsid, status, data.error, data.message)
  return data
}

export type AuthMode = 'proxy' | 'service-auth' | 'none'

export interface AuthenticatedXrpcOptions {
  session: AgentSession
  localPds: string
  nsid: string
  target: ServiceTarget
  method: 'GET' | 'POST'
  params?: Record<string, unknown>
  body?: unknown
  auth?: AuthMode
  selfOrigins?: string[]
  trusted?: string[]
  signal?: AbortSignal
}

/**
 * Execute an XRPC call:
 * - target.kind === 'pds': directly against the agent's PDS session.
 * - auth === 'proxy' (default): through the agent's PDS with `atproto-proxy: <did>#<fragment>`.
 * - auth === 'service-auth': mints a short-lived service-auth JWT on the PDS and calls the resolved endpoint directly.
 * - auth === 'none': unauthenticated GET directly to the remote service endpoint (no PDS hop or identity proof).
 */
export async function callAuthenticatedXrpc(opts: AuthenticatedXrpcOptions): Promise<unknown> {
  const bodyJson = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  if (bodyJson !== undefined && Buffer.byteLength(bodyJson) > MAX_XRPC_BODY_BYTES) {
    throw new Error(`body is ${Buffer.byteLength(bodyJson)} bytes as JSON; at most ${MAX_XRPC_BODY_BYTES}`)
  }
  const timeout = AbortSignal.timeout(XRPC_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout

  if (opts.target.kind === 'pds') {
    if (opts.auth !== undefined) throw new Error('auth applies only to remote services (omit auth when calling your own PDS)')
    return opts.session.call(opts.nsid, {
      ...(opts.params ? { params: opts.params } : {}),
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      method: opts.method,
      signal,
    })
  }

  const trusted = opts.trusted ?? [new URL(opts.localPds).origin, new URL(PLC_URL()).origin]

  if (opts.auth === 'none') {
    if (opts.method !== 'GET' || opts.body !== undefined) {
      throw new Error('auth "none" only supports GET queries without a body')
    }
    let endpoint: string
    if (opts.target.did.startsWith('did:web:') && !opts.target.fragment) {
      const origin = `https://${opts.target.did.slice('did:web:'.length)}`
      const selfOrigins = (opts.selfOrigins ?? []).map((u) => {
        try { return new URL(u).origin } catch { return '' }
      }).filter(Boolean)
      if (selfOrigins.includes(origin)) {
        throw new IdentityError(`refusing ${opts.target.did}: agents cannot call Languid itself`)
      }
      endpoint = origin
    } else {
      const resolved = await resolveService(opts.target, opts.localPds, { signal, trusted, selfOrigins: opts.selfOrigins })
      endpoint = resolved.endpoint
    }
    return directServiceCall(endpoint, opts.nsid, {
      method: 'GET',
      params: opts.params,
      trusted,
      signal,
    })
  }

  const resolved = await resolveService(opts.target, opts.localPds, { signal, trusted, selfOrigins: opts.selfOrigins })

  if (opts.auth === 'service-auth') {
    const { token } = await opts.session.call<{ token: string }>('com.atproto.server.getServiceAuth', {
      params: { aud: resolved.did, lxm: opts.nsid },
      signal,
    })
    if (typeof token !== 'string' || !token) throw new Error('PDS returned no service-auth token')
    return directServiceCall(resolved.endpoint, opts.nsid, {
      method: opts.method,
      params: opts.params,
      body: bodyJson,
      token,
      trusted,
      signal,
    })
  }

  return opts.session.call(opts.nsid, {
    ...(opts.params ? { params: opts.params } : {}),
    ...(opts.body !== undefined ? { body: opts.body } : {}),
    method: opts.method,
    headers: { 'atproto-proxy': resolved.proxyHeader },
    signal,
  })
}
