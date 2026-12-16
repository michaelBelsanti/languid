// Groups (src/groups-service.ts): the owner's ai.languid.group.* methods, the two methods group hosts
// call (notifySpaceUpdate, confirmRegistration), and the pages: Settings → Groups, one group's Manage
// page, and the agent's group thread list.
import { cookie } from '../oauth.ts'
import { AGENT_COOKIE } from '../web-assets.ts'
import type http from 'node:http'
import type { Groups, GroupSettings } from '../groups-service.ts'
import { GroupError, groupsEnabled, type GroupPointer } from '../groups.ts'
import { groupPage, groupsPage, groupThreadsPage, type GroupRow } from '../groups-page.ts'
import type { AgentStore } from '../store.ts'
import { simplePage } from '../web.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import type { PageCtx, Route } from './ctx.ts'

// The caller as server.ts authenticates it.
type Caller = { did: string; via: 'app' | 'session' | 'token'; handle?: string }
type Handler = (input: Record<string, unknown>, caller: Caller) => Promise<unknown>

/** A GroupError as the XRPC answer it means. */
function asXrpc(e: unknown): never {
  if (e instanceof GroupError) throw new XrpcHttpError(e.status >= 400 && e.status < 600 ? e.status : 400, e.error ?? 'GroupError', e.message)
  throw e
}

function on() {
  const g = groupsEnabled()
  if (!g.on) throw new XrpcHttpError(400, 'GroupsOff', g.reason)
}

/** One group as the methods and pages show it: pointers and the owner's settings, nothing from inside the group. */
export function groupSummary(p: GroupPointer, settings: GroupSettings | undefined) {
  return {
    did: p.group,
    handle: p.handle,
    ...(p.displayName ? { displayName: p.displayName } : {}),
    status: p.status,
    roles: p.roles,
    spaces: p.spaces.map((s) => ({ uri: s.uri, name: s.name, read: s.read, write: s.write })),
    ...(p.mainSpace ? { mainSpace: p.mainSpace } : {}),
    ...(p.joinedAt ? { joinedAt: p.joinedAt } : {}),
    readEverything: settings?.readEverything === true,
    ...(settings?.dailyCapCents !== undefined ? { dailyCapUsd: settings.dailyCapCents / 100 } : {}),
    threads: (p.cards ?? []).map((c) => ({ thread: c.thread, requester: c.requester, state: c.state, updatedAt: c.updatedAt })),
  }
}

export interface GroupsRouteDeps {
  groups: Groups
  /** The caller's agent by name (404 for anyone else's). */
  ownAgent: (agent: unknown, caller: Caller) => string
  agentDid: (agent: string) => string
  store: (agent: string) => Promise<AgentStore>
}

