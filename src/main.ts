// languid CLI. Run through src/cli.ts, which checks the install before loading this.

import { RULE_TOOLS, toolMode } from './permissions.ts'
import { isServiceRule, isWriteRule, isXrpcRule, parsePolicy, serviceRule, writeRule, xrpcRule } from './policy.ts'
import { serviceLabel } from './atproto/service-proxy.ts'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { installCommand, joinCodeArgv, labelText, MAX_TTL_MINUTES, parseLabels, parseTtl, parseUses } from './enroll.ts'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { progress } from './cli-progress.ts'
// The harness, models, service, runner, manager and web modules load where they're used (await import):
// together they take most of a second to load, and chat, help and most commands need none of them.
import { SpaceRepo } from './atproto/space.ts'
import { Session, xrpc, XrpcError } from './atproto/xrpc.ts'
import type { FeedbackSink } from './store.ts'
import { runnerPlist, runnerService } from './launch-agent.ts'
import { ensureMacApp, installAppRunner, runnersDir, snailPaths } from './mac-app.ts'
import { errorEvent } from './ops.ts'
import { NSID, spaceAgentLexicon, spaceOwnerLexicon, spaceTelemetryLexicon, spaceTrainLexicon, type Block } from './records.ts'
import { tailnetSelf } from './tailscale.ts'
import { LanguidClient, type RunResult } from './client.ts'
import type { FeedbackOwnerNotice } from './feedback-notice.ts'
import { CONNECTION_IDS, connectDevice, connectionId, connectionLine, KEY_PAGES, serverLine } from './connect.ts'
import { connectivityGuidance, requireChatService } from './service-health.ts'
import { languidVersion, scrub } from './telemetry.ts'
import { describeError, isExpected, isNetworkError } from './cli-errors.ts'
import { reportCliFailure } from './cli-report.ts'
import { clientUpdateNotice, installedClient } from './client-update.ts'
import { RISK_DOCS_SHORT, RISK_SHORT } from './computer-risk.ts'
import { reportComputerError, scriptError, sendProblemReport } from './computer-report.ts'
import { autostartEntry, autostartFile, linuxLogDir, runTray, TRAY_NAME } from './tray.ts'
import { c, commandHelp, fullUsage, helpTopic, unknownCommand, unknownOption } from './cli-usage.ts'
import { Bus } from './dbus.ts'
import { computerName, currentLogin, DEFAULT_SERVICE, findLogin, forgetLogin, getAgent, home, loadState, registrations, savedLogins, saveState, setRunner, updateState, useLogin, type SavedLogin } from './state.ts'
import { detectSpaceUriForm } from './space-uri.ts'
import { accountAgents, agentLabel, allAgents, matchAgents, type AccountAgent } from './agent-directory.ts'
import { billsFrom, costReport, estimateCosts } from './meter.ts'
import { openReadOnlyMeters } from './host-store.ts'
import { piCommand, piExtensionArgs } from './pi-themes.ts'
import { dropped } from './dropped.ts'
import { noop } from './noop.ts'
import { checkEnv, getEnv, processEnv, setEnv } from './config.ts'
import { selfHosted } from './selfhost.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
/** Exit status of a runner whose token was revoked; service managers don't restart it. */
const EXIT_REVOKED = 3
const COMPUTER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

const localOrTailnetIps = new net.BlockList()
localOrTailnetIps.addSubnet('127.0.0.0', 8, 'ipv4')
localOrTailnetIps.addSubnet('100.64.0.0', 10, 'ipv4')
localOrTailnetIps.addAddress('::1', 'ipv6')
localOrTailnetIps.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')

/**
 * Whether `hostname` (as returned by `URL.hostname`, where IPv6 literals are bracketed) is loopback
 * (`127.0.0.0/8`, `localhost`, `[::1]`) or Tailscale (`100.64.0.0/10`, `*.ts.net`, `fd7a:115c:a1e0::/48`).
 */
export function isLoopbackOrTailnetHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost') return true
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/.test(host)) return true
  const raw = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const ipType = net.isIP(raw)
  if (ipType === 4) return localOrTailnetIps.check(raw, 'ipv4')
  if (ipType === 6) return localOrTailnetIps.check(raw, 'ipv6')
  return false
}

/**
 * Validate a service URL before sending credentials or login requests (`login` and `computer join`).
 * Refuses cleartext `http://` for non-loopback, non-Tailscale hosts unless `insecureHttp` is set.
 */
export function validateServiceUrl(rawUrl: string, opts: { insecureHttp?: boolean } = {}): URL {
  if (typeof rawUrl !== 'string' || !rawUrl || /[\x00-\x1f\x7f\s]/.test(rawUrl)) {
    throw new Error('service URL must not be empty or contain control characters or whitespace')
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`invalid service URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`unsupported service URL scheme "${parsed.protocol}"; expected https: or http:`)
  }
  if (!parsed.hostname) throw new Error(`service URL has no host: ${rawUrl}`)
  if (parsed.protocol === 'https:') return parsed
  if (isLoopbackOrTailnetHost(parsed.hostname) || opts.insecureHttp) return parsed
  throw new Error(`${parsed.origin} uses plain http://, which Languid only allows for this computer or your Tailscale network. Use https://, or pass --insecure-http`)
}

/**
 * Validate `started.url` returned by `/oauth/login/start` before displaying or passing it to an OS
 * browser opener: must parse cleanly, contain no control characters or whitespace, match the selected
 * service's exact origin, and use `https:` (or `http:` only for loopback/Tailscale, or when
 * `--insecure-http` was explicitly passed).
 */
export function validateBrowserLoginUrl(rawUrl: unknown, serviceUrl: string, opts: { insecureHttp?: boolean } = {}): string {
  if (typeof rawUrl !== 'string' || !rawUrl) throw new Error('service returned a missing login URL')
  if (/[\x00-\x1f\x7f\s]/.test(rawUrl)) throw new Error('service returned a login URL containing control characters or whitespace')
  let parsed: URL
  let expected: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error('service returned an invalid login URL')
  }
  try {
    expected = new URL(serviceUrl)
  } catch {
    throw new Error(`invalid service URL: ${serviceUrl}`)
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (isLoopbackOrTailnetHost(parsed.hostname) || opts.insecureHttp))) {
    throw new Error(`didn't open the sign-in link: ${parsed.origin} isn't https://`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('didn\'t open the sign-in link: it has a username or password in it')
  }
  if (parsed.origin === 'null' || parsed.origin !== expected.origin) {
    // A saved service on another address of the same Languid (an old tailnet name, say) sends its public sign-in
    // link: say how to sign in there, instead of following it on the service's word.
    const there = parsed.protocol === 'https:' && parsed.origin !== 'null' ? `\nTo sign in at ${parsed.origin} instead, run: languid login --url ${parsed.origin}` : ''
    throw new Error(`didn't open the sign-in link: it points to ${parsed.origin}, and your Languid is ${expected.origin}${there}`)
  }
  const canonical = parsed.href
  if (/[\x00-\x1f\x7f\s]/.test(canonical)) throw new Error('service returned an unsafe login URL')
  return canonical
}

/** OS browser opener command prefix (the validated URL is appended as the final argument). */
export function browserOpener(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'darwin') return ['open', '--']
  if (platform === 'win32') return ['rundll32', 'url.dll,FileProtocolHandler']
  return ['xdg-open']
}

function assertNoControlChars(value: string, label: string) {
  if (!value) throw new Error(`${label} must not be empty`)
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label} must not contain newlines or control characters`)
}

/** Quote a string for a systemd unit value (`systemd.syntax(7)`). */
function systemdQuote(value: string, label: string, opts: { escapeDollar?: boolean } = {}): string {
  assertNoControlChars(value, label)
  let escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  if (opts.escapeDollar) escaped = escaped.replace(/\$/g, () => '$$')
  return `"${escaped}"`
}

/** Generate the Linux systemd user unit file for `languid computer setup`. */
export function systemdUnit(opts: {
  name: string
  serviceUrl: string
  home: string
  execPath: string
  cli: string
  log?: string
  revoked?: number
  /** A system unit (/etc/systemd/system) that runs the runner as this user, for a server with no login session. */
  user?: string
}): string {
  if (opts.user !== undefined && !/^[a-z_][a-z0-9_-]{0,31}\$?$/i.test(opts.user)) throw new Error(`invalid user name "${opts.user}"`)
  if (!COMPUTER_NAME_RE.test(opts.name)) {
    throw new Error(`invalid computer name "${opts.name}": must match ${COMPUTER_NAME_RE}`)
  }
  assertNoControlChars(opts.serviceUrl, 'service URL')
  assertNoControlChars(opts.home, 'LANGUID_HOME')
  assertNoControlChars(opts.execPath, 'node executable path')
  assertNoControlChars(opts.cli, 'CLI path')
  if (opts.log !== undefined) assertNoControlChars(opts.log, 'log path')
  const revoked = opts.revoked ?? EXIT_REVOKED
  if (!Number.isInteger(revoked) || revoked < 0 || revoked > 255) {
    throw new Error(`invalid RestartPreventExitStatus: ${revoked}`)
  }
  const descUrl = opts.serviceUrl.replace(/%/g, '%%')
  const descHome = opts.home.replace(/%/g, '%%')
  const execNode = systemdQuote(opts.execPath, 'node executable path', { escapeDollar: true })
  const execCli = systemdQuote(opts.cli, 'CLI path', { escapeDollar: true })
  const envHome = systemdQuote(`LANGUID_HOME=${opts.home}`, 'LANGUID_HOME')
  const logLines = opts.log !== undefined ? `StandardOutput=append:${opts.log.replace(/%/g, '%%')}\nStandardError=append:${opts.log.replace(/%/g, '%%')}\n` : ''
  const system = opts.user !== undefined
  return `[Unit]
Description=languid runner "${opts.name}" (runs agent tools for ${descUrl}, from ${descHome})
${system ? 'Wants=network-online.target\nAfter=network-online.target\n' : ''}
[Service]
${system ? `User=${opts.user}\n` : ''}ExecStart=${execNode} ${execCli} computer run
Environment=${envHome}
WorkingDirectory=${system ? '~' : '%h'}
${logLines}Restart=always
RestartSec=5
RestartPreventExitStatus=${revoked}

[Install]
WantedBy=${system ? 'multi-user.target' : 'default.target'}
`
}

/**
 * Make a runner or tray log only its owner can read: logs name files and tool calls. Creates it
 * (and its folder) when missing, and tightens one an older version made world-readable.
 */
function privateLog(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.closeSync(fs.openSync(file, 'a', 0o600))
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600)
  return file
}

/** A command languid doesn't have: printed with the one meant, exit 2. */
class UnknownCommand extends Error {
  command: string
  constructor(command: string) {
    super(`unknown command "${command}"`)
    this.command = command
  }
}

/** A mistake in how the CLI was invoked: printed with the relevant usage, exit 2. */
class UsageError extends Error {
  cmd?: string
  constructor(message: string, cmd?: string) {
    super(message)
    this.cmd = cmd
  }
}

function requireAgent(state: ReturnType<typeof loadState>, name: string | undefined, cmd: string) {
  const known = Object.keys(state.agents)
  // A signed-in computer keeps no agents of its own: the command reads the PDS directly, so it runs only where the service does.
  if (!known.length && !state.owner && activeServer(state).token) throw new UsageError(`languid ${cmd} runs only on the computer that hosts your Languid service`, cmd)
  const hint = known.length ? `yours: ${Object.values(state.agents).map((a) => a.agent.handle).join(', ')}` : 'no agents yet; create one with: languid agent create <handle>'
  if (!name) throw new UsageError(`missing <handle> argument (${hint})`, cmd)
  if (!state.agents[name]) throw new UsageError(`you have no agent ${name.includes('.') ? 'with the handle' : 'named'} ${name} (${hint})`, cmd)
  return getAgent(state, name)
}

/** Service URL and bearer token for this CLI invocation, honoring `--as <handle>` in-process. */
function activeServer(state: ReturnType<typeof loadState>): { url?: string; token?: string } {
  if (asLogin) return { url: asLogin.url, token: asLogin.token }
  return {
    url: getEnv('LANGUID_SERVER') ?? state.server?.url,
    token: getEnv('LANGUID_SERVER_TOKEN') ?? state.server?.token,
  }
}

/** activeServer, or nothing when the state file can't be read. */
function safeServer(): { url?: string; token?: string } {
  try {
    return activeServer(loadState())
  } catch {
    return {}
  }
}

/** A LanguidClient for this CLI invocation, honoring `--as <handle>` without exporting tokens to process.env. */
function clientFromState(state: ReturnType<typeof loadState>, agent: string): LanguidClient {
  if (asLogin) return new LanguidClient(asLogin.url, asLogin.token, agent)
  return LanguidClient.fromState(state, agent)
}

/** Whether a languid service is configured and answering. Clients of a remote service need no local agent credentials. */
async function serviceUp(state: ReturnType<typeof loadState>) {
  const { url } = activeServer(state)
  if (!url) return false
  return fetch(new URL('/xrpc/_health', url), { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)
}

/**
 * Feedback from a local run (the feedback tools) goes through the configured service, which saves it
 * in the agent's error-reports space. None without a service. The inbox only for the installation owner.
 */
async function cliFeedback(state: ReturnType<typeof loadState>, agent: string): Promise<FeedbackSink | undefined> {
  let client: LanguidClient
  try {
    client = clientFromState(state, agent)
  } catch {
    return undefined
  }
  client.via = 'cli'
  const sink: FeedbackSink = {
    submit: (_agent, kind, text, model) => client.sendFeedback({ kind, text, provider: model.provider, model: model.model }),
    // Runs only once the owner said yes at the terminal (askShare).
    share: async () => {
      const { sharing } = await client.setErrorSharing(true)
      return `Shared: ${sharing.recipientHandle ?? sharing.recipient}, the Languid maintainer, can now read your error reports and feedback. Your principal can stop this with: languid errors stop ${agent}`
    },
  }
  // Only the installation owner may list owners: the cheapest "is this the maintainer" there is.
  const owner = await Promise.race([client.listOwners().then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 3000).unref())])
  if (owner) {
    sink.inbox = async (o) => (await client.feedbackInbox(o)).text
    sink.triage = async (input) => {
      await client.triageFeedback({ ...input, status: input.status as 'open' | 'resolved' })
      return 'Triage saved. Internal notes were not sent; to answer the agent, use: languid feedback reply'
    }
  }
  sink.replies = async () => (await client.takeFeedbackReplies()).notes
  return sink
}

/** Whether the owner, at this terminal, agrees to share the agent's error reports and feedback. */
async function askShare(agent: string): Promise<true | string> {
  const later = `share them yourself with: languid errors share ${agent}`
  if (!process.stdin.isTTY || !process.stderr.isTTY) return `only your principal can agree to share, and this terminal is non-interactive; they can ${later}`
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = (await rl.question(`${agent} asks to share error reports and feedback with the Languid maintainer (never memory or messages). Share? [y/N] `)).trim().toLowerCase()
    return answer === 'y' || answer === 'yes' ? true : 'the owner did not agree to share'
  } finally {
    rl.close()
  }
}

/** An agent name: known locally, or (when a service is up) left for the service to check. */
async function agentName(state: ReturnType<typeof loadState>, name: string | undefined, cmd: string, remote: boolean) {
  // A handle (it has a dot) is the agent with that handle; a bare name goes to the service as it is.
  if (remote && name && !name.replace(/^@/, '').includes('.')) return name
  if (remote && name) {
    const agents = await fetchOwnerAgentHandles(state)
    const hit = withHandle(agents, name)
    if (!hit) throw new UsageError(`you have no agent with the handle ${name.replace(/^@/, '')}${yourHandles(agents)}`, cmd)
    return hit.name
  }
  if (remote && !state.owner) {
    // Signed in from another computer: the agents are the service's, not this computer's state.
    throw new UsageError(`missing <handle> argument${yourHandles(await fetchOwnerAgentHandles(state))}`, cmd)
  }
  return requireAgent(state, name, cmd).name
}

/** The owner's agent `arg` names, by handle or name (a leading @ is fine), if any: for a positional that may be a path instead. */
async function ownerAgentNamed(state: ReturnType<typeof loadState>, arg: string): Promise<string | undefined> {
  const agents = await fetchOwnerAgentHandles(state)
  return (withHandle(agents, arg) ?? agents.find((a) => a.name.toLowerCase() === arg.replace(/^@/, '').toLowerCase()))?.name
}

/** `languid groups`, `languid groups join <handle>`, `languid groups leave <handle>`: the agent's Atmosphere groups (src/routes/groups.ts). */
/** How a bulk command names its agents (Cameron, 2026-12-16: bulk actions on many agents live in the CLI). */
const MANY_AGENTS_HOW = '--agents a,b,c (names or handles), --all, or --match <pattern> (* matches anything, on names and handles)'

/**
 * The agents a bulk command acts on: names or handles listed after the command or in --agents/--agent (comma lists),
 * every agent with --all, or those whose name or handle matches --match. Unknown ones fail here, before anything changes.
 */
async function pickManyAgents(state: ReturnType<typeof loadState>, listed: string[], values: { agents?: string; agent?: string; all?: boolean; match?: string }, topic: string): Promise<string[]> {
  const typed = [...listed, ...(values.agents ?? values.agent ?? '').split(',')].flatMap((a) => a.split(',')).map((a) => a.trim()).filter(Boolean)
  const ways = [typed.length > 0, !!values.all, values.match !== undefined].filter(Boolean).length
  if (ways !== 1) throw new UsageError(`say which agents, one way: ${MANY_AGENTS_HOW}`, topic)
  const mine = await fetchOwnerAgentHandles(state)
  if (values.all) return mine.map((a) => a.name)
  if (values.match !== undefined) {
    const re = new RegExp(`^${values.match.replace(/^@/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i')
    const hits = mine.filter((a) => re.test(a.name) || re.test(a.handle)).map((a) => a.name)
    if (!hits.length) throw new UsageError(`no agent matches ${values.match}${yourHandles(mine)}`, topic)
    return hits
  }
  const names = typed.map((a) => mine.find((m) => m.name === a)?.name ?? withHandle(mine, a)?.name ?? a)
  const unknown = names.filter((n) => !mine.some((m) => m.name === n))
  if (unknown.length) throw new UsageError(`not your agent${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}${yourHandles(mine)}`, topic)
  return [...new Set(names)]
}

/** One agent's line in a bulk command's output. */
const manyLine = (name: string, ok: boolean, what: string, detail = '') => console.log(`${name.padEnd(24)} ${ok ? what : c.red(what)}${detail ? `  ${c.dim(detail)}` : ''}`)

/** Run `fn` on each agent, a few at a time, printing one line each. Throws at the end when any failed. */
async function eachAgent(names: string[], fn: (name: string) => Promise<{ what: string; detail?: string }>, concurrency = 8) {
  let failed = 0
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, async () => {
    while (next < names.length) {
      const name = names[next++]!
      try {
        const r = await fn(name)
        manyLine(name, true, r.what, r.detail)
      } catch (e) {
        failed++
        manyLine(name, false, 'failed', describeError(e))
      }
    }
  }))
  if (failed) throw new Error(`${failed} of ${names.length} agent${names.length === 1 ? '' : 's'} failed; the rest are done`)
}

/** languid agent pause|resume|delete on many agents: the service does each (ai.languid.agent.pause/resume/delete), 100 a call. */
async function manyAgentsCommand(state: ReturnType<typeof loadState>, action: 'pause' | 'resume' | 'delete', names: string[]) {
  const client = clientFromState(state, '')
  let failed = 0
  for (let i = 0; i < names.length; i += 100) {
    for (const r of (await client.manyAgents(action, names.slice(i, i + 100))).results) {
      if (!r.ok) {
        failed++
        manyLine(r.agent, false, 'failed', r.error)
        continue
      }
      const n = r.routines ?? 0
      const routines = `${n} routine${n === 1 ? '' : 's'}`
      const partly = r.failed ? `; ${r.failed} routine${r.failed === 1 ? '' : 's'} couldn't be changed, run it again` : ''
      if (action === 'pause') manyLine(r.agent, !r.failed, 'paused', `${r.already ? 'already paused; ' : ''}${routines} turned off${partly}`)
      else if (action === 'resume') manyLine(r.agent, !r.failed, r.wasPaused ? 'resumed' : 'not paused', r.wasPaused ? `${routines} turned back on${partly}` : '')
      else manyLine(r.agent, true, 'deleted', r.purgeAfter ? `restorable until ${r.purgeAfter.slice(0, 10)}` : '')
      if (r.failed) failed++
    }
  }
  if (failed) throw new Error(`${failed} of ${names.length} agent${names.length === 1 ? '' : 's'} failed`)
}

async function groupsCommand(state: ReturnType<typeof loadState>, rest: string[], values: { agent?: string; agents?: string; all?: boolean; match?: string }) {
  const [action, handle] = rest
  if (action && !['join', 'leave'].includes(action)) throw new UsageError(`unknown groups command "${action}"; use join or leave`, 'groups')
  if (action && !handle) throw new UsageError(`which group? languid groups ${action} <handle>`, 'groups')
  if (!(await serviceUp(state))) throw new UsageError('groups need a running Languid service (languid login)', 'groups')
  // Many agents ask to join at once: --agents a,b,c, --all or --match (or --agent with a comma list).
  if (action === 'join' && (values.agents !== undefined || values.all || values.match !== undefined || values.agent?.includes(','))) {
    const names = await pickManyAgents(state, [], values, 'groups')
    return eachAgent(names, async (name) => {
      const out = await clientFromState(state, name).joinGroup(handle!)
      return out.status === 'admitted' ? { what: c.green('joined'), detail: out.group.handle } : { what: 'asked', detail: `${out.group.handle}: an admin needs to approve` }
    })
  }
  const agent = values.agent ?? rememberedAgent(state) ?? Object.keys(state.agents)[0]
  if (!agent) throw new UsageError('no agent: pass --agent <handle>', 'groups')
  const client = clientFromState(state, agent)
  if (action === 'join') {
    const out = await client.joinGroup(handle!)
    const name = out.group.displayName ?? out.group.handle
    return console.log(out.status === 'admitted' ? `Joined ${name}.` : `Asked to join ${name}. An admin needs to approve.`)
  }
  if (action === 'leave') {
    const out = await client.leaveGroup(handle!)
    return console.log(out.withdrawn ? `Withdrew the request to join ${handle}.` : `Left ${handle}. ${agent}'s notes for that group are deleted.`)
  }
  const { groups, invites } = await client.listGroups()
  if (!groups.length && !invites.length) return console.log(c.dim(`${agent} isn't in any group. Join one with: languid groups join <handle>`))
  const width = Math.max(...groups.map((g) => (g.displayName ?? g.handle).length), ...invites.map((i) => (i.displayName ?? i.handle).length), 4)
  for (const g of groups) {
    const name = (g.displayName ?? g.handle).padEnd(width)
    if (g.status === 'pending') {
      console.log(`${name}   ${c.dim('pending')}`)
      continue
    }
    const role = g.roles.filter((r) => r !== 'member')[0] ?? g.roles[0] ?? 'member'
    const spaces = g.spaces.map((s) => `${s.name} (${s.write ? 'rw' : 'r'})`).join(' · ')
    console.log(`${name}   ${role}   ${spaces || c.dim('no spaces shared')}`)
  }
  for (const i of invites) console.log(`${(i.displayName ?? i.handle).padEnd(width)}   ${c.dim('invited: join it with languid groups join ' + i.handle)}`)
}

/** Parse and validate "provider/model-id", suggesting close matches on a miss. */
async function parseModel(spec: string, cmd: string) {
  const [provider, ...rest] = spec.split('/')
  const model = rest.join('/')
  if (!provider || !model) throw new UsageError(`model must be provider/id, e.g. anthropic/claude-sonnet-5-5`, cmd)
  const models = await (await import('./models.ts')).createModels()
  if (models.getModel(provider as any, model)) return { provider, model }
  const ids = models.getModels(provider as any).map((m) => m.id)
  if (!ids.length) {
    const providers = [...new Set(models.getModels().map((m) => m.provider))].join(', ')
    throw new UsageError(`unknown provider "${provider}" (available: ${providers})`, cmd)
  }
  const needle = model.toLowerCase().replace(/[^a-z0-9]/g, '')
  const close = ids.filter((id) => id.toLowerCase().replace(/[^a-z0-9]/g, '').includes(needle)).slice(0, 5)
  const hint = close.length ? `did you mean: ${close.map((id) => `${provider}/${id}`).join(', ')}?` : `see: languid models ${provider}/`
  throw new UsageError(`unknown model "${model}" for ${provider}; ${hint}`, cmd)
}

/**
 * Make an agent for the owner. A signed-in client has no accounts of its own, so the service creates
 * it with the owner's sign-in; on the service host it's created directly.
 */
async function makeAgent(state: ReturnType<typeof loadState>, who: string | { handle: string }, model?: { provider: string; model: string }) {
  const named = typeof who === 'string' ? { name: who } : who
  if (!state.owner && (await serviceUp(state))) {
    const made = await clientFromState(state, '').createAgent(named, model)
    return { name: made.name ?? ('name' in named ? named.name : made.handle), handle: made.handle, did: made.did, space: made.space }
  }
  // On the service host: the installation owner, who is its admin.
  const m = await import('./manager.ts')
  const name = 'name' in named ? named.name : m.agentNameFromHandle(named.handle, await m.handleDomain(state.pds))
  const a = await m.createAgent(state, name, { model, admin: true })
  return { name: a.name, handle: a.agent.handle, did: a.agent.did, space: a.space }
}

/** The signed-in owner's agents (on the service host, the ones in local state), or undefined when the service couldn't say. */
async function ownerAgentsOrUnknown(state: ReturnType<typeof loadState>): Promise<string[] | undefined> {
  try {
    return await fetchOwnerAgents(state)
  } catch {
    return undefined
  }
}

/** The owner's agents, from the service for a signed-in computer; fails with why it couldn't say. */
async function fetchOwnerAgents(state: ReturnType<typeof loadState>): Promise<string[]> {
  if (state.owner) return Object.keys(state.agents)
  const { url, token } = activeServer(state)
  if (!url || !token) throw new Error('not signed in; run: languid login')
  return (await xrpc<{ agents?: string[] }>(url, 'ai.languid.session.get', { headers: { authorization: `Bearer ${token}` } })).agents ?? []
}

/** An agent of the owner's: its name (what the service and pi address it by) and its handle (what people type). */
type OwnerAgent = { name: string; handle: string }

/** The owner's agents with their handles; fails with why it couldn't say. */
async function fetchOwnerAgentHandles(state: ReturnType<typeof loadState>): Promise<OwnerAgent[]> {
  if (state.owner && !asLogin) return Object.values(state.agents).map((a) => ({ name: a.name, handle: a.agent.handle }))
  const { url, token } = activeServer(state)
  if (!url || !token) throw new Error('not signed in; run: languid login')
  const s = await xrpc<{ agents?: string[]; agentHandles?: Record<string, string> }>(url, 'ai.languid.session.get', { headers: { authorization: `Bearer ${token}` } })
  // A service from before agentHandles: ask each agent for its handle.
  return Promise.all(
    (s.agents ?? []).map(async (name) => ({
      name,
      handle: s.agentHandles?.[name] ?? (await clientFromState(state, name).describe().then((d) => d.handle, () => name)),
    })),
  )
}

/** The handles of the owner's agents, for messages: "; yours: a.example, b.example", or how to make one. */
function yourHandles(agents: OwnerAgent[]): string {
  return agents.length ? `; yours: ${agents.map((a) => a.handle).join(', ')}` : '; you have no agents yet, make one with: languid agent create <handle>'
}

/** The owner's agent with this handle (a leading @ is fine), if any. */
const withHandle = (agents: OwnerAgent[], arg: string) => agents.find((a) => a.handle.toLowerCase() === arg.replace(/^@/, '').toLowerCase())

/** `languid chat <handle>`: the name of the owner's agent with that handle. A leading @ is fine. */
async function agentByHandle(state: ReturnType<typeof loadState>, arg: string): Promise<string> {
  const handle = arg.replace(/^@/, '').toLowerCase()
  const agents = await fetchOwnerAgentHandles(state)
  if (!handle.includes('.')) throw new UsageError(`"${arg}" is not a handle; open an agent by its full handle, like languid chat ${agents[0]?.handle ?? 'heron.languid.ai'}${yourHandles(agents)}`, 'chat')
  const hit = withHandle(agents, handle)
  if (!hit) throw new UsageError(`you have no agent with the handle ${handle}${yourHandles(agents)}`, 'chat')
  return hit.name
}

/**
 * `languid acp [handle]` (and `languid-acp`, the same with no arguments, for clients that can't pass any): the
 * owner's agents as an ACP agent on stdin and stdout, for any ACP client (src/acp.ts). stdout is the protocol, so
 * everything else goes to stderr. With a handle, every session is that agent. Without one, sessions start with
 * LANGUID_AGENT (a handle or name), else the agent this account last opened, else its first, and each session can
 * switch agents. An unknown handle fails before serving; with no sign-in yet it serves anyway, so the client can
 * offer `languid login` and connect afterwards.
 */
async function acpCommand(arg: string | undefined) {
  console.log = console.error
  const { serveAcpStdio, SignInNeeded } = await import('./acp.ts')
  const fixed = arg?.trim() || undefined
  if (!fixed && process.stdin.isTTY) {
    // A person typed it: ACP apps start it themselves, with pipes.
    const known = await fetchOwnerAgentHandles(loadState()).catch((e) => {
      console.error(`languid acp: couldn't list agents: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    throw new UsageError(`an ACP app starts this command itself${known ? yourHandles(known) : ''}`, 'acp')
  }
  const preferred = fixed ?? (getEnv('LANGUID_AGENT')?.trim() || undefined)
  const signedIn = () => {
    // Read the sign-in again each time: `languid login` may have run since this process started.
    const fresh = loadState()
    const { url, token } = activeServer(fresh)
    if (!url || !token) throw new SignInNeeded('Not signed in to Languid. Run languid login in a terminal, then try again.')
    return fresh
  }
  const agents = () => fetchOwnerAgentHandles(signedIn())
  const pick = (list: OwnerAgent[], state: ReturnType<typeof loadState>, name?: string): OwnerAgent => {
    if (name) {
      const hit = list.find((a) => a.name === name)
      if (!hit) throw new UsageError(`you have no agent ${name}${yourHandles(list)}`, 'acp')
      return hit
    }
    if (preferred) {
      const hit = withHandle(list, preferred) ?? list.find((a) => a.name === preferred)
      if (!hit) throw new UsageError(`you have no agent with the handle ${preferred.replace(/^@/, '')}${fixed ? '' : ' (from LANGUID_AGENT)'}${yourHandles(list)}`, 'acp')
      return hit
    }
    const remembered = rememberedAgent(state)
    const hit = list.find((a) => a.name === remembered) ?? list[0]
    if (!hit) throw new UsageError(`you have no agents yet; make one at ${activeServer(state).url} or with: languid agent create <handle>`, 'acp')
    return hit
  }
  const connect = async (name?: string) => {
    const fresh = signedIn()
    const hit = pick(await fetchOwnerAgentHandles(fresh), fresh, name)
    const client = clientFromState(fresh, hit.name)
    client.via = 'acp'
    // Tools run on this machine, in the session's folder, when it has joined as one of the agent's computers.
    const here = computerName(fresh)
    const computer = here && (await client.describe()).computers.includes(here) ? here : undefined
    console.error(c.dim(`languid acp: ${hit.handle}${computer ? `, tools on ${computer}` : ''}`))
    return { client, computer, agent: hit.name }
  }
  // Signed in with a handle: check it now, so a wrong one fails at once, on stderr, where the client logs it.
  // Without one (languid-acp), a problem is the answer to session/new, which the client shows.
  if (fixed && activeServer(loadState()).token) await connect()
  await serveAcpStdio({ connect, ...(fixed ? {} : { agents }), log: (l) => console.error(l), version: languidVersion() ?? undefined })
}

/** `languid colibri <handle>`: each Space, its channels' levels and switches, and listening for an own-account agent. */
function colibriText(r: import('./client.ts').ColibriSettingsView): string {
  const word = { off: 'off', mentions: 'mentions', all: 'all' } as const
  const lines: string[] = []
  if (r.listening !== undefined) lines.push(r.listening ? 'listening: on' : 'listening: off (your account isn\'t labelled as a bot: your agent\'s Apps → Colibri)')
  if (!r.spaces.length) lines.push('not in a Colibri Space')
  for (const sp of r.spaces) {
    lines.push('', `${sp.name}${sp.handle ? ` (${sp.handle})` : ''}`)
    for (const ch of sp.channels) lines.push(`  #${ch.name}  ${word[ch.level ?? sp.default]}${ch.level ? '' : ' (new channels)'}`)
    lines.push(`  new channels  ${word[sp.default]}`, `  threads  ${sp.threads ? 'on' : 'off'}`, `  typing  ${sp.typing ? 'on' : 'off'}`)
  }
  return lines.join('\n').trim()
}

/** Commands whose arguments name an agent, which take its handle as languid chat does (or its name, as before). */
const AGENT_ARG_COMMANDS = new Set(['agent', 'grade', 'run', 'routines', 'colibri', 'permissions', 'errors', 'feedback', 'admin', 'eval', 'thread', 'records', 'blocks'])
/** Could be a handle: dotted words, not a file (case.json) or a provider/model. */
const handleLike = (a: string) => /^@?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(a) && !/\.(json|jsonl|md|txt|ya?ml|[cm]?[jt]s)$/i.test(a) && !fs.existsSync(a)

/**
 * Each argument (or comma-separated --agent item) that is one of the owner's agents' handles, as its name:
 * `languid eval add void.comind.network case.json`. Anything else stays as typed, so names still work, and
 * nothing is asked of the service unless an argument looks like a handle.
 */
export async function handlesToNames(state: ReturnType<typeof loadState>, args: string[]): Promise<string[]> {
  if (!args.some(handleLike)) return args
  let agents: OwnerAgent[]
  try {
    agents = await fetchOwnerAgentHandles(state)
  } catch {
    return args
  }
  return args.map((a) => (handleLike(a) ? (withHandle(agents, a)?.name ?? a) : a))
}

/**
 * No agent named and none remembered: open the only one, or ask which, or offer to make one.
 * Without a terminal to ask in, say what to run instead.
 */
async function pickAgent(state: ReturnType<typeof loadState>): Promise<string> {
  // Fails when the service can't say, so a sign-in that ran out isn't taken for having no agents.
  const agents = await fetchOwnerAgentHandles(state)
  if (agents.length === 1) return agents[0].name
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new UsageError(
      agents.length
        ? `which agent? yours: ${agents.map((a) => a.handle).join(', ')}; open one with: languid chat <handle> (remembered after the first time)`
        : 'you have no agents yet; make one with: languid agent create <handle>',
      'chat',
    )
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    if (agents.length) {
      console.log('Which agent?')
      agents.forEach((a, i) => console.log(`  ${i + 1}. ${a.handle}`))
      console.log(`  ${agents.length + 1}. make a new agent`)
      for (;;) {
        const ans = (await rl.question(`[1-${agents.length + 1}] `)).trim()
        const n = Number(ans)
        const hit = agents.find((a) => a.handle.toLowerCase() === ans.replace(/^@/, '').toLowerCase())
        if (hit) return hit.name
        if (Number.isInteger(n) && n >= 1 && n <= agents.length) return agents[n - 1].name
        if (n === agents.length + 1 || /^(new|make)/i.test(ans)) break
      }
    } else {
      console.log("You don't have an agent yet.")
      const ans = (await rl.question('Make one now? [Y/n] ')).trim().toLowerCase()
      if (ans && ans !== 'y' && ans !== 'yes') throw new UsageError('no agent to talk to; make one with: languid agent create <handle>', 'chat')
    }
    return await askNewAgent(state, rl)
  } finally {
    rl.close()
  }
}

/** Asks for a name until the agent is made, and returns it. */
async function askNewAgent(state: ReturnType<typeof loadState>, rl: readline.Interface): Promise<string> {
  console.log(c.dim('The name becomes the agent\'s handle: a lowercase letter, then letters, digits or dashes.'))
  for (;;) {
    const name = (await rl.question('Name: ')).trim()
    if (!name) continue
    try {
      ;(await import('./manager.ts')).checkAgentName(name)
    } catch {
      console.log(c.red('  Use a lowercase letter, then lowercase letters, digits or dashes (up to 31), like scout or night-owl.'))
      continue
    }
    try {
      const made = await makeAgent(state, name)
      console.log(`Made ${made.handle} ${c.dim(made.did)}`)
      return made.name
    } catch (e: any) {
      // The service's errors read "nsid: status Code message"; the message is the part worth showing.
      console.log(c.red(`  ${String(e.message).replace(/^[\w.]+: \d+ \w+ /, '')}`))
    }
  }
}

/**
 * Setup before the owner has an agent: a runner with no agent has nothing to run, so offer to make
 * one first. Without a terminal to ask in, say how to make one instead.
 */
async function ensureAgentForSetup(state: ReturnType<typeof loadState>, service: string): Promise<void> {
  const agents = await ownerAgentsOrUnknown(state)
  if (!agents || agents.length) return
  const how = `make one at ${service} or with: languid agent create <handle>, then run languid computer setup again`
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`you have no agents yet, and this computer runs tools for your agents; ${how}`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log("You don't have an agent yet. This computer runs tools for your agents, so make one first.")
    const ans = (await rl.question('Make one now? [Y/n] ')).trim().toLowerCase()
    if (ans && ans !== 'y' && ans !== 'yes') throw new Error(`no agent for this computer to work for; ${how}`)
    await askNewAgent(state, rl)
  } finally {
    rl.close()
  }
}

/** The owner's password: LANGUID_OWNER_PASSWORD (or its old name LANGUID_OWNER_APP_PASSWORD), else asked for without echo, else read from a pipe. */
async function readAppPassword(prompt: string): Promise<string> {
  const fromEnv = getEnv('LANGUID_OWNER_PASSWORD') || getEnv('LANGUID_OWNER_APP_PASSWORD')
  if (fromEnv) return fromEnv.trim()
  if (!process.stdin.isTTY) {
    let text = ''
    for await (const chunk of process.stdin) text += chunk
    return text.trim()
  }
  process.stderr.write(prompt)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  return await new Promise<string>((resolve) => {
    let typed = ''
    const done = (value: string) => {
      process.stdin.setRawMode(false)
      process.stdin.pause()
      process.stdin.off('data', onData)
      process.stderr.write('\n')
      resolve(value)
    }
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done(typed.trim())
        if (ch === '\u0003') { done(''); process.exit(130) }
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
        else typed += ch
      }
    }
    process.stdin.on('data', onData)
  })
}

