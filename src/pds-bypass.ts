// The installation's own PDS limits requests per IP (PDS_RATE_LIMITS_ENABLED). The service makes many calls from one
// address for every agent and owner, so it sends the PDS's bypass key (PDS_RATE_LIMIT_BYPASS_KEY, shared through
// LANGUID_PDS_RATE_LIMIT_BYPASS_KEY) on its own requests there, and only there.

let installed = false

/** Add the bypass header to every fetch to `pds`'s origin, once per process. No key: nothing changes. */
export function sendPdsBypass(pds: string | undefined, key = process.env.LANGUID_PDS_RATE_LIMIT_BYPASS_KEY): void {
  if (installed || !pds || !key) return
  let origin: string
  try {
    origin = new URL(pds).origin
  } catch {
    return
  }
  installed = true
  const inner = globalThis.fetch
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let same = false
    try {
      same = new URL(url).origin === origin
    } catch {
      same = false
    }
    if (!same) return inner(input, init)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set('x-ratelimit-bypass', key)
    return inner(input, { ...init, headers })
  }) as typeof fetch
}