/** The owner's methods. Each needs groups on, and the caller's own agent. */
export function groupMethods(d: GroupsRouteDeps): { queries: Record<string, Handler>; procedures: Record<string, Handler> } {
  const { groups } = d
  const groupArg = (v: unknown) => {
    if (typeof v !== 'string' || !v.trim()) throw new XrpcHttpError(400, 'InvalidRequest', 'group is required: a handle or DID')
    return v.trim()
  }
  /** A group by DID or handle among the agent's. */
  const known = (agentDid: string, ref: string) => {
    const r = ref.replace(/^@/, '').toLowerCase()
    return groups.index.groups(agentDid).find((g) => g.group === ref || g.handle.toLowerCase() === r)
  }
  return {
    queries: {
      'ai.languid.group.listGroups': async ({ agent }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        const did = d.agentDid(name)
        // The agent's inbox for invites is made (and registered for notices) the first time anyone looks.
        await groups.ensureInbox(name).catch((e) => console.warn(`groups: ${name}'s inbox not ready: ${e instanceof Error ? e.message : e}`))
        const h = await d.store(name)
        const out = []
        for (const p of groups.index.groups(did)) {
          const settings = await groups.settingsOf(h, p.group).catch((e) => {
            console.warn(`groups: settings for ${name} in ${p.group} unreadable: ${e instanceof Error ? e.message : e}`)
            return undefined
          })
          out.push(groupSummary(p, settings))
        }
        const invites = Object.values(groups.index.of(did).invites).map((i) => ({ did: i.group, handle: i.handle, ...(i.displayName ? { displayName: i.displayName } : {}), createdAt: i.createdAt }))
        return { groups: out, invites }
      },
      'ai.languid.group.getGroup': async ({ agent, group }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        const did = d.agentDid(name)
        const p = known(did, groupArg(group))
        if (!p) throw new XrpcHttpError(404, 'GroupNotFound', 'The agent isn’t in that group.')
        await groups.refresh(name, groups.hostOf(p)).catch(asXrpc)
        const now = groups.index.group(did, p.group)
        if (!now) return { group: null }
        return { group: groupSummary(now, await groups.settingsOf(await d.store(name), p.group)) }
      },
    },
    procedures: {
      'ai.languid.group.join': async ({ agent, group, message }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        const out = await groups.join(name, groupArg(group), typeof message === 'string' ? message : undefined).catch(asXrpc)
        return { status: out.status, group: out.group ? groupSummary(out.group, undefined) : { did: out.view.did, handle: out.view.handle } }
      },
      // Leaves a group, or withdraws a request still waiting.
      'ai.languid.group.leave': async ({ agent, group }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        const did = d.agentDid(name)
        const ref = groupArg(group)
        const p = known(did, ref)
        if (p?.status === 'pending') await groups.withdraw(name, p.group).catch(asXrpc)
        else await groups.leave(name, p?.group ?? ref).catch(asXrpc)
        return { left: p?.group ?? ref, withdrawn: p?.status === 'pending' }
      },
      'ai.languid.group.decline': async ({ agent, group }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        await groups.decline(name, groupArg(group)).catch(asXrpc)
        return {}
      },
      'ai.languid.group.update': async ({ agent, group, readEverything, dailyCapUsd, mainSpace }, caller) => {
        on()
        const name = d.ownAgent(agent, caller)
        const did = d.agentDid(name)
        const p = known(did, groupArg(group))
        if (!p || p.status !== 'member') throw new XrpcHttpError(404, 'GroupNotFound', 'The agent isn’t in that group.')
        const change: Partial<GroupSettings> = {}
        if (readEverything !== undefined) change.readEverything = readEverything === true
        if (dailyCapUsd !== undefined) {
          if (dailyCapUsd === null) change.dailyCapCents = undefined
          else if (typeof dailyCapUsd !== 'number' || !Number.isFinite(dailyCapUsd) || dailyCapUsd < 0 || dailyCapUsd > 10_000) throw new XrpcHttpError(400, 'InvalidRequest', 'dailyCapUsd is a number of dollars from 0 to 10000, or null for no cap')
          else change.dailyCapCents = Math.round(dailyCapUsd * 100)
        }
        if (mainSpace !== undefined) {
          if (typeof mainSpace !== 'string' || !p.spaces.some((s) => s.uri === mainSpace && s.read)) throw new XrpcHttpError(400, 'InvalidRequest', 'mainSpace is the URI of a space the agent can read')
          change.mainSpace = mainSpace
        }
        const settings = await groups.putSettings(await d.store(name), p.group, change)
        if (change.mainSpace) {
          await groups.refresh(name, groups.hostOf(p)).catch((e) => console.warn(`groups: refresh ${name} in ${p.group} failed: ${e instanceof Error ? e.message : e}`))
        }
        return { group: groupSummary(groups.index.group(did, p.group) ?? p, settings) }
      },
    },
  }
}

/** com.atproto.space.{notifySpaceUpdate, confirmRegistration}: hosts call these, with the token Languid registered. */
export async function groupNotice(groups: Groups, nsid: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  try {
    if (!groupsEnabled().on) return { status: 404, body: { error: 'MethodNotImplemented', message: nsid } }
    if (nsid === 'com.atproto.space.confirmRegistration') return { status: 200, body: groups.confirmRegistration(body) }
    groups.notifySpaceUpdate(body)
    return { status: 200, body: {} }
  } catch (e) {
    if (e instanceof GroupError) return { status: e.status, body: { error: e.error ?? 'InvalidRequest', message: e.message } }
    throw e
  }
}

