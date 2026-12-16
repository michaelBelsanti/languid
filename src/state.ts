// Local operator state: PDS location and account credentials.
// Secrets live here (mode 0600), never in records.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { InviteEntry, Labels } from './enroll.ts'
import type { DiscordBotEntry } from './discord/bots.ts'
import type { TelegramEntry } from './telegram/bots.ts'
import { seal, unseal } from './secrets.ts'
import { writeFileAtomic } from './durable.ts'
import { getEnv } from './config.ts'

export interface Account {
  handle: string
  did: string
  password: string
}

/**
 * The installation owner. With a password, an account this installation made or one whose password the
 * self-hoster gave (`languid init --existing <handle> --password`). Without one, the owner's account is on any PDS
 * and the service acts as them only through their OAuth sign-in (manager.ts installationAuthority), so a PDS that
 * takes only OAuth, such as vlpds, works.
 */
export interface OwnerAccount {
  handle: string
  did: string
  password?: string
}

export interface AgentEntry {
  name: string
  /**
   * What the owner calls it in the app, if they set one: a copy of the displayName in its public
   * app.bsky.actor.profile, kept here so pages needn't fetch it. Unset means its name.
   */
  displayName?: string
  /** The agent's account. For a self agent, the owner's own account, with no password: the service acts through its OAuth sign-in. */
  agent: Account
  owner: string // owner DID
  /**
   * The owner runs their own account as this agent (Run this account as an agent): `agent.did` is
   * `owner`, the account is on the owner's own PDS (`pds`), and the service writes as it through the
   * owner's OAuth sign-in (SELF_AGENT_SCOPE), never a password. Its handle, profile and account are
   * the owner's: Languid never changes, deactivates or deletes them.
   */
  self?: true
  /**
   * With `self`: the account is a separate one the owner already had, on any PDS (An account you already have), signed in
   * with SELF_AGENT_SCOPE for the agent, so `agent.did` is not `owner`. Its space is under the owner's DID with both as
   * members, as for any agent; like a self agent, Languid never changes, deactivates or deletes the account.
   */
  linked?: true
  /** A self agent's PDS, from its sign-in. */
  pds?: string
  /**
   * The agent's space. Its authority is the owner's own DID:
   * at://<owner DID>/space/ai.languid.space.agent/<name>.
   * Older agents have a space under an account this installation made (see `authority` and
   * `State.authorities`) until `languid admin migrate-authority` moves them.
   */
  space: string
  /**
   * Oldest layout: an authority account of this agent's own, which created its space (skey "self").
   * After a migration it governs only an old space, and stays here so `admin prune` leaves it alone
   * until it is deleted by hand.
   */
  authority?: Account
  /** It has joined a Colibri Space (src/colibri.ts): a pointer, set on join and cleared when Colibri lists none, that offers it the Colibri tools. */
  colibri?: true
  /** Colibri channel or thread (space ref) -> the thread its mentions wake the agent in (src/colibri-listen.ts). */
  colibriRoutes?: Record<string, string>
  /** Colibri threads (space ref) it opened or was first addressed in, so owns: the channel each is beside (src/colibri-route.ts). */
  colibriThreads?: Record<string, { channel?: string }>
  /**
   * Bluesky wake-on-mention (src/bsky-listen.ts): `listen` mirrors the sealed config's `bskyWake` so the
   * listener needn't load every agent; `since` is the newest notification handled (ISO); `routes` maps a
   * conversation's root post to the thread it wakes the agent in (at most 300).
   */
  bsky?: { listen?: true; since?: string; routes?: Record<string, string> }
  /** Delve wake-on-mention, as `bsky` (src/bsky-listen.ts): `listen` is on while Delve is connected (src/connections.ts). */
  delve?: { listen?: true; since?: string; routes?: Record<string, string> }
  /**
   * Tangled wakes (src/tangled-listen.ts), mirrored from the sealed config's `tangled` so the host-wide listener needn't load
   * every agent; `routes` maps an issue's or pull request's at-uri to the thread it wakes the agent in (at most 300).
   */
  tangled?: { listen?: true; watch?: { did: string; kind: 'repo' | 'owner'; label: string }[]; who?: 'collaborators' | 'anyone' | 'me'; routes?: Record<string, string> }
  /** Its enabled network routines (src/network-listen.ts), mirrored from its routine records so the host-wide listener needn't load every agent. */
  network?: { rkey: string; collection: string; from?: string[]; mentions?: true }[]
  /** Its computer.node and computer.permissions records carry the service's proof (store.ts adoptUnsignedControl). */
  controlSigned?: boolean
  /** Its config, Machine and tool.approval records carry the service's proof (store.ts adoptUnsignedRecords). */
  recordsSigned?: boolean
  /** Its unnamed threads from before auto-titling worked have been given titles once (server.ts backfillTitles). */
  titlesBackfilled?: boolean
  /** After `admin migrate-authority`: the old spaces, left in place (records and all) until deleted by hand. */
  previousSpaces?: string[]
  /** As `previousSpaces`, from when an agent could only have moved once. */
  previousSpace?: string
}

