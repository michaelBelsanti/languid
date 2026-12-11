// GET /avatar/<did>: an account's profile picture, from the cache in src/avatars.ts. Pages link it as
// /avatar/<did>?v=<cid>, which is served immutable for a year; unversioned, it's a day, then revalidated. Only a
// signed-in browser makes this service look an account up; anyone gets what's already cached. With no picture
// to show, it answers a transparent image, so the initial under it shows and the page never has a broken image.
import type http from 'node:http'
import { AVATAR_DID, type Avatars } from '../avatars.ts'
import type { PageCtx, Route } from './ctx.ts'

const PREFIX = '/avatar/'
/** A transparent square: what "no picture" looks like. */
const NONE = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
export const AVATAR_IMMUTABLE = 'public, max-age=31536000, immutable'
export const AVATAR_CACHE = 'public, max-age=86400, stale-while-revalidate=604800'
const NONE_CACHE = 'public, max-age=300'

const getOrHead = (req: http.IncomingMessage) => req.method === 'GET' || req.method === 'HEAD'

/** The DID in an /avatar/ path, or undefined when it isn't one this route serves. */
export function avatarPathDid(pathname: string): string | undefined {
  let did: string
  try {
    did = decodeURIComponent(pathname.slice(PREFIX.length))
  } catch {
    return undefined
  }
  return AVATAR_DID.test(did) ? did : undefined
}

export function avatarRoutes(ctx: PageCtx, deps: { avatars: Avatars }): Route[] {
  return [
    {
      match: (url, req) => url.pathname.startsWith(PREFIX) && getOrHead(req),
      handle: async (url, req, res) => {
        const did = avatarPathDid(url.pathname)
        const base = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'cross-origin-resource-policy': 'same-origin' }
        if (!did) {
          res.writeHead(400, { ...base, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          return res.end(req.method === 'HEAD' ? undefined : 'Not an account DID.')
        }
        const who = ctx.logins && 'origin' in ctx.signIn ? ctx.webSession(req.headers.cookie) : undefined
        // Looking an account up costs an outbound fetch and cache space: at most the page rate per signed-in owner;
        // past it, only what's already cached.
        const pic = await deps.avatars.get(did, { fetch: !!who && !ctx.limit('pages', `avatar:${who.did}`) })
        if (!pic) {
          res.writeHead(200, { ...base, 'content-type': 'image/svg+xml', 'cache-control': NONE_CACHE, 'x-avatar': 'none' })
          return res.end(req.method === 'HEAD' ? undefined : NONE)
        }
        const etag = `"${pic.cid}"`
        const cache = url.searchParams.get('v') === pic.cid ? AVATAR_IMMUTABLE : AVATAR_CACHE
        const inm = req.headers['if-none-match']
        if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
          res.writeHead(304, { ...base, etag, 'cache-control': cache })
          return res.end()
        }
        res.writeHead(200, { ...base, 'content-type': pic.type, 'content-length': String(pic.body.length), etag, 'cache-control': cache })
        res.end(req.method === 'HEAD' ? undefined : pic.body)
      },
    },
  ]
}
