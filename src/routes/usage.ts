// /usage: the signed-in owner's model calls over the last 7, 30 or 90 days.
import type http from 'node:http'
import { MANAGED_MARKUP } from '../owners.ts'
import { displayNameOf } from '../state.ts'
import { USAGE_RANGES, usagePage } from '../usage-page.ts'
import { summarizeUsage } from '../usage.ts'
import { simplePage } from '../web.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /usage needs from createService besides PageCtx. */
export interface UsageDeps {
  agentsOf: (state: StateView, did: string) => string[]
}

export function usageRoutes(ctx: PageCtx, deps: UsageDeps): Route[] {
  const { reads, signedInPage, writePage } = ctx
  const { agentsOf } = deps

  /** `/usage`: the signed-in owner's model calls over the last 7, 30 or 90 days. */
  function usageRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page is only for reading.</p>'))
    const asked = Number(url.searchParams.get('days'))
    const range = (USAGE_RANGES as readonly number[]).includes(asked) ? asked : 30
    const state = reads.view()
    const o = state.owners?.[who.did]
    const summary = summarizeUsage(state, who.did, range)
    const agentNames = Object.fromEntries([...new Set([...agentsOf(state, who.did), ...summary.byAgent.map((a) => a.name)])].filter((n) => state.agents[n]).map((n) => [n, displayNameOf(state.agents[n])]))
    const credit = o?.budgetUsd === undefined ? undefined : { left: Math.max(0, o.budgetUsd - (o.spentUsd ?? 0)), budget: o.budgetUsd }
    return writePage(req, res, usagePage({ range, summary, credit, agentNames, markupPct: Math.round(MANAGED_MARKUP * 100) }))
  }

  return [
    { match: (url) => url.pathname === '/usage', handle: usageRequest },
  ]
}