/** An agent its owner deleted, kept (credentials and all) until its grace period ends. */
export interface DeletedAgent extends AgentEntry {
  deletedAt: string
  /** When the service deletes its PDS account for good. */
  purgeAfter: string
}

/** Every space an agent has been moved out of. */
export const previousSpacesOf = (e: AgentEntry) => [...(e.previousSpace ? [e.previousSpace] : []), ...(e.previousSpaces ?? [])]

export interface RunnerEntry {
  /** The computer's name: unique per owner. Its key in state.runners is the same, or has a suffix when another owner took the name first. */
  name: string
  /** sha256 of the runner's token; the token itself stays on the computer. */
  tokenHash: string
  registeredAt: string
  /** DID of the owner who registered it. Absent on entries from before sign-in: the installation owner. */
  owner?: string
  /** Labels from the join code it used (env=prod, role=db): shown on /computers and in its agents' <computers>. */
  labels?: Labels
}

/** A signed-in client (`languid login`) or browser (web sign-in), keyed in state by the sha256 of its token. */
/** Someone who signed up with an owner invite. Their account is on the service's PDS; the service doesn't know its password. */
export interface OwnerEntry {
  handle: string
  createdAt: string
  /** What their agents' model calls may cost in total, in US dollars. Absent: no limit. */
  budgetUsd?: number
  /** What their agents' model calls have been charged so far, in US dollars: provider cost plus Languid's markup. */
  spentUsd?: number
  /** What those calls cost the service at the provider, in US dollars. Not tracked before the markup began. */
  providerCostUsd?: number
  /** The model their new agents get when they don't name one. */
  model?: { provider: string; model: string }
  /** Their Stripe Customer id, from their first credit purchase. */
  stripeCustomer?: string
  /** When they last used the service (a page or an XRPC call), written at most every five minutes. */
  lastSeenAt?: string
  /** A throwaway account from /admin's Test onboarding: left out of the funnel and the owner list, and deleted from there. */
  test?: boolean
  /** The invite they signed up with: the start of its hash (owners.ts inviteRef). Kept from 2026-11-30. */
  invite?: string
  /** They came in by signing in with their own account, with no invite (open sign-in): OPEN_SIGNIN_CREDIT_USD to start. */
  open?: true
  /**
   * Familiars (agents on Languid's PDS) they had when Familiars became paid (State.familiarsFrom): that many stay free
   * (Cameron, 2026-12-03). Unset: none free.
   */
  freeFamiliars?: number
  /** On a supporter plan of $10 or more: model calls on Languid's keys cost the provider's price (billing.ts syncSupportPerks). */
  noMarkup?: boolean
}

