// Local operator state: PDS location and account credentials.
// Secrets live here (mode 0600), never in records.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DiscordBotEntry } from './discord/bots.ts'
import { seal, unseal } from './secrets.ts'

export interface Account {
  handle: string
  did: string
  password: string
}

export interface AgentEntry {
  name: string
  agent: Account
  owner: string // owner DID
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
  /** After `admin migrate-authority`: the old spaces, left in place (records and all) until deleted by hand. */
  previousSpaces?: string[]
  /** As `previousSpaces`, from when an agent could only have moved once. */
  previousSpace?: string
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
}

/** A signed-in client (`languid login`) or browser (web sign-in), keyed in state by the sha256 of its token. */
/** Someone who signed up with an owner invite. Their account is on the service's PDS; the service doesn't know its password. */
export interface OwnerEntry {
  handle: string
  createdAt: string
  /** What their agents' model calls may cost in total, in US dollars. Absent: no limit. */
  budgetUsd?: number
  /** What their agents' model calls have cost so far, in US dollars. */
  spentUsd?: number
  /** The model their new agents get when they don't name one. */
  model?: { provider: string; model: string }
}

export interface SessionEntry {
  did: string
  handle: string
  createdAt: string
  expiresAt: string
  /** `web`: a browser's session cookie, good for the service's pages only, never as an XRPC bearer token. Absent: a CLI session. */
  kind?: 'web'
}

export interface State {
  pds: string
  /** The languid service clients talk to (written by `languid serve`). */
  server?: { url: string; token: string }
  /** On the service host: the installation's own token (`languid serve`), which acts as the installation owner. */
  serviceToken?: string
  /** The agent `languid chat` opens when none is named: the last one used. */
  defaultAgent?: string
  owner?: Account
  /**
   * Old layout: space authority accounts this installation made on its own PDS, one per owner, by
   * owner DID. New spaces belong to the owner's own DID; these stay known (so `admin prune` leaves
   * them alone) while a space of theirs still exists.
   */
  authorities?: Record<string, Account>
  agents: Record<string, AgentEntry>
  runners: Record<string, RunnerEntry>
  /** One-time computer invites (`languid computer invite`), by code. Empty agents = all agents. */
  invites?: Record<string, { expiresAt: string; agents: string[]; owner?: string }>
  /** Sessions from `languid login` and web sign-in on this service, by sha256 of the token. */
  sessions?: Record<string, SessionEntry>
  /** DIDs that may sign in besides the installation owner, invited owners and the owners of existing agents. */
  allowedDids?: string[]
  /** Owners who signed up with an invite (`languid admin invite-owner`), by DID. They may sign in. */
  owners?: Record<string, OwnerEntry>
  /** One-time owner invites, by sha256 of the code. */
  ownerInvites?: Record<string, { expiresAt: string; budgetUsd?: number; model?: { provider: string; model: string } }>
  /** Account-scoped UI preferences on this service, keyed by owner DID (including external owners). */
  preferences?: Record<string, { favoriteModels?: string[] }>
  /** On a client that signed in: who it is signed in as. */
  login?: { did: string; handle: string }
  /** On a computer that joined a service: this computer's runner config (`languid computer join`). */
  computer?: { name: string; token: string; serviceUrl: string }
  /**
   * Old always-allow rules, by agent then computer (see approvals.ts). They're
   * ai.languid.computer.permissions records now; pi and the service move any found here into them.
   */
  approvals?: Record<string, Record<string, string[]>>
  /** On the service host: Discord bots owners added on /discord, by application id. Their tokens are secrets. */
  discordBots?: Record<string, DiscordBotEntry>
}

/** The hosted service: `languid login` signs in here unless told another (`--url`, `LANGUID_SERVER`). */
export const DEFAULT_SERVICE = 'https://languid.ai'

export const home = () => process.env.LANGUID_HOME ?? path.join(os.homedir(), '.languid')
const file = () => path.join(home(), 'state.json')

/**
 * Apply `f` to every secret in a state: account passwords, Discord bot tokens and service tokens.
 * They're sealed on disk when LANGUID_SECRET_KEY is set (see secrets.ts) and plain in memory.
 */
function mapSecrets(state: State, f: (v: string) => string): State {
  const s: State = structuredClone(state)
  const account = (a?: Account) => {
    if (a?.password) a.password = f(a.password)
  }
  account(s.owner)
  for (const e of Object.values(s.agents ?? {})) {
    account(e.agent)
    account(e.authority)
  }
  for (const a of Object.values(s.authorities ?? {})) account(a)
  for (const b of Object.values(s.discordBots ?? {})) if (b.token) b.token = f(b.token)
  if (s.serviceToken) s.serviceToken = f(s.serviceToken)
  if (s.server?.token) s.server.token = f(s.server.token)
  if (s.computer?.token) s.computer.token = f(s.computer.token)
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
    return { pds: process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583', agents: {}, runners: {} }
  }
}

export function saveState(state: State) {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
  const tmp = file() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(mapSecrets(state, seal), null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file())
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

export function getAgent(state: State, name: string): AgentEntry {
  const a = state.agents[name]
  if (!a) throw new Error(`Unknown agent "${name}". Known: ${Object.keys(state.agents).join(', ') || 'none'}`)
  return a
}
