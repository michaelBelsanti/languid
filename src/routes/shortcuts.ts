// Addresses that only send the browser on: old Settings addresses, and the docs' links to "your
// agent's" pages (/agent/settings?tab=tools), which open the signed-in owner's current agent.
import type http from 'node:http'
import { agentBase } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

const getOrHead = (req: http.IncomingMessage) => req.method === 'GET' || req.method === 'HEAD'
/** The agent pages the docs link to as /agent/<page>. */
const AGENT_PAGE = /^\/agent(?:\/(settings|memory|apps|routines|wakeups|machines|activity|records|evals|standards))?\/?$/

export function shortcutRoutes(ctx: PageCtx, deps: { currentAgent: (names: string[], cookies: string | undefined) => string | undefined }): Route[] {
  const { signIn, reads, pageLimit, tooMany, seeOther, webSession } = ctx

  /** The signed-in owner's current agent's page at `path`, or the front page; under the page limit. */
  const toCurrentAgent = (req: http.IncomingMessage, res: http.ServerResponse, ip: string, path: string) => {
    const who = ctx.logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const agent = who ? deps.currentAgent(reads.agentNamesOf(who.did), req.headers.cookie) : undefined
    seeOther(res, agent ? `${agentBase(agent)}${path}` : '/')
  }

  return [
    // The sidebar's Settings row opens on Models, the first Connections section.
    { match: (url) => url.pathname === '/settings' || url.pathname === '/settings/', handle: (_url, _req, res) => seeOther(res, '/settings/models') },
    {
      // The page's old address, from when it was only ChatGPT.
      match: (url) => url.pathname === '/settings/chatgpt',
      handle: (url, _req, res) => {
        res.writeHead(301, { location: `/settings/models${url.search}` })
        res.end()
      },
    },
    { match: (url) => url.pathname === '/settings/credits', handle: (url, _req, res) => seeOther(res, `/billing${url.search}`) },
    // /settings/tools: the current agent's Tools settings, so docs and messages can link one address for every owner.
    { match: (url, req) => url.pathname === '/settings/tools' && getOrHead(req), handle: (_url, req, res, ip) => toCurrentAgent(req, res, ip, '/settings?tab=tools#mcp') },
    {
      match: (url, req) => AGENT_PAGE.test(url.pathname) && getOrHead(req),
      handle: (url, req, res, ip) => {
        const m = AGENT_PAGE.exec(url.pathname)
        // Machines, then Wake-ups, became Routines; Standards became Evals.
        const page = m?.[1] === 'machines' || m?.[1] === 'wakeups' ? 'routines' : m?.[1] === 'standards' ? 'evals' : m?.[1]
        return toCurrentAgent(req, res, ip, `${page ? `/${page}` : ''}${url.search}`)
      },
    },
  ]
}