export interface SessionEntry {
  did: string
  handle: string
  createdAt: string
  expiresAt: string
  /**
   * `web`: a browser's session cookie, good for the service's pages only, never as an XRPC bearer token.
   * `mcp`: an access token an MCP app got through /mcp/authorize, good for /mcp only. `mcp-refresh`:
   * that app's refresh token, good only at /mcp/token. Absent: a CLI session.
   */
  kind?: 'web' | 'mcp' | 'mcp-refresh'
  /** MCP tokens: the app they were issued to (a key of State.mcpClients). */
  client?: string
  /** MCP tokens: the scopes granted, space-separated (absent: agents, from before scopes). */
  scope?: string
  /** An API key made on Settings → API keys (src/api-keys.ts): its name, and the key's last four characters. */
  name?: string
  hint?: string
}

/**
 * A task (docs/agents.md) whose result hasn't woken the thread that started it yet. The thread
 * records are the truth (a delivered result is a message with `task`); this is the service's to-do
 * list, so a restart finishes and delivers every task it had.
 */
export interface PendingTask {
  agent: string
  owner: string
  /** The task's own thread. */
  thread: string
  /** The thread that started it, woken with its result. */
  parent: string
  /** The starting run's approval mode, which the task and the wake run use. */
  approval: 'deny' | 'allow' | 'ask' | 'auto'
  /** The starting run's client label, for the wake run. */
  via: string
  startedAt: string
}

export type ChatAdmission = { message: string; approval: import('./records.ts').ChatIntent['approval']; released?: string[]; batches?: { reply: string; calls: string[] }[] }

