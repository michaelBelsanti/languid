
import { normalizeDomain, withDomain } from '../fetch-domains.ts'
import http from 'node:http'
import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model, type Models, } from '@earendil-works/pi-ai'
import { DEFAULT_REASONING, type Harness, } from '../harness.ts'
import { IDLE_LIMITS, } from '../compaction.ts'
import { agentSession, checkHandle, deactivateAgent, ensureBotLabel, handleDomain, hasBotLabel, isOpsAgent, knownAccounts, moveHandle, OPS_AGENT_KEPT, removeBotLabel, resolveHandle, } from '../manager.ts'
import type { Actor } from '../atproto/space.ts'
import { XrpcError, } from '../atproto/xrpc.ts'
import { flexPrice } from '../flex-lane.ts'
import { canonicalModelId, canonicalModelIds, flatRate, } from '../models.ts'
import { CHECK_TRIALS, checkCostUsd, checkOutcome, evalCheckPage, type CheckChange } from '../eval-check.ts'
import { type Connection, } from '../model-groups.ts'
import { type ApprovalRequest, type Machine } from '../records.ts'
import { DEFAULT_SERVICE, displayNameOf, saveState, updateState, type PendingTask, } from '../state.ts'
import { hostedHere, } from '../agent-tier.ts'
import { parseCommands, RULE_TOOLS, toolMode, type ComputerRules } from '../permissions.ts'
import { ABILITIES, abilityChoice, COMPUTER_ROWS, ruleOf, setAbility, type Choice } from '../abilities.ts'
import { EXTRA_SCOPES, extraScope, grantedExtras, SELF_AGENT_SCOPE, LoginError, type OAuthProtocol, } from '../oauth.ts'
import { agentSettingsPage, SETTINGS_LIMITS, tabOf } from '../agent-settings.ts'
import { validZone, } from '../schedules-page.ts'
import { type SpaceRecord } from '../atproto/space.ts'
import { resolveRepo, } from '../atproto/identity.ts'
import { callAuthenticatedXrpc, parseServiceTarget, serviceLabel } from '../atproto/service-proxy.ts'
import { WHO_LABEL } from '../messaging.ts'
import { DEFAULT_POLICY, isServiceRule, isWriteRule, isXrpcRule, parsePolicy, serviceRule, writeRule, xrpcRule, } from '../policy.ts'
import { AgentMcp, McpHost, } from '../mcp-host.ts'
import { checkMcpUrl, } from '../mcp-net.ts'
import { clientMatches, CONNECT_APPS, ConnectError, connectApp, connectAppFor, consent, CookieJar, openAuthorize, pdsFetch, PendingConnects, submitHandle } from '../mcp-connect.ts'
import { connection, DELVE_APPVIEW, type ConnectionEntry } from '../connections.ts'
import { defaultMode, MAX_SERVERS as MAX_MCP_SERVERS, MCP_MODES, modeOf, slugFor, toolHash, type McpMode, type McpServerSetting } from '../mcp-config.ts'
import type { McpTool as RemoteTool } from '../mcp-client.ts'
import { withSource } from '../usage.ts'
import { agentBase, esc, notFoundPage, sentence, simplePage, flowPage, } from '../web.ts'
import { managedPrice, MANAGED_MARKUP, houseModels, slowHouseModels, HANDLE_LABEL, } from '../owners.ts'
import { SPEEDS_SHOWN, speedOf } from '../speed.ts'
import { transferRefusal } from '../transfer.ts'
import { isMemoryMachine, } from '../machines.ts'
import { runKey, } from '../runs.ts'
import { errorEvent, OpsLog, } from '../ops.ts'
import { invalid, XrpcHttpError } from '../xrpc-error.ts'
import { errMsg, errStack, type PageCtx } from './ctx.ts'
import { changeColibriSettings, colibriEnabled, ColibriError, joinFromInvite, parseInvite, readColibriSpaces, type AppViewCall, type ColibriAgent } from '../colibri.ts'
import { ColibriListener, } from '../colibri-listen.ts'
import { colibriBotLabelPage, colibriSettingsPage, colibriSpacePage, colibriSpacePath, type ColibriPageView } from '../colibri-page.ts'
import { AgentTelemetry, scrub, TelemetryError, } from '../telemetry.ts'
import { describeScope, } from '../scope-change.ts'
import { checkScopeChange, lexiconPublished } from '../scope-check.ts'
import { delveInRepo } from '../delvetown.ts'

import type { ScopeChange } from '../scope-change.ts'

/** Whether an atproto Connection is on for the agent: its read rules are in the agent's policy. */
export const atprotoConnected = (h: Harness, c: ConnectionEntry) => !!c.reads?.length && c.reads.every((n) => h.policy().rules.some((r) => isXrpcRule(r) && r.xrpc === n && r.effect === 'allow'))

export interface AgentSettingsDeps {
  store: (agent: unknown, owner: string | null) => Promise<Harness>
  withLock: <T>(agent: string, fn: () => Promise<T>) => Promise<T>
  /** Make a rubric-aware agent's <graders> block again (or drop it, off). */
  refreshRubric: (h: Harness) => Promise<void>
  ownerActor: (did: string) => Promise<Actor>
  ownerModels: (did: string) => Promise<Models>
  keepRunnable: (h: Harness, did: string) => Promise<readonly Model<Api>[]>
  hostedModel: (owner: string, model: { provider: string; id: string }) => boolean
  flexClient: (did: string, model: { provider: string; id: string }) => { ownKey: boolean } | undefined
  offeredTo: <M extends { provider: string; id: string }>(did: string, agent: string, models: readonly M[]) => Promise<readonly M[]>
  noteRecentModel: (did: string, value: string) => void
  connectionOf: (did: string, model: { provider: string }) => Connection
  reasoningOf: (v: unknown) => string | undefined
  refreshRunners: (s: Harness) => Promise<void>
  agentComputers: (owner: string, agent: string) => Promise<{ name: string; online: boolean; allowed: boolean }[]>
  attachComputer: (owner: string, name: string, agents: string[]) => Promise<unknown>
  detachComputer: (owner: string, name: string, agents: string[]) => Promise<unknown>
  migrated: (h: Harness) => Promise<SpaceRecord<Machine>[]>
  setJobWakeups: (h: Harness, enabled: boolean, owner: string) => Promise<unknown>
  setMemoryAfter: (h: Harness, enabled: boolean, owner: string) => Promise<unknown>
  moveAgentTo: (who: { did: string; handle: string }, from: string, name: string) => Promise<string>
  deleteArchivedThread: (h: Harness, rkey: string) => Promise<unknown>
  mcpHost: () => McpHost
  pendingConnects: PendingConnects
  protocol?: OAuthProtocol
  serviceOrigin: () => string
  serviceRaised: (h: Harness, r: SpaceRecord<ApprovalRequest>) => boolean
  ops: OpsLog
  resumeGranted: (did: string, scope: string | undefined) => Promise<unknown>
  grantCovers: (granted: string, scope: string, did: string) => boolean
  expandScopes: (xs: readonly string[]) => string[]
  scopesToSignIn: (h: Harness, change: ScopeChange) => Promise<string[]>
  keepScopes: (did: string, scopes: string[]) => number
  metadataCacheMs: number
  ownerDomain: () => Promise<string>
  handleOfDid: (did: string) => Promise<string>
  groups?: { memberOf(did: string): string[] }
  colibriAs: (who: ColibriAgent) => AppViewCall
  colibriListener: ColibriListener
  discord: { forgetAgent(name: string): void }
  telegram: { forgetAgent(name: string): void }
  requireThread: (s: Harness, thread: unknown) => string
  runs: { busy(agent: string, thread: string): boolean; list(): { agent: string; id: string; status: string }[]; controls(id: string): { stop(force?: boolean): void | Promise<void> } | undefined }
  taskEntry: (agent: string, thread: string) => PendingTask | undefined
  pickingUp: { has(key: string): boolean }
  recoveringThread: (thread: string) => Error
  permissionsOf: (h: { config: { approval?: string }; entry: { owner: string } }) => 'ask' | 'allow' | 'auto'
  feedbackDestination: () => Promise<string | undefined>
  telemetryOf: (agent: string) => Promise<AgentTelemetry>
  workIndex: { purge(space: string): void }
  stores: Map<string, Promise<Harness>>
  loadedStores: Map<string, Harness>
  storeSpaces: Map<string, string>
  storeLastUsed: Map<string, number>
  telemetries: Map<string, Promise<AgentTelemetry>>
  wakeupRetry: Pick<import('../wakeup-backoff.ts').WakeupBackoff, 'delete'>
}