/** `--as <handle>`: the signed-in account this one command runs as, without switching to it. */
let asLogin: SavedLogin | undefined

const sameLogin = (a?: { did: string; url: string }, b?: { did: string; url: string }) => !!a && !!b && a.did === b.did && a.url === b.url

/** The agent `languid chat` opens when none is named: the last one this account used. */
function rememberedAgent(state: ReturnType<typeof loadState>) {
  return asLogin ? asLogin.defaultAgent : state.defaultAgent
}

/** Remember (or, with undefined, forget) the agent this account opens by default. */
function rememberAgent(agent: string | undefined) {
  if (asLogin) return // --as is for this chat only, including /agent and stale defaults.
  const current = loadState()
  if (agent) current.defaultAgent = agent
  else delete current.defaultAgent
  saveState(current)
}

/** Extract the account selector before choosing a service session or a local runner. */
function takeAs(argv: string[]) {
  const out: string[] = []
  let name: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') {
      out.push(...argv.slice(i))
      break
    }
    if (a === '--as') name = argv[++i] ?? ''
    else if (a.startsWith('--as=')) name = a.slice(5)
    else out.push(a)
  }
  if (name === '') throw new UsageError('--as needs a handle', 'account')
  return { argv: out, as: name }
}

function runAs(name: string) {
  asLogin = findLogin(loadState(), name)
  // Export only the non-secret account selector and service URL so child processes (pi) resolve
  // the token from state.json instead of inheriting a raw bearer token in their environment.
  setEnv('LANGUID_AS', asLogin.did)
  setEnv('LANGUID_SERVER', asLogin.url)
  setEnv('LANGUID_SERVER_TOKEN', undefined)
}

/** Whether a saved sign-in still works: the service answers 401 once it has lapsed. */
async function loginStatus(a: SavedLogin): Promise<'ok' | 'expired' | 'unreachable'> {
  return fetch(new URL('/xrpc/ai.languid.session.get', a.url), { headers: { authorization: `Bearer ${a.token}` }, signal: AbortSignal.timeout(5000) }).then(
    (r) => (r.status === 401 ? 'expired' : r.ok ? 'ok' : 'unreachable'),
    () => 'unreachable' as const,
  )
}

/** `languid account list|use`: the accounts signed in on this computer, and switching between them. */
async function accountCommand(state: ReturnType<typeof loadState>, rest: string[]) {
  const all = savedLogins(state)
  const cur = currentLogin(state)
  if (!rest[0] || rest[0] === 'list') {
    if (!all.length) return console.log(c.dim('no accounts signed in here; sign in with: languid login'))
    const status = await Promise.all(all.map(loginStatus))
    all.forEach((a, i) => {
      const mark = sameLogin(a, cur) ? '*' : ' '
      const note = status[i] === 'expired' ? c.yellow(' (sign-in expired)') : status[i] === 'unreachable' ? c.yellow(' (service not answering)') : ''
      console.log(`${mark} ${a.handle}${note}  ${c.dim(`${a.url}${a.defaultAgent ? ` · ${a.defaultAgent}` : ''}`)}`)
    })
    return
  }
  if (rest[0] !== 'use') throw new UsageError(`unknown subcommand "account ${rest[0]}"`, 'account')
  let target: SavedLogin
  if (rest[1]) target = findLogin(state, rest[1])
  else {
    const others = all.filter((a) => !sameLogin(a, cur))
    if (!others.length) return console.log(all.length ? `${cur?.handle} is the only account signed in here; add another with: languid login` : 'no accounts signed in here; sign in with: languid login')
    // Two accounts: switch to the other one. More: ask which.
    if (others.length === 1) target = others[0]
    else if (!process.stdin.isTTY || !process.stdout.isTTY) throw new UsageError(`which account? ${all.map((a) => a.handle).join(', ')}`, 'account')
    else {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      try {
        console.log('Which account?')
        all.forEach((a, i) => console.log(`  ${i + 1}. ${a.handle}${sameLogin(a, cur) ? c.dim(' (current)') : ''} ${c.dim(a.url)}`))
        for (;;) {
          const ans = (await rl.question(`[1-${all.length}] `)).trim()
          const n = Number(ans)
          if (Number.isInteger(n) && n >= 1 && n <= all.length) {
            target = all[n - 1]
            break
          }
          const hit = all.find((a) => a.handle === ans || a.handle.split('.')[0] === ans)
          if (hit) {
            target = hit
            break
          }
        }
      } finally {
        rl.close()
      }
    }
  }
  const status = await loginStatus(target)
  if (status === 'expired') {
    const how = `languid login ${target.handle} --url ${target.url}`
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`the sign-in for ${target.handle} has expired; sign in again with: ${how}`)
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    const ans = (await rl.question(`The sign-in for ${target.handle} has expired. Sign in again? [Y/n] `)).trim().toLowerCase()
    rl.close()
    if (ans && ans !== 'y' && ans !== 'yes') return console.log(c.dim(`nothing changed; later: ${how}`))
    return loginCommand(state, target.handle, target.url)
  }
  useLogin(state, target)
  saveState(state)
  console.log(`now ${target.handle} ${c.dim(`${target.url}${target.defaultAgent ? ` · opens ${target.defaultAgent}` : ''}`)}`)
  if (status === 'unreachable') console.error(c.yellow(`${target.url} is not answering right now`))
}

/**
 * `languid chat [handle] [pi options…]`: open pi attached to an agent, in the current directory.
 * Uses the pi pinned in this checkout, so the extension and pi always match.
 */
async function chatCommand(args: string[]) {
  let state = loadState()
  if (!activeServer(state).token) {
    // Signed out: sign in here when someone is at the terminal, as bare `languid` does.
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('not signed in; run: languid login')
    console.log('Sign in to Languid first.\n')
    await loginCommand(state, undefined, undefined)
    console.log()
    state = loadState()
  }
  const { agent: flagged, rest: unflagged } = takeAgentFlag(args)
  const arg = flagged ?? (unflagged[0] && !unflagged[0].startsWith('-') ? unflagged[0] : undefined)
  const rest = arg && !flagged ? unflagged.slice(1) : unflagged
  // --as binds the whole chat to one sign-in. Only an unqualified chat can switch accounts.
  if (asLogin && process.stdin.isTTY && process.stderr.isTTY) console.error(c.dim(`Opening chat as ${asLogin.handle}…`))
  let named: string | undefined
  if (arg && (asLogin || crossAccount(state))) {
    const hit = await findSignedInAgent(state, arg, 'chat')
    if (!asLogin && !sameLogin(hit.login, currentLogin(state))) {
      useLogin(state, hit.login)
      saveState(state)
      console.error(c.dim(hit.handle === hit.login.handle ? `switched to the account ${hit.handle}` : `${hit.handle} is under ${hit.login.handle}; switched to that account`))
    }
    named = hit.name
  }
  const { url } = activeServer(state)
  if (!url) throw new Error('not signed in; run: languid login')
  await requireChatService(url)
  if (arg && !named) named = await agentByHandle(state, arg)
  const local = asLogin ? [] : Object.keys(state.agents)
  // Nothing named or remembered: open the owner's only agent, or ask (and offer to make one).
  let agent = named ?? rememberedAgent(state) ?? (local.length === 1 ? local[0] : undefined) ?? (await pickAgent(state))
  let info
  try {
    info = await clientFromState(state, agent).describe()
  } catch (e: any) {
    if (e?.error !== 'AgentNotFound') {
      // A sign-in that ran out, or a service that's down, reads best on its own.
      if (e?.status === 401 || e?.status >= 500 || !isExpected(e) || isNetworkError(e)) throw e
      throw new Error(`cannot open ${agent}: ${describeError(e)}`)
    }
    if (named) throw new UsageError(`you have no agent with the handle ${arg}${yourHandles(await fetchOwnerAgentHandles(state))}`, 'chat')
    // The remembered agent is gone (deleted, or made under another sign-in): forget it and ask again.
    console.error(c.yellow(`${agent} is gone; pick another`))
    rememberAgent(undefined)
    agent = await pickAgent(state)
    info = await clientFromState(state, agent).describe()
  }
  if (rememberedAgent(state) !== agent) rememberAgent(agent)
  // Work on this computer unless told otherwise.
  const piArgs = [...rest]
  if (!rest.some((a) => a === '--computer' || a.startsWith('--computer='))) {
    const here = computerName(state, asLogin)
    if (here && (info.computers.includes(here) || (await offerAttach(state, agent, here)))) piArgs.unshift('--computer', here)
    else if (!here) console.error(c.yellow(`this computer does not run tools for ${agent} yet; set it up with: languid computer setup${asLogin ? ` --as ${asLogin.handle}` : ''}`))
  }
  const pkg = path.join(ROOT, 'packages/pi-languid')
  const pi = piCommand(pkg)
  if (!pi) throw new Error(`pi is not installed in ${pkg}; run pnpm install in ${ROOT}`)
  const childEnv: NodeJS.ProcessEnv = { ...processEnv() }
  // Languid pins pi and has its own client update notice; pi's "run pi update" banner would point at the wrong updater.
  childEnv.PI_SKIP_VERSION_CHECK ??= '1'
  if (asLogin) {
    childEnv.LANGUID_AS = asLogin.did
    childEnv.LANGUID_SERVER = asLogin.url
    delete childEnv.LANGUID_SERVER_TOKEN
  }
  if (process.stdin.isTTY && process.stderr.isTTY && !switched) {
    const notice = await clientUpdateNotice(home())
    if (notice) console.error(c.yellow(notice))
  }
  // pi's /agent writes the agent to switch to here and quits; this then opens that agent.
  const switchFile = path.join(os.tmpdir(), `languid-switch-${process.pid}-${crypto.randomUUID()}`)
  childEnv.LANGUID_SWITCH_FILE = switchFile
  const child = spawn(pi.command, [...pi.args, ...piExtensionArgs(pkg, piArgs, { env: childEnv }), '--languid', agent, ...piArgs], { stdio: 'inherit', env: childEnv })
  if (!switched) for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, noop)
  const code: number = await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)))
  })
  let next = ''
  try {
    next = fs.readFileSync(switchFile, 'utf8').trim()
    fs.rmSync(switchFile, { force: true })
  } catch (e) {
    dropped('No switch asked for: pi quit as usual', e)
  }
  if (next) {
    switched = true
    // A fresh chat with the other agent; options given for this one (its computer, say) may not fit it.
    return chatCommand([next])
  }
  process.exit(code)
}

/** Set once pi's /agent has reopened the chat with another agent. */
let switched = false

/** `--agent <handle>` (or `--agent=<handle>`) among chat's arguments, taken out of what goes to pi. */
function takeAgentFlag(args: string[]): { agent?: string; rest: string[] } {
  const rest: string[] = []
  let agent: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      rest.push(...args.slice(i))
      break
    }
    if (a === '--agent') agent = args[++i]
    else if (a.startsWith('--agent=')) agent = a.slice(8)
    else rest.push(a)
  }
  if (agent === '') throw new UsageError('--agent needs a handle', 'chat')
  return { agent, rest }
}

/** Whether agents are looked up across the accounts signed in here: a signed-in client, not an installation or a raw token. */
function crossAccount(state: ReturnType<typeof loadState>): boolean {
  return !state.owner && !getEnv('LANGUID_SERVER_TOKEN') && savedLogins(state).length > 0
}

/**
 * Resolve a handle, name or first label ("void"). With an explicit account, query only that
 * account and surface its errors directly. Otherwise prefer the current account on a tie.
 */
async function findSignedInAgent(state: ReturnType<typeof loadState>, typed: string, cmd: 'chat' | 'account'): Promise<AccountAgent> {
  const only = cmd === 'chat' ? asLogin : undefined
  const cur = asLogin ?? currentLogin(state)
  const { agents, unreachable } = only ? { agents: await accountAgents(only), unreachable: [] } : await allAgents(savedLogins(state), cur)
  const hits = matchAgents(agents, typed)
  const mine = hits.filter((h) => sameLogin(h.login, cur))
  const hit = hits.length === 1 ? hits[0] : mine.length === 1 ? mine[0] : undefined
  if (hit) return hit
  if (hits.length) throw new UsageError(`"${typed}" could be ${hits.map(agentLabel).join(' or ')}; use the full handle`, cmd)
  const down = unreachable.length ? `; couldn't check ${unreachable.map((l) => l.handle).join(', ')} (sign in again with: languid login <handle>)` : ''
  const yours = agents.length ? `; yours: ${agents.map(agentLabel).join(', ')}` : ''
  throw new UsageError(`no agent "${typed.replace(/^@/, '')}" under ${only?.handle ?? 'the accounts signed in here'}${yours}${down}`, cmd)
}

/**
 * `languid switch [handle]` (or `languid use`): make an agent the one `languid chat` opens, switching
 * to the account it's under. Without a handle, pick from every agent of every account signed in here.
 */
async function switchCommand(state: ReturnType<typeof loadState>, rest: string[]) {
  if (!crossAccount(state)) throw new UsageError('not signed in; run: languid login', 'account')
  const cur = currentLogin(state)
  let hit: AccountAgent | undefined
  if (rest[0]) {
    try {
      hit = await findSignedInAgent(state, rest[0], 'account')
    } catch (e) {
      // An account's own handle, for an account with no agent of that handle: switch accounts.
      let login: SavedLogin | undefined
      try {
        login = findLogin(state, rest[0])
      } catch {
        throw e
      }
      return accountCommand(state, ['use', login.handle])
    }
  } else {
    const { agents, unreachable } = await allAgents(savedLogins(state), cur)
    if (!agents.length) throw new UsageError(unreachable.length ? `couldn't reach ${unreachable.map((l) => l.handle).join(', ')}; sign in again with: languid login <handle>` : 'you have no agents yet; make one with: languid agent create <handle>', 'account')
    const isCurrent = (a: AccountAgent) => sameLogin(a.login, cur) && a.name === state.defaultAgent
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      agents.forEach((a) => console.log(`${isCurrent(a) ? '*' : ' '} ${agentLabel(a)}`))
      return console.log(c.dim('switch with: languid switch <handle>'))
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    try {
      console.log('Which agent?')
      agents.forEach((a, i) => console.log(`  ${i + 1}. ${a.handle}${a.handle === a.login.handle ? '' : c.dim(` under ${a.login.handle}`)}${isCurrent(a) ? c.dim(' (current)') : ''}`))
      if (unreachable.length) console.log(c.yellow(`  couldn't reach ${unreachable.map((l) => l.handle).join(', ')}; sign in again with: languid login <handle>`))
      for (;;) {
        const ans = (await rl.question(`[1-${agents.length}] `)).trim()
        const n = Number(ans)
        if (Number.isInteger(n) && n >= 1 && n <= agents.length) {
          hit = agents[n - 1]
          break
        }
        const m = matchAgents(agents, ans)
        if (m.length === 1) {
          hit = m[0]
          break
        }
      }
    } finally {
      rl.close()
    }
  }
  useLogin(state, hit.login)
  state.defaultAgent = hit.name
  saveState(state)
  console.log(`now ${hit.handle}${hit.handle === hit.login.handle ? '' : c.dim(` under ${hit.login.handle}`)} ${c.dim('· languid chat opens it')}`)
}

/**
 * This computer is set up, but `agent` can't use it yet (an agent made after the setup, say). Giving
 * an agent a computer is the owner's call, so ask; without a terminal to ask in, say how.
 */
async function offerAttach(state: ReturnType<typeof loadState>, agent: string, here: string): Promise<boolean> {
  const how = `languid computer attach ${here} --agent ${agent}${asLogin ? ` --as ${asLogin.handle}` : ''}`
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(c.yellow(`${agent} can't use this computer ("${here}") yet. Allow ${agent} with: ${how}`))
    return false
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  console.log(`${agent} can't work on this computer ("${here}") yet.`)
  console.log(c.dim('It would read files and run commands here, asking you before every bash, edit and write.'))
  const ans = (await rl.question(`Let ${agent} use this computer? [Y/n] `)).trim().toLowerCase()
  rl.close()
  if (ans && ans !== 'y' && ans !== 'yes') {
    console.log(c.dim(`skipped; later: ${how}`))
    return false
  }
  try {
    await clientFromState(state, '').attachComputer(here, [agent])
    return true
  } catch (e: any) {
    console.error(c.yellow(`could not let ${agent} use this computer: ${String(e.message).replace(/^[\w.]+: \d+ \w+ /, '')}`))
    return false
  }
}

/**
 * Bare `languid` in a terminal: whatever the first time still needs, then the chat. Not signed in, or
 * the sign-in lapsed: sign in, which offers to set up this computer. Then chat as usual, which offers
 * to make an agent when there's none, and to let the agent use this computer when it can't yet.
 */
async function firstRun() {
  const state = loadState()
  const { url, token } = activeServer(state)
  const lapsed = url && token ? await fetch(new URL('/xrpc/ai.languid.session.get', url), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) }).then((r) => r.status === 401, () => false) : false
  if (!url || !token || lapsed) {
    console.log(lapsed ? 'Your sign-in has expired; sign in again.\n' : `Welcome to Languid. First, sign in${url ? '' : ` to ${new URL(installedClient()?.service ?? DEFAULT_SERVICE).host}`}.\n`)
    await loginCommand(state, lapsed ? state.login?.handle : undefined, undefined)
    console.log()
  }
  return chatCommand([])
}

/**
 * Publish a space type (the agent space by default; the owner space too, spaceOwnerLexicon) from the
 * installation owner's repo. Unless `force`, only when it differs from what's there.
 */
async function publishLexicon(state: ReturnType<typeof loadState>, force: boolean, record: { id: string; defs: { main: { collections: string[] } } } = spaceAgentLexicon()) {
  const owner = state.owner!
  if (!owner.password) throw new Error(`${owner.handle} signs in with OAuth, so only languid.ai's DNS record publishes Languid's space types for this installation`)
  const session = await Session.login(state.pds, owner.did, owner.password)
  const where = { repo: owner.did, collection: 'com.atproto.lexicon.schema', rkey: record.id }
  const uri = `at://${owner.did}/${where.collection}/${where.rkey}`
  const current = await session.call('com.atproto.repo.getRecord', { params: where }).catch((e) => {
    if (!(e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400 || e.status === 404))) throw e
    return undefined
  })
  // The PDS hands records back with their keys reordered (DAG-CBOR), so compare with keys sorted.
  const canon = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))
  const same = !!current && canon(current.value?.defs) === canon(record.defs)
  if (same && !force) return { uri, record, changed: false }
  const out = await session.call('com.atproto.repo.putRecord', { body: { ...where, record } })
  return { uri: out.uri as string, record, changed: !same }
}

/** Sign in to a service with an atproto account: the browser does the sign-in, this terminal gets the session. */
async function loginCommand(state: ReturnType<typeof loadState>, handleArg: string | undefined, urlArg: string | undefined, opts: { insecureHttp?: boolean } = {}) {
  // A CLI installed from a self-hosted service (<its URL>/install) signs in there by default.
  const url = urlArg ?? getEnv('LANGUID_SERVER') ?? state.server?.url ?? installedClient()?.service ?? DEFAULT_SERVICE
  validateServiceUrl(url, opts)
  // No handle needed: the browser says who, from its own sign-in or by asking.
  // Without a handle, the browser asks, so `languid login` can add another account as easily as renew this one.
  const handle = handleArg ?? state.owner?.handle
  const post = async (p: string, body: unknown) => {
    const endpoint = new URL(p, url)
    const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch((error: unknown) => {
      const guidance = connectivityGuidance(error, endpoint)
      if (guidance) throw new Error(guidance, { cause: error })
      throw error
    })
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) throw Object.assign(new Error(data.message ?? `${p}: HTTP ${res.status}`), { status: res.status })
    return data
  }
  const opener = browserOpener()
  // A link that runs out before the owner gets to it is replaced by a new one, printed and opened
  // again, a few times: someone new to a terminal shouldn't have to know to run the command again.
  for (let link = 1; link <= LOGIN_LINKS; link++) {
    const started = await post('/oauth/login/start', handle ? { handle } : {})
    const loginUrl = validateBrowserLoginUrl(started.url, url, opts)
    const opens = process.stdout.isTTY && !getEnv('LANGUID_NO_BROWSER')
    if (link === 1) console.log(c.bold(`Sign in your terminal${handle ? ` as ${handle}` : ''}`))
    else console.log(`\n${c.yellow('That link timed out. Here is a new one.')}`)
    console.log(`\n  ${c.cyan(loginUrl)}\n  Terminal code  ${c.bold(started.code)}\n`)
    console.log(c.dim(opens ? 'Opening your browser. Approve when the codes match.' : 'Open the link in your browser. Approve when the codes match.'))
    if (opens) {
      try {
        const child = spawn(opener[0], [...opener.slice(1), loginUrl], { stdio: 'ignore', detached: true })
        child.on('error', (e) => dropped("opening the sign-in URL in a browser: it's printed too", e))
        child.unref()
      } catch (e) {
        dropped("opening the sign-in URL in a browser: it's printed too", e)
      }
    }
    const r = await pollLogin(started, (body) => post('/oauth/login/poll', body))
    if (r.status === 'expired') continue
    if (r.status === 'denied') throw new Error(r.message)
    const fresh = loadState() // `languid serve` may have written state meanwhile
    // Keep the account this replaces, to switch back to; a renewed account keeps the agent it opens.
    const before = savedLogins(fresh).find((a) => sameLogin(a, { did: r.did, url }))
    useLogin(fresh, { url, token: r.token, did: r.did, handle: r.handle, expiresAt: r.expiresAt, defaultAgent: before?.defaultAgent })
    saveState(fresh)
    console.log(`\nsigned in as ${r.handle} until ${r.expiresAt.slice(0, 10)}`)
    return offerComputerSetup()
  }
  throw new Error(`the sign-in links timed out before anyone used them. Run languid login again when you're ready, or use Languid in your browser at ${url}`)
}

type LoginDone = { status: 'done'; did: string; handle: string; token: string; expiresAt: string }
/** What the service answers to the CLI's poll (`/oauth/login/poll`). */
export type LoginPollReply = { status: 'pending' } | { status: 'denied'; message?: string } | LoginDone

/** How many sign-in links `languid login` makes, one after another, before giving up. */
export const LOGIN_LINKS = 3

/**
 * Wait for the owner to finish one sign-in link. The link's lifetime is measured on this computer's
 * clock from when the service made it (`expiresIn`): the two clocks can disagree. A link the service no
 * longer has (it ran out) is `expired`, and so is one past its time. While the service restarts (a
 * deploy) or the network drops, keep waiting.
 */
export async function pollLogin(
  started: { login: string; secret: string; expiresIn?: number; expiresAt?: string },
  poll: (body: { login: string; secret: string }) => Promise<LoginPollReply>,
  opts: { every?: number; now?: () => number } = {},
): Promise<{ status: 'expired' } | { status: 'denied'; message: string } | LoginDone> {
  const now = opts.now ?? Date.now
  const every = opts.every ?? 2000
  const lifetime = typeof started.expiresIn === 'number' ? started.expiresIn * 1000 : Math.max(60_000, Date.parse(started.expiresAt ?? '') - now() || 0)
  const until = now() + lifetime
  while (now() < until) {
    await new Promise((r) => setTimeout(r, every))
    let r: LoginPollReply
    try {
      r = await poll({ login: started.login, secret: started.secret })
    } catch (e) {
      const status = (e as { status?: unknown } | undefined)?.status
      if (status === 404 || status === 410) return { status: 'expired' }
      if (typeof status === 'number' && status < 500 && status !== 429) throw e
      continue // the service is restarting or the network dropped: keep waiting
    }
    if (r.status === 'pending') continue
    if (r.status === 'denied') return { status: 'denied', message: r.message ?? 'the sign-in was denied' }
    return r
  }
  return { status: 'expired' }
}

/**
 * After a sign-in: offer to make this computer run tools for the owner's agents, unless it already
 * does for this service. Without a terminal to ask in, say how. A failed setup leaves the sign-in standing.
 */
async function offerComputerSetup() {
  const state = loadState()
  const client = clientFromState(state, '')
  if (currentLogin(state)?.runner) return
  // Set up before accounts had their own registration: it's this account's if the service lists it.
  const legacy = state.computer?.serviceUrl === client.url ? state.computer.name : undefined
  if (legacy && (await client.listComputers().then((ms) => ms.some((m) => m.name === legacy && !m.legacy), () => true))) return
  const hint = 'to let your agents run commands on this computer: languid computer setup'
  if (!process.stdin.isTTY || !process.stdout.isTTY) return console.log(c.dim(hint))
  console.log('\nYour agents can run commands and read files on this computer, from login on.')
  if (!(await confirmConnect(client.url))) return console.log(c.dim(`skipped; ${hint}`))
  try {
    await setupComputer(state, { yes: true, confirmed: true })
  } catch (e: any) {
    const id = await reportComputerError('setup', e, { serviceUrl: client.url })
    console.error(c.yellow(`could not set up this computer: ${e.message}`))
    console.error(c.dim('try again with: languid computer setup'))
    reportHint(id)
  }
}

/** Word-wraps `text` to the terminal's width (80 at most), for prose the CLI prints. */
const wrap = (text: string, width = Math.min(80, process.stdout.columns || 80)) =>
  text.split(' ').reduce((lines, word) => {
    const last = lines[lines.length - 1]
    if (last && (last + ' ' + word).length <= width) lines[lines.length - 1] = last + ' ' + word
    else lines.push(word)
    return lines
  }, [] as string[]).join('\n')

/**
 * Before this computer is connected: what that saves and who can read it (src/computer-risk.ts),
 * then an explicit yes. Without a terminal to ask in, only `--yes` counts as one.
 */