export interface State {
  /** On the service host: routines' secret links (src/webhooks.ts), by the SHA-256 of each id; the id itself sealed. */
  webhooks?: Record<string, import('./webhooks.ts').WebhookEntry>
  /** Host-only active chat admissions: keyed by space and thread. */
  chatAdmissions?: Record<string, ChatAdmission>
  /** On the service host: balanced and flex inference calls on Sail (sail.ts) by id, without their content. */
  completions?: Record<string, import('./sail.ts').Completion>
  /** Agents' flexible steps waiting at Sail (src/flex-lane.ts), by agent and thread (sail.ts flexKey). */
  flexSteps?: Record<string, import('./sail.ts').FlexStep>
  /** On the service host: tasks still to finish or deliver. */
  tasks?: PendingTask[]
  /** On the service host: MCP calls parked on a server's task (src/mcp-tasks.ts), pointers only. */
  mcpTasks?: import('./mcp-tasks.ts').ParkedMcpTask[]
  pds: string
  /** The languid service clients talk to (written by `languid serve`). */
  server?: { url: string; token: string }
  /** On the service host: the installation's own token (`languid serve`), which acts as the installation owner. */
  serviceToken?: string
  /** The agent `languid chat` opens when none is named: the last one used. */
  defaultAgent?: string
  owner?: OwnerAccount
  /** The service's ops account (ops.<handle domain>): authority of the ops space (src/ops.ts). Made on first use. */
  ops?: Account
  /** The service's training account (training.<handle domain>): authority of every training run's space (src/training.ts). Made on first use. */
  training?: Account
  /** Pointers to each owner's training runs (run keys, newest last), by owner DID: the runs themselves live in their spaces. */
  trainingRuns?: Record<string, string[]>
  /**
   * Training jobs (generating episodes, validating checks), so a restart doesn't lose them (server.ts startTrainJob):
   * by id, the agent, kind, input and how far it got. Finished ones are kept a day.
   */
  trainingJobs?: Record<string, import('./train-jobs.ts').TrainJobState>
  /** Each agent's baseline, by agent name (training.ts Baseline): its model scored on a fixed, capped sample. */
  trainingBaselines?: Record<string, import('./training.ts').Baseline>
  /** Agents with cases made from their owner's 👎 (src/feedback-cases.ts), by name: when the newest was made. The Training page lists them. */
  trainingFeedback?: Record<string, string>
  /**
   * Sleep passes whose record the owner's sign-in couldn't write (an agent on the owner's own account, whose sign-in
   * has no ai.languid.eval.sleep scope): by agent name, then pass key, the record as it would have been. The newest 20.
   */
  sleepPasses?: Record<string, Record<string, Record<string, unknown>>>
  /**
   * Old layout: space authority accounts this installation made on its own PDS, one per owner, by
   * owner DID. New spaces belong to the owner's own DID; these stay known (so `admin prune` leaves
   * them alone) while a space of theirs still exists.
   */
  authorities?: Record<string, Account>
  agents: Record<string, AgentEntry>
  /**
   * Agents their owners deleted from settings, by name: out of `agents`, so nothing runs or lists
   * them, with their PDS accounts deactivated (the handle stays taken). The service deletes each
   * account for good once `purgeAfter` passes; until then `languid admin restore-agent` brings it back.
   */
  deletedAgents?: Record<string, DeletedAgent>
  /**
   * On the service host: OAuth scopes beyond CLIENT_SCOPE that owners approved for an agent on their account
   * (src/scope-change.ts). `declared`: scope → when the client metadata started listing it (hosts cache it ~10 minutes);
   * `allowed`: account DID → the scopes its next sign-in asks for. `resume`: account DID → what to do once a sign-in grants
   * them: tell a thread, or try a Colibri join again (`space`: the request's record key).
   */
  /** `client`: the scopes the client metadata listed at the last start; `clientAt`: when a deploy added each new one (src/scopes.ts stampClientScopes). */
  oauthScopes?: { client?: string[]; clientAt?: Record<string, string>; declared?: Record<string, string>; allowed?: Record<string, string[]>; resume?: Record<string, { agent: string; scopes: string[]; thread?: string; space?: string; what: string }[]> }
  /** On the service host: routines failing, or turned off, because their model's sign-in is gone (src/routine-pause.ts), by agent name. */
  routinePauses?: Record<string, import('./routine-pause.ts').RoutinePauses>
  /** On the service host: agents their owner paused, with the routines pausing turned off (src/agent-pause.ts), by agent name. */
  agentPauses?: Record<string, import('./agent-pause.ts').AgentPause>
  /** On the service host: each agent's daily credit cap, by agent name (src/spend-caps.ts). Never in the agent's space: agents don't see it. */
  spendCaps?: Record<string, import('./spend-caps.ts').SpendCap>
  /** Eval trials' scratch spaces whose delete failed, by their authority's DID: deleted at its next eval (src/evals.ts removeLeftoverTrials). */
  leftoverTrials?: Record<string, string[]>
  /** Agents whose earlier trial scratch spaces were cleaned up once (server.ts cleanupTrialSpaces), and when. */
  trialCleanupDone?: Record<string, string>
  runners: Record<string, RunnerEntry>
  /** Computer join codes (`languid computer invite`), by sha256 of the code: single-use, or reusable (src/enroll.ts). */
  invites?: Record<string, InviteEntry>
  /** Sessions from `languid login` and web sign-in on this service, by sha256 of the token. */
  sessions?: Record<string, SessionEntry>
  /** MCP apps that registered themselves at /mcp/register (Claude, ChatGPT, …), by client id. */
  mcpClients?: Record<string, { name: string; redirectUris: string[]; createdAt: string }>
  /** DIDs that may sign in besides the installation owner, invited owners and the owners of existing agents. */
  allowedDids?: string[]
  /** Owners who signed up with an invite (`languid admin invite-owner`), by DID. They may sign in. */
  owners?: Record<string, OwnerEntry>
  /** One-time owner invites, by sha256 of the code. */
  ownerInvites?: Record<string, { expiresAt: string; budgetUsd?: number; model?: { provider: string; model: string }; uses?: number; test?: boolean; createdAt?: string; total?: number; label?: string }>
  /** Account-scoped UI preferences on this service, keyed by owner DID (including external owners). */
  preferences?: Record<string, { favoriteModels?: string[]; recentModels?: string[]; /** false: new chats keep their first message as their name. Absent: on. */ autoTitle?: boolean; /** false: no summaries of quiet chats on Languid's models (src/compaction.ts idle). Absent: on. */ idleSummaries?: boolean; /** false: Home shows its fixed ideas, with no daily model request per agent. Absent: on. */ homeIdeas?: boolean; /** true: they share which pages they open and their browser's errors with the operator (src/visits.ts, src/client-errors.ts). Absent: off. */ telemetry?: boolean; /** Which web search provider their agents use (src/web-search.ts). Absent: the default. */ searchProvider?: import('./web-search.ts').SearchProviderId; /** true: app pages show the Messenger column of agents beside the rail (Settings → Layout). Absent: off. */ messenger?: boolean; /** What grading may spend across all their agents (src/grade-caps.ts), on top of each agent's own cap. Absent: no owner-wide cap. */ gradeCap?: import('./grade-caps.ts').GradeCap }>
  /** On a client that signed in: who it is signed in as (the current account; `server` holds its session). */
  login?: { did: string; handle: string }
  /** On a client: every account signed in here, the current one included (`languid account`). */
  accounts?: SavedLogin[]
  /** On a computer that joined a service: this computer's runner config (`languid computer join`). */
  computer?: { name: string; token: string; serviceUrl: string }
  /**
   * Old always-allow rules, by agent then computer (see approvals.ts). They're
   * ai.languid.computer.permissions records now; pi and the service move any found here into them.
   */
  approvals?: Record<string, Record<string, string[]>>
  /** The judge model for eval judgeChecks when an agent has none of its own (`languid eval judge --default`), as provider/model. */
  evalJudge?: string
  /** On the service host: Discord bots owners added on /discord, by application id. Their tokens are secrets. */
  discordBots?: Record<string, DiscordBotEntry>
  /** On the service host: Telegram bots owners added and links to Languid's bot, by key (telegram/bots.ts). Tokens and webhook secrets are secrets. */
  telegramBots?: Record<string, TelegramEntry>
  /** Telegram link codes not used yet, by the code's sha256 (telegram/bots.ts), so a restart between making a link and pressing Start doesn't lose them. */
  telegramCodes?: Record<string, { owner: string; agent: string; bot: string; expires: number }>
  /** On the service host: every grant of model credit (Stripe payments, /admin's Add, invites, refunds), by an id from what paid for it. See billing.ts. */
  creditGrants?: Record<string, import('./billing.ts').CreditGrant>
  /** On the service host: what each owner's model calls used, by day, agent and model (usage.ts). */
  usage?: Record<string, import('./usage.ts').OwnerUsage>
  /** On the service host: what each owner's agents used of the service itself (steps, runs, tool calls, sandbox time, storage), by day (meter.ts). Counts only. */
  meter?: Record<string, import('./meter.ts').OwnerMeter>
  /** On the service host: each owner's subscriptions (cloud sandbox, volume) and Stripe Customer, by DID. See billing.ts. */
  billing?: Record<string, import('./billing.ts').BillingEntry>
  /** When Familiars (agents on this PDS) became paid here, and each owner's existing ones were kept free (OwnerEntry.freeFamiliars). */
  familiarsFrom?: string
  /** On the service host: where each owner gets their agents' notifications (src/notify.ts), by DID. Private; addresses sealed. */
  notify?: Record<string, import('./notify.ts').NotifySettings>
  /** On the service host: which account emails went to whom (src/account-email.ts), so a restart doesn't send one twice. No addresses or text. */
  accountMail?: import('./account-email.ts').AccountMailState
  /** On the service host: each owner's live password reset link (src/password-reset.ts), by DID: the sha256 of its token and when it runs out. */
  passwordResets?: Record<string, import('./password-reset.ts').PasswordResetEntry>
  /** Owners' own search API keys, by owner DID and provider, sealed (src/web-search.ts). Never public. */
  searchKeys?: Record<string, Partial<Record<import('./web-search.ts').SearchProviderId, import('./web-search.ts').OwnSearchKey>>>
}

