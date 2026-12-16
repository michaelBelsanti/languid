// An OAuth server's metadata (/.well-known/oauth-authorization-server and /.well-known/oauth-protected-resource),
// as the OAuth client fetches it, survives the server being briefly unreachable. Prod logged bursts of "Failed to
// resolve OAuth server metadata for issuer: https://bsky.social" for about 15 minutes (2026-12-15): the client caches
// metadata for a minute only, then every restore and refresh of a Bluesky-hosted sign-in failed until bsky.social
// answered again. A failed fetch (no connection, a 429 or 5xx) is tried once more, then answered with the last copy
// that server gave, up to STALE_MS old. The client still checks it as it checks a fresh one (the issuer must match).

import { dropped } from './dropped.ts'

const WELL_KNOWN = new Set(['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource'])
/** The oldest copy used in place of an answer. */
export const STALE_MS = 24 * 3600_000
const MAX_ENTRIES = 500
const MAX_BYTES = 64 * 1024

interface Copy {
  at: number
  body: string
  contentType: string
}

const failed = (r: Response) => r.status === 429 || r.status >= 500

/** `inner`, with metadata fetches tried twice and answered from the last good copy when both fail. */
export function metadataFallback(inner: typeof fetch, o: { now?: () => number; wait?: (ms: number) => Promise<void>; log?: (msg: string) => void } = {}): typeof fetch {
  const now = o.now ?? Date.now
  const wait = o.wait ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)))
  const log = o.log ?? ((m: string) => console.warn(m))
  const copies = new Map<string, Copy>()
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : undefined
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let url: URL | undefined
    try {
      url = new URL(href)
    } catch {
      url = undefined
    }
    if (method !== 'GET' || !url || !WELL_KNOWN.has(url.pathname)) return inner(input, init)
    const key = url.href
    const signal = init?.signal ?? req?.signal
    const usable = () => {
      const copy = copies.get(key)
      return copy && now() - copy.at <= STALE_MS ? copy : undefined
    }
    let why = ''
    for (let n = 0; n < 2; n++) {
      if (n) await wait(300 + Math.floor(Math.random() * 300))
      try {
        const res = await inner(req ? req.clone() : input, init)
        if (failed(res)) {
          why = `HTTP ${res.status}`
          if (n === 0 || usable()) {
            await res.body?.cancel().catch((e: unknown) => dropped('cancelling a failed metadata body', e))
            continue
          }
          return res
        }
        if (res.status === 200 && /application\/json/i.test(res.headers.get('content-type') ?? '')) {
          const body = await res.clone().text().catch((e: unknown) => void dropped('a metadata body that would not read: not kept', e))
          if (body !== undefined && body.length <= MAX_BYTES) {
            copies.delete(key)
            copies.set(key, { at: now(), body, contentType: res.headers.get('content-type') ?? 'application/json' })
            while (copies.size > MAX_ENTRIES) copies.delete(copies.keys().next().value as string)
          }
        }
        return res
      } catch (e) {
        if (signal?.aborted) throw e
        why = e instanceof Error ? `${e.message}${(e.cause as { code?: string } | undefined)?.code ? ` (${(e.cause as { code: string }).code})` : ''}` : String(e)
        if (n === 0) continue
        if (!usable()) throw e
      }
    }
    // Only reached with a usable copy: the last try failed and one was there.
    const copy = usable() as Copy
    log(`oauth metadata ${key} unreachable (${why}): using the copy from ${Math.round((now() - copy.at) / 60_000)} min ago`)
    return new Response(copy.body, { status: 200, headers: { 'content-type': copy.contentType } })
  }) as typeof fetch
}