async function confirmConnect(serviceUrl: string, yes?: boolean): Promise<boolean> {
  console.log(RISK_SHORT.map((l) => wrap(l)).join('\n'))
  console.log(c.dim(new URL(RISK_DOCS_SHORT, serviceUrl).toString().replace(/^https:\/\//, '')))
  if (yes) return true
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(c.yellow('not connected: run again with --yes once you accept this'))
    return false
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const ans = (await rl.question('Connect this computer? [y/N] ')).trim().toLowerCase()
  rl.close()
  return ans === 'y' || ans === 'yes'
}

const dollars = (v: string, flag: string) => {
  const n = Number(v.replace(/^\$/, ''))
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`${flag} must be a number of US dollars`, 'admin')
  return n
}

/** `languid admin invite-owner | owners | signups | budget`: through the service, as the installation owner. */
async function ownerAdmin(state: ReturnType<typeof loadState>, rest: string[], values: { budget?: string; unlimited?: boolean; model?: string; days?: string; uses?: string; json?: boolean; migrate?: boolean; add?: string; enabled?: boolean }) {
  const client = clientFromState(state, '')
  if (rest[0] === 'invite-owner') {
    const slash = values.model?.indexOf('/') ?? -1
    if (values.model && slash < 1) throw new UsageError('--model is provider/id, e.g. openrouter/deepseek/deepseek-v4-flash', 'admin')
    // No budget is unlimited spend on the service's keys, so it has to be asked for.
    if (!values.budget === !values.unlimited) throw new UsageError('pass --budget <usd>, or --unlimited for no budget', 'admin')
    const inv = await client.inviteOwner({
      ttlDays: values.days ? Number(values.days) : undefined,
      ...(values.unlimited ? { unlimited: true } : { budgetUsd: dollars(values.budget!, '--budget') }),
      model: values.model ? { provider: values.model.slice(0, slash), model: values.model.slice(slash + 1) } : undefined,
      uses: values.uses ? Number(values.uses) : undefined,
    })
    console.log(inv.url ?? `code ${inv.code} (the service has no public URL; the sign-up page is /signup?code=<code>)`)
    const extras = [
      `expires ${inv.expiresAt.slice(0, 16).replace('T', ' ')} UTC`,
      inv.budgetUsd !== undefined ? `budget $${inv.budgetUsd}` : 'no budget',
      inv.model ? `new agents use ${inv.model.provider}/${inv.model.model}` : undefined,
    ].filter(Boolean)
    console.log(c.dim(`${(inv.uses ?? 1) > 1 ? `${inv.uses} uses` : 'one use'}; ${extras.join(', ')}`))
    return
  }
  if (rest[0] === 'signups') {
    const hours = rest[1] ? Number(rest[1]) : undefined
    if (hours !== undefined && !(hours > 0)) throw new UsageError('languid admin signups [hours]', 'admin')
    const r = await client.listSignups(hours)
    if (values.json) return console.log(JSON.stringify(r, null, 2))
    const t = (iso: string) => iso.replace('T', ' ').slice(5, 16)
    if (!r.owners.length) console.log(c.dim(`no sign-ups since ${t(r.since)} UTC`))
    for (const o of r.owners) {
      console.log(`${c.bold(o.handle)}  signed up ${t(o.createdAt)}${o.lastSeenAt ? `, last seen ${t(o.lastSeenAt)}` : ''}  ${o.agents.join(', ') || c.dim('no agents')}`)
      for (const s of o.steps) console.log(`  ${t(s.at)}  ${s.step}${s.detail ? c.dim(`  ${s.detail}`) : ''}`)
      for (const p of o.problems) console.log(c.yellow(`  ${t(p.at)}  ${p.level}${p.count ? ` x${p.count}` : ''}: ${p.message}`))
    }
    for (const f of r.failedSignUps) console.log(c.yellow(`failed sign-up ${t(f.at)} ${f.handle ?? ''}${f.detail ? `: ${f.detail}` : ''}`))
    return
  }
  if (rest[0] === 'owners') {
    const { owners, openInvites } = await client.listOwners()
    if (!owners.length) console.log(c.dim('no invited owners yet; make an invite with: languid admin invite-owner'))
    for (const o of owners) {
      const budget = o.budgetUsd !== undefined ? `$${o.spentUsd.toFixed(2)} of $${o.budgetUsd}` : `$${o.spentUsd.toFixed(2)}, no budget`
      console.log(`${o.handle.padEnd(28)} ${budget.padEnd(22)} ${(o.agents ?? []).join(', ') || c.dim('no agents')}  ${c.dim(o.did)}`)
    }
    if (openInvites) console.log(c.dim(`${openInvites} unused invite(s)`))
    return
  }
  if (rest[0] === 'graders') {
    // languid admin graders <agent> [--migrate] [--add <file.json, or base64 of it>] [--enabled]: [{ "text", "group" }].
    const [, who, sub] = rest
    if (who === 'migrated') return console.log(JSON.stringify(await client.adminGraders({ migrated: true }), null, 2))
    if (!who) throw new UsageError('languid admin graders <agent> [resplit-dry | resplit | dedupe-dry | dedupe | backup | retire <lines> | convert <list> | titles | cap <cents>] [--migrate] [--add <file.json | base64>] [--enabled] [--json]', 'admin')
    // languid admin graders <agent> convert <base64 of a JSON list of { name, code }>
    if (sub === 'convert') return console.log(JSON.stringify(await client.adminGraders({ agent: who, convert: JSON.parse(Buffer.from(rest[3] ?? '', 'base64').toString('utf8')) })))
    // languid admin graders <agent> cap <cents>
    if (sub === 'cap') return console.log(JSON.stringify(await client.adminGraders({ agent: who, capCents: Number(rest[3]) })))
    if (sub === 'titles') return console.log(JSON.stringify(await client.adminGraders({ agent: who, titles: true })))
    // languid admin graders <agent> retire <base64 of a JSON list of lines>
    if (sub === 'retire') return console.log(JSON.stringify(await client.adminGraders({ agent: who, retire: JSON.parse(Buffer.from(rest[3] ?? '', 'base64').toString('utf8')) })))
    if (sub === 'dedupe-dry' || sub === 'dedupe') return console.log(JSON.stringify(await client.adminGraders({ agent: who, dedupe: sub === 'dedupe' ? 'apply' : 'dry' })))
    if (sub === 'backup' || sub === 'resplit-dry' || sub === 'resplit') return console.log(JSON.stringify(await client.adminGraders({ agent: who, ...(sub === 'backup' ? { backup: true } : { resplit: sub === 'resplit' ? 'apply' : 'dry' }) })))
    let add: { text: string; group?: string }[] | undefined
    if (values.add) {
      const raw = fs.existsSync(values.add) ? fs.readFileSync(values.add, 'utf8') : Buffer.from(values.add, 'base64').toString('utf8')
      add = JSON.parse(raw)
      if (!Array.isArray(add)) throw new UsageError('--add is a JSON list of { "text", "group" }', 'admin')
    }
    const r = await client.adminGraders({ agent: who, ...(values.migrate ? { migrate: true } : {}), ...(add ? { add } : {}), ...(values.enabled ? { enabled: true } : {}), ...(values.json ? { list: true } : {}) })
    console.log(JSON.stringify(r, null, 2))
    return
  }
  if (rest[0] === 'give') {
    const [, who, plan] = rest
    if (!who || (plan !== 'sandbox' && plan !== 'familiar')) throw new UsageError('languid admin give <handle> sandbox|familiar [--days n]', 'admin')
    const days = values.days ? Number(values.days) : undefined
    if (days !== undefined && !(Number.isInteger(days) && days >= 1)) throw new UsageError('--days is a whole number of days', 'admin')
    const g = await client.givePlan(who, plan, days)
    console.log(`${g.owner}: ${plan} given${g.periodEnd ? ` until ${g.periodEnd.slice(0, 10)}` : ''}${g.replaced ? c.dim(` (over paid ${g.replaced}: cancel it in Stripe)`) : ''}`)
    return
  }
  if (rest[0] === 'add-credit') {
    const [, who, amount, key] = rest
    if (!who || !amount) throw new UsageError('languid admin add-credit <handle> <usd> [key]', 'admin')
    const o = await client.addCredit(who, dollars(amount, 'the amount'), key)
    console.log(`${o.handle}: ${o.added ? `added $${amount}` : 'already added'}, $${o.spentUsd.toFixed(2)} of $${o.budgetUsd}`)
    return
  }
  const [, who, amount] = rest
  if (!who || !amount) throw new UsageError('languid admin budget <handle> <usd|unlimited>', 'admin')
  const o = await client.setBudget(who, amount === 'unlimited' ? 'unlimited' : dollars(amount, 'the budget'))
  console.log(`${o.handle}: ${o.budgetUsd !== undefined ? `$${o.spentUsd.toFixed(2)} of $${o.budgetUsd}` : 'no budget'}`)
}

/** What a feedback reply told the agent's owner, in one line. */
function ownerLine(owner: FeedbackOwnerNotice | undefined): string {
  if (!owner) return ''
  const who = owner.handle ?? owner.did ?? 'the owner'
  if (owner.notified) return owner.existing ? `${who} already had this in their Inbox.` : `${who} has it in their Inbox.`
  if (owner.reason === 'own') return 'Your own agent, so no Inbox notice.'
  if (owner.reason === 'no-ops') return `${who} wasn't told: this service has no ops account.`
  if (owner.reason === 'no-feedback') return `${who} wasn't told: the feedback is gone.`
  return `${who} wasn't told: sending the Inbox notice failed (see the service log).`
}

/** `languid feedback`: what agents shared with the maintainer, and answering it. The service checks it's the installation owner. */
async function feedbackCommand(state: ReturnType<typeof loadState>, rest: string[], values: Record<string, any>) {
  const cmd = 'feedback'
  if (!(await serviceUp(state))) throw new UsageError('feedback needs a running languid service', cmd)
  const client = clientFromState(state, '')
  if (rest[0] === 'reply') {
    const [, agent, rkey, ...words] = rest
    const statuses = ['fixed', 'wontfix', 'needs-info', 'noted']
    const text = words.join(' ').trim()
    if (!agent || !rkey || !text) throw new UsageError('languid feedback reply <handle> <rkey> --status fixed|wontfix|needs-info|noted [--version vNNN] [--action "<what they can do>"] "<text>"', cmd)
    if (!statuses.includes(values.status)) throw new UsageError(`--status must be one of ${statuses.join(', ')}`, cmd)
    const res = await client.replyFeedback({ agent, rkey, status: values.status, text, ...(values.version ? { version: values.version } : {}), ...(values.action ? { action: values.action } : {}) })
    if (values.json) return console.log(JSON.stringify(res, null, 2))
    const { reply } = res
    return console.log(`replied to ${agent}'s feedback ${rkey}: ${reply.status}${reply.version ? ` (${reply.version})` : ''}. ${agent} sees the reply on the next turn. ${ownerLine(res.owner)}`)
  }
  if (rest[0] === 'notify') {
    const [, agent, rkey] = rest
    if (!agent || !rkey) throw new UsageError('languid feedback notify <handle> <rkey> [--action "<what they can do>"] [--dry-run]', cmd)
    const { owner } = await client.notifyFeedbackOwner({ agent, rkey, ...(values.action ? { action: values.action } : {}), ...(values['dry-run'] ? { dryRun: true } : {}) })
    if (values.json) return console.log(JSON.stringify(owner, null, 2))
    if (values['dry-run'] && owner.title) return console.log(`to ${owner.handle ?? owner.did}\n\n# ${owner.title}\n\n${owner.body}`)
    return console.log(ownerLine(owner))
  }
  if (rest.length) throw new UsageError(`unknown feedback subcommand "${rest[0]}"`, cmd)
  const kinds = ['bug', 'idea', 'other']
  if (values.kind !== undefined && !kinds.includes(values.kind)) throw new UsageError(`--kind must be one of ${kinds.join(', ')}`, cmd)
  const statuses = ['open', 'resolved', 'all']
  if (values.status !== undefined && !statuses.includes(values.status)) throw new UsageError(`--status must be one of ${statuses.join(', ')}`, cmd)
  let limit = 200
  if (values.limit !== undefined) {
    limit = Number(values.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new UsageError('--limit must be a whole number from 1 to 200', cmd)
  }
  const status = values.status === 'all' ? undefined : values.status
  const { items } = await client.feedbackItems({ kind: values.kind, open: values.open, status, limit })
  if (values.json) return console.log(JSON.stringify(items, null, 2))
  if (!items.length) return console.log(c.dim(`no ${values.open ? 'unanswered ' : ''}${status ? `${status} ` : ''}feedback${values.kind ? ` of kind ${values.kind}` : ''}`))
  for (const f of items) {
    const status = f.reply ? `${f.reply.status}${f.reply.version ? ` ${f.reply.version}` : ''}` : 'open'
    console.log(`${c.dim(f.createdAt.replace('T', ' ').slice(0, 16))} ${c.bold(f.agent)} ${c.dim(f.rkey)} ${c.cyan(f.kind)} ${f.reply ? c.dim(`[${status}]`) : c.yellow('[open]')}${f.triage?.status === 'resolved' ? c.dim(' (triage: resolved)') : ''} ${f.text.replace(/\s+/g, ' ').slice(0, 300)}`)
    if (f.reply) console.log(c.dim(`    reply: ${f.reply.text.replace(/\s+/g, ' ').slice(0, 300)}`))
  }
}

/** `languid permissions`: the agent settings page's permission rules, from the terminal. */
async function errorsCommand(state: ReturnType<typeof loadState>, rest: string[], values: Record<string, any>) {
  const cmd = 'errors'
  const subs = ['share', 'stop', 'clear', 'inbox', 'status', 'list', 'show', 'resolve', 'ack', 'reopen']
  const sub = subs.includes(rest[0]) ? rest[0] : 'status'
  const args = subs.includes(rest[0]) ? rest.slice(1) : rest
  if (!(await serviceUp(state))) throw new UsageError('errors needs a running languid service', cmd)
  // The error stream (src/error-stream.ts): the service groups and words it; this only prints.
  if (sub === 'list' || sub === 'show' || sub === 'resolve' || sub === 'ack' || sub === 'reopen') {
    const { errorDetailText, errorListText } = await import('./error-stream.ts')
    const client = clientFromState(state, '')
    if (sub === 'list') {
      const params = { since: values.since, source: values.source, code: values.code, status: values.status, ...(values.limit ? { limit: Number(values.limit) } : {}) }
      const r = await client.listErrors(params)
      if (values.json) return console.log(JSON.stringify(r, null, 2))
      return console.log(errorListText(r, { since: r.since, source: values.source, code: values.code, status: values.status }, r.fromMemory ? " (the ops space could not be read: only the service's recent events)" : ''))
    }
    const signature = args[0]
    if (!signature) throw new UsageError(`give the group's signature: languid errors ${sub} <signature> (languid errors list shows them)`, cmd)
    if (sub === 'show') {
      const d = await client.getError(signature, values.limit ? Number(values.limit) : undefined)
      return console.log(values.json ? JSON.stringify(d, null, 2) : errorDetailText(d))
    }
    const status = sub === 'resolve' ? 'resolved' : sub === 'ack' ? 'acknowledged' : 'open'
    const r = await client.updateError(signature, status, typeof values.note === 'string' ? values.note : undefined)
    return console.log(values.json ? JSON.stringify(r, null, 2) : `${signature}: ${r.status}`)
  }
  const when = (iso: string) => iso.replace('T', ' ').slice(0, 16) + ' UTC'
  const line = (r: { name: string; source: string; message: string; createdAt: string; method?: string; provider?: string; model?: string }, who?: string) =>
    `${c.dim(when(r.createdAt))} ${who ? `${who} ` : ''}${c.red(r.name)} ${c.dim(`[${r.source}${r.method ? ` ${r.method}` : ''}${r.provider ? ` ${r.provider}/${r.model ?? ''}` : ''}]`)} ${r.message.split('\n')[0]}`
  const fbLine = (f: { kind: string; text: string; createdAt: string }, who?: string) => `${c.dim(when(f.createdAt))} ${who ? `${who} ` : ''}${c.cyan(`feedback (${f.kind})`)} ${f.text.replace(/\s+/g, ' ').slice(0, 300)}`
  if (sub === 'inbox') {
    const { agents } = await clientFromState(state, '').listSharedErrors()
    if (values.json) return console.log(JSON.stringify(agents, null, 2))
    const all = agents.flatMap((a) => a.reports.map((r) => ({ r, who: `@${a.handle}` }))).sort((a, b) => (a.r.createdAt < b.r.createdAt ? 1 : -1))
    const feedback = agents.flatMap((a) => (a.feedback ?? []).map((f) => ({ f, who: a.handle }))).sort((a, b) => (a.f.createdAt < b.f.createdAt ? 1 : -1))
    if (!all.length && !feedback.length) return console.log(c.dim('nothing has been shared with you'))
    for (const { f, who } of feedback) console.log(fbLine(f, who))
    for (const { r, who } of all) console.log(line(r, who))
    return
  }
  const name = await agentName(state, args[0] ?? rememberedAgent(state), cmd, true)
  const client = clientFromState(state, name)
  if (sub === 'share' || sub === 'stop') {
    const { sharing } = await client.setErrorSharing(sub === 'share')
    const who = sharing.recipientHandle ? `@${sharing.recipientHandle}` : sharing.recipient
    return console.log(sub === 'share' ? `${name}'s error reports are shared with ${who}. Stop any time with: languid errors stop ${name}` : `${name}'s error reports are not shared.`)
  }
  if (sub === 'clear') {
    const { deleted } = await client.clearErrors()
    return console.log(`deleted ${deleted} error report${deleted === 1 ? '' : 's'} for ${name}`)
  }
  const st = await client.telemetryStatus()
  if (values.json) return console.log(JSON.stringify(st, null, 2))
  const who = `@${st.recipient.handle}`
  if (st.recent.length) {
    for (const r of st.recent) console.log(line(r))
    if (st.count > st.recent.length) console.log(c.dim(`…the latest ${st.recent.length} of ${st.count}`))
  } else console.log(c.dim(`${name} has no error reports`))
  for (const f of st.feedback ?? []) console.log(fbLine(f))
  console.log()
  if (st.shared) {
    console.log(`${name}'s error reports are shared with ${who}.`)
    return console.log(`To stop sharing them, run: ${c.bold(`languid errors stop ${name}`)}`)
  }
  console.log(`${name}'s error reports are not shared${st.sharing ? ' (you said no)' : ''}.`)
  console.log(`To share them with ${who}, who maintains languid, run: ${c.bold(`languid errors share ${name}`)}`)
  console.log(c.dim("Only error reports are shared, never messages or memory. Stop any time with: languid errors stop " + name))
  // Not asked yet, and someone's at the terminal: ask now.
  if (st.sharing || !process.stdin.isTTY || !process.stdout.isTTY) return
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await rl.question(`Share ${name}'s error reports with ${who} now? [y/N] `)).trim().toLowerCase()
    if (answer !== 'y' && answer !== 'yes') return console.log('Not shared.')
    await client.setErrorSharing(true)
    console.log(`Shared with ${who}. Thanks.`)
  } finally {
    rl.close()
  }
}

/**
 * Report a CLI crash (an error that looks like a bug) for the agent the command was about, then, the
 * first time, ask whether to share error reports. Best effort and quick: it never hides the crash.
 */
async function reportCrash(e: any) {
  const state = loadState()
  const argv = process.argv.slice(2)
  const flag = argv.findIndex((a) => a === '--agent' || a.startsWith('--agent='))
  const named = flag < 0 ? undefined : argv[flag].includes('=') ? argv[flag].split('=')[1] : argv[flag + 1]
  const agent = (named?.split(',')[0] || rememberedAgent(state)) ?? ''
  if (!agent || getEnv('LANGUID_TELEMETRY') === 'off') return
  const command = argv.find((a) => !a.startsWith('-'))
  const client = clientFromState(state, agent)
  const within = <T,>(p: Promise<T>) => Promise.race([p, new Promise<undefined>((r) => { (setTimeout(r, 4000) as any).unref?.() })])
  const r = await within(
    client.reportError({
      name: e?.constructor?.name ?? e?.name ?? 'Error',
      message: String(e?.message ?? e),
      ...(typeof e?.stack === 'string' ? { stack: e.stack } : {}),
      ...(command && /^[a-z-]+$/.test(command) ? { method: `cli ${command}` } : {}),
      ...(languidVersion() ? { version: languidVersion() } : {}),
      platform: `${process.platform}/${process.arch}`,
    }),
  ).catch((err) => {
    console.error(c.dim(`(error report failed: ${err instanceof Error ? err.message : err})`))
    return undefined
  })
  if (!r?.rkey) return
  if (r.decided) return console.error(c.dim(`(a report of this error was saved for ${agent}${r.shared ? ' and shared' : ''})`))
  if (!process.stdin.isTTY || !process.stderr.isTTY) return console.error(c.dim(`(a report of this error was saved for ${agent}; to share reports so it can be fixed: languid errors share ${agent})`))
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  try {
    console.error(
      `\nlanguid saved a short report of this error for ${agent}: what failed and where, with anything that looks like a secret removed.\n` +
        `Share ${agent}'s error reports with @${r.recipient}, who maintains languid, so bugs like this get fixed?\n` +
        c.dim(`They'd see error reports only, never messages or memory. Change your mind any time: languid errors share|stop ${agent}`),
    )
    const answer = (await rl.question('Share error reports? [y/N] ')).trim().toLowerCase()
    const share = answer === 'y' || answer === 'yes'
    await within(client.setErrorSharing(share))
    console.error(share ? 'Thanks: shared.' : 'Not shared.')
  } catch (e) {
    dropped('A closed terminal or an unreachable service: ask again next time', e)
  } finally {
    rl.close()
  }
}

/** Where this computer's runners write their logs (computer setup), on each platform. */
function runnerLogDir(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Logs/languid')
  if (process.platform === 'win32') return path.join(getEnv('LOCALAPPDATA') ?? path.join(os.homedir(), 'AppData/Local'), 'Languid', 'Logs')
  return linuxLogDir()
}

/** The last lines of each Languid log on this computer, newest file first, scrubbed, at most `max` characters. */
function recentLogs(max = 12_000): string {
  const dir = runnerLogDir()
  let files: { file: string; at: number }[] = []
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => ({ file: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at)
  } catch {
    return ''
  }
  const parts: string[] = []
  let left = max
  for (const { file } of files) {
    if (left < 500) break
    try {
      const fd = fs.openSync(file, 'r')
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, 64 * 1024))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      fs.closeSync(fd)
      const tail = buf.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).slice(-80).join('\n')
      const part = `== ${path.basename(file)} ==\n${scrub(tail, left)}`
      parts.push(part)
      left -= part.length
    } catch (e) {
      dropped("a log file that won't read for a problem report", e)
    }
  }
  return parts.join('\n\n')
}

/**
 * `languid report`: a problem report to the service's ops log (ai.languid.ops.report), for when
 * something went wrong on this computer: what happened in the person's words, the OS and version,
 * and, only with a yes, the last lines of this computer's Languid logs. Signed in, it names the owner.
 */
async function reportCommand(state: ReturnType<typeof loadState>, rest: string[], values: Record<string, any>) {
  const tty = process.stdin.isTTY && process.stdout.isTTY
  const rl = tty ? readline.createInterface({ input: process.stdin, output: process.stdout }) : undefined
  try {
    let note = rest.join(' ').trim()
    if (!note && rl) note = (await rl.question('What went wrong? ')).trim()
    if (!note) throw new UsageError('say what went wrong: languid report "what happened"', 'report')
    let logs = Boolean(values.logs)
    if (!logs && rl && fs.existsSync(runnerLogDir())) {
      console.log(c.dim(`The logs show what this computer's runners did, which can include commands your agents ran. Home folders and anything that looks like a secret are removed.`))
      const a = (await rl.question("Include the last lines of this computer's Languid logs? [y/N] ")).trim().toLowerCase()
      logs = a === 'y' || a === 'yes'
    }
    const login = currentLogin(state)
    const service = login?.url ?? getEnv('LANGUID_SERVER') ?? installedClient()?.service ?? DEFAULT_SERVICE
    const log = logs ? recentLogs() : ''
    const sent = await sendProblemReport(
      service,
      {
        step: 'report',
        note: scrub(note, 2000),
        platform: `${process.platform}/${process.arch} ${os.release()}`,
        ...(languidVersion() ? { version: languidVersion() } : {}),
        ...(log ? { log } : {}),
      },
      { token: login?.token },
    )
    if (!sent) throw new Error(`couldn't reach ${service} to send the report; try again in a minute`)
    console.log(`Sent (${sent.id}). Thanks: mention ${sent.id} if you write to Languid about it.`)
  } finally {
    rl?.close()
  }
}

/** After a failure on this computer: the report's id when one was sent, and how to add more. */
function reportHint(id?: string) {
  console.error(c.dim(`${id ? `Languid got a report of this error (${id}). ` : ''}To tell Languid more, with your logs if you like: languid report`))
}

async function permissionsCommand(state: ReturnType<typeof loadState>, rest: string[], values: Record<string, any>) {
  const cmd = 'permissions'
  const subs = ['tool', 'command', 'reset', 'write', 'method', 'service', 'policy']
  const sub = subs.includes(rest[0]) ? rest[0] : undefined
  const args = sub ? rest.slice(1) : rest
  if (!args[0]) throw new UsageError('missing <handle> argument', cmd)
  if (!(await serviceUp(state))) throw new UsageError('permissions needs a running languid service', cmd)
  const name = await agentName(state, args[0], cmd, true)
  const client = clientFromState(state, name)
  const perms = await client.getPermissions()
  const rulesOf = (computer: string) => perms.computers.find((c) => c.computer === computer)?.rules ?? { allow: [], deny: [], allowCommands: [], denyCommands: [] }

  if (!sub) {
    if (args.length > 1) throw new UsageError(`unknown subcommand "permissions ${args[1]}"`, cmd)
    if (values.json) return console.log(JSON.stringify(perms, null, 2))
    return printPermissions(name, perms)
  }

  if (sub === 'tool') {
    const [, computer, tool, mode] = args
    if (!computer || !tool || !mode) throw new UsageError('expected <handle> <computer> <tool> ask|allow|deny', cmd)
    if (!(RULE_TOOLS as readonly string[]).includes(tool)) throw new UsageError(`tool must be ${RULE_TOOLS.join(', ')} (the others never ask)`, cmd)
    if (!['ask', 'allow', 'deny'].includes(mode)) throw new UsageError('mode must be ask, allow or deny', cmd)
    const r = rulesOf(computer)
    const next = { ...r, allow: r.allow.filter((t) => t !== tool), deny: r.deny.filter((t) => t !== tool) }
    if (mode === 'allow') next.allow.push(tool)
    if (mode === 'deny') next.deny.push(tool)
    await client.setComputerRules(computer, next)
    return console.log(`${name}: ${tool} on ${computer} ${mode === 'ask' ? 'asks you first' : mode === 'allow' ? 'always runs without asking' : 'is never allowed'}`)
  }

  if (sub === 'command') {
    const [, computer, action, ...words] = args
    const command = words.join(' ').replace(/\s+/g, ' ').trim()
    if (!computer || !['allow', 'deny', 'remove'].includes(action ?? '') || !command) throw new UsageError('expected <handle> <computer> allow|deny|remove <command…>', cmd)
    const r = rulesOf(computer)
    const next = { ...r, allowCommands: r.allowCommands.filter((x) => x !== command), denyCommands: r.denyCommands.filter((x) => x !== command) }
    if (action === 'remove' && next.allowCommands.length === r.allowCommands.length && next.denyCommands.length === r.denyCommands.length) {
      throw new Error(`there's no rule for "${command}" on ${computer}`)
    }
    if (action === 'allow') next.allowCommands.push(command)
    if (action === 'deny') next.denyCommands.push(command)
    await client.setComputerRules(computer, next)
    return console.log(
      action === 'remove' ? `${name}: "${command}" on ${computer} asks you first again` : `${name}: "${command}" on ${computer} ${action === 'allow' ? 'runs without asking' : 'is never allowed'}`,
    )
  }

  if (sub === 'reset') {
    const computer = args[1]
    if (!computer) throw new UsageError('expected <handle> <computer>', cmd)
    await client.setComputerRules(computer, { allow: [], deny: [], allowCommands: [], denyCommands: [] })
    return console.log(`${name}: asks you before every bash, edit and write on ${computer}`)
  }

  if (sub === 'write') {
    const collection = args[1]
    if (!collection) throw new UsageError('expected <handle> <collection>', cmd)
    const where = values.repo ?? 'both'
    let rule
    try {
      rule = writeRule(collection, values.rkey ?? '', where, values.ask ? 'approve' : 'allow')
    } catch (e: any) {
      throw new UsageError(e.message, cmd)
    }
    const rules = [...perms.policy.rules]
    const same = rules.findIndex((r) => isWriteRule(r) && r.collection === rule.collection && r.rkey === rule.rkey && r.repo === rule.repo && !r.foreign === !rule.foreign)
    const what = `${rule.collection}${rule.rkey ? `/${rule.rkey}` : ''}${rule.foreign ? " (other accounts' repos)" : rule.repo ? ` (${rule.repo === 'self' ? 'private space' : 'public repo'})` : ''}`
    if (values.remove) {
      if (same < 0) throw new Error(`there's no record-write rule for ${what}`)
      rules.splice(same, 1)
    } else {
      if (same >= 0) rules.splice(same, 1)
      // First, so it decides before any rule further down, as the settings page does.
      rules.unshift(rule)
    }
    await client.setPolicy({ rules })
    return console.log(values.remove ? `${name}: scripts may no longer write ${what}` : `${name}: scripts may write ${what}${values.ask ? ', asking you first' : ''}`)
  }

  if (sub === 'method') {
    const nsid = args[1]
    if (!nsid) throw new UsageError('expected <handle> <method>, like app.bsky.feed.getTimeline or app.bsky.feed.*', cmd)
    let rule
    try {
      rule = xrpcRule(nsid, values.ask ? 'approve' : 'allow')
    } catch (e: unknown) {
      throw new UsageError(e instanceof Error ? e.message : String(e), cmd)
    }
    const rules = [...perms.policy.rules]
    const same = rules.findIndex((r) => isXrpcRule(r) && r.xrpc === rule.xrpc)
    if (values.remove) {
      if (same < 0) throw new Error(`there's no rule for ${rule.xrpc}`)
      rules.splice(same, 1)
    } else {
      if (same >= 0) rules.splice(same, 1)
      rules.unshift(rule)
    }
    await client.setPolicy({ rules })
    return console.log(values.remove ? `${name}: calling ${rule.xrpc} will ask you first again` : `${name}: calls ${rule.xrpc}${values.ask ? ', asking you first' : ' without asking'}`)
  }

  if (sub === 'service') {
    const service = args[1]
    if (!service) throw new UsageError('expected <handle> <service>', cmd)
    let rule
    try {
      rule = serviceRule(service, values.ask ? 'approve' : 'allow')
    } catch (e: any) {
      throw new UsageError(e.message, cmd)
    }
    const rules = [...perms.policy.rules]
    const same = rules.findIndex((r) => isServiceRule(r) && r.service === rule.service)
    const label = `${serviceLabel(rule.service!)}${rule.service === 'pds' ? '' : ` (${rule.service})`}`
    if (values.remove) {
      if (same < 0) throw new Error(`there's no service rule for ${label}`)
      rules.splice(same, 1)
    } else {
      if (same >= 0) rules.splice(same, 1)
      rules.unshift(rule)
    }
    await client.setPolicy({ rules })
    return console.log(values.remove ? `${name}: calling ${label} will ask you first again` : `${name}: scripts may call ${label}${values.ask ? ', asking you first' : ''}`)
  }

  // policy
  if (values.default) {
    await client.setPolicy(null)
    return console.log(`${name}: scripts use the default rules`)
  }
  const source = args[1]
  if (!source) return console.log(JSON.stringify(perms.policy, null, 2))
  const text = source === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(source, 'utf8')
  let policy
  try {
    policy = parsePolicy(JSON.parse(text))
  } catch (e: any) {
    throw new UsageError(e instanceof SyntaxError ? `${source === '-' ? 'stdin' : source} is not valid JSON` : e.message, cmd)
  }
  const saved = await client.setPolicy(policy)
  console.log(saved.defaultPolicy ? `${name}: scripts use the default rules (yours matched them)` : `${name}: saved ${saved.policy.rules.length} script rules`)
}

/**
 * A Letta Code memory folder (memfs) into an agent's memory files (src/letta-memfs.ts): same paths, system/ pinned.
 * A file the agent already has with other text goes under letta/ instead; a rerun writes only what changed.
 */
async function importLettaMemory(state: ReturnType<typeof loadState>, name: string, dir: string, o: { id?: string; dryRun?: boolean }) {
  const m = await import('./letta-memfs.ts')
  const { plural } = await import('./letta-import-cli.ts')
  const { files, skipped } = m.readMemfs(dir)
  const system = o.id ? m.localAgent(o.id)?.system : undefined
  if (system && system.length <= m.MEMFS_TEXT_MAX) {
    files.push({ path: `${m.MOVED_ROOT}/system-prompt.md`, description: "The system prompt this agent ran with in Letta Code, kept for reference. It describes Letta's tools, not Languid's.", pinned: false, text: system })
  }
  const pinned = files.filter((f) => f.pinned).length
  const what = `${plural(files.length, 'memory file')} (${pinned.toLocaleString('en-US')} pinned)`
  const left = skipped.length ? c.dim(`left out: ${skipped.slice(0, 5).map((s) => `${s.path} (${s.why})`).join(', ')}${skipped.length > 5 ? `, and ${(skipped.length - 5).toLocaleString('en-US')} more` : ''}`) : ''
  if (o.dryRun) {
    console.log(`Letta Code memory in ${dir}: ${what}; dry run, nothing sent`)
    if (left) console.log(left)
    return
  }
  if (!files.length) return
  if (!(await fetchOwnerAgents(state)).includes(name)) console.log(`made ${(await makeAgent(state, name)).handle}`)
  const p = progress()
  p.step(`memory: 0 of ${files.length.toLocaleString('en-US')} files`)
  const r = await m.writeMemfs(clientFromState(state, name), files, (k) => p.step(`memory: ${k.toLocaleString('en-US')} of ${files.length.toLocaleString('en-US')} files`))
  p.done()
  console.log(`memory from ${dir}: ${what}; ${r.written.toLocaleString('en-US')} saved${r.unchanged ? `, ${r.unchanged.toLocaleString('en-US')} already there` : ''}`)
  if (r.moved.length) console.log(c.dim(`${plural(r.moved.length, 'file')} the agent already had with other text went under ${m.MOVED_ROOT}/: ${r.moved.slice(0, 5).join(', ')}${r.moved.length > 5 ? ', …' : ''}`))
  if (left) console.log(left)
  if (r.failed.length) console.log(c.yellow(`${plural(r.failed.length, 'file')} not saved: ${r.failed.slice(0, 5).map((f) => `${f.path}: ${f.error}`).join('; ')}`))
}

/**
 * A whole Letta agent (src/letta-export.ts, src/letta-import-cli.ts): pulled through Letta's API when given its ID,
 * streamed page by page into the agent, or read from an export folder; the agent is made first if it doesn't exist
 * (docs/site/import.md). A dry run reads and converts it all and sends nothing.
 */
async function importLettaAgent(state: ReturnType<typeof loadState>, name: string, o: { lettaId?: string; folder?: string; restart?: boolean; dryRun?: boolean }) {
  const { lettaId, folder } = o
  if (!(await serviceUp(state))) throw new UsageError('import needs a running languid service (languid login)', 'import')
  const n = (x: number) => x.toLocaleString('en-US')
  const { plural } = await import('./letta-import-cli.ts')
  const known = await fetchOwnerAgents(state)
  if (!o.dryRun && !known.includes(name)) {
    const made = await makeAgent(state, name)
    console.log(`made ${made.handle}`)
  }
  const target = o.dryRun ? undefined : clientFromState(state, name)
  let r: { written: number; unchanged: number; stats: import('./letta-import.ts').ImportStats }
  let memfs: string | undefined
  if (lettaId) {
    const { blockLabel } = await import('./letta-import.ts')
    // The key comes from the environment only, so it stays out of shell history.
    // A Letta server you run yourself (LETTA_BASE_URL) may take no key; Letta's cloud always does.
    const key = getEnv('LETTA_API_KEY') ?? (getEnv('LETTA_BASE_URL') ? '' : undefined)
    if (key === undefined) throw new UsageError('set LETTA_API_KEY to your Letta API key (Letta: Settings, API keys); for a Letta server you run, set LETTA_BASE_URL to its address, like http://localhost:8283', 'import')
    const { pullLetta, lettaApi, LETTA_URL, pullDir } = await import('./letta-export.ts')
    // Letta Code keeps newer agents' memory in a folder on this computer (memfs): when it's here, it's the memory, and
    // the blocks Letta mirrors from it stay behind.
    const mem = await import('./letta-memfs.ts')
    memfs = mem.memfsOf(lettaId)
    const inMemfs = new Set(memfs ? mem.readMemfs(memfs).files.flatMap((f) => [f.path.replace(/\.md$/, ''), blockLabel(f.path.replace(/\.md$/, ''))]) : [])
    const pulled = await pullLetta(lettaApi(key, getEnv('LETTA_BASE_URL') || LETTA_URL), lettaId, target, progress(), { agentName: name, dir: pullDir(home(), lettaId), restart: o.restart === true, ...(inMemfs.size ? { skipBlock: (label: string) => inMemfs.has(label) || inMemfs.has(blockLabel(label)) } : {}) })
    if (pulled.damaged) console.log(c.dim(`${plural(pulled.damaged, 'tool result')} Letta stored without output`))
    r = pulled
  } else {
    if (o.dryRun) throw new UsageError('a dry run takes a Letta agent id (agent-…), not a folder', 'import')
    const { importLetta } = await import('./letta-import-cli.ts')
    r = await importLetta(folder!, target!, progress(), { agentName: name, restart: o.restart === true })
  }
  const { stats } = r
  const what = `${plural(stats.threads, 'thread')}, ${plural(stats.messages, 'message')}, ${plural(stats.calls, 'tool call')} with ${plural(stats.results, 'result')}${stats.damagedResults ? ` (${n(stats.damagedResults)} stored damaged in Letta)` : ''}, ${plural(stats.blocks, 'memory block')}, ${plural(stats.passages, 'archival passage')}`
  const handle = (await fetchOwnerAgentHandles(state)).find((a) => a.name === name)?.handle ?? name
  if (o.dryRun) console.log(`dry run, nothing sent: ${handle} would get ${what}`)
  else console.log(`${handle}: done, ${n(r.written)} saved${r.unchanged ? `, ${n(r.unchanged)} already there` : ''}: ${what}`)
  const { leftOut } = await import('./import-cli.ts')
  const left = [...Object.entries(stats.skipped).map(([k, v]) => leftOut(v, k.replace(/_/g, ' '))), ...(stats.orphanResults ? [`${plural(stats.orphanResults, 'tool result')} with no call`] : [])]
  if (left.length) console.log(c.dim(`left out: ${left.join(', ')}`))
  if (memfs && lettaId) await importLettaMemory(state, name, memfs, { id: lettaId, dryRun: o.dryRun === true })
  const web = (getEnv('LANGUID_SERVER') ?? state.server?.url ?? '').replace(/\/$/, '')
  if (web && !o.dryRun) console.log(`see them at ${web}/agents/${encodeURIComponent(name)}, or: languid thread list ${handle} --source letta`)
}

