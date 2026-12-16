// /computers and /computers/<name>: the signed-in owner's computers, which agents each works for,
// join codes, and the cloud sandbox. The forms post to /computers (with back=computer from one
// computer's page).
import { cookie } from '../oauth.ts'
import { AGENT_COOKIE } from '../web-assets.ts'
import type http from 'node:http'
import { isActive, PLANS, type BillingEntry } from '../billing.ts'
import { computerPage, computersPage, type ComputerRow, type Invite, reusableCodePage } from '../computers.ts'
import { parseLabels, parseTtl, parseUses, type JoinToken, type Labels } from '../enroll.ts'
import type { RunnerHub } from '../hub.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import { INCLUDED_HOURS, SANDBOX_COMPUTER, type SandboxProvider } from '../sandboxes.ts'
import { displayNameOf } from '../state.ts'
import type { StateView } from '../state-access.ts'
import { notFoundPage, sentence, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { getEnv } from '../config.ts'

type NewInvite = Omit<Invite, 'url'>

/** What /computers needs from createService besides PageCtx. */
export interface ComputersDeps {
  hub: RunnerHub
  agentsOf: (state: StateView, did: string) => string[]
  runnerOwner: (state: StateView, key: string) => string | undefined
  runnerKey: (state: StateView, owner: string, name: string) => string | undefined
  /** An agent's computers, fresh from its space: name → the computer record. */
  agentComputers: (agent: string, did: string) => Promise<Iterable<[string, { value: { os?: string; hostname?: string } }]>>
  attachComputer: (owner: string, name: string, agents: string[]) => Promise<{ attachedTo: number }>
  detachComputer: (owner: string, name: string, agents: string[]) => Promise<{ detachedFrom: number }>
  removeComputer: (owner: string, name: string) => Promise<{ removedFrom: number; hadRunner: boolean }>
  configureRex: (owner: string, name: string, enabled: boolean) => Promise<void>
  inviteComputer: (owner: string, agents: string[], minutes: number, more?: { reusable?: boolean; uses?: number; labels?: Labels }) => NewInvite
  joinTokens: (owner: string) => JoinToken[]
  revokeJoinToken: (owner: string, id: string) => { id: string }
  /** Where computers join: LANGUID_COMPUTERS_URL, the LAN address, or the service. */
  computersOrigin: () => string
  sandboxes: SandboxProvider | undefined
  sandboxStarting: Map<string, Promise<void>>
  sandboxHours: (b?: BillingEntry) => number
}

export function computersRoutes(ctx: PageCtx, deps: ComputersDeps): Route[] {
  const { opts, signIn, reads, log, signedInPage, writePage, seeOther, seeOtherWithNotice, takeNotice, readText, maxBody, zoneOf } = ctx
  const { hub, agentsOf, runnerOwner, runnerKey, sandboxes, sandboxStarting, sandboxHours } = deps

  async function computersRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    // `/computers/<name>`: one computer's page. Its forms post to /computers like the list's, with back=computer.
    let detail: string | undefined
    try {
      detail = url.pathname.startsWith('/computers/') ? decodeURIComponent(url.pathname.slice('/computers/'.length)) || undefined : undefined
    } catch {
      return writePage(req, res, notFoundPage(url.pathname))
    }
    const nameOf = (agent: string) => {
      const e = reads.agent(agent)
      return (e && displayNameOf(e)) || agent
    }
    const back = (notice?: { text: string; error?: boolean }, to = '/computers') => {
      if (notice) seeOtherWithNotice(res, who.did, to, notice)
      else seeOther(res, to)
    }
    let invite: Invite | undefined
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, maxBody.register))
      const action = form.get('action')
      const name = form.get('name') ?? ''
      try {
        if (action === 'rex') {
          // Never turn a stale form into a toggle, or apply it to a namesake after an account switch.
          const enabled = form.get('enabled')
          if (form.get('viewer') !== who.did || (enabled !== '1' && enabled !== '0') || form.getAll('enabled').length !== 1) {
            return back({ text: 'Reopen the computer to change Rex.', error: true })
          }
          const state = reads.view()
          const key = runnerKey(state, who.did, name)
          if (!key || name === SANDBOX_COMPUTER || !state.runners[key]?.tokenHash || runnerOwner(state, key) !== who.did) {
            return back({ text: 'Rex isn’t available on this computer.', error: true })
          }
          const to = `/computers/${encodeURIComponent(name)}`
          const current = hub.online(key) ? hub.rex(key) : undefined
          if (current !== 'off' && current !== 'ready') return back({ text: 'Check that this computer is online and Rex is installed.', error: true }, to)
          const on = enabled === '1'
          if ((current === 'ready') !== on) await deps.configureRex(who.did, name, on)
          return back({ text: on ? `Rex is on for ${name}.` : `Rex is off for ${name}. Existing sessions stay open.` }, to)
        }
        if (action === 'assign') {
          const wanted = new Set(form.getAll('agent'))
          const mine = reads.agentNamesOf(who.did)
          const add = mine.filter((a) => wanted.has(a))
          const drop = mine.filter((a) => !wanted.has(a))
          const added = add.length ? (await deps.attachComputer(who.did, name, add)).attachedTo : 0
          const dropped = drop.length ? (await deps.detachComputer(who.did, name, drop)).detachedFrom : 0
          log(`${who.handle} assigned ${name} to ${add.join(', ') || 'no agents'}`)
          const to = form.get('back') === 'computer' ? `/computers/${encodeURIComponent(name)}` : '/computers'
          return back({ text: added || dropped ? `Saved: ${name} works for ${add.map(nameOf).join(', ') || 'no agents'}.` : `No change to ${name}.` }, to)
        }
        if (action === 'remove') {
          const r = await deps.removeComputer(who.did, name)
          log(`${who.handle} removed computer ${name}`)
          return back({ text: r.hadRunner || r.removedFrom ? `Removed ${name}.` : `There was no computer named ${name}.` })
        }
        if (action === 'revoke') {
          const r = deps.revokeJoinToken(who.did, form.get('id') ?? '')
          log(`${who.handle} revoked join code ${r.id}`)
          return back({ text: 'Revoked. Computers can no longer join with that code.' })
        }
        if (action === 'invite') {
          const url = getEnv('LANGUID_COMPUTERS_URL') ? deps.computersOrigin() : (opts.url ?? (signIn as { origin: string }).origin)
          if (form.get('reusable')) {
            let more: { reusable: true; uses?: number; labels: Labels }
            const minutes = parseTtl(form.get('ttl') ?? '7d')
            try {
              const uses = (form.get('uses') ?? '').trim()
              more = { reusable: true, uses: uses ? parseUses(uses) : undefined, labels: parseLabels(form.get('labels') ?? '') }
            } catch (e: unknown) {
              // Back to the reusable code's page, with what was wrong.
              return seeOtherWithNotice(res, who.did, '/computers', { text: sentence(e instanceof Error ? e.message : String(e)), error: true }, '&add=reusable')
            }
            invite = { ...deps.inviteComputer(who.did, [], minutes, more), url }
            log(`${who.handle} made a reusable computer join code ${(invite as { id?: string }).id} from the web`)
          } else {
            invite = { ...deps.inviteComputer(who.did, [], 15), url }
            log(`${who.handle} made a computer join code from the web`)
          }
        } else return back({ text: 'Unknown action.', error: true })
      } catch (e: unknown) {
        if (!(e instanceof XrpcHttpError)) log(`/computers ${action} failed: ${e instanceof Error ? e.stack : e}`)
        if (action === 'rex') return back({ text: e instanceof XrpcHttpError ? sentence(e.message) : 'Couldn’t confirm the change. Check Rex on this computer.', error: true }, `/computers/${encodeURIComponent(name)}`)
        return back({ text: e instanceof XrpcHttpError ? sentence(e.message) : 'That failed. Try again.', error: true })
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))

    const state = reads.view()
    const agents = agentsOf(state, who.did)
    const rows = new Map<string, ComputerRow>()
    for (const [key, r] of Object.entries(state.runners)) {
      if (runnerOwner(state, key) !== who.did) continue
      const online = hub.online(key)
      rows.set(r.name, {
        name: r.name,
        online,
        rex: online && r.tokenHash && r.name !== SANDBOX_COMPUTER ? hub.rex(key) : undefined,
        lastSeenAt: hub.lastSeen(key),
        registeredAt: r.registeredAt,
        registered: true,
        ...(r.tokenHash ? {} : { legacy: true }),
        ...(r.labels ? { labels: r.labels } : {}),
        agents: [],
      })
    }
    for (const agent of agents) {
      for (const [m, rec] of await deps.agentComputers(agent, who.did)) {
        const row = rows.get(m) ?? { name: m, online: false, registered: false, agents: [] }
        row.agents.push(agent)
        if (!row.os && rec.value.os && rec.value.os !== 'unknown') row.os = rec.value.os
        if (!row.hostname && rec.value.hostname) row.hostname = rec.value.hostname
        rows.set(m, row)
      }
    }
    const consume = req.method === 'GET'
    const here = detail ? `/computers/${encodeURIComponent(detail)}` : '/computers'
    const done = takeNotice(who.did, here, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, here, 'error', url.searchParams.get('error'), consume)
    const names = Object.fromEntries(agents.map((n) => [n, nameOf(n)]))
    const handles = Object.fromEntries(agents.map((n) => [n, state.agents[n].agent.handle]))
    if (!detail && !invite && url.searchParams.get('add') === 'reusable') return writePage(req, res, reusableCodePage(error ? { notice: { text: error, error: true } } : {}))
    if (detail) {
      const computer = rows.get(detail)
      if (!computer) return writePage(req, res, notFoundPage(url.pathname))
      const notice = error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}
      return writePage(req, res, computerPage({ computer, agents, current: (() => { const c = cookie(req.headers.cookie, AGENT_COOKIE); return c ? decodeURIComponent(c) : undefined })(), handles, names, viewer: who.did, zone: zoneOf(req), ...notice }))
    }
    const p = computersPage({
      computers: [...rows.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
      agents,
      handles,
      names,
      zone: zoneOf(req),
      ...(invite ? { invite } : {}),
      tokens: deps.joinTokens(who.did),
      ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      ...(sandboxes
        ? (() => {
            const cloudKey = runnerKey(state, who.did, SANDBOX_COMPUTER)
            const sbx = state.billing?.[who.did]?.sandbox
            const st = sandboxStarting.has(who.did) ? ('starting' as const) : cloudKey && hub.online(cloudKey) ? ('running' as const) : ('asleep' as const)
            return { cloud: { active: isActive(sbx), state: st, usd: PLANS.sandbox.usd, hours: INCLUDED_HOURS, used: sandboxHours(state.billing?.[who.did]) } }
          })()
        : {}),
    })
    return writePage(req, res, p)
  }

  return [{ match: (url) => url.pathname === '/computers' || url.pathname.startsWith('/computers/'), handle: computersRequest }]
}
