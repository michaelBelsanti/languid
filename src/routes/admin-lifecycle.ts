// /admin/lifecycle: the run lifecycle statechart, and a thread's records replayed through it (src/lifecycle-page.ts).
// The installation owner and admins only; everyone else gets not-found.
import type http from 'node:http'
import { isAdmin } from '../admins.ts'
import { lifecyclePage, threadHistory } from '../lifecycle-page.ts'
import { notFoundPage } from '../web.ts'
import type { AgentRecords } from '../work.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface AdminLifecycleDeps {
  /** An agent's records as unfinished() reads them, or undefined for no such agent. */
  recordsOf: (agent: string) => Promise<AgentRecords | undefined>
}

export function adminLifecycleRoutes(ctx: PageCtx, deps: AdminLifecycleDeps): Route[] {
  const { reads, webSession, pageLimit, tooMany, writePage } = ctx
  async function lifecycleRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !isAdmin(who.did, reads.installOwner())) return writePage(req, res, notFoundPage(url.pathname))
    const agent = url.searchParams.get('agent')?.trim().slice(0, 200) || undefined
    const thread = url.searchParams.get('thread')?.trim().slice(0, 100) || undefined
    if (!agent || !thread) return writePage(req, res, lifecyclePage({ ...(agent ? { agent } : {}), ...(thread ? { thread } : {}) }))
    const records = await deps.recordsOf(agent)
    if (!records) return writePage(req, res, lifecyclePage({ agent, thread, missing: `No agent named ${agent}.` }))
    return writePage(req, res, lifecyclePage({ agent, thread, rows: threadHistory(records, thread) }))
  }
  return [{ match: (url, req) => url.pathname === '/admin/lifecycle' && (req.method === 'GET' || req.method === 'HEAD'), handle: lifecycleRequest }]
}
