// Signed-out pages that are the same for everyone at one URL (the docs, the front page): cacheable at
// an edge and revalidated by ETag. languid.ai and www have been DNS only, straight to Fly, since
// 2026-12-16, so the s-maxage and stale-* parts are inert there; only the browser's ETag revalidation applies.
import crypto from 'node:crypto'
import type http from 'node:http'
import type { Page } from './oauth.ts'
import { SESSION_COOKIE } from './oauth.ts'

/**
 * Browsers revalidate each time (a 304 by ETag), an edge cache keeps the page 10 minutes, and serves
 * it stale for a day while revalidating and for a week while the service is down (a deploy restarts
 * its one machine: 2026-12-09, a docs tab hung for 35 s on a 503).
 */
export const DOCS_CACHE = 'public, max-age=0, must-revalidate, s-maxage=600, stale-while-revalidate=86400, stale-if-error=604800, no-transform'

/** Whether a request carries no session cookie, so the page it gets is the signed-out one. */
export const signedOut = (req: http.IncomingMessage) => !(req.headers.cookie ?? '').includes(`${SESSION_COOKIE}=`)

/**
 * Marks a signed-out 200 page cacheable at the edge. Answers a matching If-None-Match with a 304 and
 * returns true; otherwise adds the cache headers to the page and returns false, for the caller to write it.
 */
export function edgeCached(req: http.IncomingMessage, res: http.ServerResponse, page: Page): boolean {
  if (page.status !== 200) return false
  const etag = `"${crypto.createHash('sha256').update(page.body).digest('base64url').slice(0, 22)}"`
  const cache = { 'cache-control': DOCS_CACHE, etag, vary: 'Cookie' }
  // Cloudflare compresses the page and weakens the tag (W/"…"), so compare without that, as RFC 9110 does for If-None-Match.
  if (
    String(req.headers['if-none-match'] ?? '')
      .split(',')
      .some((t) => t.trim().replace(/^W\//, '') === etag)
  ) {
    res.writeHead(304, cache)
    res.end()
    return true
  }
  page.headers = { ...page.headers, ...cache }
  return false
}