export interface GroupPagesDeps {
  groups: Groups
  /** The signed-in owner's agents, by name, with DID and display name. */
  agentsOf: (owner: string) => { name: string; did: string; handle: string; displayName?: string }[]
  store: (agent: string) => Promise<AgentStore>
}

/** Settings → Groups (/settings/groups) and one group (/settings/groups/<agent>/<group DID>). */
export function groupRoutes(ctx: PageCtx, d: GroupPagesDeps): Route[] {
  const { signedInPage, readText, writePage, seeOtherWithNotice, takeNotice, log } = ctx
  const { groups } = d

  async function rowsFor(owner: string): Promise<GroupRow[]> {
    const rows: GroupRow[] = []
    for (const a of d.agentsOf(owner)) {
      for (const p of groups.index.groups(a.did)) rows.push({ agent: a, group: p })
    }
    return rows
  }

  async function listRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, req.method === 'POST')
    if (!who) return
    const agents = d.agentsOf(who.did)
    // The Inbox's invite cards post to /inbox/groups and come back there.
    const home = url.pathname === '/inbox/groups' ? '/inbox' : '/settings/groups'
    const back = (notice: { text: string; error?: boolean }, path = home) => seeOtherWithNotice(res, who.did, path, notice)
    if (url.pathname === '/inbox/groups' && req.method !== 'POST') return ctx.seeOther(res, '/inbox')
    const enabled = groupsEnabled()
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return back({ text: 'That request didn’t come from this page.', error: true })
      if (!enabled.on) return back({ text: enabled.reason, error: true })
      const form = new URLSearchParams(await readText(req, 8 * 1024))
      const agent = agents.find((a) => a.name === form.get('agent'))
      if (!agent) return back({ text: 'Pick one of your agents.', error: true })
      const action = form.get('action')
      const group = (form.get('group') ?? '').trim()
      try {
        if (action === 'join') {
          if (!group) return back({ text: 'Type the group’s handle, like rustmeetup.nyc.', error: true })
          const out = await groups.join(agent.name, group)
          const label = out.view.displayName ?? out.view.handle
          return back({ text: out.status === 'admitted' ? `${agent.displayName ?? agent.name} joined ${label}.` : `Asked to join ${label}. An admin needs to approve.` })
        }
        if (action === 'decline') {
          await groups.decline(agent.name, group)
          return back({ text: 'Invite declined.' })
        }
        if (action === 'withdraw') {
          await groups.withdraw(agent.name, group)
          return back({ text: 'Request withdrawn.' })
        }
        if (action === 'leave') {
          const p = groups.index.group(agent.did, group)
          await groups.leave(agent.name, group)
          return back({ text: `${agent.displayName ?? agent.name} left ${p?.displayName ?? p?.handle ?? 'the group'}. Its notes for that group are deleted.` })
        }
        if (action === 'readEverything') {
          const p = groups.index.group(agent.did, group)
          if (!p || p.status !== 'member') return back({ text: 'That group isn’t one of this agent’s.', error: true })
          const on = form.get('value') === 'on'
          await groups.putSettings(await d.store(agent.name), p.group, { readEverything: on })
          return back({ text: on ? `Saved. ${agent.displayName ?? agent.name} reads every message in the main space.` : `Saved. ${agent.displayName ?? agent.name} reads only mentions.` }, manageUrl(agent.name, p.group))
        }
        if (action === 'settings') {
          const p = groups.index.group(agent.did, group)
          if (!p || p.status !== 'member') return back({ text: 'That group isn’t one of this agent’s.', error: true })
          const cap = (form.get('cap') ?? '').trim()
          const capUsd = cap === '' ? undefined : Number(cap.replace(/^\$/, ''))
          if (capUsd !== undefined && (!Number.isFinite(capUsd) || capUsd < 0 || capUsd > 10_000)) return back({ text: 'A daily cap is a number of dollars, like 2.50, or empty for none.', error: true }, manageUrl(agent.name, p.group))
          const main = form.get('main') ?? ''
          const h = await d.store(agent.name)
          await groups.putSettings(h, p.group, {
            dailyCapCents: capUsd === undefined ? undefined : Math.round(capUsd * 100),
            ...(main && p.spaces.some((s) => s.uri === main && s.read) ? { mainSpace: main } : {}),
          })
          if (main && main !== p.mainSpace) {
            await groups.refresh(agent.name, groups.hostOf(p)).catch((e) => log(`groups: refresh ${agent.name} in ${p.group} failed: ${e instanceof Error ? e.message : e}`))
          }
          return back({ text: 'Saved.' }, manageUrl(agent.name, p.group))
        }
        return back({ text: 'Pick an action.', error: true })
      } catch (e) {
        if (!(e instanceof GroupError)) log(`groups: ${action} for ${agent.name} failed: ${e instanceof Error ? e.stack : e}`)
        return back({ text: e instanceof Error ? e.message : 'That didn’t work. Try again.', error: true })
      }
    }
    if (enabled.on) for (const a of agents) await groups.ensureInbox(a.name).catch((e) => log(`groups: ${a.name}'s inbox not ready: ${e instanceof Error ? e.message : e}`))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/settings/groups', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/settings/groups', 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, groupsPage({ agents, current: (() => { const c = cookie(req.headers.cookie, AGENT_COOKIE); return c ? decodeURIComponent(c) : undefined })(), rows: await rowsFor(who.did), enabled: enabled.on ? undefined : enabled.reason, notice: error ? { text: error, error: true } : done ? { text: done } : undefined }))
  }

  async function manageRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const [, , , agentName, group] = url.pathname.split('/').map((x) => decodeURIComponent(x))
    const agent = d.agentsOf(who.did).find((a) => a.name === agentName)
    const p = agent && group ? groups.index.group(agent.did, group) : undefined
    if (!agent || !p) return writePage(req, res, groupPage({ agent: agent ?? { name: agentName, did: '', handle: '' }, group: undefined }))
    // Opening the page reads the group again: the host says what the agent's role allows now.
    if (groupsEnabled().on) await groups.refresh(agent.name, groups.hostOf(p)).catch((e) => log(`groups: ${agent.name} couldn't read ${p.handle}: ${e instanceof Error ? e.message : e}`))
    const now = groups.index.group(agent.did, p.group) ?? p
    const settings = await groups.settingsOf(await d.store(agent.name), p.group).catch((e) => {
      log(`groups: settings for ${agent.name} in ${p.group} unreadable: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    const path = manageUrl(agent.name, p.group)
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, groupPage({ agent, group: now, settings, threads: groups.threadsOf(agent.did, p.group), notice: error ? { text: error, error: true } : done ? { text: done } : undefined }))
  }

  /** /agents/<handle>/groups/<group>: the owner's threads for one group, in the app. */
  async function threadsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const [, , handle, , group] = url.pathname.split('/').map((x) => decodeURIComponent(x))
    const agent = d.agentsOf(who.did).find((a) => a.handle === handle || a.name === handle)
    const p = agent ? groups.index.group(agent.did, group) : undefined
    if (!agent || !p) return writePage(req, res, simplePage(404, 'Not found', '<p>No such group.</p>'))
    const h = await d.store(agent.name)
    const titles = new Map(h.threads.map((t) => [t.rkey, t.value.title]))
    const threads = groups.threadsOf(agent.did, p.group).map((c) => ({ ...c, title: titles.get(c.thread) }))
    return writePage(req, res, groupThreadsPage({ agent, group: p, threads }))
  }

  return [
    { match: (url) => url.pathname === '/settings/groups' || url.pathname === '/inbox/groups', handle: listRequest },
    { match: (url) => /^\/agents\/[^/]+\/groups\/[^/]+$/.test(url.pathname), handle: threadsRequest },
    { match: (url) => url.pathname.startsWith('/settings/groups/') && url.pathname.split('/').length === 5, handle: manageRequest },
  ]
}

export const manageUrl = (agent: string, group: string) => `/settings/groups/${encodeURIComponent(agent)}/${encodeURIComponent(group)}`
