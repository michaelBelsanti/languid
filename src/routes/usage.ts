// /usage: what spent the signed-in owner's credit, when and why, over today or the last 7, 30 or 90 days.
// /billing/usage leads there too.
import type http from 'node:http'
import { MANAGED_MARKUP, ownerSpent } from '../owners.ts'
import { displayNameOf } from '../state.ts'
import { USAGE_RANGES, usagePage, type UsageView } from '../usage-page.ts'
import { summarizeUsage, type AgentRun } from '../usage.ts'
import { agentSpend } from '../spend-caps.ts'
import type { RunRecord } from '../runs.ts'
import { simplePage } from '../web.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /usage needs from createService besides PageCtx. */
export interface UsageDeps {
  agentsOf: (state: StateView, did: string) => string[]
  /** An agent's Machines, rkey → name, when its records are loaded already (no reads from its space). */
  machineNames?: (agent: string) => Map<string, string> | undefined
  /** An agent's run records, newest first (loads the agent if needed); empty when they can't be read. */
  runs?: (agent: string, did: string) => Promise<{ value: RunRecord }[]>
  /** The owner's cloud sandbox and volume, when they have either. */
  sandbox?: (state: StateView, did: string) => UsageView['sandbox']
}

export function usageRoutes(ctx: PageCtx, deps: UsageDeps): Route[] {
  const { reads, signedInPage, writePage, zoneOf, seeOther } = ctx
  const { agentsOf } = deps

  /** `/usage`: what spent the signed-in owner's credit over today or the last 7, 30 or 90 days. */
  async function usageRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page is only for reading.</p>'))
    const asked = Number(url.searchParams.get('days'))
    const range = (USAGE_RANGES as readonly number[]).includes(asked) ? asked : 30
    const state = reads.view()
    const o = state.owners?.[who.did]
    // The agents' run history says what started each run, also before reasons were kept.
    let runs: AgentRun[] | undefined
    if (deps.runs) {
      runs = []
      for (const agent of agentsOf(state, who.did)) for (const r of await deps.runs(agent, who.did)) runs.push({ agent, value: r.value })
    }
    const summary = summarizeUsage(state, who.did, range, new Date(), runs)
    const named = new Set([...agentsOf(state, who.did), ...summary.byAgent.map((a) => a.name), ...summary.runs.map((r) => r.agent)])
    const agentNames = Object.fromEntries([...named].filter((n) => state.agents[n]).map((n) => [n, displayNameOf(state.agents[n])]))
    const machineNames: Record<string, string> = {}
    for (const agent of new Set([...summary.byMachine.map((m) => m.agent), ...summary.runs.filter((r) => r.machine).map((r) => r.agent)])) {
      for (const [rkey, name] of deps.machineNames?.(agent) ?? []) machineNames[`${agent}/${rkey}`] = name
    }
    const credit = o?.budgetUsd === undefined ? undefined : { left: Math.max(0, o.budgetUsd - ownerSpent(state, who.did)), budget: o.budgetUsd }
    const sandbox = deps.sandbox?.(state, who.did)
    // Daily credit caps (src/spend-caps.ts): only on this page and the CLI, never anywhere the agent reads.
    const caps: NonNullable<UsageView['caps']> = {}
    for (const a of agentSpend(state, who.did, 1)) if (a.dailyCapUsd !== undefined) caps[a.agent] = { dailyUsd: a.dailyCapUsd, todayUsd: a.todayUsd, ...(a.paused ? { paused: true } : {}) }
    return writePage(req, res, usagePage({ range, summary, credit, agentNames, markupPct: Math.round(MANAGED_MARKUP * 100), machineNames, zone: zoneOf(req), ...(sandbox ? { sandbox } : {}), ...(Object.keys(caps).length ? { caps } : {}) }))
  }

  return [
    { match: (url) => url.pathname === '/usage', handle: usageRequest },
    { match: (url) => url.pathname === '/billing/usage', handle: (url, _req, res) => seeOther(res, `/usage${url.search}`) },
  ]
}