/** A sign-in kept on a client, so `languid account use` can switch back to it without a browser. */
export interface SavedLogin {
  url: string
  token: string
  did: string
  handle: string
  /** The agent `languid chat` opens for this account when none is named. */
  defaultAgent?: string
  expiresAt?: string
  /** This computer's registration as the account's runner (`languid computer setup`); its service is `url`. */
  runner?: { name: string; token: string }
}

/** The hosted service: `languid login` signs in here unless told another (`--url`, `LANGUID_SERVER`). */
export const DEFAULT_SERVICE = 'https://languid.ai'

export const home = () => getEnv('LANGUID_HOME') ?? path.join(os.homedir(), '.languid')
const file = () => path.join(home(), 'state.json')

/**
 * Apply `f` to every secret in a state: account passwords, Discord bot tokens and service tokens.
 * They're sealed on disk when LANGUID_SECRET_KEY is set (see secrets.ts) and plain in memory.
 * The result shares everything but the objects that hold a secret with `state`, which is left as it
 * was: cloning the whole state on every load and save was most of the host's CPU (2026-12-09 stall
 * profiles: the state is a few hundred KB, and every model call loads and saves it).
 */
function mapSecrets(state: State, f: (v: string) => string): State {
  const account = <A extends { password?: string } | undefined>(a: A): A => (a?.password ? { ...a, password: f(a.password) } : a)
  const pair = <E extends { agent?: Account; authority?: Account }>(e: E): E => (e.agent?.password || e.authority?.password ? { ...e, ...(e.agent ? { agent: account(e.agent) } : {}), ...(e.authority ? { authority: account(e.authority) } : {}) } : e)
  const each = <V>(r: Record<string, V> | undefined, g: (v: V) => V) => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, g(v)])) : r)
  const s: State = { ...state }
  if (s.owner) s.owner = account(s.owner)
  if (s.ops) s.ops = account(s.ops)
  if (s.training) s.training = account(s.training)
  if (s.agents) s.agents = each(s.agents, pair)!
  if (s.deletedAgents) s.deletedAgents = each(s.deletedAgents, pair)
  if (s.authorities) s.authorities = each(s.authorities, account)
  if (s.discordBots) s.discordBots = each(s.discordBots, (b) => (b.token ? { ...b, token: f(b.token) } : b))
  if (s.telegramBots) s.telegramBots = each(s.telegramBots, (b) => (b.token || b.secret ? { ...b, ...(b.token ? { token: f(b.token) } : {}), ...(b.secret ? { secret: f(b.secret) } : {}) } : b))
  if (s.serviceToken) s.serviceToken = f(s.serviceToken)
  if (s.server?.token) s.server = { ...s.server, token: f(s.server.token) }
  if (s.computer?.token) s.computer = { ...s.computer, token: f(s.computer.token) }
  if (s.accounts) s.accounts = s.accounts.map((a) => ({ ...a, token: f(a.token), ...(a.runner?.token ? { runner: { ...a.runner, token: f(a.runner.token) } } : {}) }))
  return s
}

