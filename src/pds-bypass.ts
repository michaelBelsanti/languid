// The installation's own PDS limits requests per IP (PDS_RATE_LIMITS_ENABLED). The service makes many calls from one
// address for every agent and owner, so it sends the PDS's bypass key (PDS_RATE_LIMIT_BYPASS_KEY, shared through
// LANGUID_PDS_RATE_LIMIT_BYPASS_KEY) on its own requests there, and only there.
//
// On Fly the service can also reach that PDS over the private network (LANGUID_PDS_PRIVATE_URL, e.g.
// http://languid-pds.internal:3000): no TLS handshake, no trip through Fly's edge, no gzip to inflate. Measured
// from the host on 2026-12-10: about 2 ms a call there against 40 to 200 ms through https://pds.languid.ai. Only
// requests without a DPoP proof go that way: an OAuth session's proof signs the public URL, and the PDS checks it
// against its own. Password sessions and unauthenticated reads carry none. When the private address doesn't
// answer at all (a network error, never an HTTP status), the call goes to the public URL and the private
// route rests for a minute.

import { getEnv } from './config.ts'

let installed = false

/** Errors from before a request left: connecting failed, so sending it elsewhere can't write twice. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])

/** How long the private route rests after it failed to connect. */
export const PRIVATE_REST_MS = 60_000

export interface PdsRoute {
  /** The PDS's public URL: requests to its origin are the ones changed. */
  pds: string | undefined
  /** LANGUID_PDS_RATE_LIMIT_BYPASS_KEY. */
  key?: string
  /** LANGUID_PDS_PRIVATE_URL. */
  privateUrl?: string
  log?: (msg: string) => void
  now?: () => number
}

/** A fetch that sends `pds`'s own requests with the bypass key and, when it can, over the private URL. */
export function pdsFetch(inner: typeof fetch, o: PdsRoute): typeof fetch | undefined {
  let origin: string
  let priv: URL | undefined
  try {
    origin = new URL(o.pds ?? '').origin
    priv = o.privateUrl ? new URL(o.privateUrl) : undefined
  } catch {
    return undefined
  }
  if (!o.key && !priv) return undefined
  const now = o.now ?? Date.now
  let restUntil = 0
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let parsed: URL | undefined
    try {
      parsed = new URL(url)
    } catch {
      parsed = undefined
    }
    if (parsed?.origin !== origin) return inner(input, init)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (o.key) headers.set('x-ratelimit-bypass', o.key)
    // A Request carries its own body and URL: leave its route alone.
    const direct = priv && !(input instanceof Request) && !headers.has('dpop') && now() >= restUntil
    if (!direct) return inner(input, o.key ? { ...init, headers } : init)
    const there = new URL(parsed.pathname + parsed.search, priv)
    const privHeaders = new Headers(headers)
    // Inflating gzip costs the host CPU; over the private network the bytes are free.
    if (!privHeaders.has('accept-encoding')) privHeaders.set('accept-encoding', 'identity')
    try {
      return await inner(there, { ...init, headers: privHeaders })
    } catch (e) {
      if (init?.signal?.aborted) throw e
      const code = (e as { cause?: { code?: string } })?.cause?.code
      restUntil = now() + PRIVATE_REST_MS
      o.log?.(`pds: the private route failed (${code ?? (e instanceof Error ? e.message : String(e))}), using ${origin} for a minute`)
      // Sent again only when it never reached the PDS: a write that failed later may have landed.
      if (!code || !NEVER_SENT.has(code)) throw e
      return inner(input, o.key ? { ...init, headers } : init)
    }
  }) as typeof fetch
}

/** Route every fetch to `pds`'s origin through pdsFetch, once per process. No key and no private URL: nothing changes. */
export function sendPdsBypass(pds: string | undefined, key = getEnv('LANGUID_PDS_RATE_LIMIT_BYPASS_KEY'), privateUrl = getEnv('LANGUID_PDS_PRIVATE_URL')): void {
  if (installed) return
  const wrapped = pdsFetch(globalThis.fetch, { pds, key, privateUrl, log: (m) => console.log(m) })
  if (!wrapped) return
  installed = true
  globalThis.fetch = wrapped
}
