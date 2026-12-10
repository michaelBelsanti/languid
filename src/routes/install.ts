// What a computer or the CLI fetches to install Languid: /install (/install.sh, /install.ps1), with
// this service's address filled in, and /client-release.json, the release the install pins.
import type http from 'node:http'
import { publishedClientRelease } from '../client-release.ts'
import { installScript } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

const INSTALL_PATHS = new Set(['/install', '/install.sh', '/install.ps1'])

export function installRoutes(ctx: PageCtx, deps: { computersOrigin: () => string }): Route[] {
  const { limit, tooMany, sendJson } = ctx
  /** GET or HEAD under the page limit; otherwise answered here (false). */
  const allowed = (url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 404, { error: 'MethodNotImplemented', message: `${req.method} ${url.pathname}` })
      return false
    }
    const retry = limit('pages', ip)
    if (retry) {
      tooMany(res, retry)
      return false
    }
    return true
  }
  const write = (req: http.IncomingMessage, res: http.ServerResponse, type: string, cache: string, body: string) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
  return [
    {
      match: (url) => url.pathname === '/client-release.json',
      handle: (url, req, res, ip) => {
        if (!allowed(url, req, res, ip)) return
        const release = publishedClientRelease()
        if (!release) return sendJson(res, 503, { error: 'ReleaseUnavailable', message: 'no client release has been published' })
        return write(req, res, 'application/json; charset=utf-8', 'public, max-age=300', JSON.stringify(release))
      },
    },
    {
      match: (url) => INSTALL_PATHS.has(url.pathname),
      handle: (url, req, res, ip) => {
        if (!allowed(url, req, res, ip)) return
        const script = installScript(deps.computersOrigin(), url.pathname === '/install.ps1' ? 'ps1' : 'sh')
        if (!script) return sendJson(res, 404, { error: 'NotFound', message: 'this service has no install script' })
        return write(req, res, 'text/plain; charset=utf-8', 'no-cache', script)
      },
    },
  ]
}