export function loadState(): State {
  try {
    const state = JSON.parse(fs.readFileSync(file(), 'utf8'))
    // `machine` is `computer` in state files from before the rename (Nov 15); the next save renames it.
    if (state.machine && !state.computer) state.computer = state.machine
    delete state.machine
    return mapSecrets(state, unseal)
  } catch (e: any) {
    if (e.code !== 'ENOENT') throw e
    return { pds: getEnv('LANGUID_PDS') ?? 'http://127.0.0.1:2583', agents: {}, runners: {} }
  }
}

let peeked: { version: string; state: State } | undefined
/** The state file peekState has stat'ed in this turn of the event loop. */
let checked: string | undefined

/**
 * The state on disk for reading only: parsed and unsealed once per version of the file (its inode,
 * size and modification time; saveState renames a new file into place), then shared. Callers must
 * not change what it returns. For hot read paths: loadState reads, parses, clones and unseals the
 * whole file on every call, and the system prompt asks about each computer several times per
 * thread (2026-11-24: about 3 s of a blocked event loop after each boot).
 */
export function peekState(): State {
  const f = file()
  // Checked already in this turn of the event loop: a page asks dozens of times (every agent link), and a
  // stat each time was most of what reading cost. saveState clears it; another process's write shows next turn.
  if (checked === f && peeked) return peeked.state
  let version: string
  try {
    const st = fs.statSync(f, { bigint: true })
    version = `${f}:${st.ino}:${st.size}:${st.mtimeNs}`
  } catch (e: any) {
    if (e.code !== 'ENOENT') throw e
    return loadState()
  }
  if (peeked?.version !== version) peeked = { version, state: loadState() }
  if (checked === undefined) setImmediate(() => (checked = undefined))
  checked = f
  return peeked.state
}

