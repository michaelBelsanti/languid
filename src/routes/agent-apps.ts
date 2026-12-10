// `/agents/<name>/apps`: the Apps tab, the apps on the account an agent operates (src/account-apps-page.ts), read through the
// agent's own session. Owner only; read only.
import type http from 'node:http'
import type { PdsCall } from '../atproto/xrpc.ts'
import { listApps, type AccountApp } from '../account-apps.ts'
import { accountAppsPage } from '../account-apps-page.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

/** The account an agent operates, and a call as its own session. */
export interface OperatedAccount {
  did: string
  handle: string
  call: PdsCall
}

export interface AgentAppsDeps {
  /** The agent's account, when `owner` owns it (throws otherwise). */
  account: (agent: string, owner: string) => Promise<OperatedAccount>
  /** How to read its apps (listApps; tests pass their own). */
  apps?: (call: PdsCall, did: string) => Promise<AccountApp[]>
}

const APPS_PATH = /^\/agents\/([^/]+)\/apps\/?$/

/** The agent a path names, or '' when its name isn't valid percent-encoding. */
function agentName(path: string): string {
  try {
    return decodeURIComponent(APPS_PATH.exec(path)?.[1] ?? '')
  } catch {
    return ''
  }
}

export function agentAppsRoutes(ctx: PageCtx, deps: AgentAppsDeps): Route[] {
  const { reads, signedInPage, writePage, zoneOf, log } = ctx
  const read = deps.apps ?? listApps

  async function appsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const name = agentName(url.pathname)
    const known = name ? reads.agent(name) : undefined
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only reads.</p>'))
    const zone = zoneOf(req)
    let account: OperatedAccount
    try {
      account = await deps.account(name, who.did)
    } catch (e: unknown) {
      log(`apps for ${name}: ${e instanceof Error ? e.message : String(e)}`)
      return writePage(req, res, accountAppsPage({ agent: name, did: known.agent.did, apps: [], error: "Couldn't read this account's apps.", zone }))
    }
    try {
      return writePage(req, res, accountAppsPage({ agent: name, did: account.did, apps: await read(account.call, account.did), zone }))
    } catch (e: unknown) {
      log(`apps for ${name}: ${e instanceof Error ? e.message : String(e)}`)
      return writePage(req, res, accountAppsPage({ agent: name, did: account.did, apps: [], error: "Couldn't read this account's apps.", zone }))
    }
  }

  return [{ match: (url) => APPS_PATH.test(url.pathname), handle: appsRequest }]
}