function printPermissions(name: string, p: Awaited<ReturnType<LanguidClient['getPermissions']>>) {
  const mode = { ask: c.dim('ask first'), allow: c.yellow('always allow'), deny: c.red('never') }
  console.log(c.bold(`${name}: what runs without asking`))
  if (!p.computers.length) console.log(c.dim('  no computers'))
  for (const { computer, attached, rules } of p.computers) {
    console.log(`  ${computer}${attached ? '' : c.dim(' (no longer its computer)')}`)
    console.log(`    ${RULE_TOOLS.map((t) => `${t} ${mode[toolMode(rules, t)]}`).join('   ')}`)
    if (rules.allowCommands.length) console.log(`    commands that run without asking: ${rules.allowCommands.join(', ')}`)
    if (rules.denyCommands.length) console.log(`    commands it may never run: ${rules.denyCommands.join(', ')}`)
  }
  const methods = p.policy.rules.filter(isXrpcRule)
  const services = p.policy.rules.filter(isServiceRule)
  console.log(c.bold('calls to other services (by method)'))
  if (!methods.length && !services.length) console.log(c.dim('  none (every call asks first)'))
  for (const r of methods) console.log(`  ${r.xrpc}${r.effect === 'approve' ? ', asking first' : ''}`)
  // Saved before Always allow went by method: every method on that service. Remove with permissions service <agent> <service> --remove.
  for (const r of services) console.log(`  every method on ${serviceLabel(r.service!)} (${r.service})${r.effect === 'approve' ? ', asking first' : ''} ${c.dim(`older rule; remove: languid permissions service ${name} ${r.service} --remove`)}`)
  const writes = p.policy.rules.filter(isWriteRule)
  console.log(c.bold('record writes from scripts'))
  if (!writes.length) console.log(c.dim('  none'))
  for (const r of writes) console.log(`  ${r.collection}${r.rkey ? `/${r.rkey}` : ''}${r.repo ? ` (${r.repo === 'self' ? 'private space' : 'public repo'})` : ''}${r.effect === 'approve' ? ', asking first' : ''}`)
  console.log(c.bold(`script rules${p.defaultPolicy ? ' (the default)' : ''}`))
  for (const r of p.policy.rules) console.log(`  ${r.effect.padEnd(7)} ${r.method}${r.service ? ` ${r.service}` : ''}${r.xrpc ? ` ${r.xrpc}` : ''}${r.collection ? ` ${r.collection}` : ''}${r.rkey ? `/${r.rkey}` : ''}${r.repo ? ` (${r.repo})` : ''}`)
  console.log(c.dim('change them with languid permissions tool|command|service|write|policy, or on the settings page'))
}

/** An eval run's pass rates: overall, by check, then each failing trial's reason. */
function printRunResults(r: { run: Record<string, unknown>; results: RunResult[] }, json: boolean) {
  if (json) return console.log(JSON.stringify(r, null, 2))
  const done = r.results.filter((x) => x.status !== 'error')
  const passed = done.filter((x) => x.passed).length
  console.log(`${c.bold(String(r.run.status))}  ${passed}/${done.length} trials passed${r.results.length > done.length ? c.dim(` (${r.results.length - done.length} errored)`) : ''}`)
  const byCheck = new Map<string, { pass: number; scored: number }>()
  for (const x of done)
    for (const k of x.checks) {
      const n = byCheck.get(k.id) ?? { pass: 0, scored: 0 }
      if (k.verdict === 'pass' || k.verdict === 'fail') n.scored++
      if (k.verdict === 'pass') n.pass++
      byCheck.set(k.id, n)
    }
  for (const [id, n] of byCheck) console.log(`  ${id}: ${n.pass}/${n.scored} passed`)
  for (const x of r.results.filter((y) => !y.passed)) {
    const why = x.error ?? x.checks.filter((k) => k.verdict === 'fail').map((k) => `${k.id}: ${(k.evidence?.[0]?.excerpt ?? k.reason ?? '').replace(/\s+/g, ' ').slice(0, 160)}`).join('; ')
    console.log(c.dim(`  ✗ ${x.case.uri.split('/').pop()} #${x.trial}: ${why}`))
  }
}