let usageElsewhere = false
/** Usage is kept in usage.sqlite (src/usage.ts UsageBook) from now on: saveState leaves `usage` out of state.json. */
export function keepUsageOutOfState(on: boolean) {
  usageElsewhere = on
}

let hostStateElsewhere = false
/** High-churn host tables live in host.sqlite (src/host-store.ts) from now on: saveState leaves them out of state.json. */
export function keepHostStateOutOfState(on: boolean) {
  hostStateElsewhere = on
}

let sealsAsService = false
/**
 * The service seals the secrets in its own state.json (createService calls this). Nothing else seals a file that
 * isn't sealed already, whatever LANGUID_SECRET_KEY says: a test or a CLI command run with a key in its environment
 * sealed computers' own state with a key their CLI didn't have (cumulus 2026-12-09 and 12-10, clipper 12-10:
 * "state.json holds sealed secrets").
 */
export function sealStateAsService(on: boolean) {
  sealsAsService = on
}

/** Whether the file on disk holds sealed secrets already: a write keeps it that way. */
function sealedOnDisk(target: string): boolean {
  try {
    return fs.readFileSync(target, 'utf8').includes('"enc:v1:')
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return false
    throw e
  }
}

export function saveState(state: State) {
  // A test never writes this computer's own state.json: not when it forgets LANGUID_HOME, and not when the shell that
  // ran it exports LANGUID_HOME as the real one (2026-12-10: a test's key sealed cumulus's state that way).
  if (getEnv('NODE_TEST_CONTEXT') && (!getEnv('LANGUID_HOME') || path.resolve(home()) === path.resolve(os.homedir(), '.languid'))) throw new Error('tests must set LANGUID_HOME to a directory of their own before saving state')
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
  fs.chmodSync(home(), 0o700)
  const target = file()
  const sealed = sealsAsService || sealedOnDisk(target) ? mapSecrets(state, seal) : { ...state }
  if (usageElsewhere) delete sealed.usage
  if (hostStateElsewhere) {
    delete sealed.meter
    delete sealed.chatAdmissions
    delete sealed.trainingJobs
    delete sealed.routinePauses
    delete sealed.agentPauses
    delete sealed.completions
    delete sealed.tasks
    delete sealed.mcpTasks
    delete sealed.accountMail
    delete sealed.passwordResets
    delete sealed.sleepPasses
    if (sealed.owners) {
      sealed.owners = Object.fromEntries(
        Object.entries(sealed.owners).map(([did, o]) => {
          const { spentUsd: _s, providerCostUsd: _p, lastSeenAt: _l, ...rest } = o
          return [did, rest]
        }),
      )
    }
  }
  writeFileAtomic(target, JSON.stringify(sealed, null, 2))
  checked = undefined
}

/**
 * Apply a change to the state on disk as it is now, then to `state`. For long commands on the service
 * host, where the service may have saved other changes (sessions, runners) since `state` was loaded.
 */
export function updateState(state: State, change: (s: State) => void) {
  const fresh = loadState()
  change(fresh)
  saveState(fresh)
  change(state)
}

const sameLogin = (a: { did: string; url: string }, b: { did: string; url: string }) => a.did === b.did && a.url === b.url

/** The current sign-in, as a saved account, if this client is signed in. */
export function currentLogin(state: State): SavedLogin | undefined {
  if (!state.login || !state.server) return undefined
  const saved = state.accounts?.find((a) => sameLogin(a, { did: state.login!.did, url: state.server!.url }))
  return { ...saved, url: state.server.url, token: state.server.token, ...state.login, defaultAgent: state.defaultAgent }
}

