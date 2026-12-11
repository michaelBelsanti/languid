// The public docs (src/docs.ts): /docs/…, /llms.txt, each page's Markdown and social card, the search
// index, robots.txt, the sitemap, and /pricing (where developers look for prices first).
import type http from 'node:http'
import { edgeCached, signedOut } from '../edge-cache.ts'
import { DEFAULT_SERVICE } from '../state.ts'
import { notFoundPage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

const getOrHead = (req: http.IncomingMessage) => req.method === 'GET' || req.method === 'HEAD'

export function docsRoutes(ctx: PageCtx, deps: { openSignup: boolean }): Route[] {
  const { opts, signIn, limit, tooMany, writePage, seeOther, webSession } = ctx
  const origin = () => ('origin' in signIn ? signIn.origin : (opts.url ?? DEFAULT_SERVICE))
  const write = (req: http.IncomingMessage, res: http.ServerResponse, type: string, cache: string, body: string | Buffer, extra?: Record<string, string | number>) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff', ...extra })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  async function docsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const retry = limit('pages', ip)
    if (retry) return tooMany(res, retry)
    const here = origin()
    // Loaded on the first docs request, so the CLI (which imports server.ts) never loads marked.
    const { docAt, docCard, docCardAt, docMarkdown, docRedirect, docsPage, docsSearchJson, llmsFullTxt, llmsTxt, LLMS_LINKS, referenceDocAt } = await import('../docs.ts')
    const moved = docRedirect(url.pathname)
    if (moved) {
      res.writeHead(301, { location: `${moved}${url.search}`, 'cache-control': 'public, max-age=86400' })
      return res.end()
    }
    const card = docCardAt(url.pathname)
    if (card) {
      const png = await docCard(card, here)
      return write(req, res, 'image/png', 'public, max-age=86400', png, { 'content-length': png.length })
    }
    if (url.pathname === '/docs/search.json') return write(req, res, 'application/json; charset=utf-8', 'public, max-age=3600', docsSearchJson(here))
    const llms = url.pathname.replace(/^\/\.well-known\//, '/')
    if (llms === '/llms.txt' || llms === '/llms-full.txt') {
      return write(req, res, 'text/markdown; charset=utf-8', 'no-cache', llms === '/llms.txt' ? llmsTxt(here) : llmsFullTxt(here), { link: LLMS_LINKS })
    }
    const method = referenceDocAt(url.pathname)
    if (method?.as === 'json') return write(req, res, 'application/json; charset=utf-8', 'public, max-age=3600', method.lexicon!, { 'content-disposition': `inline; filename="${method.doc.title}.json"` })
    const found = method ? { doc: method.doc, markdown: method.as === 'md' } : docAt(url.pathname)
    if (found?.markdown) return write(req, res, 'text/markdown; charset=utf-8', 'no-cache', docMarkdown(found.doc, here), { link: LLMS_LINKS, 'x-llms-txt': '/llms.txt' })
    if (!found) return writePage(req, res, notFoundPage(url.pathname))
    // Without a session cookie a docs page is the same for everyone: cacheable at the edge, served stale
    // while the service restarts for a deploy. With one it shows "Open app" (and errors.js), so it stays no-store.
    const anonymous = signedOut(req)
    const page = docsPage(found.doc, here, { signedIn: !anonymous && !!(ctx.logins && 'origin' in signIn && webSession(req.headers.cookie)), openSignup: deps.openSignup })
    if (anonymous && edgeCached(req, res, page)) return
    return writePage(req, res, page)
  }

  return [
    { match: (url, req) => url.pathname === '/pricing' && getOrHead(req), handle: (_url, _req, res) => seeOther(res, '/docs/models#pay-with-languid-credit') },
    {
      match: (url, req) => (url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') && getOrHead(req),
      handle: async (url, req, res) => {
        const { robotsTxt, sitemapXml } = await import('../docs.ts')
        const robots = url.pathname === '/robots.txt'
        return write(req, res, robots ? 'text/plain; charset=utf-8' : 'application/xml; charset=utf-8', 'public, max-age=3600', robots ? robotsTxt(origin()) : sitemapXml(origin()))
      },
    },
    { match: (url, req) => (url.pathname === '/docs' || url.pathname.startsWith('/docs/') || /^\/(\.well-known\/)?llms(-full)?\.txt$/.test(url.pathname)) && getOrHead(req), handle: docsRequest },
  ]
}
