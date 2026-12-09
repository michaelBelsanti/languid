// Every agent the accounts signed in on this computer own, so `languid chat void`, `languid switch`
// and pi's /agent find an agent whichever account it belongs to.

import { xrpc } from './atproto/xrpc.ts'
import type { SavedLogin } from './state.ts'

/** One of a signed-in account's agents: its name (what the service and pi use), its handle, and the account. */
export interface AccountAgent { name: string; handle: string; login: SavedLogin }

const sameLogin = (a: { did: string; url: string }, b: { did: string; url: string }) => a.did === b.did && a.url === b.url

/** The agents one account owns, by handle; fails when its service can't say (a sign-in that lapsed, say). */
export async function accountAgents(login: SavedLogin, timeoutMs = 8000): Promise<AccountAgent[]> {
  const s = await xrpc<{ agents?: string[]; agentHandles?: Record<string, string> }>(login.url, 'ai.languid.session.get', {
    headers: { authorization: `Bearer ${login.token}` },
    signal: AbortSignal.timeout(timeoutMs),
  })
  return (s.agents ?? []).map((name) => ({ name, handle: s.agentHandles?.[name] ?? name, login }))
}

/**
 * Every agent of every account given, the `first` account's first. An account whose service doesn't
 * answer is left out and named in `unreachable`, so one lapsed sign-in doesn't hide the others' agents.
 */
export async function allAgents(logins: SavedLogin[], first?: SavedLogin): Promise<{ agents: AccountAgent[]; unreachable: SavedLogin[] }> {
  const ordered = first ? [...logins.filter((l) => sameLogin(l, first)), ...logins.filter((l) => !sameLogin(l, first))] : logins
  const results = await Promise.all(ordered.map((l) => accountAgents(l).then((agents) => ({ l, agents }), () => ({ l, agents: undefined }))))
  const seen = new Set<string>()
  const agents: AccountAgent[] = []
  for (const r of results) {
    for (const a of r.agents ?? []) {
      // An agent two signed-in accounts can both open is listed once, under the first.
      const key = `${a.login.url} ${a.name}`
      if (seen.has(key)) continue
      seen.add(key)
      agents.push(a)
    }
  }
  return { agents, unreachable: results.filter((r) => !r.agents).map((r) => r.l) }
}

/**
 * The agents a typed name could mean: its full handle (a leading @ is fine), its name, or the handle's
 * first label ("void" for void.comind.network). Exact matches win over first-label ones.
 */
export function matchAgents(agents: AccountAgent[], typed: string): AccountAgent[] {
  const want = typed.replace(/^@/, '').toLowerCase()
  const exact = agents.filter((a) => a.handle.toLowerCase() === want || a.name.toLowerCase() === want)
  if (exact.length) return exact
  return agents.filter((a) => a.handle.toLowerCase().split('.')[0] === want)
}

/** "void.comind.network (cameron.stream)": an agent and, when it isn't the agent itself, the account it's under. */
export function agentLabel(a: AccountAgent): string {
  return a.handle === a.login.handle ? a.handle : `${a.handle} (${a.login.handle})`
}