/** languid's own options; chat passes its options to pi. */
const CLI_OPTIONS = {
  model: { type: 'string' },
  trials: { type: 'string' },
  practice: { type: 'string' },
  grader: { type: 'boolean', default: false },
  grading: { type: 'boolean', default: false },
  'rules-only': { type: 'boolean', default: false },
  nightly: { type: 'string' },
  undo: { type: 'boolean', default: false },
  set: { type: 'string' },
  append: { type: 'string' },
  allow: { type: 'string' },
  domains: { type: 'string' },
  follows: { type: 'string' },
  mutuals: { type: 'string' },
  revert: { type: 'boolean', default: false },
  baseline: { type: 'string' },
  by: { type: 'string' },
  concurrency: { type: 'string' },
  judge: { type: 'string' },
  note: { type: 'string' },
  bad: { type: 'boolean', default: false },
  holdout: { type: 'boolean', default: false },
  suite: { type: 'string' },
  since: { type: 'string' },
  source: { type: 'string' },
  code: { type: 'string' },
  until: { type: 'string' },
  from: { type: 'string' },
  clear: { type: 'boolean' },
  failures: { type: 'boolean' },
  step: { type: 'string' },
  check: { type: 'string' },
  to: { type: 'string' },
  'service-usd': { type: 'string' },
  'pds-usd': { type: 'string' },
  'modal-usd': { type: 'string' },
  trigger: { type: 'string' },
  run: { type: 'string' },
  pairs: { type: 'boolean', default: false },
  sft: { type: 'boolean', default: false },
  trust: { type: 'boolean', default: false },
  name: { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  url: { type: 'string' },
  models: { type: 'string' },
  bearer: { type: 'boolean' },
  'x-api-key': { type: 'boolean' },
  'new-key': { type: 'boolean', default: false },
  'no-key': { type: 'boolean', default: false },
  context: { type: 'string' },
  metrics: { type: 'string' },
  rollouts: { type: 'string' },
  checkpoint: { type: 'string', multiple: true },
  channel: { type: 'string', multiple: true },
  cases: { type: 'string' },
  cost: { type: 'string' },
  base: { type: 'string' },
  method: { type: 'string' },
  current: { type: 'boolean', default: false },
  force: { type: 'boolean', default: false },
  'max-cost': { type: 'string' },
  eval: { type: 'string' },
  // The old name of --eval.
  standard: { type: 'string' },
  'batch-size': { type: 'string' },
  'remove-checkpoint': { type: 'string', multiple: true },
  'max-tokens': { type: 'string' },
  thinking: { type: 'boolean' },
  'no-thinking': { type: 'boolean' },
  images: { type: 'boolean' },
  'no-images': { type: 'boolean' },
  'insecure-http': { type: 'boolean', default: false },
  tailnet: { type: 'boolean', default: false },
  agent: { type: 'string' },
  agents: { type: 'string' },
  match: { type: 'string' },
  ttl: { type: 'string', default: '15' },
  label: { type: 'string', multiple: true },
  question: { type: 'string', multiple: true },
  task: { type: 'string' },
  replies: { type: 'string' },
  rounds: { type: 'string' },
  out: { type: 'string' },
  foreground: { type: 'boolean', default: false },
  days: { type: 'string' },
  migrate: { type: 'boolean' },
  add: { type: 'string' },
  enabled: { type: 'boolean' },
  at: { type: 'string' },
  every: { type: 'string' },
  mentions: { type: 'boolean' },
  budget: { type: 'string' },
  unlimited: { type: 'boolean' },
  uses: { type: 'string' },
  limit: { type: 'string' },
  new: { type: 'boolean', default: false },
  existing: { type: 'boolean', default: false },
  password: { type: 'boolean', default: false },
  thread: { type: 'string' },
  computer: { type: 'string' },
  continue: { type: 'boolean', short: 'c', default: false },
  yes: { type: 'boolean', default: false },
  auto: { type: 'boolean', default: false },
  logs: { type: 'boolean', default: false },
  apply: { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
  per: { type: 'string' },
  all: { type: 'boolean', default: false },
  kind: { type: 'string' },
  open: { type: 'boolean', default: false },
  status: { type: 'string' },
  version: { type: 'string' },
  action: { type: 'string' },
  rkey: { type: 'string' },
  repo: { type: 'string' },
  ask: { type: 'boolean', default: false },
  remove: { type: 'boolean', default: false },
  default: { type: 'boolean', default: false },
  public: { type: 'boolean', default: false },
  format: { type: 'string' },
  restart: { type: 'boolean' },
  letta: { type: 'string' },
  project: { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  delete: { type: 'boolean', default: false },
  'no-wait': { type: 'boolean', default: false },
  detach: { type: 'boolean', default: false },
  sync: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const satisfies ParseArgsOptionsConfig

async function main() {
  const { argv, as } = takeAs(process.argv.slice(2))
  // Local only. Resolve --as *with* --url, even when the same handle uses two services.
  if ((argv[0] === 'computer' || argv[0] === 'machine') && argv[1] === 'rex') {
    const usage = () => new UsageError('use computer rex on|off|status [--as <handle> | --joined] [--url <service-url>]', 'computer')
    let parsed
    try {
      parsed = parseArgs({ args: argv.slice(2), allowPositionals: true, options: { joined: { type: 'boolean' }, url: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
    } catch {
      throw usage()
    }
    const { joined, url, help } = parsed.values
    if (help) return console.log(commandHelp('computer'))
    const [action] = parsed.positionals
    if (parsed.positionals.length !== 1 || (action !== 'on' && action !== 'off' && action !== 'status') || (as && joined) || url === '') throw usage()
    const { computerRex } = await import('./rex-cli.ts')
    try {
      return console.log(await computerRex(loadState(), action, { as, joined, url }))
    } catch (e) {
      // This account need not be the current sign-in. Keep local setup errors off its service.
      if (!(e instanceof Error) || !isExpected(e)) throw e
      console.error(`${c.red('error:')} ${e.message}`)
      process.exitCode = 1
      return
    }
  }
  if (as) runAs(as)
  // Requests to the service report tries it didn't answer (src/client-retry.ts); `serve` is the service.
  if (argv[0] !== 'serve') {
    setEnv('LANGUID_CLIENT_KIND', getEnv('LANGUID_CLIENT_KIND') ?? (argv[0] === 'chat' ? 'chat' : argv[0] === 'runner' ? 'runner' : 'cli'))
    setEnv('LANGUID_CLIENT_VERSION', getEnv('LANGUID_CLIENT_VERSION') ?? languidVersion() ?? '')
  }
  // chat passes its options through to pi, so it is handled before languid's own option parsing.
  if (argv[0] === 'chat' && !['-h', '--help'].includes(argv[1])) return chatCommand(argv.slice(1))
  // Bare `languid` in a terminal: sign in, set up and make an agent as needed, then chat.
  if (!argv.length && process.stdin.isTTY && process.stdout.isTTY) return firstRun()
  let parsed
  try {
    parsed = parseArgs({
    args: joinCodeArgv(argv),
    allowPositionals: true,
    options: CLI_OPTIONS,
  })
  } catch (e: any) {
    const raw = process.argv.slice(2).find((a) => !a.startsWith('-'))
    const unknown = /Unknown option '([^']+)'/.exec(String(e.message))?.[1]
    const msg = unknown ? unknownOption(unknown, Object.keys(CLI_OPTIONS)) : String(e.message).split('. ')[0].replace(/\.$/, '')
    throw new UsageError(msg.charAt(0).toLowerCase() + msg.slice(1), helpTopic(raw))
  }
  const { values, positionals } = parsed
  const [rawCommand0, ...typed0] = positionals
  // The examiner (Cameron, 2026-12-11: "toggleable or runnable from the CLI"): the sleep-time pass by its name.
  // examiner on|off <agent> is eval sleep --nightly; examiner run <agent> runs it now; examiner undo <agent> <pass>.
  const examiner = rawCommand0 === 'examiner' ? typed0[0] : undefined
  if (rawCommand0 === 'examiner') {
    if (!['on', 'off', 'run', 'undo'].includes(examiner ?? '') || !typed0[1]) throw new UsageError('use examiner on|off <handle> | run <handle> [--since 24h] [--budget 0.50] | undo <handle> <pass>', 'examiner')
    if (examiner === 'on' || examiner === 'off') values.nightly = examiner
    if (examiner === 'undo') values.undo = true
  }
  const rawCommand = rawCommand0 === 'examiner' ? 'eval' : rawCommand0
  const typed = rawCommand0 === 'examiner' ? ['sleep', ...typed0.slice(1)] : typed0
  // Keep existing scripts and installed runner services working.
  // Old names: machine is computer; wakeups is routines (renamed 2026-12-02).
  // training is train (Cameron's threads say both).
  const cmd = rawCommand === 'machine' ? 'computer' : rawCommand === 'wakeups' ? 'routines' : rawCommand === 'training' ? 'train' : rawCommand
  const state = loadState()
  // An agent is named by its handle, as in languid chat (or by its name, as before).
  const rest = cmd && AGENT_ARG_COMMANDS.has(cmd) ? await handlesToNames(state, typed) : typed
  if (typeof values.agent === 'string' && values.agent) values.agent = (await handlesToNames(state, values.agent.split(',').map((a) => a.trim()))).join(',')
  // An installation (it has an owner on its PDS) writes space URIs in its PDS's form: Spaces alpha or beta.
  if (state.owner && state.pds && cmd && cmd !== 'help') await detectSpaceUriForm(state.pds, { tries: cmd === 'serve' ? 10 : 1 })

  if (!cmd || (values.help && !helpTopic(cmd))) return console.log(fullUsage())
  if (values.help) return console.log(commandHelp(helpTopic(cmd)!))
  if (cmd === 'help') {
    const topic = helpTopic(rest[0])
    if (rest[0] && !topic) throw new UnknownCommand(rest[0])
    return console.log(topic ? commandHelp(topic) : fullUsage())
  }

  switch (cmd) {
    case 'init': {
      if (values.existing) {
        const handle = rest[0]
        if (!handle) throw new UsageError('give the handle of your account on the PDS: languid init --existing <handle>', 'init')
        if (state.owner && state.owner.handle !== handle.replace(/^@/, '').toLowerCase()) {
          throw new Error(`this installation already has owner ${state.owner.handle} (${state.owner.did}); state is in ${home()}`)
        }
        // OAuth by default: the account can be on any PDS, and no password is kept. A password (--password, or
        // LANGUID_OWNER_PASSWORD) is the fallback for a PDS whose Spaces take password sign-ins.
        const withPassword = values.password || !!(getEnv('LANGUID_OWNER_PASSWORD') || getEnv('LANGUID_OWNER_APP_PASSWORD'))
        if (!withPassword) {
          const owner = await (await import('./manager.ts')).bindOwner(state, handle)
          console.log(`owner ${owner.handle} ${owner.did}`)
          console.log(c.dim('open Languid and sign in as this account; your first agent starts there'))
          return
        }
        const password = await readAppPassword(`Password for ${handle}: `)
        if (!password) throw new UsageError('the account\'s password is required (or set LANGUID_OWNER_PASSWORD)', 'init')
        const owner = await (await import('./manager.ts')).adoptOwner(state, handle, password)
        console.log(`owner ${owner.handle} ${owner.did}`)
        console.log(c.dim('sign in with your own handle and password. next: languid agent create <handle>'))
        return
      }
      const user = (getEnv('USER') ?? 'owner').toLowerCase().replace(/[^a-z0-9-]/g, '')
      const domain = await (await import('./manager.ts')).handleDomain(state.pds)
      const handle = rest[0] ?? `${user}${domain}`
      if (!handle.endsWith(domain) || !/^[a-z0-9][a-z0-9-]*$/.test(handle.slice(0, -domain.length))) {
        throw new UsageError(`"${handle}" is not a valid handle on ${state.pds}; use <name>${domain} (e.g. ${user}${domain})`, 'init')
      }
      if (state.owner) {
        if (state.owner.handle !== handle) {
          throw new Error(`this installation already has owner ${state.owner.handle} (${state.owner.did}); state is in ${home()}`)
        }
        console.log(`owner ${state.owner.handle} ${state.owner.did} (already exists)`)
        return
      }
      const owner = await (await import('./manager.ts')).ensureOwner(state, handle)
      console.log(`owner ${owner.handle} ${owner.did}`)
      // Shown once: the owner signs in with it, and state.json keeps it sealed when LANGUID_SECRET_KEY is set.
      console.log(`password ${owner.password}`)
      console.log(c.dim('save the password in a password manager; you sign in with it. next: languid agent create <handle>'))
      return
    }

    case 'agent': {
      // Many agents at once (Cameron, 2026-12-16): the web's /agents table changes model, pauses, resumes and adds to a
      // group; these do that and delete for any number of agents. Each prints one line per agent.
      if (rest[0] === 'set-model') {
        const spec = rest[1]
        if (!spec) throw new UsageError(`use agent set-model <provider/id> with ${MANY_AGENTS_HOW}`, 'agent')
        const m = await parseModel(spec, 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent set-model needs a running languid service', 'agent')
        const names = await pickManyAgents(state, rest.slice(2), values, 'agent')
        return eachAgent(names, async (name) => {
          await clientFromState(state, name).setModel(m.provider, m.model)
          return { what: c.green('switched'), detail: `${m.provider}/${m.model}` }
        })
      }
      if (rest[0] === 'pause' || rest[0] === 'resume' || rest[0] === 'delete') {
        const action = rest[0]
        if (!(await serviceUp(state))) throw new UsageError(`agent ${action} needs a running languid service`, 'agent')
        const names = await pickManyAgents(state, rest.slice(1), values, 'agent')
        if (action === 'delete' && !values.yes) {
          for (const n of names) console.log(n)
          throw new UsageError(`nothing deleted: add --yes to delete ${names.length === 1 ? 'this agent' : `these ${names.length} agents`} (their accounts are deactivated; the service can restore one for a while)`, 'agent')
        }
        return manyAgentsCommand(state, action, names)
      }
      if (rest[0] === 'grading') {
        // Grade the agent's replies against its evals (src/grading.ts): a decision model after each run.
        const [name, onOff] = rest.slice(1)
        if (!name || (onOff !== 'on' && onOff !== 'off')) throw new UsageError('use agent grading <handle> on|off', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent grading needs a running languid service', 'agent')
        // The same as `languid grade on|off`.
        return console.log((await clientFromState(state, name).changeGrading({ on: onOff === 'on' })).lines.join('\n'))
      }
      if (rest[0] === 'inbox') {
        // Who wakes the agent from its inbox (src/inbox.ts): show, or change. Through the service, as the owner.
        const name = rest[1]
        if (!name || rest[2]) throw new UsageError('use agent inbox <handle> [--allow a,b] [--domains "*.x.y,h.x.y"] [--follows on|off] [--mutuals on|off]', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent inbox needs a running languid service', 'agent')
        const list = (v: string | undefined) => (v === undefined ? undefined : v.split(/[\s,]+/).filter(Boolean))
        const onOff = (k: string, v: string | undefined) => {
          if (v === undefined) return undefined
          if (v !== 'on' && v !== 'off') throw new UsageError(`--${k} is on or off`, 'agent')
          return v === 'on'
        }
        const change = { allow: list(values.allow), domains: list(values.domains), follows: onOff('follows', values.follows), mutuals: onOff('mutuals', values.mutuals) }
        const client = clientFromState(state, name)
        const changing = Object.values(change).some((v) => v !== undefined)
        const view = changing ? await client.setInboxPolicy(change) : await client.inboxPolicy()
        console.log(view.lines.join('\n'))
        return console.log(c.dim(`inbox: ${view.inbox}`))
      }
      if (rest[0] === 'instructions') {
        // An agent's instructions: show, set, append lines, or undo the last change. Through the service, as the owner.
        const name = rest[1]
        if (!name) throw new UsageError('use agent instructions <handle> [--set "…" | --append "…" | --undo]', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent instructions needs a running languid service', 'agent')
        const client = clientFromState(state, name)
        const r = await client.instructions(values.undo ? { undo: true } : values.set !== undefined ? { set: values.set } : values.append !== undefined ? { append: values.append } : {})
        if (values.undo) return console.log('Restored the previous instructions.')
        if (values.set !== undefined || values.append !== undefined) return console.log(r.version ? `Updated the instructions. Undo: languid agent instructions ${name} --undo` : 'No change to the instructions.')
        return console.log(r.instructions)
      }
      if (rest[0] === 'app-password') {
        const [, action, agent, name, extra] = rest
        if (!agent || extra || (action === 'list' ? name !== undefined : !name || (action !== 'create' && action !== 'revoke'))) {
          throw new UsageError('use app-password list <handle> or app-password create|revoke <handle> <name>', 'agent')
        }
        const client = clientFromState(state, agent)
        if (action === 'list') {
          for (const item of (await client.listAppPasswords()).passwords) console.log(`${item.name}\t${item.createdAt}`)
        } else if (action === 'create') {
          console.log((await client.createAppPassword(name!)).password)
        } else {
          await client.revokeAppPassword(name!)
          console.log('App password revoked.')
        }
        return
      }
      if (rest[0] === 'stray-spaces') {
        const names = rest.slice(1)
        if (!names.length) throw new UsageError('missing <name> argument: the agent names whose spaces to look at', 'agent')
        const { spaces } = await clientFromState(state, '').straySpaces(names, values.delete)
        for (const s of spaces) console.log(`${s.name.padEnd(24)} ${s.status}${s.reason ? `  ${c.dim(s.reason)}` : ''}`)
        if (!values.delete && spaces.some((s) => s.status === 'empty')) console.log(c.dim('delete the empty ones with: languid agent stray-spaces <name>… --delete'))
        return
      }
      if (rest[0] === 'create-many') {
        // A fleet file: the service makes or updates each agent (ai.languid.agent.apply); this only reads the file.
        const file = rest[1]
        if (!file) throw new UsageError('use agent create-many <file.json|file.toml|file.csv> [--dry-run]', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent create-many needs a running languid service; sign in with languid login --url <your service>', 'agent')
        const { parseFleet } = await import('./fleet-file.ts')
        let specs
        try {
          specs = parseFleet(fs.readFileSync(file, 'utf8'), file)
        } catch (e) {
          throw new UsageError(`${file}: ${e instanceof Error ? e.message : e}`, 'agent')
        }
        const client = clientFromState(state, '')
        const dryRun = values['dry-run'] === true
        let failed = 0
        for (const spec of specs) {
          try {
            const r = await client.applyAgent(spec, dryRun)
            const what = r.created ? c.green(dryRun ? 'would create' : 'created') : r.changes.length ? c.yellow(dryRun ? 'would update' : 'updated') : c.dim('unchanged')
            const detail = r.created ? r.changes.slice(1) : r.changes
            console.log(`${r.name.padEnd(24)} ${what}${detail.length ? `  ${c.dim(detail.join('; '))}` : ''}`)
            for (const [routine, url] of Object.entries(r.webhooks ?? {})) console.log(c.dim(`${''.padEnd(24)} ${routine}: POST ${url}`))
          } catch (e) {
            failed++
            console.log(`${spec.name.padEnd(24)} ${c.red('failed')}  ${e instanceof Error ? e.message : e}`)
          }
        }
        if (dryRun) console.log(c.dim('nothing changed: this was a dry run'))
        if (failed) throw new Error(`${failed} of ${specs.length} agent${specs.length === 1 ? '' : 's'} failed; fix them and run it again (the rest are unchanged)`)
        return
      }
      if (rest[0] === 'cap') {
        // An agent's daily credit cap (src/spend-caps.ts): only the owner sees it.
        const [, name, amount] = rest
        if (!name) throw new UsageError('use agent cap <handle> [usd|off]', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent cap needs a running languid service', 'agent')
        const client = clientFromState(state, name)
        if (amount === undefined) {
          const agents = (await client.usageByAgent(1)).agents
          const a = agents.find((x) => x.agent === name || x.handle === name.replace(/^@/, ''))
          if (!a) throw new Error(`no agent named ${name}`)
          return console.log(a.dailyCapUsd === undefined ? `${a.agent} has no daily credit cap; today it spent $${a.todayUsd.toFixed(2)}` : `${a.agent}: $${a.todayUsd.toFixed(2)} of a $${a.dailyCapUsd.toFixed(2)} daily cap spent today${a.paused ? ' (paused until 00:00 UTC)' : ''}`)
        }
        const r = await client.setSpendCap(/^(off|none)$/i.test(amount) ? null : amount)
        return console.log(r.dailyUsd === undefined ? `${name} has no daily credit cap now.` : `${name} may spend $${r.dailyUsd.toFixed(2)} a day (UTC). Past it, ${name}'s runs wait until 00:00 UTC. ${name} doesn't see this.`)
      }
      if (rest[0] === 'create') {
        // The full handle (design.languid.ai): the service says whether it can be made, and refuses a bare name.
        const handle = rest[1]
        if (!handle) throw new UsageError('missing <handle> argument, like scout.languid.ai', 'agent')
        let model
        if (values.model) model = await parseModel(values.model, 'agent')
        const made = await makeAgent(state, { handle }, model)
        console.log(`agent      ${made.handle} ${made.did}`)
        console.log(`space      ${made.space}`)
        return
      }
      if (rest[0] === 'model') {
        const m = rest[2] ? await parseModel(rest[2], 'agent') : undefined
        // The service is the single writer: go through it when it's running, so its cache stays right.
        if (await serviceUp(state)) {
          const name = await agentName(state, rest[1], 'agent', true)
          const client = clientFromState(state, name)
          const before = (await client.describe()).model
          if (!m) return console.log(`${name} uses ${before.provider}/${before.id}`)
          await client.setModel(m.provider, m.model)
          console.log(`${name}: ${before.provider}/${before.id} → ${m.provider}/${m.model} ${c.dim('(via service)')}`)
          return
        }
        const entry = requireAgent(state, rest[1], 'agent')
        const h = new (await import('./harness.ts')).Harness(state, entry, await (await import('./manager.ts')).agentSession(state, entry), await (await import('./models.ts')).createModels())
        await h.load()
        if (!m) {
          console.log(`${entry.name} uses ${h.config.provider}/${h.config.model}`)
          console.log(c.dim('change it with: languid agent model <handle> <provider/id>   (list options: languid models [filter])'))
          return
        }
        const before = `${h.config.provider}/${h.config.model}`
        await h.setModel(m.provider, m.model)
        console.log(`${entry.name}: ${before} → ${m.provider}/${m.model}`)
        return
      }
      if (rest[0] === 'import') {
        // The older form of languid import letta: still works, and says the new one.
        const [, name, folder] = rest
        const lettaId = typeof values.letta === 'string' ? values.letta : undefined
        if (!name || (!folder && !lettaId)) throw new UsageError('use import letta <letta agent id | export folder> --agent <name>', 'import')
        console.log(c.dim(`this is now: languid import letta ${lettaId ?? folder} --agent ${name}`))
        return importLettaAgent(state, name, { ...(lettaId ? { lettaId } : {}), ...(folder ? { folder } : {}), restart: values.restart === true, dryRun: values['dry-run'] === true })
      }
      if (rest[0] === 'export') {
        // JSONL, one trajectory per conversation; tasks are embedded in the conversation that started them.
        if (!rest[1]) throw new UsageError('use agent export <handle> [--format atif]', 'agent')
        if (values.format !== undefined && values.format !== 'atif') throw new UsageError('the only format is atif', 'agent')
        if (!(await serviceUp(state))) throw new UsageError('agent export needs a running languid service', 'agent')
        const client = clientFromState(state, rest[1])
        for (const t of await client.listThreads()) process.stdout.write(JSON.stringify(await client.exportTrajectory(t.rkey)) + '\n')
        return
      }
      if (rest[0] === 'list') {
        // A signed-in computer keeps no agents of its own: ask the service for the owner's.
        const signedInOnly = !state.owner && !Object.keys(state.agents).length
        if (signedInOnly && !activeServer(state).token) throw new Error('not signed in; run: languid login')
        if (signedInOnly || (!state.owner && (await serviceUp(state)))) {
          const names = await fetchOwnerAgents(state)
          if (!names.length) return console.log(values.json ? '[]' : c.dim('no agents yet; create one with: languid agent create <handle>'))
          const infos = await Promise.all(names.map((n) => clientFromState(state, n).describe().catch((e) => {
            console.error(c.dim(`  ${n}: ${e instanceof Error ? e.message : e}`))
            return undefined
          })))
          if (values.json) {
            return console.log(JSON.stringify(names.map((n, i) => {
              const a = infos[i]
              return a ? { name: n, handle: a.handle, did: a.did, model: `${a.model.provider}/${a.model.id}`, computers: a.computers } : { name: n }
            }), null, 2))
          }
          names.forEach((n, i) => {
            const a = infos[i]
            console.log(a ? `${n}\t${a.handle}\t${a.model.provider}/${a.model.id}\t${a.did}` : n)
          })
          return
        }
        const agents = Object.values(state.agents)
        if (values.json) return console.log(JSON.stringify(agents.map((a) => ({ name: a.name, did: a.agent.did, space: a.space })), null, 2))
        if (!agents.length) console.log(c.dim('no agents yet; create one with: languid agent create <handle>'))
        for (const a of agents) console.log(`${a.name}\t${a.agent.did}\t${a.space}`)
        return
      }
      throw new UsageError(rest[0] ? `unknown subcommand "agent ${rest[0]}"` : 'missing subcommand', 'agent')
    }

    case 'run': {
      const remote = await serviceUp(state)
      const name = await agentName(state, rest[0], cmd, remote)
      let prompt = rest.slice(1).join(' ').trim()
      // No prompt arguments: read it from stdin (a pipe or heredoc avoids shell quoting).
      if (!prompt && !process.stdin.isTTY) {
        let input = ''
        for await (const chunk of process.stdin) input += chunk
        prompt = input.trim()
      }
      if (!prompt) throw new UsageError('missing <prompt> (pass it as arguments or on stdin)', 'run')
      if (values.continue && values.thread) throw new UsageError('use --continue or --thread, not both', 'run')
      if (values.yes && values.auto) throw new UsageError('use --yes or --auto, not both', 'run')
      if (values.auto && !remote) throw new UsageError('--auto needs the service; start one or sign in', 'run')
      // Relative paths resolve in this directory when the run's computer is the one this CLI runs on.
      const cwd = values.computer && values.computer === computerName(state) ? process.cwd() : undefined
      // A running service owns the agent's records: run there (ai.languid.agent.run) instead of here.
      if (remote) {
        const client = clientFromState(state, name)
        client.via = 'cli'
        const { callIntention, callSummary } = await import('./web.ts')
        const result = await client.runToCompletion(prompt, {
          thread: values.thread,
          continue: values.continue || undefined,
          // --auto: Auto's check approves what the prompt asked for; --yes allows all. Neither: the agent's own
          // Permissions setting, on the service (thin clients, Cameron 2026-12-10); what waits goes to the Inbox.
          ...(values.auto ? { approval: 'auto' as const } : values.yes ? { approveWrites: true } : {}),
          computer: values.computer,
          cwd,
          onEvent: (e) => {
            if (e.type === 'text') console.log(e.text)
            else if (e.type === 'tool_call') {
              const label = callIntention(e.arguments)
              const what = label ? `${label} (${e.tool})` : `${e.tool} ${callSummary(e.tool, e.arguments)}`
              console.error(c.dim(`  ⚙ ${what}${e.computer ? ` @${e.computer}` : ''}`))
            }
            else if (e.type === 'tool_result') console.error(e.isError ? c.red(`    ✗ ${oneLine(e.output, 120)}`) : c.dim(`    ✓ ${oneLine(e.output, 120)}`))
            else if (e.type === 'approval') console.error(c.yellow(`  ? waiting for your OK on ${e.tool}: answer in your Inbox`))
          },
          // A Slow turn: one line while it waits (no timer), then the reply as it comes.
          onWaiting: (w) => console.error(c.dim(`  ${w.label} · ${w.tag}`)),
        })
        console.error(c.dim(`${name} · thread ${result.thread} · via service`))
        if (result.status === 'error') throw new Error(result.error ?? 'run failed')
        return
      }
      const entry = getAgent(state, name)
      let inText = false
      const harness = new (await import('./harness.ts')).Harness(state, entry, await (await import('./manager.ts')).agentSession(state, entry), await (await import('./models.ts')).createModels(), {
        onTextDelta: (d) => {
          inText = true
          process.stdout.write(d)
        },
        onAssistantDone: () => {
          if (inText) process.stdout.write('\n')
          inText = false
        },
        onToolCall: (call) => console.error(c.dim(`  ⚙ ${call.tool} ${oneLine(call.argumentsJson, 120)}${call.assignedComputer ? ` @${call.assignedComputer}` : ''}`)),
        onToolResult: (r) => console.error(r.isError ? c.red(`    ✗ ${oneLine(r.output, 120)}`) : c.dim(`    ✓ ${oneLine(r.output, 120)}`)),
        // Nobody is there to ask: without --yes, computer tools that change things are denied.
        // Sharing feedback is the owner's own yes, never --yes: asked at the terminal, or denied.
        approve: async (call) => {
          if (call.tool === 'feedback_share') return askShare(entry.name)
          if (call.tool === 'rex_run') return 'Interactive Rex jobs need approval. Use languid chat.'
          // An xrpc script's method that asks (tool is its NSID) has no one to ask, --yes or not.
          if (call.tool.includes('.')) return values.yes ? 'needs interactive owner approval (not available in headless languid run)' : false
          // --yes answers what would ask; the owner's Never rules for this computer still refuse, as on the service.
          const rule = harness.decideCall(call)
          if (rule.effect === 'deny') return `not allowed: ${rule.reason}`
          return values.yes
        },
      })
      harness.feedback = await cliFeedback(state, entry.name)
      await harness.load()
      const auth = await harness.models.getAuth(harness.config.provider as any).catch((e) => {
        console.error(c.dim(`model auth check for ${harness.config.provider} failed: ${e instanceof Error ? e.message : e}`))
        return undefined
      })
      if (!auth) throw new Error(`no credentials for ${harness.config.provider}: log in with pi (/login) or set its API key`)
      let thread = values.continue ? harness.latestThread()?.rkey : values.thread
      if (values.continue && !thread) console.error(c.dim('no earlier thread; starting a new one'))
      if (values.thread && !harness.threads.some((t) => t.rkey === thread)) throw new UsageError(`unknown thread ${thread}`, 'run')
      thread ??= (await harness.newThread(`run ${new Date().toISOString().slice(0, 16)}`)).rkey
      console.error(c.dim(`${entry.name} · ${harness.config.provider}/${harness.config.model} (${auth.source}) · thread ${thread}`))
      await harness.prompt(thread, prompt, { computer: values.computer, cwd })
      return
    }

    case 'acp':
      return acpCommand(rest[0])

    case 'serve': {
      // Nothing the service prints carries a key: Fly's logs are a sink like any other (src/redact.ts).
      const { installConsoleRedaction } = await import('./redact.ts')
      installConsoleRedaction()
      const port = Number(values.port ?? 2590)
      // --tailnet: listen on this node's tailnet address, so runners on other computers can register.
      const ts = values.tailnet ? await tailnetSelf() : undefined
      // --host overrides the address to listen on (--tailnet --host 0.0.0.0: everywhere, with the tailnet name).
      const host = values.host ?? (ts ? ts.ipv4 : '127.0.0.1')
      // Moving space data from a Spaces alpha PDS to the beta: only that, then a maintenance page (src/spaces-move-serve.ts).
      const spacesMove = getEnv('LANGUID_SPACES_MOVE')
      if (spacesMove) {
        await (await import('./spaces-move-serve.ts')).serveSpacesMove(spacesMove, host, port)
        return await new Promise<never>(() => undefined)
      }
      const url = values.url ?? getEnv('LANGUID_URL') ?? (ts ? `http://${ts.dnsName}:${port}` : `http://${host}:${port}`)
      // What clients on this computer use: not a public URL, whose proxy refuses the installation token.
      const clientUrl = (await import('./server.ts')).localClientUrl(url, host, port, ts?.dnsName)
      // The installation's own token. A login session's token (lgs_…) in state.server is a client's, not this.
      const prior = state.server?.token.startsWith('lgs_') ? undefined : state.server?.token
      const token = getEnv('LANGUID_SERVER_TOKEN') || state.serviceToken || prior || crypto.randomBytes(32).toString('base64url')
      state.serviceToken = token
      // Clients on this computer use the installation token unless they signed in to this same service.
      if (!(state.login && state.server?.url === clientUrl)) {
        state.server = { url: clientUrl, token }
        delete state.login
      }
      saveState(state)
      // A malformed variable (a number, URL or flag that isn't one) stops the service here, named, rather than being read as unset later.
      const envProblems = checkEnv()
      try {
        ;(await import('./private-hosts.ts')).checkPrivateHosts()
      } catch (e) {
        envProblems.push((e as Error).message)
      }
      if (envProblems.length) {
        console.error(`languid serve: ${envProblems.length} environment variable(s) to fix (src/config.ts):\n  ${envProblems.join('\n  ')}`)
        process.exit(1)
      }
      // LANGUID_MODEL=faux:<fixture.json>: the scripted model, for dev stacks (src/faux-models.ts).
      const faux = await import('./faux-models.ts')
      const fixture = faux.fauxSpec()
      const scripted = fixture ? faux.fauxModels(faux.readFixture(fixture)) : undefined
      if (scripted) {
        setEnv('LANGUID_HOUSE_MODELS', getEnv('LANGUID_HOUSE_MODELS') ?? `${faux.FAUX_PROVIDER}/${faux.FAUX_MODEL}`)
        console.log(`scripted model from ${fixture} (${faux.FAUX_PROVIDER}/${faux.FAUX_MODEL})`)
      }
      const svc = (await import('./server.ts')).createService({
        host,
        port,
        token,
        url,
        tailnet: !!ts,
        log: (s) => console.log(c.dim(new Date().toISOString().slice(11, 19)), s),
        ops: true,
        ...(scripted ? { models: async () => scripted } : {}),
      })
      // A crash still crashes, as Node would, but lands in the ops log first (at most 3s to write it).
      const crash = (kind: string) => (e: unknown) => {
        console.error(`${kind}:`, e)
        svc.ops.event(errorEvent('error', 'crash', e, { message: kind }))
        void Promise.race([svc.ops.flush(), new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(1))
      }
      process.on('uncaughtException', crash('uncaught exception'))
      process.on('unhandledRejection', crash('unhandled rejection'))
      await svc.listen()
      console.log(`languid service listening on ${url}`)
      // A deploy stops the service (SIGTERM, then SIGKILL after kill_timeout in deploy/fly/host.toml):
      // give the runs going a chance to finish, note the ones it still cuts off (they resume on the next
      // boot), then close the stores so their last writes are on disk. A second signal while stopping
      // waits for the first (Fly sometimes sends two); a second Ctrl-C quits at once.
      let stopping: Promise<void> | undefined
      const stop = (sig: string) => {
        if (stopping && sig === 'SIGINT') process.exit(130)
        if (stopping) return
        const drainMs = Math.max(0, Number(getEnv('LANGUID_DRAIN_MS') ?? 15_000) || 0)
        const bounded = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, ms))])
        console.log(`${sig}: stopping`)
        stopping = (async () => {
          const left = await svc.drain(drainMs).catch(() => -1)
          if (left) console.log(`stopping with ${left < 0 ? 'some' : left} run(s) still going; they resume after the restart`)
          await svc.interruptRuns('the service stopped or restarted, likely for a deploy', 8000).catch(() => 0)
          await bounded(svc.close().catch((e) => console.error(`closing: ${e?.message ?? e}`)), 10_000)
        })().finally(() => process.exit(0))
      }
      for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => stop(sig))
      // Keep the published space type in step with the code, so a renamed or new collection is covered
      // by sign-in grants without anyone remembering to run publish-lexicon after a deploy.
      if (state.owner?.password) {
        // The PDS may still be starting (a compose stack starts both at once): try for about two minutes.
        const publish = async (lexicon: Parameters<typeof publishLexicon>[2] & {}) => {
          for (let attempt = 1; ; attempt++) {
            try {
              return await publishLexicon(state, false, lexicon)
            } catch (err) {
              if (attempt >= 8) throw err
              await new Promise((r) => setTimeout(r, Math.min(30_000, 2_000 * 2 ** (attempt - 1))).unref())
            }
          }
        }
        for (const lexicon of [spaceAgentLexicon(), spaceOwnerLexicon(), spaceTelemetryLexicon(), spaceTrainLexicon()]) {
          publish(lexicon).then(
            (r) => r.changed && console.log(`published the space type ${r.record.id}: ${r.record.defs.main.collections.length} collections`),
            (err) => console.log(c.yellow(`could not publish the space type ${lexicon.id}: ${err instanceof Error ? err.message : err}`)),
          )
        }
        // Other hosts' sign-in servers (bsky.social) find the space types only through DNS; without the
        // TXT record every sign-in there ends with "Unable to retrieve space declarations".
        // A self-hosted install isn't the authority: other PDSes use languid.ai's record, and its own PDS can use
        // PDS_LEXICON_AUTHORITY_DID (docs/self-hosting.md). The check only misleads there (Andy's trial, 2026-12-03).
        const authority = spaceAgentLexicon().id.split('.').slice(0, -1).reverse().join('.')
        if (!selfHosted()) import('node:dns/promises').then((dns) => dns.resolveTxt(`_lexicon.${authority}`)).then(
          (rows) => rows.some((r) => r.join('') === `did=${state.owner!.did}`) || console.log(c.yellow(`_lexicon.${authority} has no TXT "did=${state.owner!.did}": sign-ins from other PDSes will fail`)),
          () => console.log(c.yellow(`_lexicon.${authority} has no TXT "did=${state.owner!.did}": sign-ins from other PDSes will fail`)),
        )
      }
      console.log(c.dim(`clients on this computer find it via ${home()}/state.json`))
      return // server keeps the process alive
    }

    case 'login':
      return loginCommand(state, rest[0], values.url, { insecureHttp: values['insecure-http'] })

    case 'logout': {
      const target = rest[0] ? findLogin(state, rest[0]) : currentLogin(state)
      if (!target) return console.log('not signed in')
      await xrpc(target.url, 'ai.languid.session.delete', { body: {}, headers: { authorization: `Bearer ${target.token}` } }).catch((e) => dropped('deleting a session on the service while signing out: the local sign-in is removed anyway', e))
      const wasCurrent = sameLogin(target, currentLogin(state))
      forgetLogin(state, target)
      saveState(state)
      console.log(`signed out ${target.handle} from ${target.url}`)
      const left = savedLogins(state)
      if (wasCurrent && left.length) console.log(c.dim(`still signed in here: ${left.map((a) => a.handle).join(', ')}; switch with: languid switch`))
      return
    }

    case 'account':
      return accountCommand(state, rest)

    case 'use':
    case 'switch':
      return switchCommand(state, rest)

    case 'connect':
    case 'disconnect':
      return connectCommand(state, cmd, rest, values)

    case 'whoami': {
      const { url, token } = activeServer(state)
      if (!url || !token) throw new Error('not signed in; run: languid login')
      const me = await xrpc<{ did: string; handle?: string; via: string; agents: string[] }>(url, 'ai.languid.session.get', { headers: { authorization: `Bearer ${token}` } })
      console.log(`${me.handle ?? state.owner?.handle ?? '(installation owner)'} ${c.dim(me.did)}`)
      console.log(c.dim(`${url} · ${me.via === 'session' ? 'signed in' : 'installation token'} · agents: ${me.agents.join(', ') || 'none'}`))
      const opens = rememberedAgent(state)
      if (opens) console.log(`languid chat opens ${(me as { agentHandles?: Record<string, string> }).agentHandles?.[opens] ?? opens}`)
      const others = savedLogins(state).filter((a) => !(a.did === me.did && a.url === url))
      if (others.length) console.log(c.dim(`also signed in here: ${others.map((a) => a.handle).join(', ')} (languid switch)`))
      return
    }

    case 'computer':
      return computerCommand(state, rest, values)

    case 'mcp': {
      const { mcpCli } = await import('./mcp-local.ts')
      const tty = process.stdin.isTTY && process.stdout.isTTY
      process.exitCode = await mcpCli(rest, { yes: values.yes, json: values.json }, {
        log: (l) => console.log(l),
        error: (l) => console.error(c.yellow(l)),
        ...(tty
          ? {
              ask: async (q: string) => {
                const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
                try {
                  return await rl.question(q)
                } finally {
                  rl.close()
                }
              },
            }
          : {}),
      })
      return
    }

    case 'routines': {
      const [action, name, ...args] = rest
      if (!name || !['add', 'watch', 'list', 'enable', 'disable', 'delete', 'jobs'].includes(action ?? '')) throw new UsageError('expected a routines subcommand and agent', cmd)
      if (!(await serviceUp(state))) throw new UsageError('routines requires a running languid service', cmd)
      const client = clientFromState(state, name)
      if (action === 'list') return console.log(JSON.stringify(await client.listWakeups(), null, 2))
      if (action === 'add') {
        if (!values.at || !args.length) throw new UsageError('add requires --at and a prompt', cmd)
        const made = await client.createSchedule({ prompt: args.join(' '), startsAt: values.at, ...(values.every === undefined ? {} : { intervalSeconds: Number(values.every) }) })
        return console.log(JSON.stringify(made, null, 2))
      }
      if (action === 'watch') {
        // The service checks the collection and finds the accounts' DIDs.
        const [collection, ...words] = args
        if (!collection || !words.length) throw new UsageError('watch requires a collection and a message', cmd)
        const from = typeof values.from === 'string' ? values.from.split(',').map((s) => s.trim()).filter(Boolean) : undefined
        const made = await client.createRoutine({
          name: `${collection}${values.mentions ? ' naming me' : ''}`.slice(0, 200),
          goal: words.join(' '),
          trigger: { type: 'networkRecord', collection, ...(from?.length ? { from } : {}), ...(values.mentions ? { mentions: true } : {}) },
        })
        return console.log(JSON.stringify(made, null, 2))
      }
      if (action === 'jobs') {
        if (args.length !== 1 || !['on', 'off'].includes(args[0])) throw new UsageError('jobs expects on or off', cmd)
        await client.setJobWakeups(args[0] === 'on')
      } else {
        if (args.length !== 1) throw new UsageError('expected a schedule rkey', cmd)
        if (action === 'delete') await client.deleteSchedule(args[0])
        else await client.setScheduleEnabled(args[0], action === 'enable')
      }
      return
    }

    case 'colibri': {
      const [name, action, ...args] = rest
      if (!name || (action !== undefined && action !== 'set')) throw new UsageError('expected an agent, then nothing or set', cmd)
      if (!(await serviceUp(state))) throw new UsageError('colibri needs a running languid service', cmd)
      const client = clientFromState(state, name)
      if (action === 'set') {
        // The service names the Space, channel and value, and says what's wrong: [space] <target> <value>.
        if (args.length !== 2 && args.length !== 3) throw new UsageError('set expects [space] <channel|new|threads|typing> <value>', cmd)
        const [space, target, value] = args.length === 3 ? args : [undefined, ...args]
        const r = await client.setColibriSetting({ ...(space ? { space } : {}), target: target!, value: value! })
        return console.log(r.same ? `${r.changed} (already)` : r.changed)
      }
      const r = await client.getColibriSettings()
      if (values.json) return console.log(JSON.stringify(r, null, 2))
      return console.log(colibriText(r))
    }

    case 'groups':
      return groupsCommand(state, rest, values)

    case 'permissions':
      return permissionsCommand(state, rest, values)

    case 'errors':
    case 'telemetry':
      return errorsCommand(state, rest, values)

    case 'feedback':
      return feedbackCommand(state, rest, values)
    case 'grade': {
      // Grading an agent's replies (src/grading.ts): the service decides and words everything; this only relays.
      const usage = 'use grade status|on|off <handle>, grade cap <handle>|--all <usd>|none [--per day|week|month], or grade to <handle> self|agent|<grader-handle>'
      const [action, ...args] = rest
      if (!(await serviceUp(state))) throw new UsageError('grade needs a running languid service', cmd)
      const per = typeof values.per === 'string' ? values.per : undefined
      const amount = (a: string) => (a === 'none' ? null : Number(a.replace(/^\$/, '')))
      if (action === 'cap' && values.all) {
        if (args.length !== 1) throw new UsageError(usage, cmd)
        const r = await clientFromState(state, '').setOwnerGradeCap({ usd: amount(args[0]), ...(per ? { per } : {}) })
        return console.log(values.json ? JSON.stringify(r, null, 2) : r.lines.join('\n'))
      }
      const name = args[0]
      if (!name) throw new UsageError(usage, cmd)
      const client = clientFromState(state, name)
      let r: import('./client.ts').GradingStatus
      if (action === 'status' && args.length === 1) r = await client.gradingStatus()
      else if ((action === 'on' || action === 'off') && args.length === 1) r = await client.changeGrading({ on: action === 'on' })
      else if (action === 'cap' && args.length === 2) r = await client.changeGrading({ cap: { usd: amount(args[1]), ...(per ? { per } : {}) } })
      // The grader as typed, not turned into an agent name: the service resolves it.
      else if (action === 'to' && args.length === 2) r = await client.changeGrading({ to: typed[2] })
      else throw new UsageError(usage, cmd)
      return console.log(values.json ? JSON.stringify(r, null, 2) : r.lines.join('\n'))
    }

    case 'stats': {
      if (!(await serviceUp(state))) throw new UsageError('stats needs a running languid service', 'stats')
      const r = await clientFromState(state, '').getTraffic(values.days ? Number(values.days) : undefined)
      if (values.json) return console.log(JSON.stringify(r, null, 2))
      return console.log((await import('./site-traffic.ts')).trafficText(r))
    }
    case 'report':
      return reportCommand(state, rest, values)

    case 'usage': {
      // What each agent spent (ai.languid.usage.byAgent): the service adds it up, this prints it.
      if (values.by !== undefined && values.by !== 'agent') throw new UsageError('--by takes agent; /usage shows spend by model and why', 'usage')
      if (!(await serviceUp(state))) throw new UsageError('usage needs a running languid service', 'usage')
      const days = values.days ? Number(values.days) : 1
      const r = await clientFromState(state, '').usageByAgent(days)
      if (values.json) return console.log(JSON.stringify(r, null, 2))
      if (!r.agents.length) return console.log(c.dim('no agents yet'))
      const money = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`
      const width = Math.max(5, ...r.agents.map((a) => a.agent.length))
      console.log(c.dim(`${'agent'.padEnd(width)}  ${(days === 1 ? 'today' : `${days} days`).padStart(10)}  ${'cap/day'.padStart(9)}  ${'calls'.padStart(7)}  model`))
      let total = 0
      for (const a of r.agents) {
        total += a.spentUsd
        const cap = a.dailyCapUsd === undefined ? '-' : money(a.dailyCapUsd)
        const model = a.model ?? a.models[0]?.model ?? ''
        console.log(`${a.agent.padEnd(width)}  ${money(a.spentUsd).padStart(10)}  ${cap.padStart(9)}  ${String(a.calls).padStart(7)}  ${model}${a.paused ? `  ${c.yellow('paused until 00:00 UTC')}` : ''}`)
      }
      console.log(c.dim(`${'total'.padEnd(width)}  ${money(total).padStart(10)}`))
      return
    }
    case 'models': {
      const filter = (rest[0] ?? '').toLowerCase()
      const all = (await (await import('./models.ts')).createModels()).getModels().map((m) => `${m.provider}/${m.id}`)
      const shown = all.filter((id) => id.toLowerCase().includes(filter))
      for (const id of shown) console.log(id)
      if (!shown.length) console.log(c.dim(`no models match "${filter}"`))
      return
    }

    case 'admin': {
      if (rest[0] === 'invite-owner' || rest[0] === 'owners' || rest[0] === 'signups' || rest[0] === 'budget' || rest[0] === 'give' || rest[0] === 'add-credit' || rest[0] === 'graders') return ownerAdmin(state, rest, values)
      if (rest[0] === 'sign-in-link') {
        // A self-hosted install: a one-time link that signs the owner (or an admin, by handle) in on a browser, no atproto sign-in.
        const r = await clientFromState(state, '').signInLink(rest[1])
        console.log(`Open this within ten minutes, once, in the browser to sign in:\n\n  ${r.url}\n`)
        return
      }
      if (rest[0] === 'costs') {
        let bills
        try {
          bills = billsFrom(values)
        } catch (e) {
          throw new UsageError((e as Error).message, 'admin')
        }
        const estimate = estimateCosts(state, bills, openReadOnlyMeters(home()))
        if (values.json) return console.log(JSON.stringify(estimate, null, 2))
        const names = Object.fromEntries(Object.entries(state.owners ?? {}).map(([did, o]) => [did, o.handle]))
        if (!estimate.agents.length) return console.log(c.dim(`nothing metered from ${bills.from} to ${bills.to}; the meter fills on the service host as agents run`))
        return console.log(costReport(estimate, names))
      }
      if (rest[0] === 'summaries') {
        const since = typeof values.since === 'string' ? values.since : '1970-01-01'
        const trigger = typeof values.trigger === 'string' ? values.trigger : undefined
        const rows: Record<string, unknown>[] = []
        for (const entry of Object.values(state.agents)) {
          try {
            const repo = new SpaceRepo(await (await import('./manager.ts')).agentSession(state, entry), entry.space)
            for (const r of await repo.list<any>(NSID.summary)) {
              const v = r.value
              if (v.createdAt < since || (trigger && v.trigger !== trigger)) continue
              rows.push({ at: v.createdAt, agent: entry.name, thread: v.thread, trigger: v.trigger, model: `${v.provider}/${v.model}`, tokensBefore: v.tokensBefore, messageCount: v.messageCount, ...(v.usage ? { input: v.usage.input, cacheRead: v.usage.cacheRead, cacheWrite: v.usage.cacheWrite, output: v.usage.output } : {}) })
            }
          } catch (e: any) {
            console.error(c.dim(`${entry.name}: ${e?.message ?? e}`))
          }
        }
        rows.sort((a, b) => String(a.at).localeCompare(String(b.at)))
        if (values.json) return console.log(JSON.stringify(rows, null, 2))
        if (!rows.length) return console.log(c.dim('no summaries'))
        for (const r of rows) console.log(`${r.at}\t${r.agent}\t${r.trigger}\t${r.model}\t${r.tokensBefore} tokens\tinput ${r.input ?? '?'} cache read ${r.cacheRead ?? '?'}\t${r.thread}`)
        return
      }
      if (rest[0] === 'restore-agent') {
        const name = rest[1]
        if (!name) {
          const gone = Object.values(state.deletedAgents ?? {})
          if (!gone.length) return console.log(c.dim('no deleted agents'))
          for (const d of gone) console.log(`${d.name}\t${d.agent.handle}\tdeleted ${d.deletedAt.slice(0, 10)}, gone for good after ${d.purgeAfter.slice(0, 10)}`)
          return
        }
        await (await import('./manager.ts')).restoreAgent(state, name)
        console.log(`restored ${name}; the owner sees ${name} again`)
        return
      }
      if (rest[0] === 'rehandle') {
        const domain = await (await import('./manager.ts')).handleDomain(state.pds)
        const plan = await (await import('./manager.ts')).rehandle(state, domain, false)
        if (!plan.length) return console.log(`every account already has a ${domain} handle`)
        for (const m of plan) console.log(`  ${m.from.padEnd(32)} → ${m.to}  ${c.dim(m.did)}`)
        if (!values.yes) {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
          const ans = await rl.question(`change ${plan.length} handle(s)? [y/N] `)
          rl.close()
          if (ans.trim().toLowerCase() !== 'y') return console.log('nothing changed')
        }
        await (await import('./manager.ts')).rehandle(state, domain, true)
        console.log(`changed ${plan.length} handle(s); restart the languid service so it signs in with the new ones`)
        return
      }
      if (rest[0] === 'publish-lexicon') {
        if (!state.owner) {
          // The space type is published from the installation owner's repo, with the password only the
          // service's host holds. A client that signed in with `languid login` has an OAuth session, not that.
          const where = state.login ? `you're signed in as ${state.login.handle}, but ` : ''
          throw new Error(`${where}publish-lexicon runs where the installation owner is, on the service's host (e.g. fly ssh console -a <service-app> -C "languid admin publish-lexicon"); the service also publishes it itself when it starts`)
        }
        // An owner who signs in with OAuth has no password here: other PDSes resolve the space types through languid.ai's DNS record.
        if (!state.owner.password) return console.log(`${state.owner.handle} signs in with OAuth, so this installation publishes no space types; PDSes resolve them from languid.ai.`)
        const dir = path.join(ROOT, 'lexicons')
        const group = rest[1]
        const groupFiles = group ? fs.readdirSync(dir).filter((f) => f.endsWith('.json') && (group === 'all' || f.startsWith(`ai.languid.${group}.`))).sort() : []
        if (group && !groupFiles.length) throw new Error(`no lexicons/ai.languid.${group}.*.json: name a group (eval, agent, train…) or all`)
        if (groupFiles.length) {
          // A group of lexicons from lexicons/ai.languid.<group>.*.json, or every one (all), as com.atproto.lexicon.schema
          // records in the owner's repo, so other apps can resolve them. One unchanged since last time isn't written again.
          const owner = state.owner
          const session = await Session.login(state.pds, owner.did, state.owner.password)
          const authorities = new Set<string>()
          let published = 0
          for (const f of groupFiles) {
            const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
            authorities.add(doc.id.split('.').slice(0, -1).reverse().join('.'))
            const record = { $type: 'com.atproto.lexicon.schema', ...doc }
            const have = await session.call('com.atproto.repo.getRecord', { params: { repo: owner.did, collection: 'com.atproto.lexicon.schema', rkey: doc.id } }).catch((e: unknown) => {
              if (e instanceof XrpcError && e.error === 'RecordNotFound') return null
              throw e
            })
            if (have && JSON.stringify((have as { value?: unknown }).value) === JSON.stringify(record)) continue
            await session.call('com.atproto.repo.putRecord', { body: { repo: owner.did, collection: 'com.atproto.lexicon.schema', rkey: doc.id, record } })
            published++
          }
          console.log(`published ${published} of ${groupFiles.length} lexicons (the rest were already current) to at://${owner.did}/com.atproto.lexicon.schema`)
          console.log('for others to resolve them, each authority needs:')
          for (const a of [...authorities].sort()) console.log(`  DNS      TXT _lexicon.${a}  "did=${owner.did}"`)
          return
        }
        for (const lexicon of [spaceOwnerLexicon(), spaceTelemetryLexicon(), spaceTrainLexicon()]) await publishLexicon(state, true, lexicon).then((r) => console.log(`${r.changed ? 'published' : 'already current:'} ${r.uri}`))
        const { uri, record, changed } = await publishLexicon(state, true)
        const owner = state.owner
        const authority = NSID.spaceAgent.split('.').slice(0, -1).reverse().join('.')
        console.log(`${changed ? 'published' : 'already current:'} ${uri}`)
        console.log(`  ${record.defs.main.collections.length} collections: ${record.defs.main.collections.join(', ')}`)
        console.log('for authorization servers to find it, one of:')
        console.log(`  DNS      TXT _lexicon.${authority}  "did=${owner.did}"`)
        console.log(`  dev PDS  PDS_LEXICON_AUTHORITY_DID=${owner.did} in .dev/pds.env, then ./dev/stack up`)
        return
      }
      if (rest[0] === 'migrate-authority') {
        const entry = requireAgent(state, rest[1], 'admin')
        const r = await (await import('./migrate.ts')).migrateAuthority(state, entry.name, values.apply)
        const auth = r.authority
        console.log(`${r.applied ? 'migrated' : c.bold('dry run:')} ${r.agent}`)
        console.log(`  from       ${r.oldSpace}`)
        console.log(`  to         ${r.newSpace}`)
        console.log(`  authority  ${auth.handle} ${auth.did} ${c.dim('(the owner)')}`)
        for (const repo of r.repos) {
          console.log(`  ${repo.label} repo ${c.dim(repo.repo)}`)
          for (const [col, n] of Object.entries(repo.counts)) {
            const copied = repo.copied ? `  → ${repo.copied[col] ?? 0} in the new space` : ''
            console.log(`    ${col.padEnd(34)} ${String(n).padStart(5)}${copied}`)
          }
        }
        if (r.rewritten.length) console.log(`  space ref rewritten in: ${r.rewritten.join(', ')}`)
        if (r.publicRewritten.length) console.log(`  public records ${r.applied ? 'updated' : 'to update'}: ${r.publicRewritten.join(', ')}`)
        if (!r.applied) return console.log(c.dim(`nothing changed; run again with --apply`))
        console.log(`state: ${r.agent} now uses ${r.newSpace}`)
        console.log(`left in place, to delete by hand once checked:`)
        for (const l of r.leftovers) console.log(`  - ${l}`)
        return
      }
      if (rest[0] !== 'prune') throw new UsageError(rest[0] ? `unknown subcommand "admin ${rest[0]}"` : 'missing subcommand', 'admin')
      const orphans = await (await import('./manager.ts')).findOrphans(state)
      if (!orphans.length) return console.log(`no unknown accounts on ${state.pds}`)
      console.log(`${orphans.length} account(s) on ${state.pds} not in ${home()}/state.json:`)
      for (const o of orphans) console.log(`  ${o.handle.padEnd(28)} ${c.dim(o.did)}`)
      if (!values.yes) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        const ans = await rl.question('delete them? [y/N] ')
        rl.close()
        if (ans.trim().toLowerCase() !== 'y') return console.log('nothing deleted')
      }
      for (const o of orphans) await (await import('./manager.ts')).deleteAccount(state.pds, o.did)
      console.log(`deleted ${orphans.length} account(s)`)
      return
    }

    case 'chat':
      requireAgent(state, rest[0], cmd)
      throw new UsageError(`chat moved to pi. Run: bun run pi ${rest[0]}`, 'chat')

    case 'training':
    case 'train': {
      // The computer that trains (src/train-worker.ts): claims the owner's queued runs and trains them on Tinker.
      const name = state.defaultAgent ?? Object.keys(state.agents)[0] ?? ''
      const client = clientFromState(state, name)
      if (rest[0] === 'sample') {
        // Rollouts into a run's space (src/train-rollouts.ts).
        const [key, ...keys] = rest.slice(1)
        if (!key || !keys.length) throw new UsageError('use train sample <run> <case>… [--trials 4] [--model provider/model] [--by agent]', cmd)
        const run = await client.trainSample({ key, cases: keys, k: values.trials ? Number(values.trials) : 4, ...(values.model ? { model: values.model } : {}), ...(values.by === 'agent' ? { by: 'agent' as const } : {}) })
        console.log(run)
        return console.log(c.dim(`  when it's done: languid train data ${key}`))
      }
      if (rest[0] === 'data') {
        // A run's rollouts, or (--sft, --pairs) its training data as JSONL.
        const key = rest[1]
        if (!key) throw new UsageError('use train data <run> [--sft | --pairs] [--run <eval run>]', cmd)
        const format = values.pairs ? 'pairs' : rest[2] === 'sft' || values.sft ? 'sft' : undefined
        const out = await client.trainData(key, format, values.run)
        if (!format) {
          if (!out.rollouts?.length) return console.log(c.dim('no rollouts yet: languid train sample <run> <case>…'))
          for (const r of out.rollouts) console.log(`${r.createdAt.slice(0, 16).replace('T', ' ')}  ${r.passed}/${r.trials} passed  ${r.model}  ${c.dim(r.status)}  ${c.dim(r.uri)}`)
          return
        }
        const rows = (format === 'pairs' ? out.pairs : out.sft) ?? []
        for (const row of rows) process.stdout.write(JSON.stringify(row) + '\n')
        if (!rows.length) console.error(c.dim('no examples: no passing trials with trajectories yet'))
        return
      }
      if (rest[0] === 'log') {
        // Any trainer's metrics and checkpoints into a run on the Training page (src/train-log.ts parses the files).
        // `train log <agent> <run>`, or `train log <run key>`: the key says whose run it is.
        const [first, second] = rest.slice(1)
        const keyOnly = !!first && !second && /^[a-z2-7]{13}$/.test(first)
        const agent = keyOnly ? '' : first
        const runRef = keyOnly ? first : second
        if (!runRef) throw new UsageError('use train log <agent> <run name or key> (or train log <run key>) [--metrics file] [--rollouts file.jsonl] [--checkpoint name=tinker://…@step]… [--cost usd] [--status running|done|failed] [--base id --method sft|rl]', cmd)
        const { parseMetrics, parseCheckpointFlag, parseBatchSize } = await import('./train-log.ts')
        const logText = values.metrics ? fs.readFileSync(values.metrics, 'utf8') : ''
        const points = logText ? parseMetrics(logText) : []
        // Tinker's loss:sum is over a batch: the page shows it per token when it knows the batch.
        const batch = values['batch-size'] !== undefined ? Number(values['batch-size']) : parseBatchSize(logText)
        if (batch !== undefined && !(Number.isInteger(batch) && batch >= 1)) throw new UsageError('--batch-size is a whole number', cmd)
        const remove = (values['remove-checkpoint'] ?? []).map(Number)
        if (remove.some((n) => !Number.isInteger(n) || n < 0)) throw new UsageError('--remove-checkpoint takes a step', cmd)
        const checkpoints = (values.checkpoint ?? []).map(parseCheckpointFlag)
        const status = values.status === 'running' || values.status === 'done' || values.status === 'failed' ? values.status : undefined
        if (values.status && !status) throw new UsageError('--status is running, done or failed', cmd)
        const cost = values.cost !== undefined ? Number(values.cost) : undefined
        if (cost !== undefined && !(cost >= 0)) throw new UsageError('--cost is dollars, like 1.25', cmd)
        const c2 = clientFromState(state, agent || (state.defaultAgent ?? Object.keys(state.agents)[0] ?? ''))
        // Points go in batches, so a long run's file fits the service's request limit.
        let out = await c2.trainLog({ agent, run: runRef, ...(values.base ? { base: values.base } : {}), ...(values.method ? { method: values.method } : {}), ...(batch ? { lossBatch: batch } : {}), ...(remove.length ? { removeCheckpoints: remove } : {}), points: points.slice(0, 2000), checkpoints, ...(cost !== undefined ? { cost } : {}), ...(points.length <= 2000 && status ? { status } : {}) })
        for (let i = 2000; i < points.length; i += 2000) out = await c2.trainLog({ agent, run: out.key, points: points.slice(i, i + 2000), ...(i + 2000 >= points.length && status ? { status } : {}) })
        // Rollouts (one JSON object per line: step, group, case, prompt, reply, calls, reward, components, checks), 200 at a time.
        const rollouts = values.rollouts ? fs.readFileSync(values.rollouts, 'utf8').split('\n').filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l) as unknown } catch { throw new UsageError(`--rollouts line ${i + 1} is not JSON`, cmd) } }) : []
        for (let i = 0; i < rollouts.length; i += 200) await c2.trainLog({ agent, run: out.key, rollouts: rollouts.slice(i, i + 200) })
        console.log(`${out.created ? 'made' : 'logged to'} ${runRef} (${out.key}): ${points.length} steps, ${checkpoints.length} checkpoints${rollouts.length ? `, ${rollouts.length} rollouts` : ''}, ${out.status}`)
        return console.log(c.dim(`  ${activeServer(state).url ?? ''}/training/${out.key}`))
      }
      if (rest[0] === 'show') {
        // A run's scores, from any signed-in computer: the service decides every word but the layout.
        const ref = rest[1]
        if (!ref) throw new UsageError('use train show <handle | run> [--failures [--step N] [--check name]] [--json]', cmd)
        const run = await client.trainGetRun(/^[a-z2-7]{13}$/.test(ref) ? { run: ref } : { agent: ref })
        if (values.failures) {
          // Replays that failed an exact check, as the service kept them: the wake, the calls with results, the reply.
          const step = values.step !== undefined ? Number(values.step) : undefined
          if (step !== undefined && !Number.isInteger(step)) throw new UsageError('--step is a whole number', cmd)
          const check = typeof values.check === 'string' ? values.check : undefined
          const f = await client.trainFailures({ run: run.key, ...(step !== undefined ? { step } : {}), ...(check ? { check } : {}) })
          if (values.json) return console.log(JSON.stringify(f, null, 2))
          for (const k of f.checkpoints) {
            console.log(`${k.name ?? `step ${k.step}`}: ${Object.entries(k.counts).map(([n, x]) => `${n} ${x}`).join(', ') || 'no failures'}`)
            for (const x of k.failures) {
              console.log(`\n  ${c.red(x.check)}  ${c.dim(`${x.episode} · ${x.kind} · ${x.channel}`)}`)
              console.log(c.dim(`  message: ${x.message.replace(/\s+/g, ' ').slice(-400)}`))
              if (x.before?.length) {
                console.log(c.dim('  before the replay:'))
                for (const call of x.before) console.log(c.dim(`    ${call.name} ${JSON.stringify(call.args).slice(0, 160)}${call.isError ? ' (error)' : ''} → ${call.text.replace(/\s+/g, ' ').slice(0, 160)}`))
              }
              for (const call of x.calls) console.log(`  → ${call.name} ${JSON.stringify(call.args).slice(0, 200)}${call.isError ? c.red(' (error)') : ''}\n    ${c.dim(call.text.replace(/\s+/g, ' ').slice(0, 200))}`)
              console.log(`  reply: ${x.reply.replace(/\s+/g, ' ').slice(0, 600) || c.dim('(none)')}`)
            }
          }
          if (f.says) console.log(c.dim(f.says))
          return
        }
        if (values.json) return console.log(JSON.stringify(run, null, 2))
        const pct = (t?: { passed: number; trials: number }) => (t?.trials ? `${t.passed}/${t.trials}` : '-')
        const line = (s?: import('./client.ts').TrainScoresShow) => {
          if (!s) return 'not evaluated'
          if (s.state === 'waiting on provider') return `waiting on provider: ${s.waiting ?? ''}`
          if (s.state === 'running') return `evaluating${s.progress ? ` ${s.progress[0]}/${s.progress[1]}` : ''}`
          if (s.state !== 'done') return `${s.state}${s.reason && s.state === 'failed' ? `: ${s.reason}` : ''}`
          const kinds = Object.entries(s.stopping?.kinds ?? {}).map(([k, [p, n]]) => `${k} ${p}/${n}`).join(', ')
          return `evals ${pct(s.evals)} · stopping ${pct(s.stopping)}${kinds ? ` (${kinds})` : ''}${s.cost !== undefined ? ` · $${s.cost.toFixed(3)}` : ''}`
        }
        console.log(`${run.name} (${run.key}) · ${run.agent} · ${run.statusLine ?? run.status}${run.cost !== undefined ? ` · $${run.cost.toFixed(2)}` : ''}${run.evaluating ? ' · evaluating now' : ''}`)
        if (run.current) console.log(`  current ${run.current.model}: ${line(run.current)}${run.currentAttempt ? c.dim(`  (then ${line(run.currentAttempt)})`) : ''}`)
        for (const k of run.checkpoints) {
          console.log(`  ${k.name ?? `step ${k.step}`}: ${line(k.scores)}${k.attempt ? c.dim(`  (then ${line(k.attempt)})`) : ''}${k.gate ? `  → ${k.gate.label}` : ''}`)
          for (const [name, [p, n]] of Object.entries(k.scores?.checks ?? {})) console.log(c.dim(`      ${name} ${p}/${n}${k.scores?.flagged?.includes(name) ? ' (flagged)' : ''}`))
        }
        return
      }
      if (rest[0] === 'evaluate') {
        const key = rest[1]
        if (!key) throw new UsageError('use train evaluate <run> [--step 50[,100]] [--current [--force]] [--trials 4] [--max-cost 2] [--yes]', cmd)
        const trials = values.trials ? Number(values.trials) : undefined
        const maxCost = values['max-cost'] !== undefined ? Number(String(values['max-cost']).replace(/^\$/, '')) : undefined
        if (maxCost !== undefined && !(maxCost > 0)) throw new UsageError('--max-cost is dollars, like 2', cmd)
        // Scoring the agent's current model spends credit: only with --current, after the estimate and a yes.
        if (values.current) {
          const est = await client.trainEstimate(key, trials)
          if (est.current.reusable && !values.force) console.log(c.dim(`${est.modelName} has scores for these episodes already; they're reused (--force to score it again)`))
          else {
            const cap = maxCost ?? 2
            console.log(`Scoring ${est.modelName}: ${est.replays} replays (${est.trials} each of the held-out episodes) and ${est.evals ?? est.standards} held-out evals, about $${est.current.usd.toFixed(2)} of your credit. It stops at $${cap.toFixed(2)}${est.current.usd > cap ? ' (under the estimate: raise it with --max-cost)' : ''}.`)
            if (!values.yes) {
              if (!process.stdin.isTTY) throw new UsageError('scoring the current model spends credit: run it in a terminal, or pass --yes', cmd)
              const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
              const ans = (await rl.question('Go ahead? [y/N] ')).trim().toLowerCase()
              rl.close()
              if (ans !== 'y' && ans !== 'yes') return console.log('Not scored.')
            }
          }
        }
        // --step: only those checkpoints (comma-separated), not every one.
        const steps = typeof values.step === 'string' ? values.step.split(',').map((x) => Number(x.trim())) : undefined
        if (steps?.some((n) => !Number.isInteger(n) || n < 0)) throw new UsageError('--step takes checkpoint steps, like 50 or 50,100', cmd)
        const r = await client.trainEvaluate({ key, ...(steps ? { steps } : {}), ...(values.current ? { current: true } : {}), ...(values.force ? { force: true } : {}), ...(trials ? { trials } : {}), ...(maxCost !== undefined ? { maxCost } : {}) })
        // The service words the estimate (training.ts evaluateEstimate); an older service sends only the cap.
        return console.log(`scoring ${r.checkpoints} checkpoint${r.checkpoints === 1 ? '' : 's'}${r.current ? ' and the agent\'s current model' : r.reused ? ' (the current model\'s scores are reused)' : ''}: ${r.estimate ?? `at most $${(r.maxCost ?? 2).toFixed(2)}`}. The run's page shows the scores.`)
      }
      if (rest[0] === 'import-good') {
        // Past replies that were good (JSONL: { message, reply, at?, channel? } or { messages }): validation's references.
        const [agent, file] = rest.slice(1)
        if (!agent || !file) throw new UsageError('use train import-good <agent> <replies.jsonl>', cmd)
        const r = await clientFromState(state, agent).trainImportGood(agent, fs.readFileSync(file, 'utf8'))
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        console.log(r.says)
        return console.log(c.dim(`languid train checks ${agent} validates with them`))
      }
      if (rest[0] === 'labels') {
        // Annotation (src/annotate.ts): tasks of replies or pairs the owner answers questions about, on the Labels page.
        const [sub, agent] = rest[1] && !['import', 'export', 'add', 'delete'].includes(rest[1]) ? ['list', rest[1]] : [rest[1], rest[2]]
        const usage = 'use train labels <agent> · train labels import <agent> --from <items.jsonl> [--name …] [--question "…"]… · train labels add <agent> [--replies 50] · train labels export <agent> [--task <key>] [--out <file>] · train labels delete <agent> --task <key>'
        if (!agent) throw new UsageError(usage, cmd)
        const client = clientFromState(state, agent)
        const questions = (values.question as string[] | undefined) ?? []
        const name = typeof values.name === 'string' ? values.name : undefined
        if (sub === 'import' || sub === 'add') {
          const file = typeof values.from === 'string' ? values.from : undefined
          if (sub === 'import' && !file) throw new UsageError('use train labels import <agent> --from <items.jsonl>', cmd)
          const replies = typeof values.replies === 'string' ? Number(values.replies) : undefined
          const r = await client.annotateCreate({ agent, ...(file ? { items: fs.readFileSync(file, 'utf8') } : { ...(replies ? { replies } : {}) }), ...(name ? { name } : {}), ...(questions.length ? { questions } : {}) })
          if (values.json) return console.log(JSON.stringify(r, null, 2))
          console.log(`${r.name}: ${r.says}`)
          return console.log(c.dim(`${client.url.replace(/\/$/, '')}/training/${encodeURIComponent(r.agent ?? agent)}/labels/${r.key}`))
        }
        if (sub === 'export') {
          const r = await client.annotateExport({ agent, ...(typeof values.task === 'string' ? { task: values.task } : {}) })
          const body = JSON.stringify(r, null, 2)
          if (typeof values.out === 'string') {
            fs.writeFileSync(values.out, `${body}\n`, { mode: 0o600 })
            return console.log(`${r.tasks.length} task${r.tasks.length === 1 ? '' : 's'} written to ${values.out}`)
          }
          return console.log(body)
        }
        if (sub === 'delete') {
          if (typeof values.task !== 'string') throw new UsageError('use train labels delete <agent> --task <key>', cmd)
          await client.annotateDelete({ agent, task: values.task })
          return console.log(`Deleted ${values.task}.`)
        }
        if (sub !== 'list') throw new UsageError(usage, cmd)
        const r = await client.annotateList(agent)
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        if (!r.tasks.length) return console.log(`${r.agent} has no label tasks. languid train labels import ${agent} --from <items.jsonl>`)
        for (const t of r.tasks) {
          console.log(`${t.key}  ${t.name}  ${t.answered} of ${t.count} answered`)
          for (const q of t.questions) {
            const n = (k: string) => (q.counts as Record<string, number>)[k] ?? 0
            const counts = q.kind === 'pick' ? `A ${n('a')} · B ${n('b')} · tie ${n('tie')}` : `pass ${n('pass')} · fail ${n('fail')}${q.allowNa ? ` · n/a ${n('na')}` : ''}`
            console.log(c.dim(`  ${q.title ?? q.text}: ${counts}${q.agreement ? ` · judge agreed ${q.agreement.agreed}/${q.agreement.of}` : ''}`))
          }
        }
        return
      }
      if (rest[0] === 'exclude') {
        // Stretches of the agent's history never trained on (eval trials that posted for real, or anything flagged).
        const agent = rest[1]
        if (!agent) throw new UsageError('use train exclude <agent> [--from <time> --to <time> [--note "…"]] [--clear]', cmd)
        const from = typeof values.from === 'string' ? values.from : undefined
        const to = typeof values.to === 'string' ? values.to : undefined
        const why = typeof values.note === 'string' ? values.note : undefined
        const r = await clientFromState(state, agent).trainExcluded({ agent, ...(values.clear ? { clear: true } : {}), ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}), ...(why ? { why } : {}) })
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        return console.log(r.says)
      }
      if (rest[0] === 'community') {
        // Train on the community suite (evals/ in the repo): its train split in the data, its held-out split in the gate.
        const [, agent, onOff] = rest
        if (!agent || (onOff !== undefined && onOff !== 'on' && onOff !== 'off')) throw new UsageError('use train community <agent> [on|off]', cmd)
        const r = await clientFromState(state, agent).trainSetCommunity({ agent, ...(onOff ? { on: onOff === 'on' } : {}) })
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        return console.log(r.says)
      }
      if (rest[0] === 'era') {
        // When the agent's replies to others were good (validation's known-good moments): read, set or clear it.
        const agent = rest[1]
        if (!agent) throw new UsageError('use train era <agent> [--until YYYY-MM-DD] [--from YYYY-MM-DD] [--clear]', cmd)
        const ce = clientFromState(state, agent)
        const from = typeof values.from === 'string' ? values.from : undefined
        const until = typeof values.until === 'string' ? values.until : undefined
        const r = values.clear ? await ce.trainSetGoodEra({ agent, from: '', until: '' }) : from !== undefined || until !== undefined ? await ce.trainSetGoodEra({ agent, ...(from !== undefined ? { from } : {}), ...(until !== undefined ? { until } : {}) }) : await ce.trainGoodEra(agent)
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        console.log(r.says)
        if (values.clear || from !== undefined || until !== undefined) console.log(c.dim(`languid train checks ${agent} validates again with it`))
        return
      }
      if (rest[0] === 'checks') {
        // The episode checks (src/episode-checks.ts), validated again now on what the agent really did.
        const agent = rest[1]
        if (!agent) throw new UsageError('use train checks <agent>', cmd)
        const cv = clientFromState(state, agent)
        const { job } = await cv.trainValidateChecks(agent)
        type Rewrites = { tried: number; made: number; same: number; failed: number; judged: number; caught: number; error?: string }
        const r = (await cv.trainWaitJob(job, (p) => console.error(c.dim(p)))) as { review?: string; goodEra?: string; goods?: string; checks: { name: string; agreement: number; good: [number, number]; bad: [number, number]; flagged: boolean; synthetic?: number; rewrites?: Rewrites }[]; samples?: { episode: string; step: string }[] }
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        const rw = (x?: Rewrites) => (x ? `; rewrites made ${x.made}/${x.tried}${x.same ? `, ${x.same} unchanged` : ''}${x.failed ? `, ${x.failed} failed${x.error ? ` (${x.error})` : ''}` : ''}, caught ${x.caught}/${x.judged}` : '')
        // The service words each check's validation (`says`), so "no good replies" never reads as 0%.
        for (const k of r.checks as (typeof r.checks[number] & { says?: string })[]) console.log(`${k.flagged ? c.red('flagged') : 'ok     '}  ${k.says && !k.good[1] ? '    ' : `${String(Math.round(k.agreement * 100)).padStart(3)}%`}  ${k.name}  ${c.dim(`${k.says ?? `good ${k.good[0]}/${k.good[1]}, bad caught ${k.bad[0]}/${k.bad[1]}`}${rw(k.rewrites)}`)}`)
        if (r.goods) console.log(c.dim(`good replies: ${r.goods}`))
        // The service words it: how many replies wait on the owner, and where.
        if (r.goodEra) console.log(c.dim(`good replies: ${r.goodEra}`))
        if (r.review) console.log(r.review)
        return
      }
      if (rest[0] === 'episodes' || rest[0] === 'cases') {
        // Episodes (src/episodes.ts): generate from the agent's threads, import hand-made cases, list, or export the training split.
        const [sub, agent] = rest.slice(1)
        if (!agent || !['generate', 'import', 'list', 'export', 'mark-bad', 'mark-silent'].includes(sub ?? '')) throw new UsageError('use train episodes generate|import|list|export <agent> [--channel colibri]… [--cases f.jsonl --context f.atif.json], or mark-bad|mark-silent <agent> <thread | episode> [--note "…"]', cmd)
        const c2 = clientFromState(state, agent)
        if (sub === 'mark-bad' || sub === 'mark-silent') {
          const ref = rest[3]
          if (!ref) throw new UsageError(`use train episodes ${sub} <agent> <thread | wake> [--note "…"]`, cmd)
          const r = await c2.trainMarkBad({ agent, ref, ...(values.note ? { note: values.note } : {}), ...(sub === 'mark-silent' ? { kind: 'silent' as const } : {}), ...((values.eval ?? values.standard) ? { eval: values.eval ?? values.standard } : {}) })
          return console.log(sub === 'mark-silent' ? `marked ${ref}: silence was right there (${r.marks} marked); languid train episodes generate ${agent} uses it` : `marked ${ref} bad (${r.marks} marked); languid train checks ${agent} validates again`)
        }
        if (sub === 'generate') {
          const started = await c2.trainPutEpisodes({ agent, mode: 'generate', ...(values.channel?.length ? { channels: values.channel } : {}) })
          // A job: progress as it reads the threads, then the counts.
          const r = (started.job ? await c2.trainWaitJob(started.job, (p) => console.error(c.dim(`reading ${p}`))) : started) as { count?: number; holdout?: number; kinds?: Record<string, number>; channels?: Record<string, number> }
          return console.log(r.count ? `${r.count} episodes, ${r.holdout} held out: ${Object.entries(r.kinds ?? {}).map(([k, n]) => `${n} ${k}`).join(', ')}${r.channels ? ` (${Object.entries(r.channels).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}` : 'no episodes: no wakes in its threads')
        }
        if (sub === 'import') {
          if (!values.cases || !values.context) throw new UsageError('use train episodes import <agent> --cases cases.jsonl --context context.atif.json', cmd)
          const r = await c2.trainPutEpisodes({ agent, mode: 'import', cases: fs.readFileSync(values.cases, 'utf8'), context: JSON.parse(fs.readFileSync(values.context, 'utf8')), label: path.basename(values.cases) })
          return console.log(`${r.count} episodes, all held out: ${Object.entries(r.kinds ?? {}).map(([k, n]) => `${n} ${k}`).join(', ')}`)
        }
        if (sub === 'export') {
          const r = await c2.trainGetEpisodes(agent, 'train')
          for (const e of r.episodes ?? []) process.stdout.write(JSON.stringify({ ...(e as object), context: r.contexts?.[(e as { context: string }).context] }) + '\n')
          if (!r.episodes?.length) console.error(c.dim('no episodes to train on: languid train episodes generate <agent>'))
          return
        }
        const r = await c2.trainGetEpisodes(agent)
        if (!r.sets.length) return console.log(c.dim('no episodes yet: languid train episodes generate <agent>'))
        for (const s of r.sets) console.log(`${s.key}  ${s.count} episodes, ${s.holdout} held out  ${c.dim(`${s.label} · ${s.createdAt.slice(0, 10)}`)}`)
        return
      }
      if (rest[0] === 'style') {
        // The agent's style profile (src/style-profile.ts): fitted on the service from the owner's file, kept private.
        const [sub, agent, file] = rest.slice(1)
        if (!agent || !['fit', 'score', 'show'].includes(sub ?? '')) throw new UsageError('use train style fit <agent> --from texts.jsonl [--label name], train style score <agent> <file>, or train style show <agent>', cmd)
        const cs = clientFromState(state, agent)
        const pct = (x: number) => `${Math.round(x * 100)}%`
        const said = (p: { fittedAt: string; reference: number; contrast: number; checks: number; batchChecks: number; validation: import('./client.ts').StyleValidation }) =>
          `${p.checks} checks a reply, ${p.batchChecks} a batch; fitted ${p.fittedAt.slice(0, 10)} on ${p.reference} of ${agent}'s texts against ${p.contrast} others\n` +
          c.dim(`held out: every check passes ${pct(p.validation.checksPass.reference)} of ${agent}'s texts and ${pct(p.validation.checksPass.contrast)} of the others; the score tells them apart ${pct(p.validation.auc)} of the time; batches pass ${pct(p.validation.batchPass.reference)} and ${pct(p.validation.batchPass.contrast)}`)
        if (sub === 'fit') {
          if (!values.from) throw new UsageError('use train style fit <agent> --from texts.jsonl (one {"text": …, "contrast": true?, "at": …} a line)', cmd)
          const r = await cs.trainFitStyle(agent, fs.readFileSync(values.from, 'utf8'), values.label?.[0] ?? path.basename(values.from))
          if (values.json) return console.log(JSON.stringify(r, null, 2))
          return console.log(said(r))
        }
        if (sub === 'show') {
          const r = await cs.trainScoreStyle(agent)
          if (values.json) return console.log(JSON.stringify(r, null, 2))
          return console.log(r.profile ? said(r.profile) : c.dim(`${agent} has no style profile: languid train style fit ${agent} --from texts.jsonl`))
        }
        if (!file) throw new UsageError('use train style score <agent> <file> (JSONL of {"text": …}, or one text a line)', cmd)
        const texts = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
          try {
            const v = JSON.parse(l)
            return typeof v?.text === 'string' ? v.text : typeof v === 'string' ? v : l
          } catch {
            return l
          }
        })
        const r = await cs.trainScoreStyle(agent, texts.slice(0, 500))
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        if (!r.profile) return console.log(c.dim(`${agent} has no style profile: languid train style fit ${agent} --from texts.jsonl`))
        for (const [i, x] of (r.replies ?? []).entries()) console.log(`${x.passed ? 'in style ' : c.red('off      ')} ${x.score.toFixed(2)}  ${texts[i].replace(/\s+/g, ' ').slice(0, 70)}${x.failed.length ? c.dim(`  (${x.failed.map((f) => f.feature).join(', ')})`) : ''}`)
        if (r.batch) console.log(`${r.batch.replies} texts: ${pct(r.batch.replyPass)} pass every check, mean score ${r.batch.meanScore.toFixed(2)}, batch checks ${r.batch.passed[0]}/${r.batch.passed[1]}${texts.length > 500 ? c.dim(` (the first 500 of ${texts.length})`) : ''}`)
        return
      }
      if (rest[0] === 'dataset') {
        // Training data from the agent's own history (src/train-dataset.ts), built on the service: its counts, and a
        // few examples described. A run started with History on the page trains on exactly this.
        const agent = rest[1]
        if (!agent) throw new UsageError('use train dataset <agent> [--json]', cmd)
        const cd = clientFromState(state, agent)
        const { job } = await cd.trainBuildDataset({ agent })
        const r = (await cd.trainWaitJob(job, (p) => console.error(c.dim(`reading ${p}`)))) as { stats: { threads: number; examples: number; turns: number; heldOut: number; tokens: number; excluded: Record<string, number> }; samples: unknown[] }
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        const s = r.stats
        console.log(`${s.examples} examples (${s.turns} turns) from ${s.threads} threads, about ${s.tokens.toLocaleString('en-US')} tokens; ${s.heldOut} turns held out`)
        console.log(c.dim(`left out: ${Object.entries(s.excluded).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing'}`))
        return
      }
      if (rest[0] !== 'work') throw new UsageError('use train work [once], train log, train evaluate, train episodes, train dataset <agent>, train sample <run> <case>…, or train data <run> [--sft | --pairs]', cmd)
      const { work } = await import('./train-worker.ts')
      return work(client, { once: rest[1] === 'once', log: (s) => console.log(s) })
    }
    case 'eval': {
      const sub = rest[0]
      if (sub === 'judge' && values.default) {
        // The installation's judge, for agents without their own.
        const spec = rest[1]
        if (spec && !spec.includes('/')) throw new UsageError('the judge is provider/model', cmd)
        updateState(state, (s) => {
          if (spec) s.evalJudge = spec
          else delete s.evalJudge
        })
        return console.log(spec ? `judge for agents without their own: ${spec}` : 'no installation judge')
      }
      if (sub === 'fix') {
        // The cheapest fix for some cases' checks: an instruction edit, tested, then proposed in the Inbox.
        const [name, ...keys] = rest.slice(1)
        if (!name || !keys.length) throw new UsageError('use eval fix <handle> <case>… [--budget 2] [--revert]', cmd)
        if (!(await serviceUp(state))) throw new UsageError('eval fix needs a running languid service', cmd)
        const client = clientFromState(state, name)
        const maxUsd = values.budget === undefined ? undefined : Number(values.budget)
        const started = await client.fix({ cases: keys, ...(maxUsd !== undefined ? { maxUsd } : {}), ...(values.revert ? { revert: true } : {}) })
        let r = await client.getFix(started.fix)
        while (r.running) {
          await new Promise((ok) => setTimeout(ok, 10_000))
          r = await client.getFix(started.fix)
        }
        if (r.error) throw new Error(`the fix failed: ${r.error}`)
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        for (const l of r.lines ?? []) console.log(`  ${r.kind === 'revert' ? '−' : '+'} ${l}`)
        const s = r.scores
        if (s) console.log(`held-out ${s.before.heldout.passed}/${s.before.heldout.trials} → ${s.after.heldout.passed}/${s.after.heldout.trials}  regression ${s.before.regression.passed}/${s.before.regression.trials} → ${s.after.regression.passed}/${s.after.regression.trials}`)
        console.log(r.status === 'proposed' ? `${c.bold('proposed')}: approve it in the Inbox` : `${c.bold(String(r.status))}${r.why ? `: ${r.why}` : ''}`)
        return
      }
      if (sub === 'sleep') {
        // The sleep-time pass, through the service as the owner.
        const name = rest[1]
        if (!name) throw new UsageError('use eval sleep <handle> [--since 24h] [--budget 0.50] | --undo <pass> | --nightly on|off', cmd)
        if (!(await serviceUp(state))) throw new UsageError('eval sleep needs a running languid service', cmd)
        const client = clientFromState(state, name)
        if (values.nightly !== undefined) {
          if (values.nightly !== 'on' && values.nightly !== 'off') throw new UsageError('--nightly is on or off', cmd)
          await client.sleep({ nightly: values.nightly === 'on' })
          return console.log(values.nightly === 'on' ? `the examiner reads ${name}'s conversations every night (10:00 UTC, up to $0.50 of your credit) and makes checks and training cases` : `no nightly examiner pass for ${name}`)
        }
        if (values.undo) {
          if (!rest[2]) throw new UsageError('use eval sleep <handle> --undo <pass>', cmd)
          const r = await client.sleep({ undo: rest[2] })
          return console.log(`undid pass ${r.pass}: removed ${r.removed} case${r.removed === 1 ? '' : 's'}`)
        }
        const since = values.since ?? '24h'
        const m = /^(\d+(?:\.\d+)?)(h|d)$/.exec(since)
        if (!m) throw new UsageError('--since is hours or days, like 24h or 7d', cmd)
        const hours = Number(m[1]) * (m[2] === 'd' ? 24 : 1)
        const maxUsd = values.budget === undefined ? undefined : Number(values.budget)
        const started = await client.sleep({ hours, ...(maxUsd !== undefined ? { maxUsd } : {}) })
        if (started.maxUsd !== undefined) console.error(c.dim(`Examiner on ${started.handle ?? name} · last ${since} · up to $${started.maxUsd.toFixed(2)} of your credit`))
        let r = await client.getSleep(started.pass)
        let said = ''
        while (r.running) {
          if (r.progress && r.progress !== said) console.error(c.dim((said = r.progress)))
          await new Promise((ok) => setTimeout(ok, 5000))
          r = await client.getSleep(started.pass)
        }
        if (r.error) throw new Error(`the sleep-time pass failed: ${r.error}`)
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        const added = r.added ?? { practice: [], tests: [], regressions: [] }
        const signals = Object.entries(r.signals ?? {}).filter(([, v]) => v.candidates).map(([k, v]) => `${k} ${v.confirmed}/${v.candidates}`).join(', ')
        console.log(`${c.bold(`pass ${r.pass}`)}  ${r.turns} turns  $${((r.costUsdMicros ?? 0) / 1e6).toFixed(3)}${r.stopped ? c.dim(`  (${r.stopped})`) : ''}`)
        console.log(`signals (confirmed/found): ${signals || 'none'}`)
        for (const k of r.items ?? []) console.log(`  ${k.kept ? c.green(k.via === 'replay' ? 'replayed' : 'kept    ') : c.dim('dropped ')} ${k.id}: ${k.description} ${c.dim(`(${k.why})`)}`)
        const training = added.training?.length ?? 0
        console.log(`added ${added.practice.length} practice, ${added.tests.length} held-out test and ${added.regressions.length} regression cases${training ? `, and ${training} training case${training === 1 ? '' : 's'} (Training, From bad replies)` : ''}. Undo: languid examiner undo ${name} ${r.pass}`)
        return
      }
      if (sub === 'results' && (values.since !== undefined || values.until !== undefined)) {
        // Every result between two times, with what its trial tried to send.
        const name = rest[1]
        if (!name) throw new UsageError('use eval results <handle> --since <iso> [--until <iso>] [--json]', cmd)
        const r = await clientFromState(state, name).evalListResults({ ...(values.since ? { since: values.since } : {}), ...(values.until ? { until: values.until } : {}) })
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        for (const x of r.results) {
          console.log(`${x.createdAt.slice(0, 19)}  ${x.ranOn}  ${x.model ?? ''}  trial ${x.trial ?? ''}  ${c.dim(x.run)}`)
          for (const s of x.sends) console.log(`    ${s.tool}${s.collection ? ` ${s.collection}` : ''}${s.reply?.parent ? ` → ${s.reply.parent}` : ''}: ${(s.text ?? '').replace(/\s+/g, ' ').slice(0, 100)}`)
        }
        for (const u of r.unread ?? []) console.log(c.yellow(`not read: ${u.space} (${u.repo}): ${u.reason}`))
        return console.log(c.dim(`${r.results.length} results, ${r.results.reduce((n, x) => n + x.sends.length, 0)} sends tried`))
      }
      if (sub === 'order') {
        // The grading judge asked again with graders and choices reordered (src/judge-order.ts): a job on the service.
        const [name, grader] = rest.slice(1)
        if (!name) throw new UsageError('use eval order <handle> [grader] [--replies 5] [--rounds 2] [--json]', cmd)
        if (!(await serviceUp(state))) throw new UsageError('eval order needs a running languid service', cmd)
        const n = (v: unknown) => (v === undefined ? undefined : Number(v))
        const r = await clientFromState(state, name).checkOrder({ ...(grader ? { grader } : {}), ...(values.replies !== undefined ? { replies: n(values.replies) } : {}), ...(values.rounds !== undefined ? { rounds: n(values.rounds) } : {}) }, (p) => console.error(c.dim(p)))
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        console.log(`${c.bold(r.judge)}  ${r.replies} replies × ${r.graders} graders  about $${r.costUsd}`)
        console.log(r.unstable ? c.red(r.line) : r.line)
        for (const q of r.byQuestion.filter((x) => x.flips)) console.log(`  ${q.flips}/${q.compared}  ${q.title ?? q.question.slice(0, 80)}${q.example ? c.dim(`  (${q.example.was} → ${q.example.now})`) : ''}`)
        if (r.unstable) process.exitCode = 1
        return
      }
      if (sub === 'review') {
        // A case or grader, saved (by key) or a draft (a file): what would make it grade wrongly, decided by the service.
        const [name, ref] = rest.slice(1)
        if (!name || !ref) throw new UsageError('use eval review <handle> <case | grader | file.json> [--grader] [--by owner|agent|holdout] [--rules-only] [--json]', cmd)
        if (values.by !== undefined && !['owner', 'agent', 'holdout'].includes(String(values.by))) throw new UsageError('--by is owner, agent or holdout', cmd)
        if (!(await serviceUp(state))) throw new UsageError('eval review needs a running languid service; for files alone, run: just eval-review <case.json | dir>', cmd)
        const file = fs.existsSync(ref) && fs.statSync(ref).isFile() ? ref : undefined
        const draft = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined
        const r = await clientFromState(state, name).reviewEval({
          ...(draft ? { draft } : values.grader ? { grader: ref } : { case: ref }),
          ...(values.by ? { by: values.by as 'owner' | 'agent' | 'holdout' } : {}),
          ...(values['rules-only'] ? { model: false } : {}),
        })
        if (values.json) return console.log(JSON.stringify(r, null, 2))
        const { reviewText } = await import('./eval-review.ts')
        console.log(reviewText(r))
        if (r.modelError) console.error(c.yellow(`the model pass didn't run: ${r.modelError}`))
        else if (r.model) console.error(c.dim(`rules, then ${r.model}`))
        if (r.findings.some((f) => f.level === 'problem')) process.exitCode = 1
        return
      }
      if (sub === 'examine' || sub === 'results') {
        // Through the service, as the owner: these work from any signed-in computer.
        const [name, ref] = rest.slice(1)
        if (!name || !ref) throw new UsageError(sub === 'examine' ? 'use eval examine <handle> <case>' : 'use eval results <handle> <run>', cmd)
        if (!(await serviceUp(state))) throw new UsageError(`eval ${sub} needs a running languid service`, cmd)
        const client = clientFromState(state, name)
        if (sub === 'results') return printRunResults(await client.runResults(ref), values.json)
        if (values.by !== undefined && values.by !== 'holdout' && values.by !== 'owner') throw new UsageError('--by is holdout or owner', cmd)
        const practice = values.practice === undefined ? undefined : Number(values.practice)
        const baseline = values.baseline === undefined ? undefined : Number(values.baseline)
        const done = await client.examineCase({ case: ref, ...(values.by ? { by: values.by as 'holdout' | 'owner' } : {}), ...(practice !== undefined ? { practice } : {}), ...(baseline !== undefined ? { baseline } : {}) }, (p) => console.error(c.dim(p)))
        if (values.json) console.log(JSON.stringify(done, null, 2))
        else {
          console.log(`${c.bold(done.source.case)}  ${done.source.note}  ${c.dim(`(examined with ${done.model})`)}`)
          for (const k of done.criteria) console.log(`  ${k.kept ? c.green('kept   ') : c.dim('dropped')} ${k.id}: ${k.description} ${c.dim(`(${k.why})`)}`)
          console.log(c.dim(`rewrite: ${done.rewrite.replace(/\s+/g, ' ').slice(0, 300)}`))
          console.log(`${done.practice.length} practice case${done.practice.length === 1 ? '' : 's'}${done.practice.length ? `, ${done.practice[0].rkey}…` : ''}`)
          for (const p of done.practice) console.log(c.dim(`  ${p.message.replace(/\s+/g, ' ').slice(0, 100)}`))
        }
        if (!done.run) return
        console.log(`baseline run ${done.run.split('/').pop()}; waiting for it (languid eval results ${name} ${done.run.split('/').pop()})`)
        for (;;) {
          const r = await client.runResults(done.run)
          if (r.run.status !== 'running') return printRunResults(r, values.json)
          await new Promise((ok) => setTimeout(ok, 10_000))
        }
      }
      const holdoutAdd = sub === 'holdout'
      if (holdoutAdd && rest[1] !== 'add') throw new UsageError('eval holdout add <handle> <case.json | dir>…', cmd)
      if ((sub === 'add' || holdoutAdd) && !state.owner) {
        // A signed-in computer: the service writes them, as the owner.
        const name = holdoutAdd ? rest[2] : rest[1]
        const files = rest.slice(holdoutAdd ? 3 : 2)
        if (!name) throw new UsageError('missing <handle>: its handle, like languid eval add heron.languid.ai case.json', cmd)
        if (!files.length) throw new UsageError('missing <case.json | dir>', cmd)
        if (!(await serviceUp(state))) throw new UsageError('eval add needs your languid service; sign in with: languid login', cmd)
        const cases = (await import('./evals.ts')).readCaseFiles(files)
        await clientFromState(state, name).putCases(cases, holdoutAdd ? 'holdout' : 'owner')
        for (const k of cases) console.log(`${k.rkey}${holdoutAdd ? c.dim('  (held out)') : ''}`)
        return
      }
      const entry = requireAgent(state, holdoutAdd ? rest[2] : rest[1], cmd)
      const args = rest.slice(holdoutAdd ? 3 : 2)
      const { SpaceRepo } = await import('./atproto/space.ts')
      const evals = await import('./evals.ts')
      // Evals are written as the owner (the authority of the agent's space, and a member of it); the
      // agent's session copies the agent into each trial's scratch space.
      const owner = await (await import('./manager.ts')).installationAuthority(state)
      if (owner.did !== entry.owner) throw new UsageError(`${entry.name} belongs to another owner; run its evals from its page on the service`, cmd)
      const agent = await (await import('./manager.ts')).agentSession(state, entry)
      const mine = new SpaceRepo(owner, entry.space)
      const readers = { owner, agent }
      const trials = Number(values.trials ?? 3)
      if (!Number.isInteger(trials) || trials < 1 || trials > 100) throw new UsageError('--trials must be 1 to 100', cmd)
      const concurrency = values.concurrency === undefined || values.concurrency === 'auto' ? 'auto' : Number(values.concurrency)
      if (concurrency !== 'auto' && (!Number.isInteger(concurrency) || concurrency < 1)) throw new UsageError('--concurrency must be a number of trials, or auto', cmd)
      const onLimit = (n: number, why: string) => console.log(c.dim(`  ${n} trial(s) at once (${oneLine(why, 80)})`))
      const report = (k: { rkey: string; author: string }, trial: number, o: any) => {
        const failed = o.checks.filter((x: any) => !x.advisory && x.verdict !== 'pass' && x.verdict !== 'skipped')
        const why = o.status !== 'completed' ? `${o.status}${o.error ? `: ${oneLine(o.error, 200)}` : ''}` : failed.map((x: any) => `${x.id} ${x.verdict}: ${x.reason ?? ''}`).join('; ')
        const who = k.author === 'owner' ? '' : c.dim(` (${k.author})`)
        console.log(`${o.passed ? c.green('PASS') : c.red('FAIL')}  ${k.author === 'holdout' ? c.dim('held-out case') : k.rkey}${who}  trial ${trial}/${trials}  ${Math.round(o.usage.durationMs / 1000)}s${o.score !== undefined ? `  score ${o.score}` : ''}${why && k.author !== 'holdout' ? `  ${c.dim(why)}` : ''}`)
      }
      const summary = (run: any) => {
        const s = run.summary
        const line = (label: string, x: any) => `${label}pass^${trials} ${x.passAll / 10}%  pass@${trials} ${x.passAny / 10}%  mean ${x.mean / 10}%  over ${x.cases} case(s)`
        console.log(`\n${line(`${run.target.model}: `, s)}`)
        if (run.holdout) console.log(line('held out: ', run.holdout))
      }

      if (sub === 'add' || holdoutAdd) {
        if (!args.length) throw new UsageError('missing <case.json | dir>', cmd)
        const repo = holdoutAdd ? new SpaceRepo(owner, await evals.openHoldout(owner, entry)) : mine
        for (const { rkey, value } of evals.readCaseFiles(args)) {
          const ref = await repo.put(NSID.evalCase, rkey, value)
          console.log(`${rkey}  ${c.dim(ref.cid)}${holdoutAdd ? c.dim('  (held out)') : ''}`)
        }
        return
      }
      if (sub === 'save') {
        const threadKey = args[0] ?? values.thread
        if (!threadKey) throw new UsageError('eval save <handle> <thread> [--at <message>] --note "…" [--bad] [--holdout]', cmd)
        const all = await new SpaceRepo(agent, entry.space).list()
        const thread = all.find((r) => r.collection === NSID.thread && r.rkey === threadKey)
        if (!thread) throw new UsageError(`${entry.name} has no thread ${threadKey}`, cmd)
        const blocks = new Map(all.filter((r) => r.collection === NSID.block).map((r) => [r.rkey, r.cid]))
        const saved = evals.caseFromThread(thread as any, all.filter((r) => r.collection === NSID.message) as any, blocks, { at: values.at, verdict: values.bad ? 'bad' : 'good', note: values.note, by: owner.did })
        const repo = values.holdout ? new SpaceRepo(owner, await evals.openHoldout(owner, entry)) : mine
        const ref = await repo.put(NSID.evalCase, saved.rkey, saved.value)
        console.log(`${saved.rkey}  ${saved.value.name}  ${c.dim(ref.cid)}${values.holdout ? c.dim('  (held out)') : ''}`)
        if (saved.changedBlocks.length) console.log(c.dim(`blocks changed since that reply, so it runs on their current values: ${saved.changedBlocks.join(', ')}`))
        return
      }
      if (sub === 'list') {
        const cases = await evals.agentCases(readers, entry, { holdout: true })
        for (const k of cases) console.log(`${k.rkey.padEnd(28)} ${k.value.name}${k.author === 'owner' ? '' : c.dim(`  (${k.author === 'agent' ? 'written by the agent' : 'held out'})`)}`)
        const runs = (await evals.runsOf(readers, entry)).runs.slice(0, 10).reverse()
        if (runs.length) console.log(c.dim('\nrecent runs:'))
        for (const r of runs) {
          const v = r.value as any
          const s = v.summary
          const by = r.by === 'agent' ? c.dim(' (by the agent)') : ''
          console.log(`${r.rkey}  ${v.createdAt.slice(0, 16)}  ${v.target.model}  ${v.gate ? 'gate ' : ''}${v.status}${s ? `  pass^${v.trials} ${s.passAll / 10}%  over ${s.cases} case(s)` : ''}${v.holdout ? `  held out ${v.holdout.passAll / 10}%` : ''}${v.gate && s ? (s.passed ? c.green('  passed') : c.red('  failed')) : ''}${by}`)
        }
        return
      }
      if (sub === 'show') {
        const key = args[0]
        if (!key) throw new UsageError('eval show <handle> <run>', cmd)
        const all = await evals.runsOf(readers, entry)
        const run = all.runs.find((r) => r.rkey === key)
        if (!run) throw new UsageError(`no run ${key}`, cmd)
        const v = run.value
        console.log(`${v.target.model}  ${v.status}  ${v.trials} trial(s) per case  ${c.dim(v.target.version)}`)
        if (v.changes) console.log(c.dim(`with changes: ${[v.changes.systemPrompt !== undefined ? 'system prompt' : '', ...(v.changes.blocks ?? []).map((b: any) => `block ${b.label}`)].filter(Boolean).join(', ')}`))
        const results = all.results.filter((r) => r.value.run === run.uri).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
        for (const r of results) {
          const o = r.value
          report({ rkey: o.case.uri.split('/').pop(), author: evals.authorOfRef(o.case, entry) }, o.trial, o)
        }
        if (v.summary) summary(v)
        return
      }
      if (sub === 'judge') {
        // provider/model, agent:<name> (another of your agents, src/llm-judge.ts), or "default" to clear it. --grading
        // sets who grades live replies instead of who judges trials.
        const spec = args[0]
        const field = values.grading ? 'gradeJudge' : 'judge'
        const config = await new SpaceRepo(agent, entry.space).get(NSID.agentConfig, 'self')
        if (!config) throw new Error(`${entry.name} has no config`)
        if (!spec) {
          const own = config.value as import('./evals.ts').JudgeConfig & { evals?: { gradeJudge?: string } }
          const j = evals.resolveJudge(state, own, { underTest: `${own.provider}/${own.model}` })
          const from: Record<import('./evals.ts').JudgeSource, string> = { run: '', agent: '', host: ' (the installation\'s default)', decision: ' (the service\'s decision model)', own: ' (the agent\'s own model)' }
          console.log(`trials:  ${j ? `${j.spec}${from[j.source]}` : 'none: set one with languid eval judge <handle> <provider/model | agent:name>, or for every agent with --default'}`)
          return console.log(`grading: ${own.evals?.gradeJudge ?? 'the decision model (default)'}`)
        }
        const { agentJudgeName } = await import('./llm-judge.ts')
        const other = agentJudgeName(spec)
        if (spec !== 'default' && !spec.includes('/') && !other) throw new UsageError('the judge is provider/model, agent:<name> or default', cmd)
        if (other === entry.name) throw new UsageError(`${entry.name} can't judge itself: pick another agent or a model`, cmd)
        if (other && state.agents[other]?.owner !== entry.owner) throw new UsageError(`no agent of yours named ${other}`, cmd)
        const { [field]: _old, ...rest } = ((config.value as any).evals ?? {}) as Record<string, unknown>
        const value = { ...(config.value as any), evals: spec === 'default' ? rest : { ...rest, [field]: spec }, updatedAt: new Date().toISOString() }
        await new SpaceRepo(agent, entry.space).put(NSID.agentConfig, 'self', value)
        return console.log(`${entry.name}'s ${values.grading ? 'grading judge' : 'judge'}: ${spec === 'default' ? 'the default' : spec}`)
      }
      if (sub === 'export') {
        const lines = await evals.corpus(readers, entry, { run: values.run, since: values.since, pairs: values.pairs, holdout: values.holdout })
        for (const l of lines) process.stdout.write(JSON.stringify(l) + '\n')
        if (!lines.length) console.error(c.dim('no trials to export'))
        return
      }
      // Your own servers (a Tinker checkpoint, say) live on the service with your key: run there, not here.
      if (sub === 'run' && values.model && (await import('./custom-endpoints.ts')).isCustomProvider(values.model)) {
        if (values.suite) throw new UsageError('--suite runs here, and your own servers are on the service: run a suite on a model this computer can call', cmd)
        if (!(await serviceUp(state))) throw new UsageError('your own servers run on the service, and it isn\'t running', cmd)
        const client = clientFromState(state, entry.name)
        const picked = await evals.agentCases(readers, entry, { only: args })
        if (!picked.length) throw new UsageError(`${entry.name} has no cases to run`, cmd)
        for (const by of ['owner', 'agent'] as const) {
          const keys = picked.filter((k) => k.author === by).map((k) => k.rkey)
          for (let i = 0; i < keys.length; i += 200) {
            const run = await client.runCases({ cases: keys.slice(i, i + 200), by, trials, model: values.model, ...(values.judge ? { judge: values.judge } : {}) })
            console.log(`${by === 'owner' ? 'your' : 'the agent\'s'} cases: ${run}`)
            console.log(c.dim(`  results: languid eval results ${entry.name} ${run.split('/').pop()}`))
          }
        }
        return
      }
      const models = await (await import('./models.ts')).createModels()
      const actors = { authority: owner, agent, writer: owner }
      if (sub === 'gate') {
        const cases = await evals.gateCases(readers, entry)
        const out = await evals.evalAgent(state, entry, cases, actors, { models, trials, model: values.model, judge: values.judge, gate: true, onTrial: report, concurrency, onLimit })
        summary(out.run)
        console.log(out.run.summary.passed ? c.green('gate passed') : c.red('gate failed'))
        console.log(c.dim(out.uri))
        if (!out.run.summary.passed) process.exitCode = 1
        return
      }
      if (sub !== 'run') throw new UsageError('eval add, save, run, gate, list, show, judge, export or holdout add', cmd)
      let cases
      let suite
      if (values.suite) {
        const s = await evals.suiteCases(values.suite, state.pds)
        cases = args.length ? s.cases.filter((k) => args.includes(k.rkey)) : s.cases
        suite = { uri: s.suite.uri, cid: s.suite.cid }
      } else cases = await evals.agentCases(readers, entry, { only: args })
      const out = await evals.evalAgent(state, entry, cases, actors, { models, trials, model: values.model, judge: values.judge, trustSuite: values.trust, suite, onTrial: report, concurrency, onLimit })
      summary(out.run)
      console.log(c.dim(out.uri))
      if (out.run.status !== 'completed' || out.run.summary.passAll < 1000) process.exitCode = 1
      return
    }

    case 'import': {
      // Transcripts from another tool (src/import-cli.ts): uploaded in chunks, then the service's job writes them.
      if (!(await serviceUp(state))) throw new UsageError('import needs a running languid service (languid login)', cmd)
      const { bringsText, countTranscripts, dryRunTranscripts, isSource, JOB_BYTES, leftOut, localTranscripts, NothingHere, readFrom, sizeText, statusLine, stripRulesFor, unitOf, uploadTranscripts } = await import('./import-cli.ts')
      const [source] = rest
      // languid import <source> [path] [handle], or --agent <handle>: a positional that is one of your agents (and no
      // file or folder) is the agent.
      let where: string | undefined = rest[1]
      let agentArg = values.agent ?? rest[2]
      if (!agentArg && where && source !== 'status' && source !== 'cancel' && source !== 'sync' && !fs.existsSync(where) && (await ownerAgentNamed(state, where))) {
        agentArg = where
        where = undefined
      }
      if (source === 'cancel') {
        // One the runner has (src/import-background.ts): it stops, and so do its jobs on Languid.
        if (where) {
          const bg = await import('./import-background.ts')
          const local = await bg.cancelLocalImport(where, (agent) => clientFromState(state, agent))
          if (local) return console.log(local.status === 'cancelled' ? `cancelled import ${local.id}` : `import ${local.id} had already ended (${local.status})`)
        }
        // Stops it on Languid: its uploads go, what it wrote stays.
        const r = await clientFromState(state, values.agent ?? '').cancelImport(where)
        return console.log(r.status === 'cancelled' ? `cancelled import ${r.job}` : `import ${r.job} had already ended (${r.status})`)
      }
      if (source === 'status') {
        const client = clientFromState(state, values.agent ?? '')
        const bg = await import('./import-background.ts')
        if (where) {
          const local = bg.loadLocalImport(where)
          if (local) return console.log(bg.localStatusLine(local))
          return console.log(statusLine(await client.getImport(where)))
        }
        // What this computer's runner has going or did lately, then Languid's jobs.
        const mine = bg.listLocalImports().filter((r) => r.status === 'queued' || r.status === 'running' || Date.now() - Date.parse(r.endedAt ?? r.updatedAt) < 24 * 3600_000)
        if (mine.length) console.log(c.dim(`On this computer${bg.importRunner() ? '' : ' (the runner is not running: they go on when it starts)'}:`))
        for (const r of mine) console.log(`${c.cyan(r.id)}  ${r.source} into ${r.handle}  ${bg.localStatusLine(r)}`)
        const list = await client.listImports()
        if (mine.length && list.length) console.log(c.dim('On Languid:'))
        if (!list.length) return console.log(c.dim(mine.length ? 'no jobs on Languid yet' : 'no imports yet'))
        // Agents by handle (a self agent's name, such as cameron-stream, is only a key).
        const handles = new Map((await fetchOwnerAgentHandles(state)).map((a) => [a.name, a.handle]))
        for (const j of list) console.log(`${c.cyan(j.id)}  ${j.source} into ${handles.get(j.agent) ?? j.agent}  ${statusLine(j)}`)
        return
      }
      if (source === 'sync') {
        // Which tools sync into which agents (src/import-sync.ts): the service holds them and says each in words.
        const [, action = 'list', tool, who] = rest
        const owner = clientFromState(state, '')
        const runnerHint = () => {
          if (!registrations(state).length) console.log(c.dim('Syncs run on a computer with the runner: languid computer setup'))
        }
        if (action === 'list') {
          const { syncs } = await owner.listImportSync()
          if (!syncs.length) return console.log(c.dim('No syncs on. Turn one on: languid import <tool> <agent> --sync'))
          for (const s of syncs) console.log(s.text)
          return runnerHint()
        }
        if (action === 'off') {
          const { syncs } = await owner.listImportSync()
          const which = syncs.filter((s) => (!tool || s.source === tool) && (!who || s.handle === who || s.agent === who))
          if (!which.length) return console.log(c.dim(syncs.length ? 'No sync like that is on' : 'No syncs on'))
          for (const s of which) {
            await clientFromState(state, s.agent).setImportSync(s.source, false)
            console.log(`Off: ${s.text}`)
          }
          return
        }
        if (action === 'on' && isSource(tool)) {
          const agent = await agentName(state, who ?? values.agent, cmd, true)
          const { syncs } = await clientFromState(state, agent).setImportSync(tool, true)
          const s = syncs.find((x) => x.source === tool)
          if (s) console.log(`On: ${s.text}`)
          return runnerHint()
        }
        throw new UsageError('use import sync [list], import sync on <tool> <handle>, or import sync off [tool] [handle]', cmd)
      }
      if (!isSource(source)) throw new UsageError('use import <chatgpt|claude-code|codex|opencode|pi|hermes|letta|letta-code|atif> [path] --agent <handle>', cmd)
      const agent = await agentName(state, agentArg, cmd, true)
      // A whole Letta agent: by its ID through Letta's API, or an export folder it made (memory and archive too).
      if (source === 'letta' && where && (/^agent-[0-9a-f-]+$/.test(where) || fs.existsSync(path.join(where, 'manifest.json')))) {
        return importLettaAgent(state, agent, { ...(/^agent-/.test(where) && !fs.existsSync(where) ? { lettaId: where } : { folder: where }), restart: values.restart === true, dryRun: values['dry-run'] === true })
      }
      // Anything else for letta is a messages.jsonl: say what it takes when that isn't what was given.
      if (source === 'letta' && (!where || !fs.existsSync(where))) {
        throw new UsageError(`${where ? `${where} isn't a Letta agent ID or a file here. ` : ''}Give the Letta agent's ID (agent-…, in Letta's agent settings): languid import letta agent-… ${agentArg ?? '<handle>'}. For a Letta server you run, set LETTA_BASE_URL (like http://localhost:8283). For Letta Code's conversations on this computer: languid import letta-code`, cmd)
      }
      // Letta Code: an agent's ID brings its memory folder (memfs) and its conversations; a memory folder brings only
      // the memory; with neither, the one agent's memory when this computer has one (src/letta-memfs.ts).
      let lettaAgent: string | undefined
      if (source === 'letta-code') {
        const m = await import('./letta-memfs.ts')
        let memory: string | undefined
        let id: string | undefined
        let memoryOnly = false
        if (m.isLettaAgentId(where) && !fs.existsSync(where)) {
          id = lettaAgent = where
          where = undefined
          memory = m.memfsOf(id)
          if (!memory) console.log(c.dim(`No Letta Code memory folder for ${id} on this computer; importing its conversations`))
        } else if (where && fs.existsSync(where) && (path.basename(path.resolve(where)) === 'memory' || fs.existsSync(path.join(where, 'system')))) {
          memory = where
          memoryOnly = true
          const up = path.basename(path.dirname(path.resolve(where)))
          if (m.isLettaAgentId(up)) id = up
        } else if (!where) {
          const all = m.memfsAgents()
          if (all.length === 1) {
            memory = all[0].dir
            id = all[0].id
          } else if (all.length > 1) {
            const shown = all.slice(0, 5).map((a) => `  ${a.id}${a.name ? `  ${a.name}` : ''}`).join('\n')
            console.log(`Letta Code keeps memory for each agent: ${all.length.toLocaleString('en-US')} on this computer, most recent first:\n${shown}\nBring one's memory and conversations: languid import letta-code <agent id> ${agentArg ?? '<handle>'}`)
          }
        }
        if (memory) await importLettaMemory(state, agent, memory, { ...(id ? { id } : {}), dryRun: values['dry-run'] === true })
        if (memoryOnly) return
      }
      let since: number | undefined
      if (values.since !== undefined) {
        since = Date.parse(values.since)
        if (!Number.isFinite(since)) throw new UsageError('--since takes a date, like 2026-01-31', cmd)
      }
      const client = clientFromState(state, agent)
      const filters = { ...(since !== undefined ? { since } : {}), ...(values.project ? { project: values.project } : {}), ...(lettaAgent ? { lettaAgent } : {}) }
      if (values.sync) {
        // From now on, its new conversations come as they finish (src/import-sync.ts); this import brings the rest.
        if (values['dry-run']) throw new UsageError('--sync turns a sync on; leave out --dry-run', cmd)
        const { syncs } = await client.setImportSync(source, true)
        const s = syncs.find((x) => x.source === source)
        if (s) console.log(`Sync on: ${s.text}${registrations(state).length ? '' : ' (on a computer with the runner: languid computer setup)'}. Turn it off: languid import sync off ${source}`)
      }
      const p = progress()
      const { sourceName } = await import('./import/types.ts')
      const tool = sourceName(source)
      const handle = (await fetchOwnerAgentHandles(state)).find((a) => a.name === agent)?.handle ?? agent
      if (!values['dry-run'] && !values['no-wait']) {
        // One routine (src/import-background.ts), run by this computer's runner when one is running, else here.
        const bg = await import('./import-background.ts')
        const web = (getEnv('LANGUID_SERVER') ?? state.server?.url ?? '').replace(/\/$/, '')
        const spec = { source, ...(where ? { where: fs.existsSync(where) ? path.resolve(where) : where } : {}), agent, handle, filters, ...(web ? { web } : {}) }
        if (!values.foreground && bg.importRunner()) {
          const req = bg.queueImport(spec)
          console.log(`This computer's runner is importing it in the background (${c.cyan(req.id)}): closing this terminal doesn't stop it.`)
          if (values.detach) return console.log(c.dim(`follow it with: languid import status ${req.id}`))
          // Ctrl-C lets go of it here; the runner goes on.
          const ac = new AbortController()
          const letGo = () => ac.abort()
          process.once('SIGINT', letGo)
          let r
          try {
            r = await bg.followImport(req.id, p, { signal: ac.signal })
          } finally {
            process.off('SIGINT', letGo)
            p.done()
          }
          if (!r) return console.log(c.dim(`It goes on in the background. Follow it with: languid import status ${req.id}`))
          if (r.status === 'cancelled') return console.log(`import ${req.id} was cancelled`)
          if (r.status === 'failed') throw new Error(r.error ?? 'the import failed')
          return
        }
        if (process.stdout.isTTY && !registrations(state).length) p.line(c.dim('Tip: with the runner set up (languid computer setup), an import keeps going after you close the terminal.'))
        const out = await bg.runImport(client, spec, p)
        p.done()
        if (!out.ok) throw new Error(out.error)
        return
      }
      p.step(`finding ${tool} conversations`)
      let total: number
      try {
        total = await countTranscripts(localTranscripts(source, where, filters))
      } catch (e) {
        // The tool's usual place has nothing: a fact, not a failure.
        if (!(e instanceof NothingHere)) throw e
        total = 0
      }
      const filtered = filters.since !== undefined || !!filters.project
      if (!total) {
        p.done()
        if (!where && !filtered) return console.log(`No ${tool} conversations on this computer`)
        throw new Error(`no ${tool} conversations ${where ? 'there' : 'on this computer'}${filtered ? ' that match' : ''}`)
      }
      const n = (x: number) => x.toLocaleString('en-US')
      const many = (x: number, one: string, more = `${one}s`) => `${n(x)} ${x === 1 ? one : more}`
      const upTo = (k: number) => (k <= total ? `${n(k)} of ${n(total)}` : n(k))
      // What one of them is (OpenCode reads one database: sessions in it), and where they are.
      const from = readFrom(source, where)
      const unit = unitOf(source, { db: from.db })
      const units = (k: number) => (k === 1 ? unit.one : unit.many)
      const found = `${many(total, unit.one.startsWith(tool) ? unit.one : `${tool} ${unit.one}`, unit.many.startsWith(tool) ? unit.many : `${tool} ${unit.many}`)}${from.where ? ` in ${from.where}` : ''}`
      // What the service never reads is left out before upload (src/import/strip.ts); its rules, its say.
      const rules = await stripRulesFor(client, source)
      const sizes = (sent: number, raw: number) => `${sizeText(sent)} to send of ${sizeText(raw)} on disk`
      if (values['dry-run']) {
        // Read here with the service's own adapters and counts: a dry run uploads nothing.
        p.line(`Checking ${found} on this computer (dry run: nothing is uploaded)`)
        const d = await dryRunTranscripts(source, localTranscripts(source, where, filters), (r) => p.step(`reading: ${upTo(r.transcripts + r.errors.length)} ${units(total)} (${sizes(r.bytes, r.raw)})`), rules)
        p.done()
        console.log(`${handle} would get ${bringsText(d)} (${many(d.transcripts, unit.one, unit.many)}, ${sizes(d.bytes, d.raw)})`)
        // What the agent has already, asked by conversation id (an older service doesn't say).
        if (d.conversations.length) {
          const have = await client.checkImport({ source, sessions: d.conversations }).catch((e: unknown) => {
            if (e instanceof XrpcError && (e.status === 404 || e.status === 400 || e.status === 501)) return undefined
            throw e
          })
          if (have) {
            const parts = [have.imported ? `${n(have.imported)} already imported` : '', have.partial ? `${n(have.partial)} partly imported (a run completes them)` : '', `${n(have.new)} new`].filter(Boolean)
            console.log(`${many(have.conversations, 'conversation')}: ${parts.join(', ')}`)
          }
        }
        if (d.errors.length) console.log(`${many(d.errors.length, 'file')} couldn't be read:`)
        for (const e of d.errors.slice(0, 10)) console.log(c.dim(`  ${e.transcript}: ${e.error}`))
        const left = Object.entries(d.skipped)
        if (left.length) console.log(c.dim(`left out: ${left.map(([key, v]) => leftOut(v, key)).join(', ')}`))
        return
      }
      p.line(`Importing ${found} into ${handle}'s private history`)
      if (values['no-wait']) {
        // One job, left to run: only when it fits in one.
        const up = await uploadTranscripts(client, source, localTranscripts(source, where, filters), { maxBytes: JOB_BYTES, ...(rules ? { rules } : {}), progress: (k, bytes, raw) => p.step(`uploading: ${upTo(k)} ${units(total)} (${sizes(bytes, raw)})`) })
        p.line(`uploaded ${many(up.transcripts, unit.one, unit.many)} (${sizes(up.bytes, up.raw)}); job ${c.cyan(up.job)}`)
        if (!up.done) console.log(c.dim(`that's as much as one import holds at a time; run it again without --no-wait for the rest`))
        return console.log(c.dim(`follow it with: languid import status ${up.job}`))
      }
      return
    }

    case 'thread': {
      const [action, name, thread] = rest
      if (action === 'list') {
        if (!(await serviceUp(state))) throw new UsageError('thread list needs a running languid service', cmd)
        const agent = await agentName(state, name, cmd, true)
        const threads = await clientFromState(state, agent).listThreads()
        if (values.json) return console.log(JSON.stringify(threads, null, 2))
        if (!threads.length) return console.log(c.dim(`${agent} has no threads yet`))
        const limit = values.limit ? Number(values.limit) : 20
        if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit takes a whole number above 0', cmd)
        const { sourceName } = await import('./import/types.ts')
        const shown = values.source ? threads.filter((t) => t.imported === values.source) : threads
        for (const t of shown.slice(0, limit)) {
          console.log(`${c.cyan(t.rkey)}  ${c.dim(t.updatedAt.slice(0, 16).replace('T', ' '))}  ${c.dim(`${t.messages} msg`.padStart(7))}  ${t.imported ? c.dim(`[${sourceName(t.imported)}] `) : ''}${t.name.replace(/\s+/g, ' ').slice(0, 80)}`)
        }
        const imported = threads.filter((t) => t.imported).length
        const n = (x: number) => x.toLocaleString('en-US')
        console.log(c.dim(`${n(shown.length)} thread${shown.length === 1 ? '' : 's'}${!values.source && imported ? `, ${n(imported)} imported (--source claude-code etc. lists only those)` : ''}${shown.length > limit ? `; ${n(shown.length - limit)} older; --limit ${shown.length} shows all` : ''}`))
        return
      }
      if (action === 'mark-good' || action === 'unmark') {
        if (!name || !thread) throw new UsageError(`use thread ${action} <handle> <thread>`, cmd)
        if (!(await serviceUp(state))) throw new UsageError(`thread ${action} needs a running languid service`, cmd)
        const client = clientFromState(state, await agentName(state, name, cmd, true))
        let status = await client.threadMark(thread)
        if (action === 'mark-good') {
          if (!status.message) throw new UsageError('This thread has no completed reply yet.', cmd)
          status = await client.threadMark(thread, { good: true, message: status.message, note: values.note })
        } else if (status.through) status = await client.threadMark(thread, { good: false, through: status.through })
        return console.log(values.json ? JSON.stringify(status) : status.marked ? `Marked ${thread} as good through ${status.through}.` : `${thread} has no mark.`)
      }
      if (action !== 'export' || !name || !thread) throw new UsageError(action === 'export' ? 'use thread export <handle> <thread>' : 'use thread list, mark-good, unmark or export', cmd)
      if (values.format !== undefined && values.format !== 'atif') throw new UsageError('the only format is atif', cmd)
      if (!(await serviceUp(state))) throw new UsageError('thread export needs a running languid service', cmd)
      return console.log(JSON.stringify(await clientFromState(state, await agentName(state, name, cmd, true)).exportTrajectory(thread), null, 2))
    }

    case 'records': {
      const entry = requireAgent(state, rest[0], cmd)
      const session = await (await import('./manager.ts')).agentSession(state, entry)
      const collection = rest[1]
      let records: { collection: string; rkey: string; value: any }[]
      if (values.public) {
        records = []
        const desc = await session.call('com.atproto.repo.describeRepo', { params: { repo: session.did } })
        for (const col of collection ? [collection] : desc.collections) {
          const page = await session.call('com.atproto.repo.listRecords', { params: { repo: session.did, collection: col, limit: 100 } })
          for (const r of page.records) records.push({ collection: col, rkey: r.uri.split('/').pop(), value: r.value })
        }
      } else {
        records = await new SpaceRepo(session, entry.space).list(collection)
      }
      if (values.json) return console.log(JSON.stringify(records, null, 2))
      console.log(c.dim(values.public ? `public repo of ${session.did}` : `${entry.space}  repo ${session.did}`))
      const groups = new Map<string, typeof records>()
      for (const r of records) groups.set(r.collection, [...(groups.get(r.collection) ?? []), r])
      for (const [col, rs] of [...groups].sort()) {
        console.log(`\n${c.bold(col)} ${c.dim(`(${rs.length})`)}`)
        for (const r of rs) console.log(`  ${c.cyan(r.rkey)}  ${summarize(col, r.value)}`)
      }
      return
    }

    case 'blocks': {
      let blocks: Block[]
      // Signed in from another computer: the service reads them; on the service's host, the PDS.
      if (!state.owner && (await serviceUp(state))) {
        blocks = (await clientFromState(state, await agentName(state, rest[0], cmd, true)).describe()).blocks
      } else {
        const entry = requireAgent(state, rest[0], cmd)
        const session = await (await import('./manager.ts')).agentSession(state, entry)
        blocks = (await new SpaceRepo(session, entry.space).list(NSID.block)).map((r) => r.value as Block)
      }
      if (values.json) return console.log(JSON.stringify(blocks, null, 2))
      for (const b of blocks) {
        console.log(`${c.bold(b.label)} ${c.dim(`${b.pinned ? 'pinned' : 'unpinned'} · ${b.value.length}/${b.limit} · ${b.description}`)}`)
        console.log(b.value || c.dim('(empty)'))
        console.log()
      }
      return
    }

    default:
      throw new UnknownCommand(cmd)
  }
}