export function agentSettingsHandlers(ctx: PageCtx, deps: AgentSettingsDeps) {
  const { opts, readState, reads, log, logins, signIn, webSession, signedInPage, pageLimit, tooMany, readText, writePage, seeOther, seeOtherWithNotice, sendJson, issueNotice, takeNotice } = ctx
  const {
    store, withLock, refreshRubric, ownerActor, ownerModels, keepRunnable, hostedModel, flexClient, offeredTo, noteRecentModel,
    connectionOf, reasoningOf, refreshRunners, agentComputers, attachComputer, detachComputer,
    migrated, setJobWakeups, setMemoryAfter, deleteArchivedThread, mcpHost,
    pendingConnects, protocol, serviceOrigin, serviceRaised, ops, resumeGranted, grantCovers,
    expandScopes, scopesToSignIn, keepScopes, metadataCacheMs: METADATA_CACHE_MS, ownerDomain,
    handleOfDid, groups, colibriAs, colibriListener, discord, telegram,
    requireThread, runs, taskEntry, pickingUp, recoveringThread, permissionsOf, feedbackDestination,
    telemetryOf, workIndex, stores, loadedStores, storeSpaces, storeLastUsed, telemetries, wakeupRetry,
  } = deps

  async function mcpView(h: Harness, owner: string, computers: { name: string; online: boolean; allowed: boolean }[], o: { cachedOnly?: boolean } = {}) {
    const m = h.mcp as AgentMcp
    const servers = m.servers()
    const views = await Promise.all(
      servers.map(async (s) => {
        let tools: RemoteTool[] = []
        let status: 'ok' | 'auth' | 'error' | 'offline' = 'ok'
        let message: string | undefined
        const who = m.principal(s)
        if (s.url) {
          const cached = mcpHost().cached(who, s.url)
          const probe = () => mcpHost().probe(who, s.url!, AbortSignal.timeout(10_000))
          if (!cached && o.cachedOnly) void probe().catch((e: unknown) => log(`${s.url} tools check for settings failed: ${e instanceof Error ? e.message : e}`))
          const p = cached ? { status: 'ok' as const, tools: cached } : o.cachedOnly ? { status: 'error' as const, message: 'Checking. Reload to see its tools.' } : await probe()
          if (p.status === 'ok') tools = p.tools
          else {
            status = p.status
            message = p.message
          }
        } else {
          const live = await m.liveTools(s)
          if (live) tools = live
          else {
            status = h.runners.online(s.computer!) ? 'error' : 'offline'
            message = h.runners.mcp?.(s.computer!)?.find((x) => x.name === s.server)?.error ?? (status === 'offline' ? `${s.computer} is offline` : `${s.computer} doesn't report ${s.server} now`)
          }
        }
        return {
          slug: s.slug,
          ...(s.url ? { url: s.url } : { computer: s.computer, server: s.server }),
          ...(s.url && mcpHost().signedIn(who, s.url) ? { signedIn: mcpHost().signedIn(who, s.url) } : {}),
          ...(s.account === 'agent' ? { account: 'agent' as const } : {}),
          status,
          ...(message ? { message } : {}),
          tools: tools.map((t) => {
            const mode = modeOf(s.tools[t.name], t)
            return {
              name: t.name,
              ...(t.title ? { title: t.title } : {}),
              description: typeof t.description === 'string' ? t.description.replace(/\s+/g, ' ').trim() : '',
              mode: mode.mode,
              ...(mode.changed ? { changed: true } : {}),
              ...(mode.fresh ? { fresh: true } : {}),
              ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
              hash: toolHash(t),
            }
          }),
        }
      }),
    )
    const local = computers
      .filter((c) => c.allowed)
      .map((c) => ({
        computer: c.name,
        online: c.online,
        servers: (h.runners.mcp?.(c.name) ?? []).map((x) => ({ name: x.name, tools: x.tools.length, ...(x.error ? { error: x.error } : {}), added: servers.some((s) => s.computer === c.name && s.server === x.name) })),
      }))
      .filter((c) => c.servers.length)
    return { servers: views, local, ...(m.tampered() ? { tampered: true } : {}) }
  }

  /** A remote MCP server's URL, checked as the Tools tab's form checks it, and not one the agent has already, nor past the limit. Throws a sentence. */
  function checkNewMcpServer(h: Harness, raw: string): URL {
    const url = checkMcpUrl(raw, { selfOrigins: [serviceOrigin(), DEFAULT_SERVICE], trusted: opts.mcpTrusted })
    const servers = (h.mcp as AgentMcp).servers()
    if (servers.some((s) => s.url === url.toString())) throw new Error(`${url.host} is in ${h.entry.agent.handle}'s MCP servers already`)
    if (servers.length >= MAX_MCP_SERVERS) throw new Error(`at most ${MAX_MCP_SERVERS} MCP servers`)
    return url
  }

  /**
   * Add a remote MCP server to an agent: the Tools tab's form, and an agent's request its owner allowed
   * (ai.languid.auth.requestScopes, kind "mcp-server"). Its tools are on at once, at their defaults (mcp-config.ts
   * defaultMode: Always if read-only, else Ask), from the agent's next step. `text` is the Tools tab's notice; `note` the agent's.
   */
  async function addMcpServer(h: Harness, owner: string, raw: string, name?: string): Promise<{ text: string; error?: boolean; slug?: string; note?: string }> {
    const m = h.mcp as AgentMcp
    let url: URL
    try {
      url = checkNewMcpServer(h, raw)
    } catch (e: unknown) {
      return { text: `Not added: ${errMsg(e).replace(/\.$/, '')}.`, error: true }
    }
    const href = url.toString()
    const servers = m.servers()
    const slug = slugFor(name && slugFor(name) !== 'server' ? name : href, servers.map((s) => s.slug))
    await m.save([...servers, { slug, url: href, tools: {} }])
    const p = await mcpHost().probe(owner, href, AbortSignal.timeout(15_000))
    log(`${h.entry.name}: added MCP server ${url.host} as ${slug} (${p.status})`)
    // The run that asked takes them up at its next step (agentTools reads what prepare found).
    await m.prepare(AbortSignal.timeout(15_000)).catch((e) => log(`${h.entry.name}: MCP tools not re-read: ${e?.message ?? e}`))
    const tools = p.status === 'ok' ? p.tools : []
    const always = tools.filter((t) => defaultMode(t) === 'always').length
    const plural = (n: number) => `${n} tool${n === 1 ? '' : 's'}`
    const modes = always === tools.length ? 'all run without asking (read-only)' : always ? `${always} read-only run without asking, the rest ask your principal first` : 'each asks your principal first'
    const settings = `${serviceOrigin()}${agentBase(h.entry.name)}/settings?tab=tools#mcp`
    if (p.status === 'ok') return { slug, text: `Added ${slug} with ${plural(tools.length)}. They're on: read-only ones run without asking, the rest ask first.`, note: `Added ${slug}. Its ${plural(tools.length)} are yours from your next step: ${modes}. Your principal can change that in Settings → Tools.` }
    if (p.status === 'auth') return { slug, text: `Added ${slug}. Sign in to turn on its tools.`, note: `Added ${slug}, but it needs your principal to sign in before its tools show. Give them this link to sign in: ${settings}. Its tools are yours from the turn after they do.` }
    return { slug, text: `Added ${slug}, but the server didn't answer: ${p.message}`, error: true, note: `Added ${slug}, but it didn't answer: ${p.message}. Its tools show once it does.` }
  }

  /** Whether an atproto Connection is on for the agent: its read rules are in the agent's policy. */

  /**
   * An atproto Connection (Delve): no MCP server. With an invite, the agent joins as an AI system
   * (town.delve.membership.join through its PDS to Delve's AppView); then its reads are allowed without asking.
   * Posts, likes and follows are records in the agent's own repo and ask as before.
   */
  async function connectAtproto(h: Harness, c: ConnectionEntry, form: URLSearchParams): Promise<{ text: string; error?: boolean }> {
    const call = (nsid: string, method: 'GET' | 'POST', body?: unknown) =>
      callAuthenticatedXrpc({
        session: h.session,
        localPds: reads.view().pds,
        nsid,
        target: parseServiceTarget(DELVE_APPVIEW),
        method,
        ...(body ? { body } : {}),
        selfOrigins: reads.view().server?.url ? [reads.view().server!.url] : [],
        signal: AbortSignal.timeout(20_000),
      })
    const invite = (form.get('invite') ?? '').trim().slice(0, 200)
    const why = (e: unknown) => (e instanceof XrpcError ? e.detail || e.error || `HTTP ${e.status}` : String((e as Error)?.message ?? e)).replace(/\.$/, '')
    try {
      if (invite) await call('town.delve.membership.join', 'POST', { inviteCode: invite, participation: 'aiSystem' })
      // Joined already (in the browser): its repo holds Delvetown records, so connecting needs no invite.
      else if (!(await delveInRepo(h.entry.agent.did, reads.view().pds))) return { text: `${h.entry.agent.handle} isn’t in ${c.name} yet. Paste an invite to join.`, error: true }
    } catch (e) {
      if (!invite) return { text: `${h.entry.agent.handle} isn’t in ${c.name} yet. Paste an invite to join.`, error: true }
      log(`${h.entry.name}: ${c.name} join failed: ${why(e)}`)
      return { text: `${c.name} didn’t take the invite: ${why(e)}.`, error: true }
    }
    const saved = await withLock(h.entry.name, async () => {
      const rules = h.policy().rules.filter((r) => !(isXrpcRule(r) && c.reads!.includes(r.xrpc!)))
      rules.unshift(...c.reads!.map((n) => xrpcRule(n, 'allow')))
      if (rules.length > SETTINGS_LIMITS.policyRules) throw new Error(`at most ${SETTINGS_LIMITS.policyRules} rules`)
      await h.updateConfig({ policy: { rules } })
    }).then(
      () => undefined,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    )
    if (saved) return { text: `${h.entry.agent.handle} joined ${c.name}, but its permissions weren’t saved: ${saved.replace(/\.$/, '')}.`, error: true }
    h.setDelveListen(true)
    log(`${h.entry.name}: connected ${c.name}${invite ? ' (joined with an invite)' : ''}`)
    return { text: `${h.entry.agent.handle} is in ${c.name}, reading without asking. Posts and likes ask you first.` }
  }

  /** One of the Tools tab's forms. Returns the notice to show, or a URL to send the browser to (a sign-in). */
  async function mcpAction(h: Harness, owner: string, action: string, form: URLSearchParams): Promise<{ text: string; error?: boolean } | { redirect: string }> {
    const m = h.mcp as AgentMcp
    const servers = m.servers()
    const find = () => servers.find((s) => s.slug === (form.get('slug') ?? ''))
    if (action === 'mcp-add') {
      const r = await addMcpServer(h, owner, form.get('url') ?? '')
      return { text: r.text, ...(r.error ? { error: true } : {}) }
    }
    if (action === 'mcp-connection-remove') {
      // An atproto Connection off: its reads ask again and its mentions stop waking the agent. The account stays in the app.
      const c = connection(form.get('id'))
      if (!c || c.kind !== 'atproto') return { text: 'Unknown connection.', error: true }
      const failed = await withLock(h.entry.name, async () => {
        const rules = h.policy().rules.filter((r) => !(isXrpcRule(r) && c.reads!.includes(r.xrpc!)))
        await h.updateConfig({ policy: { rules } })
      }).then(
        () => undefined,
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      )
      if (failed) return { text: `Not disconnected: ${failed.replace(/\.$/, '')}.`, error: true }
      if (c.id === 'delve') h.setDelveListen(false)
      log(`${h.entry.name}: disconnected ${c.name}`)
      return { text: `Disconnected ${c.name}. Reading it asks you first again, and mentions there don’t wake ${h.entry.agent.handle}.` }
    }
    if (action === 'mcp-connection') {
      // A Connection (src/connections.ts): its server added at its defaults, then the vendor's sign-in when it needs one.
      const c = connection(form.get('id'))
      if (!c) return { text: 'Unknown connection.', error: true }
      if (c.kind === 'atproto') return connectAtproto(h, c, form)
      let s = servers.find((x) => x.url === c.url && x.account !== 'agent')
      if (!s) {
        const r = await addMcpServer(h, owner, c.url!, c.id)
        s = r.slug ? (h.mcp as AgentMcp).servers().find((x) => x.slug === r.slug) : undefined
        if (!s) return { text: r.text, error: true }
      }
      const who = m.principal(s)
      const p = await mcpHost().probe(who, s.url!, AbortSignal.timeout(15_000))
      if (p.status === 'ok') return { text: `${c.name} is connected, with ${p.tools.length} tool${p.tools.length === 1 ? '' : 's'}. Read-only ones run without asking; the rest ask you first.` }
      const tools = `${agentBase(h.entry.name)}/settings?tab=tools`
      if (p.status === 'auth' && c.auth === 'oauth') {
        try {
          return { redirect: await mcpHost().startSignIn(owner, h.entry.name, s.url!, undefined, who) }
        } catch (e: unknown) {
          return { text: `Added ${c.name}, but its sign-in didn't start: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, '')}. Try Sign in under Tools.`, error: true }
        }
      }
      if (p.status === 'auth') return { redirect: `${tools}&${new URLSearchParams({ done: `Added ${c.name}. Paste a token for it to turn its tools on.` })}#mcp` }
      return { text: `Added ${c.name}, but it didn't answer: ${p.message}`, error: true }
    }
    if (action === 'connect-app') {
      // An app's MCP server, acting as the agent's own account: added on first use, then signed in.
      const app = connectApp(form.get('app'))
      if (!app) return { text: 'Unknown app.', error: true }
      let s = servers.find((x) => x.url === app.url && x.account === 'agent')
      if (!s) {
        if (servers.length >= MAX_MCP_SERVERS) return { text: `At most ${MAX_MCP_SERVERS} servers.`, error: true }
        s = { slug: slugFor(app.id, servers.map((x) => x.slug)), url: app.url, account: 'agent', tools: {} }
        await m.save([...servers, s])
        log(`${h.entry.name}: added ${app.name} as ${s.slug}, signed in as the agent`)
      }
      return connectAgent(h, owner, s)
    }
    if (action === 'mcp-local-add') {
      const computer = form.get('computer') ?? ''
      const server = form.get('server') ?? ''
      await h.refreshComputers()
      if (!h.computers.has(computer)) return { text: `This agent may not use a computer named ${computer}.`, error: true }
      if (!h.runners.mcp?.(computer)?.some((x) => x.name === server)) return { text: `${computer} doesn't report a server named ${server}.`, error: true }
      if (servers.some((s) => s.computer === computer && s.server === server)) return { text: 'That server is already here.', error: true }
      if (servers.length >= MAX_MCP_SERVERS) return { text: `At most ${MAX_MCP_SERVERS} servers.`, error: true }
      const slug = slugFor(server, servers.map((s) => s.slug))
      await m.save([...servers, { slug, computer, server, tools: {} }])
      return { text: `Added ${server} on ${computer}. Choose what each tool may do, then save.` }
    }
    const s = find()
    if (!s) return { text: 'That server is already gone.', error: true }
    const who = m.principal(s)
    if (action === 'mcp-remove') {
      await m.save(servers.filter((x) => x !== s))
      // A sign-in as the agent belongs to this server entry alone: it goes with it.
      if (s.url && s.account === 'agent') mcpHost().signOut(who, s.url)
      return { text: `Removed ${s.slug}.${s.url && s.account !== 'agent' && mcpHost().signedIn(owner, s.url) ? ' You are still signed in to it for your other agents.' : ''}` }
    }
    if (action === 'mcp-tools') {
      const live = s.url
        ? await mcpHost().tools(who, s.url, { signal: AbortSignal.timeout(15_000) }).catch((e) => {
            log(`${h.entry.name}: mcp-tools probe for ${s.slug} failed: ${e instanceof Error ? e.message : e}`)
            return undefined
          })
        : await m.liveTools(s)
      if (!live) return { text: `${s.slug} didn't answer, so nothing was saved.`, error: true }
      const readOnly = form.get('readonly') === '1'
      const tools: McpServerSetting['tools'] = {}
      for (const t of live) {
        let mode = form.get(`mode:${t.name}`) as McpMode | null
        // The hash of the tool as the page showed it: if the server changed it since, it stays changed (Ask).
        let hash = form.get(`hash:${t.name}`) ?? ''
        if (readOnly && t.annotations?.readOnlyHint === true) {
          mode = 'always'
          hash = toolHash(t)
        }
        if (!mode || !MCP_MODES.includes(mode) || !/^[\w-]{32}$/.test(hash)) {
          if (s.tools[t.name]) tools[t.name] = s.tools[t.name]
          continue
        }
        tools[t.name] = { mode, hash }
      }
      await m.save(servers.map((x) => (x === s ? { ...x, tools } : x)))
      const on = Object.values(tools).filter((t) => t.mode !== 'never').length
      log(`${h.entry.name}: set MCP tool modes for ${s.slug} (${on} on)`)
      return { text: `Saved ${s.slug}: ${on} tool${on === 1 ? '' : 's'} on. They apply from its next message.` }
    }
    if (!s.url) return { text: 'Unknown action.', error: true }
    if (action === 'mcp-connect') return connectAgent(h, owner, s)
    if (action === 'mcp-signin') {
      const clientId = (form.get('clientId') ?? '').trim()
      const clientSecret = (form.get('clientSecret') ?? '').trim()
      try {
        return { redirect: await mcpHost().startSignIn(owner, h.entry.name, s.url, clientId ? { clientId, ...(clientSecret ? { clientSecret } : {}) } : undefined, who) }
      } catch (e: unknown) {
        return { text: `Couldn't start the sign-in: ${errMsg(e).replace(/\.$/, '')}.`, error: true }
      }
    }
    if (action === 'mcp-key') {
      try {
        mcpHost().saveKey(who, s.url, form.get('key') ?? '', (form.get('header') ?? '').trim() || 'authorization')
      } catch (e: unknown) {
        return { text: `Key not saved: ${errMsg(e)}.`, error: true }
      }
      const p = await mcpHost().probe(who, s.url, AbortSignal.timeout(15_000))
      return p.status === 'ok' ? { text: `Key saved. ${s.slug} has ${p.tools.length} tools.` } : { text: `Key saved, but ${s.slug} still returns an error: ${p.message}`, error: true }
    }
    if (action === 'mcp-signout') {
      mcpHost().signOut(who, s.url)
      return { text: s.account === 'agent' ? `Signed ${h.entry.agent.handle} out of ${new URL(s.url).host}.` : `Signed out of ${new URL(s.url).host} for all your agents.` }
    }
    return { text: 'Unknown action.', error: true }
  }

  /** An MCP server's OAuth sign-in comes back here, to the owner who started it. */
  async function mcpCallback(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who) return writePage(req, res, simplePage(401, 'Sign in first', '<p>Sign in to Languid, then start the sign-in from the agent\'s Tools settings again.</p>'))
    try {
      const done = await mcpHost().finishSignIn(who.did, url.searchParams)
      if (done.principal !== who.did) {
        const h = await store(done.agent, who.did)
        const s = (h.mcp as AgentMcp).servers().find((x) => x.url === done.url && x.account === 'agent')
        if (s) await markConnected(h, who.did, s.slug, done.clientId, done.scope)
      }
      const path = `${agentBase(done.agent)}/settings`
      const text = `Signed in to ${new URL(done.url).host}. Choose what each tool may do, then save.`
      issueNotice(who.did, path, 'done', text)
      log(`${who.handle} signed in to MCP server ${new URL(done.url).host}`)
      return seeOther(res, `${path}?tab=tools&${new URLSearchParams({ done: text })}#mcp`)
    } catch (e: unknown) {
      log(`${who.handle}: MCP sign-in failed: ${errMsg(e)}`)
      return writePage(req, res, simplePage(400, 'Sign-in failed', `<p>${esc(sentence(errMsg(e)))}</p><p><a href="/">Back to Languid</a></p>`))
    }
  }

  /**
   * Sign an agent's own account in to an app's MCP server (account "agent"). An agent that is its owner's own account
   * signs in in the browser like anyone. A hosted agent's account is on this service's PDS with a password only the
   * service holds: the service walks the app's sign-in itself and stops at /agents/<name>/connect, where the owner
   * approves the client and permissions the PDS shows (src/mcp-connect.ts).
   */
  async function connectAgent(h: Harness, owner: string, s: McpServerSetting): Promise<{ text: string; error?: boolean } | { redirect: string }> {
    const m = h.mcp as AgentMcp
    const app = connectAppFor(s.url)
    if (!s.url || s.account !== 'agent') return { text: 'That server signs in as you, not as the agent.', error: true }
    const handle = h.entry.agent.handle
    try {
      const authorize = await mcpHost().startSignIn(owner, h.entry.name, s.url, undefined, m.principal(s))
      if (h.entry.self) return { redirect: authorize }
      if (!app) return { text: `Languid signs ${handle} in to ${CONNECT_APPS.map((a) => a.name).join(', ')} only.`, error: true }
      if (!h.entry.agent.password) return { text: `Languid doesn't hold ${handle}'s password, so it can't sign in as ${handle}.`, error: true }
      const pds = reads.view().pds
      const jar = new CookieJar()
      const pdsUrl = await submitHandle(mcpHost().fetchFn, jar, authorize, handle, pds)
      const { pageUrl, data } = await openAuthorize(pdsFetch, jar, pdsUrl)
      if (!clientMatches(app, data.clientId)) throw new ConnectError(`the client asking isn't ${app.name}'s (${data.clientId.slice(0, 200)})`)
      if (data.loginHint && data.loginHint.toLowerCase() !== handle.toLowerCase() && data.loginHint !== h.entry.agent.did) throw new ConnectError(`the sign-in is for ${data.loginHint.slice(0, 100)}, not ${handle}`)
      const p = pendingConnects.add({ owner, agent: h.entry.name, slug: s.slug, app, jar, pageUrl, data })
      log(`${h.entry.name}: ${app.name} sign-in waits on the owner's approval`)
      return { redirect: `${agentBase(h.entry.name)}/connect?${new URLSearchParams({ c: p.id })}` }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      log(`${h.entry.name}: connecting ${s.url} failed: ${why}`)
      return { text: `Couldn't connect ${app?.name ?? new URL(s.url).host}: ${why.replace(/\.$/, '')}.`, error: true }
    }
  }

  /** The audit trail of a sign-in as the agent: who connected it, when, the client and what it was granted, on the server's entry in the agent's space. */
  async function markConnected(h: Harness, owner: string, slug: string, client: string, scope?: string) {
    const m = h.mcp as AgentMcp
    await withLock(h.entry.name, async () => {
      const servers = m.servers()
      await m.save(servers.map((x) => (x.slug === slug ? { ...x, connected: { by: owner, at: new Date().toISOString(), client: client.slice(0, 500), ...(scope ? { scope: scope.slice(0, 2000) } : {}) } } : x)))
    })
    await m.prepare(AbortSignal.timeout(15_000)).catch((e) => log(`${h.entry.name}: MCP tools not re-read: ${e?.message ?? e}`))
  }

  /** /agents/<name>/connect: the owner approves a hosted agent's sign-in to an app, seeing the client and every permission it asked for. */
  async function connectRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const settings = `${agentBase(name)}/settings`
    const back = (text: string, error = false) => {
      issueNotice(who.did, settings, error ? 'error' : 'done', text)
      return seeOther(res, `${settings}?tab=tools&${new URLSearchParams(error ? { error: text } : { done: text })}#mcp`)
    }
    const id = url.searchParams.get('c') ?? ''
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      await readText(req, 4096)
      const p = pendingConnects.take(id, who.did, name)
      if (!p) return back('That sign-in expired. Connect again.', true)
      const h = await store(name, who.did)
      try {
        const done = await consent(pdsFetch, p.jar, {
          pageUrl: p.pageUrl,
          did: h.entry.agent.did,
          identifier: h.entry.agent.did,
          password: h.entry.agent.password,
          scope: p.data.scope,
          stopAt: mcpHost().redirectUri,
          appOrigins: p.app.clientOrigins,
        })
        await mcpHost().finishSignIn(who.did, new URL(done).searchParams)
        await markConnected(h, who.did, p.slug, p.data.clientId, p.data.scope)
        log(`${who.handle} connected ${name} (${h.entry.agent.did}) to ${p.app.name}: client ${p.data.clientId}, scope ${p.data.scope}`)
        return back(`Connected ${h.entry.agent.handle} to ${p.app.name}.`)
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        log(`${who.handle}: connecting ${name} to ${p.app.name} failed: ${why}`)
        return back(`Couldn't connect ${p.app.name}: ${why.replace(/\.$/, '')}.`, true)
      }
    }
    const p = pendingConnects.get(id, who.did, name)
    if (!p) return back('That sign-in expired. Connect again.', true)
    const handle = known.agent?.handle ?? name
    const scopes = p.data.scope.split(/\s+/).filter(Boolean)
    const row = (sc: string) => {
      const set = sc.startsWith('include:') ? p.data.permissionSets[sc.slice(8).split('?')[0]] : undefined
      return `<li><code>${esc(sc)}</code>${set?.title ? ` <b>${esc(set.title)}</b>` : ''}${set?.detail ? `<br><span class="muted">${esc(set.detail)}</span>` : ''}</li>`
    }
    const body =
      `<h2>Connect ${esc(p.app.name)}</h2>` +
      `<p><b>${esc(handle)}</b> on ${esc(new URL(p.app.url).host)}</p>` +
      `<dl class="kv"><dt>Client</dt><dd><code>${esc(p.data.clientId)}</code></dd><dt>Permissions</dt><dd><ul>${scopes.map(row).join('')}</ul></dd></dl>`
    return writePage(req, res, flowPage({ title: `Connect ${p.app.name}`, steps: [], current: 0, body, action: `${agentBase(name)}/connect?${new URLSearchParams({ c: p.id })}`, submit: 'Allow', back: `${settings}?tab=tools#mcp` }))
  }

  /**
   * An agent's settings page: GET shows it, POST saves one section (the form's `action`) and comes
   * back with what happened. Only the agent's owner gets either; anyone else gets "not found".
   */
  /**
   * /agents/<name>/access/sign-in: the owner signs in again as an agent on their account, asking for what they allowed and
   * it doesn't hold yet (`?request=`: an approved scope change, else everything allowed). Opened by Approve in the chat
   * and the Inbox. It goes straight to the account's sign-in; only when a host turns that away while it may still hold
   * Languid's old metadata (a scope declared minutes ago) does it reload until the host takes it. What waited on the access
   * goes ahead once the sign-in comes back (resumeGranted).
   */
  async function scopeSignInRoute(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method === 'POST' && !logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const h = await store(name, who.did)
    const shown = displayNameOf(h.entry)
    if (!h.entry.self) return writePage(req, res, simplePage(200, 'Nothing to allow', `<p>${esc(shown)} signs in with its own password, so it has this access already.</p><p><a href="${esc(agentBase(name))}">Back to ${esc(shown)}</a></p>`))
    const did = h.entry.agent.did
    let wanted: string[]
    const requestUri = url.searchParams.get('request')
    if (requestUri) {
      const rkey = requestUri.slice(requestUri.lastIndexOf('/') + 1)
      const asked = h.approvalRequest(rkey)
      if (!asked || asked.uri !== requestUri || !h.approvalOf(rkey)?.value.approved || !serviceRaised(h, asked)) return writePage(req, res, simplePage(404, 'Nothing to allow', `<p>That request isn't approved. Answer it in your <a href="/inbox">Inbox</a>.</p>`))
      const change =
        asked.value.scopeChange ??
        (await checkScopeChange(JSON.parse(asked.value.arguments || '{}'), (nsid) => lexiconPublished(nsid, reads.view().pds)).catch((e) => {
          ops.event(errorEvent('warn', 'xrpc', e, { subject: h.entry.name, method: 'scopeSignInRoute' }))
          return undefined
        }))
      wanted = change ? await scopesToSignIn(h, change) : []
      if (wanted.length) keepScopes(did, wanted)
    } else {
      const granted = (await protocol?.granted?.(did))?.scope ?? ''
      wanted = expandScopes(reads.view().oauthScopes?.allowed?.[did] ?? []).filter((x) => !grantCovers(granted, x, did))
      // A service's other scopes (Colibri's posting) go in the sign-in too.
      if (wanted.length) keepScopes(did, wanted)
    }
    if (!wanted.length) {
      // Already granted: whatever waited on it goes ahead now (2026-12-03: Void waited on access it had).
      const granted = (await protocol?.granted?.(did))?.scope
      void resumeGranted(did, granted).catch((e) => ops.event(errorEvent('warn', 'bug', e, { subject: h.entry.name, method: 'resumeGranted' })))
      return writePage(req, res, simplePage(200, 'Nothing to allow', `<p>${esc(shown)} has this access already, and gets a message to try again.</p><p><a href="${esc(agentBase(name))}">Back to ${esc(shown)}</a></p>`))
    }
    // Declared while running, or added by a deploy: a host may still hold the metadata from before. Try anyway (its copy may
    // be newer than the declaration), and only when it turns the sign-in away, reload until it takes it.
    const declared = { ...(reads.view().oauthScopes?.clientAt ?? {}), ...(reads.view().oauthScopes?.declared ?? {}) }
    const fresh = wanted.some((x) => declared[x] && Date.parse(declared[x]) + METADATA_CACHE_MS > Date.now())
    log(`${who.handle} signs in again as ${h.entry.agent.handle} to allow ${wanted.join(' ')} for ${name}`)
    try {
      const page = h.entry.linked
        ? await logins!.startWeb(h.entry.agent.handle, serviceOrigin(), undefined, 'link-agent', who.did, undefined, undefined, undefined, who.did)
        : await logins!.startWeb(did, serviceOrigin(), agentBase(name), undefined, undefined, undefined, undefined, undefined, who.did)
      return writePage(req, res, page)
    } catch (e: unknown) {
      if (fresh) {
        const again = `${agentBase(name)}/access/sign-in${requestUri ? `?request=${encodeURIComponent(requestUri)}` : ''}`
        return writePage(req, res, simplePage(200, 'Opening your sign-in', `<p>Signing in as ${esc(h.entry.agent.handle)}.</p><p><a href="${esc(again)}">Try now</a></p>`, { refresh: `15; url=${again}` }))
      }
      return writePage(req, res, simplePage(502, 'Sign-in didn’t open', `<p>${esc(e instanceof LoginError ? sentence(e.message) : `Couldn't open ${h.entry.agent.handle}'s sign-in page. Try again in a minute.`)}</p><p><a href="${esc(url.pathname + url.search)}">Try again</a></p>`))
    }
  }

  /**
   * An agent's Colibri settings (src/colibri-page.ts): where it may post, by Space and channel, and whether it may join
   * and leave. Whoever owns the agent in Languid sets them (for Void, Void's own account); nobody else is asked.
   */
  /** The time zone the signed-in person's browser told us (the languid_tz cookie), if it's a real one. */
  function ownerZoneCookie(req: http.IncomingMessage): string | undefined {
    const raw = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    try {
      const z = raw ? decodeURIComponent(raw) : undefined
      return z && validZone(z) ? z : undefined
    } catch {
      return undefined
    }
  }

  async function colibriSettingsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string, spaceId?: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const h = await store(name, who.did)
    const path = spaceId ? colibriSpacePath(agentBase(name), spaceId) : `${agentBase(name)}/settings/colibri`
    if (spaceId !== undefined && !spaceId.startsWith('did:')) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const overview = `${agentBase(name)}/settings/colibri`
      const ownAccount = h.entry.self && h.entry.agent.did === h.entry.owner
      // The owner's own account gains or loses the bot self-label (what the listener checks), after a confirm: it's on their public profile.
      if (form.get('action') === 'bot-label' && !spaceId) {
        if (!ownAccount) return seeOther(res, overview)
        const on = form.get('value') === 'on'
        if (form.get('confirm') !== '1') return writePage(req, res, colibriBotLabelPage({ agent: displayNameOf(h.entry), base: agentBase(name), handle: h.entry.agent.handle, on }))
        try {
          const wrote = on ? await ensureBotLabel(h.session) : await removeBotLabel(h.session)
          if (wrote) log(`${h.entry.name}: bot label ${on ? 'added to' : 'removed from'} its owner's profile`)
          colibriListener.relisten(h.entry.name)
          return seeOtherWithNotice(res, who.did, overview, { text: on ? 'Labelled as a bot' : 'Bot label removed' })
        } catch (e) {
          log(`${h.entry.name}: bot label not ${on ? 'added' : 'removed'}: ${e instanceof Error ? e.message : e}`)
          return seeOtherWithNotice(res, who.did, overview, { text: e instanceof XrpcError && /scope/i.test(`${e.error} ${e.detail ?? ''}`) ? 'Sign in again to change your profile.' : 'Your profile didn’t change. Try again in a minute.', error: true })
        }
      }
      // The owner joins a Space from an invite link, as the agent: the join colibri_send makes.
      if (form.get('action') === 'join' && !spaceId) {
        const invite = (form.get('invite') ?? '').trim().slice(0, 512)
        if (!parseInvite(invite)) return seeOtherWithNotice(res, who.did, overview, { error: true, text: 'That isn’t a Colibri invite link.' })
        const call = colibriAs({ did: h.entry.agent.did, session: h.session, pds: reads.view().pds })
        try {
          const { community, status } = await joinFromInvite(call, invite)
          h.setColibriMember(true)
          log(`${h.entry.name}: ${status === 'pending' ? 'asked to join' : 'joined'} Colibri community ${community} from the settings page`)
          colibriListener.relisten(h.entry.name)
          if (status === 'pending') return seeOtherWithNotice(res, who.did, overview, { text: 'Waiting for a moderator' })
          return seeOther(res, colibriSpacePath(agentBase(name), community))
        } catch (e) {
          if (e instanceof XrpcError && e.error === 'AlreadyMember') {
            const community = /did:[a-z]+:[^/\s?#]+/.exec(invite)?.[0]
            h.setColibriMember(true)
            colibriListener.relisten(h.entry.name)
            return seeOther(res, community ? colibriSpacePath(agentBase(name), community) : overview)
          }
          log(`${h.entry.name}: Colibri join from the settings page failed: ${e instanceof Error ? e.message : e}`)
          const scope = h.entry.self && e instanceof XrpcError && (e.error === 'ScopeMissingError' || /missing required scope/i.test(e.detail ?? ''))
          return seeOtherWithNotice(res, who.did, overview, { error: true, text: e instanceof ColibriError ? e.message : scope ? 'Sign in again to let Languid use Colibri.' : e instanceof XrpcError && e.detail ? `Colibri: ${e.detail}` : 'Colibri didn’t answer. Try again in a minute.' })
        }
      }
      // Back to the Space's page for a change in a Space, else the overview.
      const changed = form.get('space')
      const back = changed?.startsWith('did:') ? colibriSpacePath(agentBase(name), changed) : `${agentBase(name)}/settings/colibri`
      const next = changeColibriSettings(h.colibriSettings(), {
        space: form.get('space') ?? undefined,
        channel: form.get('channel') ?? undefined,
        level: form.get('level') ?? undefined,
        toggle: form.get('toggle') ?? undefined,
        value: form.get('value') ?? undefined,
        instructions: form.get('instructions') ?? undefined,
        quiet: form.get('quiet') ?? undefined,
      })
      // The owner's time zone, for times in Colibri turns: their browser's, as of this save.
      const zone = ownerZoneCookie(req)
      if (next && zone) next.zone = zone
      if (!next) {
        issueNotice(who.did, back, 'error', 'That change isn’t one this page makes.')
        return seeOther(res, back)
      }
      await withLock(h.entry.name, () => h.updateConfig({ colibri: next }))
      log(`${h.entry.name}: Colibri settings changed`)
      colibriListener.refresh(h.entry.name)
      return seeOther(res, back)
    }
    let settings = h.colibriSettings()
    // Times in Colibri turns are in the owner's zone: kept the first time they open this page.
    const zone = ownerZoneCookie(req)
    if (zone && !settings.zone && h.configTrusted) {
      settings = { ...settings, zone }
      const next = settings
      await withLock(h.entry.name, () => h.updateConfig({ colibri: next })).catch((e: unknown) => log(`${h.entry.name}: Colibri time zone not saved: ${e instanceof Error ? e.message : e}`))
    }
    const call = colibriAs({ did: h.entry.agent.did, session: h.session, pds: reads.view().pds })
    let spaces: ColibriPageView['spaces'] = []
    let unreachable: string | undefined
    try {
      spaces = await readColibriSpaces(call, settings, spaceId)
    } catch (e) {
      log(`${h.entry.name}: Colibri Spaces not read: ${e instanceof Error ? e.message : e}`)
      unreachable = 'Colibri didn’t answer. Try again in a minute.'
    }
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), req.method === 'GET')
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), req.method === 'GET')
    // An agent on its owner's account whose sign-in lacks some of Colibri's access (threads and reactions since 2026-12-05).
    const grant = h.entry.self ? await protocol?.granted?.(h.entry.agent.did) : undefined
    const signIn = !!grant && !grantedExtras(grant.scope).some((e) => e.id === 'colibri')
    // An agent on its owner's own account listens only once that account carries the bot label.
    const botLabel = h.entry.self && h.entry.agent.did === h.entry.owner ? await hasBotLabel(h.session).catch((e: unknown) => (log(`${h.entry.name}: bot label not read: ${e instanceof Error ? e.message : e}`), undefined)) : undefined
    if (spaceId) {
      const space = spaces[0]
      if (!space) return writePage(req, res, unreachable ? simplePage(502, 'Colibri didn’t answer', `<p>${esc(unreachable)}</p>`) : notFoundPage(url.pathname))
      return writePage(req, res, colibriSpacePage({ agent: displayNameOf(h.entry), base: agentBase(name), space, ...(error ? { notice: { text: error, error: true } } : {}) }))
    }
    return writePage(
      req,
      res,
      colibriSettingsPage({ agent: displayNameOf(h.entry), base: agentBase(name), spaces, ...(signIn ? { signIn } : {}), ...(botLabel !== undefined ? { botLabel, handle: h.entry.agent.handle } : {}), join: settings.join !== false, leave: settings.leave !== false, ...(unreachable ? { unreachable } : {}), ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}) }),
    )
  }

  async function agentSettingsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    // Read again when going back: changing its handle moves the page.
    const settingsPath = () => `${agentBase(name)}/settings`
    const path = settingsPath()
    /** A form on Settings → Apps (src/apps-page.ts) says where to come back to. */
    let returnTo: string | undefined
    // A field that saves as you change it (form[data-autosave], FORMS_JS) asks for JSON: what happened, and where the page is now.
    const autosave = /application\/json/.test(req.headers.accept ?? '')
    const back = (notice: { text: string; error?: boolean }, section: string) => {
      if (autosave) return sendJson(res, notice.error ? 400 : 200, { ok: !notice.error, text: notice.text, at: settingsPath() })
      if (returnTo) {
        issueNotice(who.did, returnTo, notice.error ? 'error' : 'done', notice.text)
        const q = new URLSearchParams({ agent: name, ...(notice.error ? { error: notice.text } : { done: notice.text }) })
        return seeOther(res, `${returnTo}?${q}`)
      }
      const path = settingsPath()
      issueNotice(who.did, path, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })
      seeOther(res, `${path}?tab=${tabOf(section)}&${q}#${section}`)
    }
    const h = await store(name, who.did)
    /** Before checking a change against the evals: how many there are and, on Languid credit, about what it costs. */
    const checkConfirm = async (change: CheckChange) => {
      const evals = await import('../evals.ts')
      const cases = await evals.gateCases({ owner: await ownerActor(who.did), agent: h.session }, h.entry)
      const section = change.kind === 'model' ? 'model' : 'instructions'
      if (!cases.length) return back({ text: 'There are no evals to check against yet.', error: true }, section)
      const available = await (await ownerModels(who.did)).getAvailable()
      const tested = change.kind === 'model' ? canonicalModelId(change.value) : `${h.config.provider}/${h.config.model}`
      const m = available.find((x) => `${x.provider}/${x.id}` === tested)
      const priced = m && connectionOf(who.did, m) === 'languid' && !flatRate(m) && m.cost && (m.cost.input || m.cost.output)
      const steps = cases.reduce((n, c) => n + c.value.steps.length, 0)
      const current = `${h.config.provider}/${h.config.model}`
      return writePage(
        req,
        res,
        evalCheckPage({
          agent: displayNameOf(h.entry),
          base: agentBase(name),
          handle: h.entry.agent.handle,
          change,
          currentModel: available.find((x) => `${x.provider}/${x.id}` === current)?.name ?? current,
          evals: cases.length,
          state: 'confirm',
          ...(priced ? { costUsd: managedPrice(checkCostUsd(steps, m.cost)) } : {}),
        }),
      )
    }
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      // The system prompt can be long: up to 100k characters, which form-encoding can triple.
      const form = new URLSearchParams(await readText(req, 512 * 1024))
      const action = form.get('action') ?? ''
      const to = form.get('to')
      if (to === '/settings/apps' || to === '/settings/apps/delvetown') returnTo = to
      const L = SETTINGS_LIMITS
      try {
        if (action === 'name') {
          const wanted = (form.get('displayName') ?? '').replace(/\s+/g, ' ').trim()
          if ([...new Intl.Segmenter().segment(wanted)].length > L.displayName) return back({ text: `A name can be at most ${L.displayName} characters.`, error: true }, 'name')
          const before = reads.agent(name)?.displayName ?? ''
          if (wanted === before) return back({ text: 'No change to the name.' }, 'name')
          // Its public profile keeps whatever else is there (a description, an avatar); only displayName
          // changes. A self agent's profile is its owner's own: the name stays in Languid.
          if (!h.entry.self) {
            const session = await agentSession(reads.view(), h.entry)
            const old = await session
              .call('com.atproto.repo.getRecord', { params: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' } })
              .then((r) => r.value as Record<string, unknown>)
              .catch(() => ({}) as Record<string, unknown>)
            const { displayName: _, ...rest } = old
            const record = { ...rest, $type: 'app.bsky.actor.profile', ...(wanted ? { displayName: wanted } : {}) }
            await session.call('com.atproto.repo.putRecord', { body: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record } })
          }
          const s = readState()
          if (s.agents[name]) {
            if (wanted) s.agents[name].displayName = wanted
            else delete s.agents[name].displayName
            saveState(s)
          }
          if (wanted) h.entry.displayName = wanted
          else delete h.entry.displayName
          log(`${who.handle} named ${name} "${wanted}" from settings`)
          return back({ text: wanted ? `Saved. ${wanted} is the new name.` : `Saved. The name is back to ${name}.` }, 'name')
        }
        if (action === 'handle') {
          if (isOpsAgent(reads.view(), name)) return back({ text: OPS_AGENT_KEPT, error: true }, 'handle')
          if (h.entry.self || !hostedHere(h.entry, reads.pds())) return back({ text: 'This agent’s handle is your own account’s. Change it where your account is hosted.', error: true }, 'handle')
          // A new label under the PDS's handle domain. The DID stays; the PDS updates its DID document.
          const domain = await handleDomain(reads.pds())
          let label = (form.get('handle') ?? '').trim().toLowerCase().replace(/^@/, '')
          if (label.endsWith(domain)) label = label.slice(0, -domain.length)
          if (!HANDLE_LABEL.test(label) || label.includes('--')) return back({ text: 'Handles are 3 to 20 characters: a–z, 0–9, and hyphens in the middle.', error: true }, 'handle')
          const handle = `${label}${domain}`
          if (handle === h.entry.agent.handle) return back({ text: 'No change to the handle.' }, 'handle')
          try {
            checkHandle(handle)
          } catch (e: unknown) {
            return back({ text: sentence(errMsg(e)), error: true }, 'handle')
          }
          return await withLock(`handle:${handle}`, async () => {
            const s = readState()
            // Agent names stay theirs too: a new agent "label" would want this handle.
            const ours = knownAccounts(s).some((a) => a.handle === handle) || (label !== name && !!s.agents[label]) || !!s.deletedAgents?.[label]
            if (ours || Object.values(s.owners ?? {}).some((o) => o.handle === handle) || (await resolveHandle(s.pds, handle))) {
              return back({ text: `${handle} is taken.`, error: true }, 'handle')
            }
            const entry = s.agents[name]
            if (!entry) return back({ text: 'That failed. Try again.', error: true }, 'handle')
            const before = entry.agent.handle
            await moveHandle(s.pds, entry.agent, handle)
            // Write the new handle into fresh state: a copy read before the PDS calls would undo what
            // was saved meanwhile (a revoked key, a sign-out).
            updateState(s, (fresh) => {
              if (fresh.agents[name]) fresh.agents[name].agent.handle = handle
            })
            h.entry.agent.handle = handle
            h.handles.set(h.entry.agent.did, handle)
            log(`${who.handle} moved ${name} from ${before} to ${handle} from settings`)
            return back({ text: `Saved. The handle is ${handle} now.` }, 'handle')
          })
        }
        if (action === 'model') {
          const value = canonicalModelId(form.get('model') ?? '')
          const at = value.indexOf('/')
          const provider = value.slice(0, at)
          const model = value.slice(at + 1)
          if (at < 1) return back({ text: 'Pick a model.', error: true }, 'model')
          const reasoning = reasoningOf(form.get('reasoning') ?? undefined)
          if (`${h.config.provider}/${h.config.model}` === value && (reasoning === undefined || reasoning === (h.config.reasoning ?? DEFAULT_REASONING))) return back({ text: 'No change to the model.' }, 'model')
          const available = await (await ownerModels(who.did)).getAvailable()
          const m = available.find((x) => x.provider === provider && x.id === model)
          if (!m) return back({ text: `This service can't call ${value}.`, error: true }, 'model')
          const savedReasoning = reasoning !== undefined && m.reasoning ? clampThinkingLevel(m, reasoning as Parameters<typeof clampThinkingLevel>[1]) : reasoning
          if (form.get('check')) return await checkConfirm({ kind: 'model', value, name: m.name, ...(savedReasoning !== undefined ? { reasoning: savedReasoning } : {}) })
          await withLock(h.entry.name, () => h.setModel(provider, model))
          if (savedReasoning !== undefined) await withLock(h.entry.name, () => h.setReasoning(savedReasoning))
          log(`${who.handle} set ${name}'s model to ${value} from settings`)
          noteRecentModel(who.did, value)
          return back({ text: `Saved. ${name} uses ${m.name} now.` }, 'model')
        }
        if (action === 'speed') {
          const speed = speedOf(form.get('speed'))
          if (!speed) return back({ text: 'Pick Fast or Slow.', error: true }, 'model')
          if (speed === h.defaultSpeed()) return back({ text: 'No change to the speed.' }, 'model')
          await withLock(h.entry.name, () => h.setDefaultSpeed(speed))
          log(`${who.handle} set ${name}'s speed to ${speed} from settings`)
          return back({ text: `Saved. ${name} runs ${SPEEDS_SHOWN[speed].label.toLowerCase()} now.` }, 'model')
        }
        if (action === 'prompt') {
          const prompt = (form.get('systemPrompt') ?? '').replace(/\r\n/g, '\n')
          if (!prompt.trim()) return back({ text: "The instructions can't be empty.", error: true }, 'instructions')
          if (prompt.length > L.systemPrompt) return back({ text: `The instructions are over ${L.systemPrompt.toLocaleString('en-US')} characters.`, error: true }, 'instructions')
          if (prompt === h.config.systemPrompt) return back({ text: 'No change to the instructions.' }, 'instructions')
          if (form.get('check')) return await checkConfirm({ kind: 'prompt', systemPrompt: prompt })
          await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: prompt }))
          log(`${who.handle} changed ${name}'s system prompt from settings`)
          return back({ text: `Saved. ${name} follows the new instructions from the next turn.` }, 'instructions')
        }
        if (action === 'compaction') {
          const read = (field: string, label: string, bounds: { min: number; max: number }) => {
            const raw = (form.get(field) ?? '').replace(/[,_\s]/g, '')
            if (!raw) return undefined
            const v = Number(raw)
            if (!Number.isInteger(v) || v < bounds.min || v > bounds.max) throw invalid(`${label} must be a whole number from ${bounds.min.toLocaleString('en-US')} to ${bounds.max.toLocaleString('en-US')}`)
            return v
          }
          const reserveTokens = read('reserveTokens', 'Room to leave free', L.reserveTokens)
          const keepRecentTokens = read('keepRecentTokens', 'Recent history kept', L.keepRecentTokens)
          const idle = h.config.compaction?.idle
          const compaction = { ...(reserveTokens ? { reserveTokens } : {}), ...(keepRecentTokens ? { keepRecentTokens } : {}), ...(idle ? { idle } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ compaction: Object.keys(compaction).length ? compaction : undefined }))
          log(`${who.handle} set ${name}'s compaction to ${JSON.stringify(compaction)} from settings`)
          return back({ text: Object.keys(compaction).length ? 'Saved how it handles long threads.' : 'Saved: long threads use the defaults.' }, 'long-threads')
        }
        if (action === 'idle-compaction') {
          const raw = (form.get('idleMinutes') ?? '').replace(/[,_\s]/g, '')
          const minutes = raw ? Number(raw) : undefined
          const B = IDLE_LIMITS.minutes
          if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < B.min || minutes > B.max)) throw invalid(`Minutes of quiet must be a whole number from ${B.min} to ${B.max.toLocaleString('en-US')}`)
          const on = form.get('idleEnabled') === 'on'
          const model = h.model()
          // Matching the default isn't saved, so the setting follows the model: on for Languid's credit, off for the owner's own connection.
          const fallback = hostedModel(h.entry.owner, model)
          const prev = h.config.compaction?.idle
          const idle = { ...(on !== fallback ? { enabled: on } : {}), ...(minutes ? { minutes } : {}), ...(prev?.minTokens ? { minTokens: prev.minTokens } : {}) }
          const { idle: _old, ...rest } = h.config.compaction ?? {}
          const compaction = { ...rest, ...(Object.keys(idle).length ? { idle } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ compaction: Object.keys(compaction).length ? compaction : undefined }))
          log(`${who.handle} set ${name}'s idle compaction to ${JSON.stringify(idle)} from settings`)
          return back({ text: on ? 'Saved: quiet conversations are compacted.' : "Saved: quiet conversations aren't compacted." }, 'long-threads')
        }
        if (action === 'restore-thread' || action === 'delete-thread') {
          const th = requireThread(h, form.get('thread'))
          const title = h.threadList({ archived: true }).find((t) => t.rkey === th)?.name ?? 'the thread'
          if (action === 'restore-thread') {
            await withLock(h.entry.name, () => h.setThreadArchived(th, false))
            log(`${who.handle} restored ${name}'s thread ${th} from settings`)
            return back({ text: `Restored “${title}”.` }, 'archived')
          }
          if (!h.threads.find((t) => t.rkey === th)?.value.archivedAt) return back({ text: 'Archive the thread before deleting it.', error: true }, 'archived')
          try {
            await deleteArchivedThread(h, th)
          } catch (e) {
            if (!(e instanceof XrpcHttpError) || e.status !== 409) throw e
            return back({ text: 'Stop the run in that thread before deleting it.', error: true }, 'archived')
          }
          log(`${who.handle} deleted ${name}'s thread ${th} from settings`)
          return back({ text: `Deleted “${title}”.` }, 'archived')
        }
        if (action === 'delete-tasks') {
          if (form.get('confirm') !== 'yes') return back({ text: 'Not deleted: tick the box to confirm.', error: true }, 'tasks')
          let deleted = 0
          for (const t of h.taskThreads()) {
            // A task still working, or not yet delivered, keeps its thread.
            if (runs.busy(name, t.rkey) || taskEntry(name, t.rkey)) continue
            await withLock(name, async () => {
              if (runs.busy(name, t.rkey) || pickingUp.has(runKey(name, t.rkey))) throw recoveringThread(t.rkey)
              await h.deleteThread(t.rkey)
              await h.retireChatIntent(t.rkey)
            })
            deleted++
          }
          log(`${who.handle} deleted ${deleted} task thread(s) of ${name} from settings`)
          return back({ text: `Deleted ${deleted} task thread${deleted === 1 ? '' : 's'}.` }, 'tasks')
        }
        if (action === 'rubric') {
          const on = form.get('rubricAware') === 'on'
          const { rubricAware: _r, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: on ? { ...rest, rubricAware: true } : Object.keys(rest).length ? rest : undefined }))
          await refreshRubric(h)
          log(`${who.handle} turned ${on ? 'on' : 'off'} rubric-aware for ${name}`)
          return back({ text: on ? `Saved: ${name} sees its graders.` : `Saved: ${name} doesn’t see its graders.` }, 'graders')
        }
        if (action === 'jobs') {
          const on = form.get('wakeOnJobEnd') === 'on'
          await setJobWakeups(h, on, who.did)
          return back({ text: on ? `Saved: ${name} looks over jobs when they finish.` : `Saved: ${name} won’t look over finished jobs.` }, 'jobs')
        }
        if (action === 'memory') {
          const on = form.get('memoryAfter') === 'on'
          await setMemoryAfter(h, on, who.did)
          return back({ text: on ? `Saved: ${name} updates memory after conversations.` : `Saved: ${name} won’t update memory after conversations.` }, 'memory')
        }
        if (action === 'computers') {
          const wanted = new Set(form.getAll('computer'))
          for (const c of await agentComputers(who.did, name)) {
            if (wanted.has(c.name) && !c.allowed) await attachComputer(who.did, c.name, [name])
            if (!wanted.has(c.name) && c.allowed) await detachComputer(who.did, c.name, [name])
          }
          const now = (await agentComputers(who.did, name)).filter((c) => c.allowed).map((c) => c.name)
          log(`${who.handle} set ${name}'s computers to ${now.join(', ') || 'none'} from settings`)
          return back({ text: now.length ? `Saved: ${now.join(', ')}.` : 'Saved: no computers.' }, 'computers')
        }
        if (action === 'approval') {
          const mode = form.get('approval')
          if (mode !== 'ask' && mode !== 'allow' && mode !== 'auto') return back({ text: 'Pick Ask first, Allow all or Auto.', error: true }, 'approval')
          await withLock(h.entry.name, () => h.updateConfig({ approval: mode }))
          log(`${who.handle} set ${name}'s permissions to ${mode} from settings`)
          return back({ text: `Saved: ${mode === 'ask' ? 'Ask first' : mode === 'allow' ? 'Allow all' : 'Auto'}.` }, 'approval')
        }
        if (action === 'abilities') {
          // The list of abilities (abilities.ts): only rows that changed are written, so untouched ones keep their defaults.
          const said: string[] = []
          const mode = form.get('approval')
          if ((mode === 'ask' || mode === 'allow' || mode === 'auto') && mode !== permissionsOf(h)) {
            await withLock(h.entry.name, () => h.updateConfig({ approval: mode }))
            said.push(`Everything else: ${mode === 'ask' ? 'Ask' : mode === 'allow' ? 'Always' : 'Auto'}`)
          }
          const isChoice = (x: unknown): x is Choice => x === 'always' || x === 'ask' || x === 'never'
          // Limit guests (src/inbound/guard.ts): turn and spend caps for guests in chat apps, off by default.
          const limit = form.get('limitGuests')
          if ((limit === 'on' || limit === 'off') && (limit === 'on') !== h.limitGuests()) {
            await withLock(h.entry.name, () => h.updateConfig({ limitGuests: limit === 'on' ? true : undefined }))
            said.push(`Limit guests: ${limit === 'on' ? 'On' : 'Off'}`)
          }
          // Wake on Bluesky mentions (src/bsky-listen.ts): off by default.
          const wake = form.get('bskyWake')
          if ((wake === 'on' || wake === 'off') && (wake === 'on') !== h.bskyWake()) {
            await withLock(h.entry.name, () => h.setBskyWake(wake === 'on'))
            said.push(`Wake on Bluesky mentions: ${wake === 'on' ? 'On' : 'Off'}`)
          }
          // Members (AgentConfig.members): a handle typed to add, or a chip pressed to take one off.
          const addMember = String(form.get('member') ?? '').trim().replace(/^@/, '').slice(0, 253)
          const unmember = form.get('unmember')
          if (addMember || typeof unmember === 'string') {
            let members = h.members().filter((d) => d !== unmember)
            if (addMember) {
              const did = addMember.startsWith('did:') ? addMember : await resolveRepo(addMember, reads.view().pds, AbortSignal.timeout(5000)).then(
                (r) => r.did,
                (e: unknown) => {
                  log(`settings: member ${scrub(addMember, 80)} not found: ${e instanceof Error ? e.message : e}`)
                  return undefined
                },
              )
              if (!did) return back({ text: `Couldn't find ${addMember}.`, error: true }, 'abilities')
              if (did === h.entry.owner || did === h.entry.agent.did) return back({ text: `${addMember} is already ${did === h.entry.owner ? 'the owner' : 'this agent'}.`, error: true }, 'abilities')
              if (!members.includes(did)) {
                if (members.length >= 50) return back({ text: 'An agent can have at most 50 members.', error: true }, 'abilities')
                members = [...members, did]
                said.push(`Added ${addMember} to members`)
              }
            }
            if (typeof unmember === 'string' && h.members().includes(unmember)) said.push(`Removed ${await handleOfDid(unmember).catch(() => unmember)} from members`)
            await withLock(h.entry.name, () => h.updateConfig({ members: members.length ? members : undefined }))
          }
          // Who can message the agent (src/messaging.ts), and a chip pressed to take an account off its list.
          const whoMay = form.get('who')
          const unlist = form.get('unlist')
          const m = h.messaging()
          if ((whoMay === 'me' || whoMay === 'chosen' || whoMay === 'follows' || whoMay === 'anyone') && (whoMay !== m.who || unlist)) {
            const allow = (m.allow ?? []).filter((d) => d !== unlist)
            const deny = (m.deny ?? []).filter((d) => d !== unlist)
            await withLock(h.entry.name, () => h.updateConfig({ messaging: whoMay === 'me' && !allow.length && !deny.length ? undefined : { who: whoMay, ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } }))
            if (whoMay !== m.who) said.push(`Who can message ${name}: ${WHO_LABEL[whoMay]}`)
            if (unlist) said.push(`Removed ${await handleOfDid(unlist).catch(() => unlist)} from the list`)
          }
          try {
            await withLock(h.entry.name, async () => {
              let rules = [...h.policy().rules]
              for (const a of ABILITIES) {
                const c = form.get(`ab:${a.id}`)
                if (!isChoice(c) || c === abilityChoice(rules, a)) continue
                rules = setAbility(rules, a, c)
                said.push(`${a.label}: ${c === 'always' ? 'Always' : c === 'ask' ? 'Ask' : 'Never'}`)
              }
              if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
              if (said.length && JSON.stringify(rules) !== JSON.stringify(h.policy().rules)) {
                const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
                await h.updateConfig({ policy: same ? undefined : { rules } })
              }
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true }, 'abilities')
          }
          await refreshRunners(h)
          for (const computer of h.computers.keys()) {
            const now = h.rulesFor(computer)
            const next: ComputerRules = { ...now, allow: [...now.allow], deny: [...now.deny] }
            for (const r of COMPUTER_ROWS) {
              const c = form.get(`pc:${computer}:${r.id}`)
              if (!isChoice(c)) continue
              const was = toolMode(now, r.tools[0])
              if ((c === 'always' ? 'allow' : c === 'never' ? 'deny' : 'ask') === was && r.tools.every((t) => toolMode(now, t) === was)) continue
              next.allow = next.allow.filter((t) => !(r.tools as readonly string[]).includes(t))
              next.deny = next.deny.filter((t) => !(r.tools as readonly string[]).includes(t))
              if (c === 'always') next.allow.push(...r.tools)
              if (c === 'never') next.deny.push(...r.tools)
              said.push(`${r.label} on ${computer}: ${c === 'always' ? 'Always' : c === 'ask' ? 'Ask' : 'Never'}`)
            }
            if (JSON.stringify(next) !== JSON.stringify(now)) await h.setRules(computer, next)
          }
          log(`${who.handle} changed what ${name} can do from settings: ${said.join('; ') || 'nothing'}`)
          return back({ text: said.length ? `Saved what ${name} can do. ${said.join('. ')}.` : `Saved what ${name} can do.` }, 'abilities')
        }
        if (action === 'rules') {
          const computer = form.get('computer') ?? ''
          await refreshRunners(h)
          if (!h.computers.has(computer)) return back({ text: `${name} may not use a computer named ${computer}.`, error: true }, 'rules')
          const rules: ComputerRules = { allow: [], deny: [], allowCommands: [], denyCommands: [] }
          for (const tool of RULE_TOOLS) {
            const mode = form.get(`tool:${tool}`) ?? 'ask'
            if (mode === 'allow') rules.allow.push(tool)
            else if (mode === 'deny') rules.deny.push(tool)
            else if (mode !== 'ask') return back({ text: `Rules not saved: unknown choice for ${tool}.`, error: true }, 'rules')
          }
          try {
            rules.allowCommands = parseCommands(form.get('allowCommands') ?? '', 'Commands that run without asking')
            rules.denyCommands = parseCommands(form.get('denyCommands') ?? '', 'Commands it may never run')
          } catch (e: unknown) {
            return back({ text: `Rules not saved. ${errMsg(e)}.`, error: true }, 'rules')
          }
          await h.setRules(computer, rules)
          log(`${who.handle} set ${name}'s rules on ${computer} from settings: ${JSON.stringify(rules)}`)
          return back({ text: `Saved the rules for ${computer}. They apply to the next call.` }, 'rules')
        }
        if (action === 'policy') {
          let policy
          try {
            policy = parsePolicy(JSON.parse(form.get('policy') ?? ''))
          } catch (e: unknown) {
            return back({ text: `Script permissions not saved: ${e instanceof SyntaxError ? 'that is not valid JSON' : errMsg(e)}.`, error: true }, 'scripts')
          }
          if (policy.rules.length > L.policyRules) return back({ text: `Script permissions not saved: at most ${L.policyRules} rules.`, error: true }, 'scripts')
          const same = JSON.stringify(policy) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
          await withLock(h.entry.name, () => h.updateConfig({ policy: same ? undefined : policy }))
          log(`${who.handle} set ${name}'s script policy (${policy.rules.length} rules) from settings`)
          return back({ text: same ? 'Script permissions saved: they match the default.' : `Script permissions saved: ${policy.rules.length} rules.` }, 'scripts')
        }
        if (action === 'site-add' || action === 'site-remove') {
          // The agent's sites web_fetch opens without asking: the owner's own list, from Settings.
          const domain = normalizeDomain(form.get('domain'))
          if (!domain) return back({ text: 'Not saved: type a site, like github.com or *.example.com.', error: true }, 'sites')
          const add = action === 'site-add'
          try {
            await withLock(h.entry.name, async () => {
              const next = withDomain(h.fetchDomains(), domain, add)
              await h.updateConfig({ fetchDomains: next.length ? next : undefined })
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true }, 'sites')
          }
          log(`${who.handle} ${add ? 'allowed' : 'removed'} ${domain} for ${name}'s web fetches from settings`)
          return back({ text: add ? `Saved. ${name} reads ${domain} without asking.` : `Removed: ${domain} asks you first again.` }, 'sites')
        }
        if (action === 'grant-access') {
          // Sign in again as the agent's account, asking for the access picked here as well as what it holds.
          if (!h.entry.self) return back({ text: `${name} signs in with its own password, so it has this access already.` }, 'access')
          // Bluesky's access by name (EXTRA_SCOPES), or a scope the owner already allowed (an agent's request).
          const did = h.entry.agent.did
          const allowed = reads.view().oauthScopes?.allowed?.[did] ?? []
          const picked = expandScopes(form.getAll('scope').filter((x) => extraScope(x) || allowed.includes(x)))
          if (!picked.length) return back({ text: 'Pick the access to allow.', error: true }, 'access')
          keepScopes(did, picked)
          log(`${who.handle} allowed ${picked.join(' ')} for ${name}; signing in again as ${h.entry.agent.handle}`)
          // The sign-in page waits for hosts on its own when a scope is new to them, then opens the sign-in.
          return seeOther(res, `${agentBase(name)}/access/sign-in`)
        }
        if (action === 'service-add' || action === 'service-remove' || action === 'method-add' || action === 'method-remove') {
          const sameRule = (r: object, json: string | null) => {
            try {
              const o = JSON.parse(json ?? '') as Record<string, unknown>
              const rec = r as Record<string, unknown>
              const keys = (x: Record<string, unknown>) => Object.keys(x).sort()
              return JSON.stringify(keys(rec)) === JSON.stringify(keys(o)) && keys(rec).every((k) => rec[k] === o[k])
            } catch {
              return false
            }
          }
          let message = ''
          try {
            await withLock(h.entry.name, async () => {
              const rules = [...h.policy().rules]
              if (action === 'method-add') {
                const rule = xrpcRule(form.get('nsid') ?? '', form.get('effect') ?? 'allow')
                const same = rules.findIndex((r) => isXrpcRule(r) && r.xrpc === rule.xrpc)
                if (same >= 0) rules.splice(same, 1)
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved. ${name} calls ${rule.xrpc}${rule.effect === 'approve' ? ', asking you first' : ' without asking'}.`
              } else if (action === 'method-remove') {
                const i = rules.findIndex((r) => isXrpcRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: calling ${gone.xrpc} will ask you first again.`
              } else if (action === 'service-add') {
                const rule = serviceRule(form.get('service') ?? '', form.get('effect') ?? 'allow')
                const same = rules.findIndex((r) => isServiceRule(r) && r.service === rule.service)
                if (same >= 0) rules.splice(same, 1)
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved. ${name}'s scripts may call ${serviceLabel(rule.service!)}${rule.effect === 'approve' ? ', asking you first' : ''}.`
              } else {
                const i = rules.findIndex((r) => isServiceRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: calling ${serviceLabel(gone.service!)} will ask you first again.`
              }
              const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
              await h.updateConfig({ policy: same ? undefined : { rules } })
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${errMsg(e).replace(/^./, (c: string) => c.toLowerCase())}.`, error: true }, 'services')
          }
          log(`${who.handle} changed ${name}'s authenticated services from settings: ${message}`)
          return back({ text: message }, 'services')
        }
        if (action === 'write-add' || action === 'write-remove') {
          /** Whether a rule is the one a Remove button names, as JSON, whatever its key order. */
          const sameRule = (r: object, json: string | null) => {
            try {
              const o = JSON.parse(json ?? '') as Record<string, unknown>
              const rec = r as Record<string, unknown>
              const keys = (x: Record<string, unknown>) => Object.keys(x).sort()
              return JSON.stringify(keys(rec)) === JSON.stringify(keys(o)) && keys(rec).every((k) => rec[k] === o[k])
            } catch {
              return false
            }
          }
          let message = ''
          try {
            await withLock(h.entry.name, async () => {
              const rules = [...h.policy().rules]
              if (action === 'write-add') {
                const rule = writeRule(form.get('collection') ?? '', form.get('rkey') ?? '', form.get('where') ?? '', form.get('effect') ?? '')
                const same = rules.findIndex((r) => isWriteRule(r) && r.collection === rule.collection && r.rkey === rule.rkey && r.repo === rule.repo)
                if (same >= 0) rules.splice(same, 1)
                // First, so it decides before any rule further down.
                rules.unshift(rule)
                if (rules.length > L.policyRules) throw new Error(`at most ${L.policyRules} rules`)
                message = `Saved: its scripts may write ${rule.collection}${rule.rkey ? `/${rule.rkey}` : ''}${rule.effect === 'approve' ? ', asking you first' : ''}.`
              } else {
                const i = rules.findIndex((r) => isWriteRule(r) && sameRule(r, form.get('rule')))
                if (i < 0) throw new Error('that rule is already gone')
                const [gone] = rules.splice(i, 1)
                message = `Removed: its scripts may no longer write ${gone.collection}${gone.rkey ? `/${gone.rkey}` : ''}.`
              }
              const same = JSON.stringify({ rules }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
              await h.updateConfig({ policy: same ? undefined : { rules } })
            })
          } catch (e: unknown) {
            return back({ text: `Not saved: ${errMsg(e).replace(/^./, (c: string) => c.toLowerCase())}.`, error: true }, 'writes')
          }
          log(`${who.handle} changed ${name}'s record writes from settings: ${message}`)
          return back({ text: message }, 'writes')
        }
        if (action === 'telemetry-share' || action === 'telemetry-stop') {
          const share = action === 'telemetry-share'
          try {
            if (share) await feedbackDestination()
            const sharing = await (await telemetryOf(name)).setSharing(share, who.did, reads.pds())
            log(`${who.handle} ${share ? 'shares' : 'does not share'} ${name}'s error reports from settings`)
            return back({ text: share ? `Error reports are shared with ${sharing.recipientHandle ?? sharing.recipient}.` : 'Error reports are not shared.' }, 'errors')
          } catch (e: unknown) {
            if (!(e instanceof TelemetryError)) throw e
            return back({ text: sentence(e.message), error: true }, 'errors')
          }
        }
        if (action === 'telemetry-clear') {
          const deleted = await (await telemetryOf(name)).clear()
          return back({ text: `Deleted ${deleted} error report${deleted === 1 ? '' : 's'}.` }, 'errors')
        }
        // Move to another account: sign in with it here; the move happens when that sign-in comes back (moveAgentTo).
        if (action === 'move') {
          const account = (form.get('account') ?? '').trim().replace(/^@/, '').slice(0, 253)
          const refused = transferRefusal(reads.view(), name, who.did, '')
          if (refused) return back({ text: refused, error: true }, 'move')
          if (!account || !logins) return back({ text: 'Type the handle of the account to move it to.', error: true }, 'move')
          try {
            return writePage(req, res, await logins.startWeb(account, req.headers.origin, undefined, 'move-agent', who.did, undefined, undefined, name))
          } catch (e: unknown) {
            return back({ text: (e instanceof LoginError ? sentence(e.message) : `Couldn't open ${account}'s sign-in page. Try again in a minute.`).slice(0, 200), error: true }, 'move')
          }
        }
        if (action === 'delete') {
          if (isOpsAgent(reads.view(), name)) return back({ text: OPS_AGENT_KEPT, error: true }, 'delete')
          const handle = h.entry.agent.handle
          const typed = (form.get('confirm') ?? '').trim().replace(/^@/, '').toLowerCase()
          if (typed !== handle.toLowerCase()) return back({ text: `Not deleted: type ${handle} to confirm.`, error: true }, 'delete')
          const purgeAfter = await withLock(name, async () => {
            // Stop its runs first, so nothing writes while its account goes.
            for (const r of runs.list()) if (r.agent === name && r.status === 'running') await runs.controls(r.id)?.stop(true)
            const { purgeAfter } = await deactivateAgent(readState(), name)
            workIndex.purge(h.entry.space)
            discord.forgetAgent(name)
            telegram.forgetAgent(name)
            stores.delete(name)
            loadedStores.delete(name)
            storeSpaces.delete(name)
            storeLastUsed.delete(name)
            telemetries.delete(name)
            wakeupRetry.delete(name)
            return purgeAfter
          })
          log(`${who.handle} deleted ${name} (${h.entry.agent.did}) from settings; its account is deactivated until ${purgeAfter.toISOString()}`)
          const deletedName = displayNameOf(h.entry).slice(0, 80)
          issueNotice(who.did, '/', 'deleted', deletedName)
          const q = new URLSearchParams({ deleted: deletedName })
          return seeOther(res, `/?${q}`)
        }
        if (action.startsWith('mcp-') || action === 'connect-app') {
          const r = await mcpAction(h, who.did, action, form)
          if ('redirect' in r) {
            return seeOther(res, r.redirect)
          }
          return back(r, action === 'mcp-local-add' || (h.mcp as AgentMcp).servers().find((x) => x.slug === form.get('slug'))?.computer ? 'mcp-local' : 'mcp')
        }
        if (action === 'check-start') {
          // Check a model or instructions change against the agent's evals, on scratch copies of it.
          const kind = form.get('kind')
          const section = kind === 'prompt' ? 'instructions' : 'model'
          let change: { model?: string; systemPrompt?: string }
          if (kind === 'model') {
            const value = form.get('model') ?? ''
            const available = await (await ownerModels(who.did)).getAvailable()
            if (!available.some((x) => `${x.provider}/${x.id}` === value)) return back({ text: `This service can't call ${value}.`, error: true }, section)
            change = { model: value }
          } else if (kind === 'prompt') {
            const prompt = (form.get('systemPrompt') ?? '').replace(/\r\n/g, '\n')
            if (!prompt.trim() || prompt.length > L.systemPrompt) return back({ text: 'Those instructions can’t be saved, so there’s nothing to check.', error: true }, section)
            change = { systemPrompt: prompt }
          } else return back({ text: 'Unknown action.', error: true }, 'model')
          const evals = await import('../evals.ts')
          const readers = { owner: await ownerActor(who.did), agent: h.session }
          const cases = await evals.gateCases(readers, h.entry)
          if (!cases.length) return back({ text: 'There are no evals to check against yet.', error: true }, section)
          const budget = h.config.evals?.dailyTrials ?? evals.DEFAULT_DAILY_TRIALS
          const used = await evals.trialsToday(h.session, h.entry)
          const wanted = cases.length * CHECK_TRIALS
          if (used + wanted > budget) return back({ text: `That's ${wanted} trials, and ${used} of today's ${budget} are used. Raise the limit on the Evals page, or check tomorrow.`, error: true }, section)
          let started!: (uri: string) => void
          let failed!: (e: unknown) => void
          const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
          void withSource('eval', () => evals
            .evalAgent(readState(), h.entry, cases, { authority: readers.owner, agent: h.session, writer: readers.owner }, {
              models: h.models,
              trials: CHECK_TRIALS,
              gate: true,
              ...(change.model ? { model: change.model } : {}),
              ...(change.systemPrompt !== undefined ? { changes: { systemPrompt: change.systemPrompt } } : {}),
              onStart: started,
            }))
            .catch((e) => {
              failed(e)
              log(`eval check for ${name} failed: ${e?.message ?? e}`)
            })
          let run: string
          try {
            run = (await uri).split('/').pop()!
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : (typeof e === 'object' && e && 'message' in e && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : 'The check could not start.')
            return back({ text: sentence(msg || 'The check could not start.'), error: true }, section)
          }
          log(`${who.handle} checked ${name} against ${cases.length} eval(s) with ${change.model ? `model ${change.model}` : 'new instructions'} (${run})`)
          const reasoning = form.get('reasoning')
          return seeOther(res, `${settingsPath()}?${new URLSearchParams({ check: run, ...(reasoning ? { reasoning } : {}) })}`)
        }
        if (action === 'check-apply') {
          // Switch anyway: make the change a check tried, read back from its run.
          const rkey = form.get('run') ?? ''
          const evals = await import('../evals.ts')
          const { runs } = await evals.runsOf({ owner: await ownerActor(who.did), agent: h.session }, h.entry)
          const r = runs.find((x) => x.rkey === rkey && x.by === 'owner')
          if (!r) return back({ text: 'That check is gone. Check again.', error: true }, 'model')
          const prompt = r.value.changes?.systemPrompt
          if (typeof prompt === 'string') {
            await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: prompt }))
            log(`${who.handle} changed ${name}'s system prompt after an eval check (${rkey})`)
            return back({ text: 'Saved the instructions. They apply from the next turn.' }, 'instructions')
          }
          const value = canonicalModelId(String(r.value.target?.model ?? ''))
          const at = value.indexOf('/')
          const available = await (await ownerModels(who.did)).getAvailable()
          const m = available.find((x) => `${x.provider}/${x.id}` === value)
          if (at < 1 || !m) return back({ text: `This service can't call ${value}.`, error: true }, 'model')
          const reasoning = reasoningOf(form.get('reasoning') ?? undefined)
          await withLock(h.entry.name, () => h.setModel(value.slice(0, at), value.slice(at + 1)))
          if (reasoning !== undefined) await withLock(h.entry.name, () => h.setReasoning(reasoning))
          log(`${who.handle} set ${name}'s model to ${value} after an eval check (${rkey})`)
          noteRecentModel(who.did, value)
          return back({ text: `Saved: ${displayNameOf(h.entry)} now uses ${m.name}.` }, 'model')
        }
        if (action === 'policy-default') {
          await withLock(h.entry.name, () => h.updateConfig({ policy: undefined }))
          log(`${who.handle} reset ${name}'s script policy from settings`)
          return back({ text: `Script permissions saved. ${name} uses the default rules.` }, 'scripts')
        }
        return back({ text: 'Unknown action.', error: true }, 'model')
      } catch (e: unknown) {
        if (!(e instanceof XrpcHttpError)) log(`settings ${action} for ${name} failed: ${errStack(e)}`)
        return back({ text: e instanceof XrpcHttpError ? sentence(e.message) : 'That failed. Try again.', error: true }, 'model')
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))

    const checkKey = url.searchParams.get('check')
    if (checkKey) {
      const evals = await import('../evals.ts')
      const readers = { owner: await ownerActor(who.did), agent: h.session }
      const { runs, results } = await evals.runsOf(readers, h.entry)
      const r = runs.find((x) => x.rkey === checkKey && x.by === 'owner')
      if (!r) return writePage(req, res, notFoundPage(url.pathname))
      const named = new Map((await evals.agentCases(readers, h.entry)).map((c) => [c.uri, c]))
      // A gate run lists the owner's cases it ran; held-out ones show only in its summary.
      const tried: { uri: string }[] = (r.value.cases ?? []).filter((c: { $type?: string; uri: string }) => evals.authorOfRef(c, h.entry) === 'owner')
      const total = tried.length + (r.value.holdout?.cases ?? 0)
      const available = await (await ownerModels(who.did)).getAvailable()
      const nameOf = (value: string) => available.find((x) => `${x.provider}/${x.id}` === canonicalModelId(value))?.name ?? value
      const reasoning = url.searchParams.get('reasoning') ?? undefined
      const change: CheckChange =
        typeof r.value.changes?.systemPrompt === 'string'
          ? { kind: 'prompt', systemPrompt: r.value.changes.systemPrompt }
          : { kind: 'model', value: String(r.value.target?.model ?? ''), name: nameOf(String(r.value.target?.model ?? '')), ...(reasoning ? { reasoning } : {}) }
      const shown = evals.shownEvalRun(r.value)
      const state = shown.status === 'running' ? 'running' : shown.status === 'error' ? 'error' : 'done'
      return writePage(
        req,
        res,
        evalCheckPage({
          agent: displayNameOf(h.entry),
          base: agentBase(name),
          handle: h.entry.agent.handle,
          change,
          currentModel: nameOf(`${h.config.provider}/${h.config.model}`),
          evals: total,
          state,
          run: r.rkey,
          ...(state === 'done'
            ? {
                outcome: checkOutcome(
                  r.uri,
                  tried.map((c) => ({ uri: c.uri, name: named.get(c.uri)?.value.name ?? c.uri.split('/').pop()! })),
                  results,
                  r.value.trials ?? CHECK_TRIALS,
                  r.value.holdout,
                ),
              }
            : {}),
          ...(r.value.error ? { error: r.value.error } : {}),
        }),
      )
    }

    const models = await offeredTo(who.did, name, await keepRunnable(h, who.did))
    // Lists the agent's computers from the PDS (a second refreshRunners here listed them twice).
    const computers = await agentComputers(who.did, name)
    const telemetry = await telemetryOf(name).then((t) => t.status()).catch((e: unknown) => {
      log(`${name}'s error reports unreadable: ${errMsg(e)}`)
      return undefined
    })
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    return writePage(
      req,
      res,
      agentSettingsPage({
        agent: name,
        ...(reads.agent(name)?.displayName ? { displayName: reads.agent(name)!.displayName } : {}),
        handle: h.entry.agent.handle,
        ...(isOpsAgent(reads.view(), name) ? { opsAccount: true } : {}),
        ...(h.entry.self ? { ownAccount: true } : {}),
        handleEditable: !h.entry.self && !isOpsAgent(reads.view(), name) && hostedHere(h.entry, reads.pds()),
        handleDomain: await ownerDomain().catch(() => h.entry.agent.handle.slice(h.entry.agent.handle.indexOf('.'))),
        did: h.entry.agent.did,
        ...(url.searchParams.get('tab') ? { tab: url.searchParams.get('tab')! } : {}),
        model: { provider: h.config.provider, id: h.config.model },
        reasoning: (() => {
          try {
            return h.reasoning()
          } catch {
            return h.config.reasoning ?? DEFAULT_REASONING
          }
        })(),
        models: models.map((m) => ({ provider: m.provider, id: m.id, name: m.name, contextWindow: m.contextWindow, connection: connectionOf(who.did, m), levels: m.reasoning ? getSupportedThinkingLevels(m) : [] })),
        ...(() => {
          // Speed: shown only for a model that can run slow (src/speed.ts), at its prices as charged.
          const m = models.find((x) => x.provider === h.config.provider && x.id === h.config.model)
          const via = m && flexClient(h.entry.owner, m)
          // As charged: Sail's own prices on the owner's key, Languid's markup on credit.
          const markup = via?.ownKey ? 0 : MANAGED_MARKUP
          const flex = m && via ? flexPrice(m, markup) : undefined
          if (!m || !flex || !m.cost) return {}
          const k = 1 + markup
          return { background: { speed: h.defaultSpeed(), fast: { input: m.cost.input * k, output: m.cost.output * k }, slow: { input: flex.input, output: flex.output } } }
        })(),
        recentModels: canonicalModelIds(reads.preferences(who.did)?.recentModels),
        houseModels: [...houseModels(), ...slowHouseModels()],
        systemPrompt: h.config.systemPrompt,
        compaction: h.config.compaction ?? {},
        idleDefault: (() => {
          try {
            return hostedModel(h.entry.owner, h.model())
          } catch {
            return false
          }
        })(),
        limits: h.compactionSettings(),
        ...(await (async () => {
          const ms = await withLock(h.entry.name, () => migrated(h))
          return { wakeOnJobEnd: ms.some((m) => m.value.trigger?.type === 'jobEnd' && m.value.enabled), memoryAfter: ms.some((m) => isMemoryMachine(m.value) && m.value.enabled), ...(h.config.evals?.rubricAware ? { rubricAware: true } : {}) }
        })()),
        approval: permissionsOf(h),
        computers,
        rules: computers.filter((c) => c.allowed).map((c) => ({ computer: c.name, rules: h.rulesFor(c.name) })),
        blocks: [...h.blocks.values()].map((b) => b.value),
        ...(h.config.policy === undefined ? {} : { policy: JSON.stringify(h.config.policy, null, 2) }),
        defaultPolicy: JSON.stringify(DEFAULT_POLICY, null, 2),
        policyRules: h.policy().rules,
        messaging: await (async () => {
          const m = h.messaging()
          const named = (ds: string[] = []) => Promise.all(ds.map(async (did) => ({ did, handle: await handleOfDid(did).catch(() => did) })))
          return { who: m.who, allow: await named(m.allow), deny: await named(m.deny) }
        })(),
        spaces: { groups: groups?.memberOf(h.entry.agent.did) ?? [], colibri: colibriEnabled() && !!h.entry.colibri },
        members: await Promise.all(h.members().map(async (did) => ({ did, handle: await handleOfDid(did).catch(() => did) }))),
        limitGuests: h.limitGuests(),
        bskyWake: h.bskyWake(),
        // A row of the list of abilities (abilities.ts) shows there, not again under More rules.
        writeRules: h.policy().rules.filter((r) => isWriteRule(r) && !ABILITIES.some((a) => ruleOf(a, r))),
        serviceRules: h.policy().rules.filter(isServiceRule),
        methodRules: h.policy().rules.filter(isXrpcRule),
        ...(h.entry.self
          ? await (async () => {
              // What the account's sign-in grants beyond running the agent, what its owner allowed and it doesn't have yet, and Bluesky's offers.
              const grant = await protocol?.granted?.(h.entry.agent.did)
              const held = new Set(grant ? grant.scope.split(' ') : [])
              const base = new Set(SELF_AGENT_SCOPE.split(' ').filter((x) => !EXTRA_SCOPES.some((e) => e.scope === x)))
              const declared = reads.view().oauthScopes?.declared ?? {}
              const has = (x: string) => held.has(x) || grantedExtras(grant?.scope ?? '').some((e) => e.scope === x) || (!!grant && grantCovers(grant.scope, x, h.entry.agent.did))
              const items: { scope: string; what: string; granted: boolean; readyAt?: string }[] = []
              const whole = grantedExtras(grant?.scope ?? '')
              for (const e of EXTRA_SCOPES) items.push({ scope: e.id, what: e.what, granted: whole.some((g) => g.id === e.id) })
              for (const x of [...held].filter((x) => Object.hasOwn(declared, x) && !base.has(x) && !EXTRA_SCOPES.some((e) => e.scope === x))) items.push({ scope: x, what: describeScope(x), granted: true })
              for (const x of reads.view().oauthScopes?.allowed?.[h.entry.agent.did] ?? []) {
                // A method of a service with a row of its own (Colibri, Bluesky chat) shows as that row.
                if (has(x) || items.some((i) => i.scope === x) || extraScope(x)) continue
                items.push({ scope: x, what: describeScope(x), granted: false })
              }
              return { access: items, accessKnown: !!grant }
            })()
          : {}),
        fetchDomains: h.fetchDomains(),
        taskThreads: h.taskThreads().length,
        archivedThreads: h.threadList({ archived: true }).filter((t) => t.archived).map((t) => ({ rkey: t.rkey, name: t.name, updatedAt: t.updatedAt, archivedAt: t.archivedAt ?? t.updatedAt })),
        // Tools is on the one page now: servers not checked lately are checked in the background, not waited on.
        mcp: await mcpView(h, who.did, computers, { cachedOnly: true }),
        ...(telemetry ? { telemetry } : {}),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  return { checkNewMcpServer, addMcpServer, mcpCallback, connectRequest, scopeSignInRoute, colibriSettingsRequest, agentSettingsRequest }
}