/** Every account signed in on this client, the current one included (state files from before accounts have only that). */
export function savedLogins(state: State): SavedLogin[] {
  const all = [...(state.accounts ?? [])]
  const cur = currentLogin(state)
  if (cur) {
    const i = all.findIndex((a) => sameLogin(a, cur))
    if (i >= 0) all[i] = cur
    else all.push(cur)
  }
  return all
}

/** Make `login` the current account, keeping the one it replaces (and its remembered agent) to switch back to. */
export function useLogin(state: State, login: SavedLogin) {
  const before = savedLogins(state).find((a) => sameLogin(a, login))
  const all = savedLogins(state).filter((a) => !sameLogin(a, login))
  // A renewed sign-in keeps the account's runner registration.
  state.accounts = [...all, { ...login, runner: login.runner ?? before?.runner }]
  state.server = { url: login.url, token: login.token }
  state.login = { did: login.did, handle: login.handle }
  if (login.defaultAgent) state.defaultAgent = login.defaultAgent
  else delete state.defaultAgent
}

/** Forget a saved account; if it's the current one, this client is signed out. */
export function forgetLogin(state: State, login: SavedLogin) {
  const cur = currentLogin(state)
  state.accounts = savedLogins(state).filter((a) => !sameLogin(a, login))
  if (cur && sameLogin(cur, login)) {
    delete state.login
    delete state.server
    delete state.defaultAgent
  }
}

/** The saved account a name means: its handle, its DID, or the handle's first label ("alice" for alice.bsky.social). */
/** Record this computer's runner registration for a signed-in account. */
export function setRunner(state: State, login: { did: string; url: string }, runner: { name: string; token: string }) {
  state.accounts = savedLogins(state).map((a) => (sameLogin(a, login) ? { ...a, runner } : a))
}

/** A runner registration this computer serves: one per account set up here, plus any from `computer join`. */
export interface Registration { name: string; token: string; serviceUrl: string; handle?: string; did?: string }

/**
 * Every registration the runner serves, so one runner works for every account signed in here.
 * `computer` (from `computer join`, or setup before accounts had their own) counts unless an
 * account holds the same token.
 */
export function registrations(state: State): Registration[] {
  const out: Registration[] = savedLogins(state).flatMap((a) => (a.runner ? [{ ...a.runner, serviceUrl: a.url, handle: a.handle, did: a.did }] : []))
  if (state.computer && !out.some((r) => r.token === state.computer!.token)) out.push(state.computer)
  return out
}

/** The selected account's registration. A legacy computer belongs to the current sign-in only. */
export function computerName(state: State, login?: SavedLogin): string | undefined {
  const current = currentLogin(state)
  if (login && (!current || !sameLogin(login, current))) return login.runner?.name
  return current?.runner?.name ?? state.computer?.name
}

export function findLogin(state: State, name: string): SavedLogin {
  const all = savedLogins(state)
  const exact = all.filter((a) => a.handle === name || a.did === name)
  const hits = exact.length ? exact : all.filter((a) => a.handle.split('.')[0] === name)
  if (hits.length === 1) return hits[0]
  const list = all.map((a) => a.handle).join(', ')
  if (!hits.length) throw new Error(all.length ? `no account "${name}" signed in here; yours: ${list}` : `no accounts signed in here; sign in with: languid login`)
  throw new Error(`"${name}" could be ${hits.map((a) => `${a.handle} (${a.url})`).join(' or ')}; use the full handle`)
}

export function getAgent(state: State, name: string): AgentEntry {
  const a = state.agents[name]
  if (!a) throw new Error(`Unknown agent "${name}". Known: ${Object.keys(state.agents).join(', ') || 'none'}`)
  return a
}

/**
 * What an agent is called in the app: its display name, or else its name. An agent on an account the owner
 * already had (`self`) has a name made from its handle (cameron-stream), a key that is never shown: the handle is
 * (Cameron, 2026-12-09).
 */
export const displayNameOf = (entry: { name: string; displayName?: string; self?: true; agent?: { handle: string } }) =>
  entry.displayName?.trim() || (entry.self && entry.agent?.handle ? entry.agent.handle : entry.name)