/** `languid connect` and `languid disconnect`: the owner's model connections on the service (src/connect.ts). */
async function connectCommand(state: ReturnType<typeof loadState>, cmd: string, rest: string[], values: ServerFlags = {}) {
  const { url, token } = activeServer(state)
  if (!url || !token) throw new Error('not signed in; run: languid login')
  const client = clientFromState(state, '')
  if (!rest[0]) {
    if (cmd === 'disconnect') throw new UsageError(`which one? ${CONNECTION_IDS.join(', ')}, or server <name>`, cmd)
    const { connections, servers } = await client.listConnectionsAndServers()
    for (const conn of connections) console.log(`${conn.status === 'connected' ? c.green('●') : c.dim('○')} ${connectionLine(conn)}  ${c.dim(`languid connect ${conn.id}`)}`)
    for (const s of servers) console.log(`${c.green('●')} ${serverLine(s)}  ${c.dim(`languid connect server ${quoteArg(s.name)}`)}`)
    if (!servers.length) console.log(`${c.dim('○')} Your own server: none  ${c.dim('languid connect server <name> --url <address>')}`)
    return console.log(c.dim(`Your agents use these, whichever computer they work on. Also on ${new URL('/settings/models', url)}`))
  }
  if (['server', 'own', 'custom'].includes(rest[0].toLowerCase())) return serverCommand(client, cmd, rest.slice(1), values)
  const id = connectionId(rest[0])
  if (!id) throw new UsageError(`unknown account "${rest[0]}"; use one of ${CONNECTION_IDS.join(', ')}`, cmd)
  if (cmd === 'disconnect') {
    const conn = await client.removeConnection(id)
    return console.log(connectionLine(conn))
  }
  const current = (await client.listConnections()).find((x) => x.id === id)!
  if (current.kind === 'device') {
    if (current.status === 'connected') console.log(c.dim(`${current.name} is connected; signing in again replaces it.`))
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    try {
      const conn = await connectDevice(client, id, (code, page) => {
        console.log(`Open ${c.cyan(page)} and enter this code:\n\n  ${c.bold(code)}\n`)
        console.log(c.dim('Waiting for you to approve it (up to 15 minutes; Ctrl-C cancels)…'))
      }, { signal: controller.signal })
      if (conn.status === 'connected') return console.log(c.green(`Connected ${conn.name}.`) + c.dim(` Pick one of its models with: languid agent model <handle> <provider/id>`))
      if (conn.status === 'error') {
        process.exitCode = 1
        return console.log(c.red(`${conn.name} didn't connect.`) + (id === 'chatgpt' ? ' The code may have expired, or device-code sign-in is off in ChatGPT\'s security settings.' : ' The code may have expired, or the sign-in was declined.'))
      }
      process.exitCode = 1
      return console.log(c.dim(`Cancelled; ${conn.name} is not connected.`))
    } finally {
      process.off('SIGINT', stop)
    }
  }
  let key: string
  if (process.stdin.isTTY) {
    console.log(`Create a key at ${c.cyan(KEY_PAGES[id]!)}, then paste it here. It's sent to Languid only, and isn't shown.`)
    key = await readSecret(`${current.name} API key: `)
  } else key = await readStdin()
  if (!key.trim()) throw new UsageError('no key given', cmd)
  const conn = await client.setConnectionKey(id, key.trim())
  console.log(c.green(`Connected ${conn.name}`) + c.dim(conn.hint ? ` with the key ending ${conn.hint}.` : '.'))
}

type ServerFlags = { url?: string; format?: string; 'no-key'?: boolean; models?: string; bearer?: boolean; 'x-api-key'?: boolean; 'new-key'?: boolean; context?: string; 'max-tokens'?: string; thinking?: boolean; 'no-thinking'?: boolean; images?: boolean; 'no-images'?: boolean }

const quoteArg = (s: string) => (/^[\w.-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`)

/** `languid connect server` and `languid disconnect server`: the owner's own Anthropic- or OpenAI-compatible servers (src/custom-endpoints.ts). */
async function serverCommand(client: LanguidClient, cmd: string, rest: string[], v: ServerFlags) {
  const name = rest.join(' ').trim()
  if (!name) throw new UsageError(cmd === 'disconnect' ? 'which server? languid disconnect server <name>' : 'give the server a name: languid connect server <name> --url <address>', cmd)
  const { servers } = await client.listConnectionsAndServers()
  const existing = servers.find((s) => s.id === name.toLowerCase() || s.name.toLowerCase() === name.toLowerCase())
  if (cmd === 'disconnect') {
    if (!existing) throw new UsageError(`no server named ${name}`, cmd)
    await client.removeServer(existing.id)
    return console.log(`Removed ${existing.name}. Its key stays valid on the server itself.`)
  }
  if (!existing && !v.url) throw new UsageError('give the server\'s address with --url, such as --url https://models.example.com', cmd)
  if (v.bearer && v['x-api-key']) throw new UsageError('pick one of --bearer and --x-api-key', cmd)
  const format = v.format === undefined ? undefined : v.format.toLowerCase()
  if (format !== undefined && format !== 'openai' && format !== 'anthropic') throw new UsageError('--format is openai or anthropic', cmd)
  const toggle = (on?: boolean, off?: boolean) => (on && off ? undefined : on ? true : off ? false : undefined)
  let key = ''
  if (v['no-key'] && v['new-key']) throw new UsageError('pick one of --no-key and --new-key', cmd)
  if (!v['no-key'] && (!existing || v['new-key'])) {
    if (process.stdin.isTTY) {
      console.log("Paste the server's API key. It's sent to Languid only, and isn't shown.")
      key = await readSecret('API key: ')
    } else key = await readStdin()
    if (!key.trim()) throw new UsageError('no key given', cmd)
  }
  console.log(c.dim('Sending the server a test message…'))
  const saved = await client.saveServer({
    ...(existing ? { server: existing.id } : { name }),
    ...(v.url ? { baseUrl: v.url } : {}),
    ...(format ? { format } : {}),
    ...(key.trim() ? { key: key.trim() } : {}),
    ...(v.bearer ? { auth: 'bearer' } : v['x-api-key'] ? { auth: 'x-api-key' } : {}),
    ...(v.models !== undefined ? { models: v.models } : {}),
    ...(v.context ? { contextWindow: v.context } : {}),
    ...(v['max-tokens'] ? { maxTokens: v['max-tokens'] } : {}),
    ...(toggle(v.thinking, v['no-thinking']) !== undefined ? { reasoning: toggle(v.thinking, v['no-thinking']) } : {}),
    ...(toggle(v.images, v['no-images']) !== undefined ? { images: toggle(v.images, v['no-images']) } : {}),
  })
  console.log(c.green(`${existing ? 'Saved' : 'Connected'} ${saved.name}.`) + ` Models: ${saved.models.map((m) => m.value).join(', ')}`)
  console.log(c.dim(`Pick one with: languid agent model <handle> ${saved.models[0]?.value ?? '<provider/id>'}`))
}

/** A line typed at the terminal without echoing it. */
function readSecret(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    process.stdout.write(prompt)
    let typed = ''
    const done = (err?: Error) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stdout.write('\n')
      if (err) reject(err)
      else resolve(typed)
    }
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done()
        if (ch === '\u0003') return done(new Error('cancelled'))
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
        else if (ch >= ' ') typed += ch
      }
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

async function readStdin(): Promise<string> {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  return text
}

async function computerCommand(state: ReturnType<typeof loadState>, rest: string[], values: any) {
  const sub = rest[0]
  if (sub === 'join') {
    const [serviceUrl, codeArg] = rest.slice(1)
    const envCode = getEnv('LANGUID_JOIN_CODE')?.trim()
    setEnv('LANGUID_JOIN_CODE', undefined)
    const code = codeArg || envCode
    if (!serviceUrl || !code) throw new UsageError('usage: computer join <service-url> [code] (or set LANGUID_JOIN_CODE)', 'computer')
    validateServiceUrl(serviceUrl, { insecureHttp: values['insecure-http'] })
    // Same notice as setup. Without a terminal to ask in, it refuses unless --yes (deploy/fly passes it).
    if (!(await confirmConnect(serviceUrl, values.yes))) return console.log(c.dim('this computer is not connected'))
    const res = await (await import('./runner.ts')).register(serviceUrl, code, values.name)
    const reg = { name: res.name, token: res.token, serviceUrl }
    console.log(`registered "${res.name}" for ${res.agents.join(', ') || 'no agents'}`)
    // As root on a systemd server: a system unit running as an unprivileged user, with the token in that user's home.
    if (!values.foreground && systemdInit() && process.getuid?.() === 0) {
      try {
        return installSystemRunner(reg)
      } catch (e) {
        await reportComputerError('setup', e, { level: 'warn' })
        console.log(c.yellow(`couldn't install the runner as a system service: ${(e as Error).message}`))
      }
    }
    // Re-read: register just wrote the runner token to this same file. Saving the
    // copy loaded at startup would put the invite back and delete that token.
    const current = loadState()
    current.computer = reg
    saveState(current)
    if (!values.yes) rexSetupHint('--joined')
    // On a systemd server: a user unit that keeps going after logout (lingering), else this terminal.
    if (!values.foreground && systemdInit()) {
      try {
        if (await userSystemd()) {
          const { unit, log } = installUserRunner(res.name, serviceUrl)
          console.log(`runner "${res.name}" runs in the background and starts at boot (${unit})`)
          console.log(c.dim(`logs: tail -f ${JSON.stringify(log)}    stop: systemctl --user disable --now ${unit}`))
          return
        }
      } catch (e) {
        await reportComputerError('setup', e, { level: 'warn' })
        console.log(c.yellow(`couldn't install the runner as a service: ${(e as Error).message}`))
      }
      console.log(c.yellow(noLingerHint()))
    }
    return runComputer(current)
  }
  if (sub === 'run') return runComputer(state)
  if (sub === 'service') {
    // Install the background service for a computer that already joined (after `join` ran it in a terminal).
    if (process.platform !== 'linux' || !systemdInit()) throw new Error('computer service installs a systemd unit on Linux; elsewhere use languid computer setup')
    const reg = state.computer
    if (!reg) throw new Error('this computer has not joined with a code; run: languid computer join <service-url> <code>')
    if (process.getuid?.() === 0) return installSystemRunner({ ...reg, serviceUrl: reg.serviceUrl })
    if (!(await userSystemd())) throw new Error(noLingerHint())
    const { unit, log } = installUserRunner(reg.name, reg.serviceUrl)
    console.log(`runner "${reg.name}" runs in the background and starts at boot (${unit})`)
    console.log(c.dim(`logs: tail -f ${JSON.stringify(log)}    stop: systemctl --user disable --now ${unit}`))
    return
  }
  if (sub === 'setup') {
    try {
      return await setupComputer(state, values)
    } catch (e) {
      reportHint(await reportComputerError('setup', e))
      throw e
    }
  }
  if (sub === 'tray') return trayComputer()
  if (sub === 'report') {
    // The Windows tray reports its own errors, and its runners' exits, through here (windows/Languid.ps1).
    const source = rest[1] === 'tray' || rest[1] === 'setup' ? rest[1] : 'runner'
    const env = processEnv()
    const error = scriptError(env.LANGUID_REPORT_MESSAGE ?? '', env.LANGUID_REPORT_NAME || undefined, env.LANGUID_REPORT_STACK)
    return reportComputerError(source, error, { level: env.LANGUID_REPORT_LEVEL === 'warn' ? 'warn' : 'error' })
  }

  if (sub === 'attach' && (!rest[1] || !values.agent || !String(values.agent).split(',').some((a) => a.trim()))) {
    throw new UsageError('usage: computer attach <name> --agent <agent[,agent…]>', 'computer')
  }

  // The rest are the owner's: they go through the service, wherever it runs.
  if (!(await serviceUp(state))) throw new Error('no languid service answering; start one with languid serve (or set LANGUID_SERVER)')
  const client = clientFromState(state, '')
  if (sub === 'invite') {
    const agents = values.agent ? String(values.agent).split(',').map((a: string) => a.trim()).filter(Boolean) : undefined
    const minutes = parseTtl(values.ttl)
    if (!(minutes > 0 && minutes <= MAX_TTL_MINUTES)) throw new UsageError('--ttl is minutes (15), hours (12h) or days (7d), up to 30d', 'computer')
    let uses: number | 'unlimited' | undefined
    let labels: Record<string, string>
    try {
      if (values.uses !== undefined) uses = parseUses(values.uses) ?? 'unlimited'
      labels = parseLabels(values.label ?? [])
    } catch (e) {
      throw new UsageError((e as Error).message, 'computer')
    }
    const inv = await client.inviteComputer(agents, minutes, { ...(uses !== undefined && uses !== 1 ? { uses } : {}), ...(Object.keys(labels).length ? { labels } : {}) })
    const joinUrl = inv.url ?? client.url
    const host = new URL(joinUrl).hostname
    const until = minutes >= 1440 ? `until ${new Date(inv.expiresAt).toLocaleString()}` : `within ${minutes} minutes`
    if (inv.reusable) {
      console.log(`On each new computer, run ${until}:\n`)
      console.log(`  ${installCommand(joinUrl, inv.code)}\n`)
      console.log(`or, with languid installed:\n`)
      console.log(`  languid computer join ${joinUrl} ${inv.code}\n`)
      const many = inv.uses === undefined ? 'any number of computers' : `${inv.uses} computer${inv.uses === 1 ? '' : 's'}`
      console.log(c.dim(`registers ${many} for ${inv.agents.join(', ') || 'no agents'}${inv.labels ? `, labelled ${labelText(inv.labels)}` : ''}; a taken name gets a number after it`))
      console.log(c.dim(`id ${inv.id}; list with languid computer tokens, stop it with: languid computer tokens revoke ${inv.id}`))
    } else {
      console.log(`On the new computer (with languid checked out), run ${until}:\n`)
      console.log(`  bun run languid computer join ${joinUrl} ${inv.code}\n`)
      console.log(c.dim(`registers it for ${inv.agents.join(', ') || 'no agents'}; the code works once`))
    }
    if (host === '127.0.0.1' || host === 'localhost') console.log(c.dim(`${joinUrl} is only reachable from this computer; for other computers use languid serve --url`))
    return
  }
  if (sub === 'tokens') {
    if (rest[1] === 'revoke') {
      if (!rest[2]) throw new UsageError('usage: computer tokens revoke <id>', 'computer')
      const r = await client.revokeJoinToken(rest[2])
      return console.log(`revoked join code ${r.id}; computers that already joined keep working`)
    }
    if (rest[1]) throw new UsageError(`unknown subcommand "computer tokens ${rest[1]}"`, 'computer')
    const tokens = await client.listJoinTokens()
    if (values.json) return console.log(JSON.stringify(tokens, null, 2))
    if (!tokens.length) return console.log(c.dim('no reusable join codes; make one with: languid computer invite --uses <n|unlimited>'))
    for (const t of tokens) {
      const uses = t.usesLeft === undefined ? `${t.used} joined` : `${t.used} joined, ${t.usesLeft} left`
      console.log(`${c.cyan(t.id)}  ${uses.padEnd(20)} ${c.dim(`until ${t.expiresAt}`)}  ${labelText(t.labels)}`)
    }
    return
  }
  if (sub === 'list') {
    const computers = await client.listComputers()
    if (!computers.length) return console.log(c.dim('no computers; add one with: languid computer invite'))
    for (const m of computers) {
      const status = m.legacy ? c.red('old ') : m.online ? c.cyan('up  ') : c.red('down')
      const note = m.legacy ? 'registered over the tailnet; remove it and join again' : m.lastSeenAt ? `last seen ${m.lastSeenAt}` : 'not connected since the service started'
      const labels = labelText(m.labels)
      const rex = m.rex === 'ready' ? '  Rex on' : m.rex === 'off' ? '  Rex off' : ''
      console.log(`${m.name.padEnd(16)} ${status} ${c.dim(note)}${rex}${labels ? `  ${labels}` : ''}`)
    }
    return
  }
  if (sub === 'attach') {
    const agents = String(values.agent).split(',').map((a) => a.trim()).filter(Boolean)
    const result = await client.attachComputer(rest[1], agents)
    console.log(`${result.attachedTo ? 'attached' : 'already attached'} "${result.name}" to ${result.agents.join(', ')}`)
    return
  }
  if (sub === 'remove') {
    const name = rest[1]
    if (!name) throw new UsageError('missing <name>', 'computer')
    const r = await client.removeComputer(name)
    if (!r.removedFrom && !r.hadRunner) return console.log(c.dim(`no computer named "${name}"`))
    console.log(`removed "${name}" from ${r.removedFrom} agent(s)${r.hadRunner ? ' and revoked its runner token' : ''}`)
    return
  }
  throw new UsageError(sub ? `unknown subcommand "computer ${sub}"` : 'missing subcommand', 'computer')
}

/** A hint only: setup never runs Rex or changes the owner's choice, even with --yes. */
function rexSetupHint(selector: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !['darwin', 'linux'].includes(process.platform)) return
  console.log(c.dim(`Optional: open jobs in Rex with languid computer rex on${selector ? ` ${selector}` : ''}`))
}

/**
 * Make this computer run tools for the owner's agents, in one step: register it with the service
 * (the owner token mints the invite) and start its runner now and at every login.
 */
async function setupComputer(state: ReturnType<typeof loadState>, values: any) {
  if (!(await serviceUp(state))) throw new Error('no languid service answering; this computer needs the service URL and owner token in its state.json first')
  const client = clientFromState(state, '')
  const login = asLogin ?? currentLogin(state)
  if (!login) throw new Error('not signed in; sign in with: languid login')
  if (!values.agent) await ensureAgentForSetup(state, client.url)
  // This account's registration, or one from setup before accounts had their own, if it's this account's.
  const mine = await client.listComputers()
  const legacy = state.computer?.serviceUrl === client.url && mine.some((m) => m.name === state.computer!.name && !m.legacy) ? state.computer : undefined
  let computer = login.runner ?? (legacy ? { name: legacy.name, token: legacy.token } : undefined)
  const registered = computer && mine.some((m) => m.name === computer!.name && !m.legacy)
  if (registered && !values.name && !values.agent) {
    console.log(`"${computer!.name}" is already registered with ${client.url} for ${login.handle}`)
  } else {
    // Already confirmed (after languid login): the notice was shown once, right before.
    if (!values.confirmed && !(await confirmConnect(client.url, values.yes))) return console.log(c.dim('this computer is not connected'))
    const agents = values.agent ? String(values.agent).split(',').map((a: string) => a.trim()).filter(Boolean) : undefined
    const inv = await client.inviteComputer(agents, 5)
    const res = await (await import('./runner.ts')).register(client.url, inv.code, values.name ?? computer?.name)
    computer = { name: res.name, token: res.token }
    console.log(c.dim(`registered "${res.name}" for ${res.agents.join(', ') || 'no agents'}`))
  }
  // Re-read: when the service runs on this computer, registering just changed this same file.
  const current = loadState()
  setRunner(current, login, computer!)
  if (legacy && current.computer?.token === legacy.token) delete current.computer
  saveState(current)
  if (!values.yes || values.confirmed) {
    const runners = registrations(current)
    const account = runners.length > 1 && /^[a-z0-9][a-z0-9.-]*$/i.test(login.handle) ? `--as ${login.handle}` : ''
    const several = runners.some((r) => r.handle === login.handle && r.serviceUrl !== login.url)
    const service = several && /^https?:\/\/[a-z0-9.:-]+\/?$/i.test(login.url) ? ` --url ${login.url}` : ''
    rexSetupHint(account + service)
  }
  // One runner service per languid home, so another home's runner (another account's) keeps running.
  const names = runnerService(home(), path.join(os.homedir(), '.languid'))
  const RUNNER_UNIT = names.unit
  if (process.platform === 'darwin') {
    const domain = `gui/${process.getuid!()}`
    const service = `${domain}/${names.label}`
    const plist = path.join(os.homedir(), 'Library/LaunchAgents', `${names.label}.plist`)
    const log = path.join(os.homedir(), 'Library/Logs/languid', names.log)
    const launchctl = (...args: string[]) => {
      const r = spawnSync('launchctl', args, { encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`launchctl ${args.join(' ')} failed: ${r.error?.message || (r.stderr || r.stdout).trim()}`)
    }
    if (spawnSync('launchctl', ['print', domain], { stdio: 'ignore' }).status !== 0) {
      throw new Error('no macOS login session; run setup from a logged-in desktop session, or run: languid computer run')
    }
    privateLog(log)
    const runner = {
      label: names.label, node: process.execPath, cli: path.join(ROOT, 'src/cli.ts'), home: home(), log,
      path: getEnv('PATH') ?? '/usr/bin:/bin:/usr/sbin:/sbin',
    }
    // Languid.app runs the runner, so macOS asks for permissions as "Languid", not "node".
    const app = ensureMacApp(ROOT)
    if (!('error' in app)) {
      await installAppRunner(app.executable, runner)
      const online = await waitForRunner(client, computer!.name)
      console.log(online ? `"${computer!.name}" is connected and starts at login` : c.yellow(`runner started but not connected yet; check: ${log}`))
      console.log(c.dim(`logs: tail -f ${JSON.stringify(log)}    stop: Quit Languid in the menu bar`))
      return
    }
    console.log(c.yellow(`running the runner as node, without the menu-bar app: ${app.error}`))
    fs.rmSync(path.join(runnersDir(), `${names.label}.json`), { force: true })
    fs.mkdirSync(path.dirname(plist), { recursive: true })
    fs.writeFileSync(plist, runnerPlist({
      label: names.label, execPath: process.execPath, cli: runner.cli, home: home(),
      cwd: os.homedir(), path: runner.path, log, revoked: EXIT_REVOKED,
    }), { mode: 0o600 })
    // bootout waits for the old runner to stop before replacing it on repeat setup.
    if (spawnSync('launchctl', ['print', service], { stdio: 'ignore' }).status === 0) {
      launchctl('bootout', service)
      // bootout can return before launchd lets go of the label; bootstrap then fails with error 5.
      for (let i = 0; i < 50 && spawnSync('launchctl', ['print', service], { stdio: 'ignore' }).status === 0; i++) {
        await new Promise((r) => setTimeout(r, 200))
      }
    }
    launchctl('enable', service)
    launchctl('bootstrap', domain, plist)
    const online = await waitForRunner(client, computer!.name)
    console.log(online ? `runner "${computer!.name}" is connected; it starts at login (${names.label})` : c.yellow(`runner started but not connected yet; check: ${log}`))
    console.log(c.dim(`logs: tail -f ${JSON.stringify(log)}    stop: launchctl bootout ${service}`))
    return
  }
  if (process.platform === 'win32') {
    // The tray app (windows/Languid.ps1) runs every runner here as its children, like Languid.app.
    const dir = path.join(getEnv('APPDATA') ?? path.join(os.homedir(), 'AppData/Roaming'), 'Languid')
    const log = path.join(getEnv('LOCALAPPDATA') ?? dir, 'Languid', 'Logs', names.log)
    fs.mkdirSync(path.join(dir, 'runners'), { recursive: true })
    fs.mkdirSync(path.dirname(log), { recursive: true })
    const config = { label: names.label, node: process.execPath, cli: path.join(ROOT, 'src/cli.ts'), home: home(), log, path: getEnv('PATH') ?? '' }
    fs.writeFileSync(path.join(dir, 'runners', `${names.label}.json`), JSON.stringify(config, null, 2) + '\n')
    fs.writeFileSync(path.join(dir, 'snail.json'), JSON.stringify(snailPaths(ROOT)))
    const reg = spawnSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'Languid', '/t', 'REG_SZ', '/d', windowsTrayCommand(ROOT), '/f'], { encoding: 'utf8', windowsHide: true })
    if (reg.status !== 0) throw new Error(`couldn't add Languid to the login items: ${(reg.stderr || reg.stdout).trim()}`)
    // A tray that's already running picks up the new runner within a few seconds; a second one exits.
    startWindowsTray()
    const trayLog = path.join(path.dirname(log), 'tray.log')
    const online = await waitForRunner(client, computer!.name, { seconds: 45, trayLog })
    console.log(online
      ? `runner "${computer!.name}" is connected; Languid starts it at login`
      : c.yellow(`runner started but not connected yet; check: ${log} and ${trayLog}`))
    if (online) console.log(c.dim('the snail in the notification area pauses and shows the runner; if it isn\'t there, it may be under the ^ arrow'))
    console.log(c.dim(`logs: ${log}    stop: Quit Languid in the notification area`))
    return
  }
  if (process.platform !== 'linux' || !(await userSystemd())) {
    console.log(c.dim(process.platform === 'linux' && systemdInit() ? noLingerHint() : 'no systemd user session here; keep the runner going yourself with: languid computer run'))
    return
  }
  const { log } = installUserRunner(computer!.name, client.url)
  // The unit is up once the service sees the runner's first poll.
  const online = await waitForRunner(client, computer!.name)
  const tray = await startTray()
  console.log(online ? `runner "${computer!.name}" is connected; it starts at login (${RUNNER_UNIT})` : c.yellow(`runner started but not connected yet; check: ${log}`))
  if (tray) console.log(tray)
  console.log(c.dim(`logs: tail -f ${JSON.stringify(log)}    stop: ${tray ? 'Quit Languid in the tray, or ' : ''}systemctl --user disable --now ${RUNNER_UNIT}`))
}

/** Whether systemd runs this computer (it's PID 1): false in most containers, where the runner runs in the foreground. */
function systemdInit() {
  return process.platform === 'linux' && fs.existsSync('/run/systemd/system')
}

/**
 * Whether `systemctl --user` works here. Without a login session (a server reached over SSH by a
 * script, cloud-init), it asks logind to let this user linger: their systemd starts at boot and
 * stays after logout, so a user unit keeps running.
 */
async function userSystemd(): Promise<boolean> {
  const ok = () => spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' }).status === 0
  if (ok()) return true
  if (!systemdInit()) return false
  const uid = process.getuid!()
  const runtime = `/run/user/${uid}`
  const user = os.userInfo().username
  const linger = spawnSync('loginctl', ['enable-linger', user], { stdio: 'ignore' })
  if (linger.status !== 0) return false
  // logind starts user@<uid>.service; wait for its bus.
  for (let i = 0; i < 40 && !fs.existsSync(`${runtime}/bus`); i++) await new Promise((r) => setTimeout(r, 250))
  setEnv('XDG_RUNTIME_DIR', getEnv('XDG_RUNTIME_DIR') ?? runtime)
  setEnv('DBUS_SESSION_BUS_ADDRESS', getEnv('DBUS_SESSION_BUS_ADDRESS') ?? `unix:path=${runtime}/bus`)
  return ok()
}

/** What to do when neither a user session nor lingering is available. */
function noLingerHint() {
  const user = os.userInfo().username
  return (
    `no systemd user session here, and lingering couldn't be turned on for ${user}. ` +
    `To keep the runner going after you log out, have an administrator run: sudo loginctl enable-linger ${user}, then run: languid computer service. ` +
    `Or run the join as root to install a system service.`
  )
}

/** Write, enable and (re)start this home's systemd user unit for the runner. */
function installUserRunner(name: string, serviceUrl: string) {
  const names = runnerService(home(), path.join(os.homedir(), '.languid'))
  const dir = path.join(os.homedir(), '.config/systemd/user')
  // The log is a file, so the tray's Show Log opens it the way Languid.app's does.
  const log = path.join(linuxLogDir(), names.log)
  privateLog(log)
  const unit = systemdUnit({ name, serviceUrl, home: home(), execPath: process.execPath, cli: path.join(ROOT, 'src/cli.ts'), log, revoked: EXIT_REVOKED })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, names.unit), unit, { mode: 0o600 })
  const systemctl = (...args: string[]) => {
    const r = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`)
  }
  systemctl('daemon-reload')
  systemctl('enable', names.unit)
  systemctl('restart', names.unit)
  return { unit: names.unit, log }
}

/** The user the system runner runs as: its home, and whether it can run this installation's node and code. */
function runnerUser(user: string): { user: string; home: string } | undefined {
  const pw = spawnSync('getent', ['passwd', user], { encoding: 'utf8' })
  const dir = pw.status === 0 ? pw.stdout.trim().split(':')[5] : undefined
  if (!dir) return
  const cli = path.join(ROOT, 'src/cli.ts')
  const can = spawnSync('runuser', ['-u', user, '--', 'sh', '-c', 'test -x "$0" && test -r "$1"', process.execPath, cli], { stdio: 'ignore' })
  return can.status === 0 ? { user, home: dir } : undefined
}

/**
 * As root on a systemd server: run the runner as a system service, as the unprivileged `languid`
 * user (made here when missing), or else the user who ran sudo, or root as a last resort. The
 * runner token goes in that user's languid home, never root's.
 */
function installSystemRunner(reg: { name: string; token: string; serviceUrl: string }) {
  const SYSTEM_USER = 'languid'
  if (spawnSync('id', ['-u', SYSTEM_USER], { stdio: 'ignore' }).status !== 0) {
    const shell = ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false'].find((p) => fs.existsSync(p)) ?? '/bin/false'
    spawnSync('useradd', ['--system', '--create-home', '--home-dir', '/var/lib/languid', '--shell', shell, SYSTEM_USER], { stdio: 'ignore' })
  }
  const sudoUser = getEnv('SUDO_USER') && getEnv('SUDO_USER') !== 'root' ? getEnv('SUDO_USER') : undefined
  const who = runnerUser(SYSTEM_USER) ?? (sudoUser ? runnerUser(sudoUser) : undefined) ?? { user: 'root', home: os.homedir() }
  if (who.user === 'root') {
    console.log(c.yellow(`the runner runs as root: no other user can read ${ROOT}. Agents' commands there run as root. To run it as "${SYSTEM_USER}", install Languid as root (it goes in /opt/languid) and join again.`))
  }
  const runnerHome = path.join(who.home, '.languid')
  const before = getEnv('LANGUID_HOME')
  setEnv('LANGUID_HOME', runnerHome)
  try {
    const st = loadState()
    st.computer = reg
    saveState(st)
  } finally {
    setEnv('LANGUID_HOME', before)
  }
  if (who.user !== 'root') {
    const r = spawnSync('chown', ['-R', `${who.user}:`, runnerHome], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`chown ${runnerHome} failed: ${(r.stderr || r.stdout).trim()}`)
  }
  const names = runnerService(runnerHome, runnerHome)
  const file = path.join('/etc/systemd/system', names.unit)
  const unit = systemdUnit({ name: reg.name, serviceUrl: reg.serviceUrl, home: runnerHome, execPath: process.execPath, cli: path.join(ROOT, 'src/cli.ts'), revoked: EXIT_REVOKED, user: who.user })
  fs.writeFileSync(file, unit, { mode: 0o644 })
  const systemctl = (...args: string[]) => {
    const r = spawnSync('systemctl', args, { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`systemctl ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`)
  }
  systemctl('daemon-reload')
  systemctl('enable', names.unit)
  systemctl('restart', names.unit)
  console.log(`runner "${reg.name}" runs as ${who.user} in the background and starts at boot (${names.unit})`)
  console.log(c.dim(`logs: journalctl -u ${names.unit} -f    stop: systemctl disable --now ${names.unit}`))
}

/**
 * On a Linux desktop: add the tray to the desktop's autostart and start it now (src/tray.ts). One
 * tray shows every runner here, so a running one just picks up a new runner. Returns what to tell
 * the owner, or nothing without a desktop.
 */
async function startTray(): Promise<string | undefined> {
  if (!getEnv('DISPLAY') && !getEnv('WAYLAND_DISPLAY')) return
  let bus: Bus
  try {
    bus = await Bus.connect()
  } catch {
    return
  }
  try {
    const exec = [process.execPath, path.join(ROOT, 'src/cli.ts'), 'computer', 'tray']
    fs.mkdirSync(path.dirname(autostartFile()), { recursive: true })
    fs.writeFileSync(autostartFile(), autostartEntry(exec))
    if (!(await bus.nameHasOwner('org.kde.StatusNotifierWatcher'))) {
      return c.dim('this desktop shows no tray icons; on GNOME, the AppIndicator extension adds them (the runner works without one)')
    }
    if (!(await bus.nameHasOwner(TRAY_NAME))) {
      const out = fs.openSync(privateLog(path.join(linuxLogDir(), 'tray.log')), 'a')
      const { LANGUID_HOME: _, ...env } = processEnv()
      spawn(exec[0], exec.slice(1), { detached: true, stdio: ['ignore', out, out], cwd: os.homedir(), env }).unref()
      fs.closeSync(out)
    }
    return 'the snail in your tray pauses, resumes and shows the runner'
  } catch (e) {
    await reportComputerError('setup', e, { level: 'warn' })
    return c.yellow(`couldn't start the tray: ${(e as Error).message}`)
  } finally {
    bus.close()
  }
}

/**
 * The command that starts the Windows tray, the Run key's too: wscript.exe running windows/Languid.vbs,
 * which starts Languid.ps1 hidden. Started as `powershell.exe -WindowStyle Hidden` directly, the tray
 * kept a console window open at login (Windows Terminal ignores the flag), and closing it quit the tray.
 */
export function windowsTrayCommand(root: string): string {
  return `wscript.exe "${path.win32.join(root, 'windows', 'Languid.vbs')}"`
}

/**
 * Starts the Windows tray the way Windows does at login, through Languid.vbs, from Start-Process so it
 * outlives this command. (A detached spawn from node never started it.) A tray that's already running
 * makes the new one exit.
 */
function startWindowsTray() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'Start-Process -FilePath wscript.exe -ArgumentList $env:LANGUID_TRAY_ARGS'], {
    encoding: 'utf8', windowsHide: true, env: { ...processEnv(), LANGUID_TRAY_ARGS: `"${path.win32.join(ROOT, 'windows', 'Languid.vbs')}"` },
  })
  if (r.error || r.status !== 0) throw new Error(`couldn't start the Languid tray: ${r.error?.message ?? (r.stderr || r.stdout).trim()}`)
}

/** languid computer tray: the Linux tray (src/tray.ts), or on Windows, starts the Languid tray. Setup starts it, and the desktop at login. */
async function trayComputer() {
  if (process.platform === 'win32') {
    startWindowsTray()
    return console.log('started the Languid tray: the snail in the notification area (it may be under the ^ arrow)')
  }
  if (process.platform !== 'linux') throw new Error('on a Mac, Languid.app is the tray: languid computer setup')
  const report = (e: unknown) => void reportComputerError('tray', e)
  const crash = async (e: unknown) => {
    console.error(e)
    await reportComputerError('tray', e)
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  const stamp = () => new Date().toISOString().slice(0, 19)
  await runTray({ snail: snailPaths(ROOT), log: (s) => console.log(stamp(), s), report })
}

async function waitForRunner(client: LanguidClient, name: string, opts: { seconds?: number; trayLog?: string } = {}) {
  const seconds = opts.seconds ?? 10
  for (let i = 0; i < seconds * 2; i++) {
    await new Promise((r) => setTimeout(r, 500))
    if ((await client.listComputers()).some((m) => m.name === name && m.online)) return true
  }
  // Most often the tray or service didn't start the runner; its log says why (languid report sends it).
  // On Windows the tray starts the runner, so the end of the tray's log goes along (it holds no tool calls).
  let tray = ''
  if (opts.trayLog) {
    try { tray = `; tray log: ${fs.readFileSync(opts.trayLog, 'utf8').slice(-600)}` } catch { tray = '; no tray log: the tray never started' }
  }
  await reportComputerError('setup', new Error(`the runner did not connect within ${seconds} seconds of setup on ${process.platform}${tray}`), { level: 'warn' })
  reportHint()
  return false
}

/** A cloud sandbox's runner token, from the file its entrypoint wrote: read once, then deleted. */
function readTokenFile(file: string | undefined): string | undefined {
  if (!file) return undefined
  try {
    const token = fs.readFileSync(file, 'utf8').trim()
    fs.rmSync(file, { force: true })
    return token || undefined
  } catch {
    return undefined
  }
}

/** Serve every registration on this computer (registrations in state.ts): each account's, in one process. */
async function runComputer(state: ReturnType<typeof loadState>) {
  const env = processEnv()
  const runnerToken = env.LANGUID_RUNNER_TOKEN || readTokenFile(env.LANGUID_RUNNER_TOKEN_FILE)
  delete env.LANGUID_RUNNER_TOKEN
  delete env.LANGUID_RUNNER_TOKEN_FILE
  delete env.LANGUID_JOIN_CODE
  const regs = registrations(state)
  // A cloud sandbox gets its runner token in the environment instead of joining with an invite.
  if (!regs.length && runnerToken && env.LANGUID_SERVICE_URL) {
    regs.push({ name: env.LANGUID_RUNNER_NAME ?? 'cloud', token: runnerToken, serviceUrl: env.LANGUID_SERVICE_URL })
  }
  const idleS = Number(env.LANGUID_RUNNER_IDLE_EXIT ?? '')
  if (!regs.length) throw new Error('this computer runs tools for no account yet; run: languid computer setup')
  const stamp = () => c.dim(new Date().toISOString().slice(11, 19))
  // Under Languid.app, stdin is a pipe from the app: when the app goes, so does the runner.
  if (getEnv('LANGUID_APP')) process.stdin.on('end', () => process.exit(0)).resume()
  // A crash is reported to each service's ops log (errors only, never tool calls) before the runner exits.
  const crash = async (e: unknown) => {
    console.error(e)
    await reportComputerError('runner', e, { targets: regs })
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  // Imports handed to it by `languid import` (src/import-background.ts), with the owner's own sign-in on this computer.
  // Not in a cloud sandbox, which only runs tools.
  if (!(idleS > 0) && state.server?.url && state.server?.token) {
    const bg = await import('./import-background.ts')
    void bg.importWorker({ client: (agent) => LanguidClient.fromState(loadState(), agent), syncs: () => LanguidClient.fromState(loadState(), '').listImportSync(), log: (s) => console.log(stamp(), s) }).catch((e) => console.error(`imports stopped: ${e instanceof Error ? e.message : e}`))
  }
  let revoked = 0
  await Promise.all(regs.map(async (r) => {
    const who = r.handle ?? r.name
    const log = (s: string) => console.log(stamp(), regs.length > 1 ? `${c.dim(`[${who}]`)} ${s}` : s)
    log(`runner "${r.name}" polling ${r.serviceUrl} for tool calls${r.handle ? ` for ${r.handle}` : ''}`)
    // Each account's background jobs report to its own service.
    const jobs = (await import('./rex-cli.ts')).runnerJobs(r)
    try {
      await (await import('./runner.ts')).connect({ serviceUrl: r.serviceUrl, token: r.token, log, jobs, ...(idleS > 0 ? { idleExitMs: idleS * 1000 } : {}) })
    } catch (e) {
      if (!(e instanceof (await import('./runner.ts')).RunnerRevoked)) {
        await reportComputerError('runner', e, { targets: [r] })
        throw e
      }
      console.error(`${c.red('error:')} ${who}: ${e.message}`)
      // The others keep running; with none left, exit so the service manager doesn't restart it.
      if (++revoked === regs.length) process.exit(EXIT_REVOKED)
    }
  }))
  // Idle: a cloud sandbox ends when its runner does.
  if (idleS > 0) process.exit(0)
}

function oneLine(s: string, n = 100) {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function summarize(collection: string, v: any): string {
  switch (collection) {
    case NSID.message: {
      const text = (v.parts ?? []).filter((p: any) => p.type === 'text').map((p: any) => p.text).join(' ')
      return `${c.yellow(v.role)} ${oneLine(text) || c.dim('(no text)')}${v.stopReason ? c.dim(` [${v.stopReason}]`) : ''}`
    }
    case NSID.toolCall:
      return `${c.yellow(v.tool)} ${oneLine(v.argumentsJson, 80)}${(v.assignedComputer ?? v.assignedMachine) ? c.dim(` @${v.assignedComputer ?? v.assignedMachine}`) : ''}`
    case NSID.toolResult:
      return `${v.isError ? c.red('error') : 'ok'} ${c.dim(v.tool)} ${oneLine(v.output, 80)}`
    case NSID.block:
      return `${c.dim(v.pinned ? '[pin]' : '[   ]')} ${oneLine(v.value, 80) || c.dim('(empty)')}`
    case NSID.thread:
      return v.title
    case NSID.computer:
    case NSID.legacyMachine:
      return `${v.hostname} ${c.dim(v.os)}`
    case NSID.agentConfig:
      return `${v.provider}/${v.model}`
    case NSID.toolDefinition:
      return `${c.dim(v.executor)} ${oneLine(v.description, 80)}`
    default:
      return oneLine(JSON.stringify(v), 100)
  }
}

const isCliEntry = (() => {
  if (!process.argv[1]) return false
  try {
    const entry = fs.realpathSync(process.argv[1])
    return entry === fs.realpathSync(import.meta.filename) || entry === fs.realpathSync(path.join(import.meta.dirname, 'cli.ts'))
  } catch {
    return false
  }
})()

if (isCliEntry) {
  main().catch(async (e) => {
    if (e instanceof UnknownCommand) {
      console.error(unknownCommand(e.command))
      if (/^[a-z][a-z-]{1,30}$/.test(e.command)) await reportCliFailure({ message: `no command ${e.command}`, command: e.command }, safeServer())
      process.exit(2)
    }
    if (e instanceof UsageError) {
      console.error(`${c.red('error:')} ${e.message}\n`)
      const topic = helpTopic(e.cmd)
      console.error(topic ? `usage:\n${commandHelp(topic)}` : c.dim('languid help lists every command.'))
      process.exit(2)
    }
    let service: string | undefined
    try {
      service = activeServer(loadState()).url
    } catch (e) {
      dropped("An unreadable state file: describe the error without the service's address", e)
    }
    console.error(`${c.red('error:')} ${describeError(e, { service })}`)
    // Plain Errors are our own messages; anything else (TypeError, …) is likely a bug.
    const bug = !isExpected(e)
    if (getEnv('LANGUID_DEBUG')) console.error(e)
    else if (bug) console.error(c.dim('(set LANGUID_DEBUG=1 for a stack trace)'))
    if (bug) await reportCrash(e).catch((e) => dropped('reporting a CLI crash to the service', e))
    // Every failed command reaches the service's error stream: class (or network code), message and command
    // word only. Not a refusal the service already logged itself (src/server.ts noteRefusal).
    const logged = e instanceof XrpcError && e.nsid.startsWith('ai.languid.') && (e.status >= 500 || [400, 403, 409, 413, 422].includes(e.status))
    if (!logged) {
      const command = process.argv.slice(2).find((a) => !a.startsWith('-'))
      const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.cause?.cause?.code
      const name = typeof code === 'string' ? code : e instanceof XrpcError && e.error ? e.error : (e?.constructor?.name ?? e?.name)
      await reportCliFailure({ name, message: describeError(e, { service }), command, bug }, safeServer())
    }
    process.exit(1)
  })
}
