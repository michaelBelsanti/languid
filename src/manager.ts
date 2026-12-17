// Manager: mints accounts on the hosted PDS and sets up each agent's space.
//
// Accounts it creates:
//   - the installation owner (once; other owners sign in with their own atproto account)
//   - per agent, the agent account (its own DID; authors its records)
// and per agent a space, at://<owner DID>/space/ai.languid.space.agent/<agent name>: a memberspace
// whose authority is the owner's own account, with owner and agent as read/write members. The
// space is created as the owner: with the installation owner's password, or for an owner who
// signed in, with the OAuth session they granted (src/oauth.ts). The owner's PDS must run Spaces.
//
// Older agents have a space under an account this installation made: one per owner
// (`State.authorities`, "<owner>-spaces") or, before that, one per agent (`AgentEntry.authority`,
// skey "self"). `languid admin migrate-authority` moves them (src/migrate.ts).

import { makesAccounts, NO_ADMIN_PASSWORD, pdsAdminPassword } from './pds-admin.ts'
import crypto from 'node:crypto'
import { forgetLogins, refusesPasswordSessions, Session, XrpcError, xrpc, type AgentSession, type PdsCall } from './atproto/xrpc.ts'
import { handleDid, resolveRepo } from './atproto/identity.ts'
import { SpaceRepo } from './atproto/space.ts'
import { NSID, now, ONBOARDING_DESCRIPTION, ONBOARDING_LABEL, personaMemory, type AgentConfig, type Block } from './records.ts'
import { fileOfBlock, pathOfLabel, type FileRecord } from './files.ts'
import { tid } from './atproto/tid.ts'
import { type Account, type AgentEntry, type OwnerAccount, type State, saveState, updateState } from './state.ts'
import { DEFAULT_SYSTEM_PROMPT, toolDefinitionRecords } from './tools.ts'
import type { AgentView, StateView } from './state-access.ts'
import { formatSpaceUri, sameSpaceUri, spaceDidOf, spaceUriForm } from './space-uri.ts'
import { installDefaultModel } from './owners.ts'
import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

export const DEFAULT_MODEL = { provider: 'anthropic', model: 'claude-haiku-5-5' }

function adminPassword(): string {
  const password = pdsAdminPassword()
  if (password === undefined) throw new Error(NO_ADMIN_PASSWORD)
  return password
}

const adminAuth = () => ({ authorization: 'Basic ' + Buffer.from('admin:' + adminPassword()).toString('base64') })

/** Whether the account is on this PDS (it has the account, deactivated or not), asked with the admin password. */
export async function accountOnPds(pds: string, did: string): Promise<boolean> {
  const res = await fetch(new URL(`/xrpc/com.atproto.admin.getAccountInfo?${new URLSearchParams({ did })}`, pds), { headers: adminAuth(), signal: AbortSignal.timeout(10_000) })
  if (res.ok) return (await res.json())?.did === did
  if (res.status === 400 || res.status === 404) return false
  throw new XrpcError('com.atproto.admin.getAccountInfo', res.status)
}

/** Set an account's password on this PDS with the admin password. The PDS also ends the account's password sign-ins (refresh tokens). */
export async function setAccountPassword(pds: string, did: string, password: string): Promise<void> {
  const res = await fetch(new URL('/xrpc/com.atproto.admin.updateAccountPassword', pds), {
    method: 'POST',
    headers: { ...adminAuth(), 'content-type': 'application/json' },
    body: JSON.stringify({ did, password }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new XrpcError('com.atproto.admin.updateAccountPassword', res.status)
  forgetLogins(did)
}

/** The PDS's handle suffix, the first one it offers: ".test" on the dev PDS, ".languid.ai" hosted. */
export async function handleDomain(pds: string): Promise<string> {
  const d = await xrpc(pds, 'com.atproto.server.describeServer')
  const domain = d.availableUserDomains?.[0]
  if (!domain) throw new Error(`${pds} offers no handle domains (PDS_SERVICE_HANDLE_DOMAINS)`)
  return domain.startsWith('.') ? domain : `.${domain}`
}

/** DID registered for a handle on this PDS, or null if the handle is free. */
export async function resolveHandle(pds: string, handle: string): Promise<string | null> {
  try {
    const r = await xrpc(pds, 'com.atproto.identity.resolveHandle', { params: { handle } })
    return r.did
  } catch (e) {
    if (e instanceof XrpcError && e.status === 400) return null
    throw e
  }
}

/** Accounts on the PDS that this installation's state does not reference. */
export async function findOrphans(state: State): Promise<{ did: string; handle: string }[]> {
  const known = new Set<string>()
  for (const a of knownAccounts(state)) known.add(a.did)
  // Invited owners' accounts are theirs; the service never deletes them.
  for (const did of Object.keys(state.owners ?? {})) known.add(did)
  const dids: string[] = []
  let cursor: string | undefined
  do {
    const page = await xrpc(state.pds, 'com.atproto.sync.listRepos', { params: { limit: 1000, cursor } })
    dids.push(...page.repos.map((r: any) => r.did))
    cursor = page.cursor
  } while (cursor)
  const orphans = dids.filter((d) => !known.has(d))
  const out: { did: string; handle: string }[] = []
  for (let i = 0; i < orphans.length; i += 50) {
    const params = new URLSearchParams()
    for (const d of orphans.slice(i, i + 50)) params.append('dids', d)
    const res = await fetch(new URL(`/xrpc/com.atproto.admin.getAccountInfos?${params}`, state.pds), { headers: adminAuth() })
    if (!res.ok) throw new XrpcError('com.atproto.admin.getAccountInfos', res.status)
    for (const info of (await res.json()).infos) out.push({ did: info.did, handle: info.handle })
  }
  return out.sort((a, b) => a.handle.localeCompare(b.handle))
}

export async function deleteAccount(pds: string, did: string) {
  await xrpc(pds, 'com.atproto.admin.deleteAccount', { body: { did }, headers: adminAuth() })
  forgetLogins(did)
}

/** How long a deleted agent can be restored before its account is deleted for good. */
export const DELETE_GRACE_DAYS = 30

/**
 * Delete an agent the reversible way: deactivate its PDS account (its repo stops being served, its
 * handle stays taken) and move it from `agents` to `deletedAgents`, out of everything that lists or
 * runs agents. The account itself is deleted once the grace period ends (purgeDeletedAgents), and
 * until then restoreAgent undoes this. Deactivation comes first: if the PDS refuses, nothing changes.
 */
export async function deactivateAgent(state: State, name: string, at = new Date()) {
  const entry = state.agents[name]
  if (!entry) throw new Error(`no agent named "${name}"`)
  if (isOpsAgent(state, name)) throw new Error(OPS_AGENT_KEPT)
  const purgeAfter = new Date(at.getTime() + DELETE_GRACE_DAYS * 86400000)
  // A self agent's account is the owner's own: deleting the agent leaves it alone.
  if (!entry.self) {
    const session = await Session.reuse(state.pds, entry.agent.did, entry.agent.password)
    await session.call('com.atproto.server.deactivateAccount', { body: { deleteAfter: purgeAfter.toISOString() } })
    forgetLogins(entry.agent.did)
  }
  updateState(state, (s) => {
    const e = s.agents[name]
    if (!e) return
    delete s.agents[name]
    if (s.defaultAgent === name) delete s.defaultAgent
    s.deletedAgents = { ...s.deletedAgents, [name]: { ...e, deletedAt: at.toISOString(), purgeAfter: purgeAfter.toISOString() } }
  })
  return { purgeAfter }
}

/** Bring back an agent deleted within its grace period: reactivate its account and list it again. */
export async function restoreAgent(state: State, name: string) {
  const gone = state.deletedAgents?.[name]
  if (!gone) throw new Error(`no deleted agent named "${name}"`)
  if (state.agents[name]) throw new Error(`an agent named "${name}" exists`)
  if (gone.self && Object.values(state.agents).some((a) => a.self && a.agent.did === gone.agent.did)) throw new Error(`${gone.agent.handle} already runs as another agent`)
  if (!gone.self) {
    const session = await Session.reuse(state.pds, gone.agent.did, gone.agent.password)
    await session.call('com.atproto.server.activateAccount', { method: 'POST' })
  }
  updateState(state, (s) => {
    const d = s.deletedAgents?.[name]
    if (!d) return
    const { deletedAt: _, purgeAfter: __, ...entry } = d
    s.agents[name] = entry
    delete s.deletedAgents![name]
  })
}

/** Delete, for good, the accounts of deleted agents whose grace period is over. Returns their names. */
export async function purgeDeletedAgents(state: State, now = new Date()) {
  const purged: string[] = []
  for (const [name, d] of Object.entries(state.deletedAgents ?? {})) {
    if (Date.parse(d.purgeAfter) > now.getTime()) continue
    // A self agent's account is the owner's; its space stays on their PDS for them to keep or delete.
    for (const a of d.self ? [] : [d.agent, d.authority]) {
      if (!a || a.did === state.ops?.did || a.did === state.owner?.did) continue
      try {
        await deleteAccount(state.pds, a.did)
      } catch (e) {
        // Already gone is done; anything else waits for the next sweep.
        if (!(e instanceof XrpcError && e.status === 400)) throw e
      }
    }
    updateState(state, (s) => {
      if (s.deletedAgents) delete s.deletedAgents[name]
    })
    purged.push(name)
  }
  return purged
}

/**
 * Names that can't be handles, on any install. A handle under the PDS's handle domain is also a hostname beside
 * the PDS, so it must not take a common host name: not even an admin's. LANGUID_RESERVED_NAMES adds more
 * (hosted languid.ai adds its own hosts, like sites).
 */
const BUILTIN_HOSTS = 'pds www api app mail smtp imap ftp ns1 ns2 cdn static assets plc relay appview xrpc auth oauth'

/**
 * Names only an admin may give an agent, on any install: admin and root, and the service accounts every Languid
 * makes (ops, training). LANGUID_STAFF_NAMES adds names that could pass for the installation or its staff
 * (hosted languid.ai: support, help, languid, …; Cameron, 2026-12-16).
 */
const BUILTIN_STAFF = 'admin root ops training'

const nameSet = (builtin: string, extra: string | undefined) => new Set([...builtin.split(' '), ...(extra ?? '').toLowerCase().split(/[\s,]+/)].filter(Boolean))

/** Refuses a handle whose first label is reserved: a host name always, a staff name unless `admin`. */
export function checkHandle(handle: string, opts: { admin?: boolean } = {}) {
  const label = handle.split('.')[0].toLowerCase()
  if (nameSet(BUILTIN_HOSTS, getEnv('LANGUID_RESERVED_NAMES')).has(label)) throw new Error(`"${label}" is reserved for one of this installation's host names; choose another`)
  if (nameSet(BUILTIN_STAFF, getEnv('LANGUID_STAFF_NAMES')).has(label) && !opts.admin) {
    throw new Error(`"${label}" is a reserved name: it could pass for this installation or its staff, so only an admin can use it; choose another`)
  }
}

/**
 * The agent name a full handle gives, on a PDS whose handles end in `domain` (".languid.ai"):
 * "design.languid.ai" is "design". A bare name is refused, so no one has to guess which handle it becomes.
 */
export function agentNameFromHandle(input: string, domain: string): string {
  const handle = input.trim().replace(/^@/, '').toLowerCase()
  const dot = handle.indexOf('.')
  if (dot < 0) throw new Error(`give the agent's full handle, like ${handle}${domain}`)
  const name = handle.slice(0, dot)
  if (handle.slice(dot) !== domain) throw new Error(`agents made here get a handle ending in ${domain}, like ${name}${domain}`)
  return name
}

/** Change an account's handle on its PDS (and so in its DID document). */
export async function moveHandle(pds: string, account: Account, handle: string, opts: { reserved?: boolean } = {}) {
  if (!opts.reserved) checkHandle(handle)
  const session = await Session.reuse(pds, account.did, account.password)
  await session.call('com.atproto.identity.updateHandle', { body: { handle } })
  account.handle = handle
}

/**
 * Every account this installation made: the owner, space authorities (per owner, and old per-agent
 * ones) and agents. Once per DID: the ops agent's account is the ops account (adoptOpsAgent).
 */
export function knownAccounts(state: State): Account[] {
  const seen = new Set<string>()
  return [
    // An owner bound by OAuth sign-in has an account on their own PDS, not one this installation made.
    state.owner?.password ? (state.owner as Account) : undefined,
    state.ops,
    ...Object.values(state.authorities ?? {}),
    // Self agents' accounts are their owners', on their own PDSes: never this installation's.
    ...Object.values(state.agents).flatMap((a) => (a.self ? [] : [a.agent, a.authority])),
    // Deleted agents' accounts are deactivated, not gone, until their grace period ends.
    ...Object.values(state.deletedAgents ?? {}).flatMap((a) => (a.self ? [] : [a.agent, a.authority])),
  ].filter((a): a is Account => !!a && !seen.has(a.did) && !!seen.add(a.did))
}

/**
 * Move every account this installation made (owner, space authorities, agents) to a handle
 * domain: "scout.pds.languid.ai" becomes "scout.languid.ai". DIDs don't change. With `apply` false,
 * only reports what would move. State is saved after each account, so a failure can be resumed.
 */
export async function rehandle(state: State, domain: string, apply: boolean) {
  const accounts = knownAccounts(state)
  const moves: { did: string; from: string; to: string }[] = []
  for (const account of accounts) {
    const to = `${account.handle.split('.')[0]}${domain}`
    if (account.handle === to) continue
    moves.push({ did: account.did, from: account.handle, to })
    if (!apply) continue
    await moveHandle(state.pds, account, to, { reserved: account.did === state.ops?.did })
    // The ops agent holds the ops account too: keep both copies on the new handle.
    const ops = state.agents[OPS_AGENT]
    if (ops && ops.agent.did === account.did) ops.agent.handle = to
    if (state.ops?.did === account.did) state.ops.handle = to
    saveState(state)
  }
  return moves
}

/** The PDS's own reserved-handle refusal (@atproto/pds reservedSubdomains), not a taken handle. */
const pdsReserved = (e: unknown) => e instanceof XrpcError && e.error === 'HandleNotAvailable' && /reserved/i.test(e.message)

/**
 * Make an account on this installation's PDS. `admin` lets an admin's agent take a name reserved by
 * Languid's staff list (checkHandle) or by the PDS's own list: the PDS refuses a reserved handle at
 * createAccount, so the account is made under a throwaway handle and moved with the admin
 * updateAccountHandle, which the reference PDS lets take any valid handle (allowAnyValid).
 */
export async function createAccount(pds: string, handle: string, password = crypto.randomBytes(24).toString('base64url'), opts: { reserved?: boolean; admin?: boolean } = {}): Promise<Account> {
  if (!opts.reserved) checkHandle(handle, { admin: opts.admin })
  const make = async (h: string) => {
    const { code } = await xrpc(pds, 'com.atproto.server.createInviteCode', { body: { useCount: 1 }, headers: adminAuth() })
    return (await xrpc(pds, 'com.atproto.server.createAccount', { body: { handle: h, email: `${h}@languid.invalid`, password, inviteCode: code } })).did as string
  }
  try {
    return { handle, did: await make(handle), password }
  } catch (e) {
    const label = handle.split('.')[0]
    if (!pdsReserved(e)) throw e
    if (!opts.admin && !opts.reserved) throw new Error(`"${label}" is a name the PDS keeps for itself; only an admin can use it. Choose another`)
  }
  const did = await make(`tmp-${crypto.randomBytes(5).toString('hex')}${handle.slice(handle.indexOf('.'))}`)
  try {
    await xrpc(pds, 'com.atproto.admin.updateAccountHandle', { body: { did, handle }, headers: adminAuth() })
  } catch (e) {
    await deleteAccount(pds, did).catch((e) => dropped('deleting an account whose reserved handle could not be set', e))
    throw e
  }
  return { handle, did, password }
}

export async function ensureOwner(state: State, handle: string): Promise<Account> {
  if (state.owner) {
    if (state.owner.handle !== handle) throw new Error(`Owner already set to ${state.owner.handle}`)
    if (!state.owner.password) throw new Error(`${handle} is already the owner, and signs in with OAuth`)
    return state.owner as Account
  }
  const made = await createAccount(state.pds, handle)
  state.owner = made
  saveState(state)
  return made
}

/**
 * Make an account that already exists its owner (and admin), without a password: the account can be on
 * any PDS, including one that takes only OAuth (vlpds). The owner then signs in on the service's page, and
 * the service acts as them through that OAuth sign-in (installationAuthority). Running it again for the
 * same handle drops a password kept from before.
 */
export async function bindOwner(state: State, handle: string): Promise<OwnerAccount> {
  handle = handle.replace(/^@/, '').toLowerCase()
  if (state.owner && state.owner.handle !== handle) throw new Error(`this installation already has owner ${state.owner.handle} (${state.owner.did})`)
  const did = state.owner?.did ?? (await handleDid(handle, state.pds).catch((e) => {
    throw new Error(`couldn't look up ${handle}: ${e instanceof Error ? e.message : String(e)}`)
  }))
  if (!did) throw new Error(`${handle} isn't a handle that resolves to an account`)
  // An install with no PDS of its own (no LANGUID_PDS and no admin password, an owner on Bluesky's, say) works against
  // the owner's: it makes no accounts there, and only signs in as the accounts their owners give it.
  if (!getEnv('LANGUID_PDS') && !makesAccounts()) state.pds = (await resolveRepo(did, state.pds)).pds
  state.owner = { handle, did }
  saveState(state)
  return state.owner
}

/**
 * Make an account that already exists on this installation's PDS its owner (and admin), with its
 * password, instead of creating a new account. The fallback to bindOwner, for a PDS whose Spaces take password sessions. The password is kept like an owner password (sealed
 * with LANGUID_SECRET_KEY): the service signs in as the owner with it to make agents' spaces and
 * publish Languid's space types. A Spaces alpha PDS also takes an app password; the beta refuses
 * app-password sessions on every space method, so there it must be the account's own password.
 */
export async function adoptOwner(state: State, handle: string, password: string): Promise<Account> {
  handle = handle.replace(/^@/, '').toLowerCase()
  // Run again with a new password (the old one changed or revoked), it replaces the one kept.
  if (state.owner && state.owner.handle !== handle) throw new Error(`this installation already has owner ${state.owner.handle} (${state.owner.did})`)
  if (state.owner?.password === password) return state.owner as Account
  const did = state.owner?.did ?? (await resolveHandle(state.pds, handle))
  if (!did) throw new Error(`${handle} isn't a handle ${state.pds} can find`)
  let session: Session
  try {
    session = await Session.login(state.pds, did, password)
  } catch (e) {
    throw new Error(`couldn't sign in as ${handle} on ${state.pds} (${e instanceof XrpcError ? e.message : String(e)}). The account must be on this PDS; give its password.`)
  }
  if (isAppPasswordSession(session) && spaceUriForm() === 'new') {
    throw new Error(`that's an app password: ${state.pds} runs the Spaces beta, which refuses app passwords for spaces. Give ${handle}'s own password.`)
  }
  const owner = { handle, did, password }
  state.owner = owner
  saveState(state)
  return owner
}

export { refusesPasswordSessions } from './atproto/xrpc.ts'

/** What to tell a self-hoster whose PDS refuses the password sessions of agent accounts Languid makes on it, with the PDS's own error. */
export function oauthOnlyAgentPds(pds: string, e: XrpcError): string {
  return `${new URL(pds).host} refused the new agent's password sign-in for Spaces (${e.message}). ` +
    `It takes only OAuth for Spaces, so Languid can't run agent accounts it makes there. On New agent, pick Your account or Another account instead, or run Languid's agents on a PDS whose Spaces take password sign-ins.`
}

/** Whether a password session was made with an app password (its token's scope says so). */
export function isAppPasswordSession(session: Session): boolean {
  try {
    const payload = JSON.parse(Buffer.from(session.data.accessJwt.split('.')[1], 'base64url').toString('utf8'))
    return typeof payload.scope === 'string' && payload.scope.startsWith('com.atproto.appPass')
  } catch {
    return false
  }
}

export { DEFAULT_SYSTEM_PROMPT } from './tools.ts'

/** A new agent's starting block as the file it starts with (src/files.ts). */
export function newFileOf(b: Block): FileRecord {
  const { block: _b, ...f } = fileOfBlock(b, pathOfLabel(b.label), b.updatedAt)
  return f
}

export function initialBlocks(name: string, agentDid: string, ownerDid: string, ownerAbout = '', onboarding?: string): Block[] {
  const t = now()
  const setup: Block[] = onboarding
    ? [{ label: ONBOARDING_LABEL, description: ONBOARDING_DESCRIPTION, value: onboarding, limit: 5000, readOnly: false, pinned: true, subject: ownerDid, updatedAt: t }]
    : []
  return [
    {
      label: 'persona',
      description: 'Who you are: your name, character, and how you work.',
      value: personaMemory(name, agentDid === ownerDid),
      limit: 5000,
      readOnly: false,
      pinned: true,
      subject: agentDid,
      updatedAt: t,
    },
    {
      label: 'owner',
      description: 'What you know about your principal: preferences, projects, context.',
      value: ownerAbout,
      limit: 5000,
      readOnly: false,
      pinned: true,
      subject: ownerDid,
      updatedAt: t,
    },
    {
      label: 'notes',
      description: 'Scratch notes: longer-lived facts that do not need to be in every turn.',
      value: '',
      limit: 20000,
      readOnly: false,
      pinned: false,
      updatedAt: t,
    },
    ...setup,
  ]
}

/** Clean up what someone typed into a web form ("My Agent" -> "my-agent") before checkAgentName. */
export function normalizeAgentName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function checkAgentName(name: string) {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || name.endsWith('-') || name.includes('--')) {
    throw new Error('Agent name: lowercase letters, digits, single dashes (cannot end with a dash)')
  }
}

/** An agent's space: anchored on its owner's DID, keyed by the agent's name. */
export const agentSpaceRef = (authorityDid: string, name: string) => formatSpaceUri({ spaceDid: authorityDid, spaceType: NSID.spaceAgent, skey: name })

/** The authority DID a space ref is anchored on. */
export const spaceAuthorityDid = (space: string) => spaceDidOf(space)

/** An account acting as the authority of its own spaces. */
export interface Authority {
  did: string
  call: PdsCall
}

let ownerSignIn: ((did: string) => Promise<PdsCall>) | undefined
/** How the service acts as an installation owner it holds no password for: their OAuth sign-in (set by the service, src/server.ts). */
export function setOwnerSignIn(fn: ((did: string) => Promise<PdsCall>) | undefined) {
  ownerSignIn = fn
}

/** The message for an owner who signs in with OAuth, where only a password would do. */
export function ownerSignsInWithOAuth(owner: { handle: string }): string {
  return `${owner.handle} signs in with OAuth, and only the running Languid service holds that sign-in: do this from the service's pages instead`
}

/**
 * The installation owner as the authority of their agents' spaces: signed in with the password this
 * installation holds, or, for an owner bound without one (bindOwner), through their OAuth sign-in.
 */
export async function installationAuthority(state: StateView): Promise<Authority> {
  const owner = state.owner
  if (!owner) throw new Error('no owner account yet; create one first with: languid init')
  if (owner.password) {
    const session = await Session.reuse(state.pds, owner.did, owner.password)
    return { did: owner.did, call: (nsid, opts) => session.call(nsid, opts) }
  }
  if (!ownerSignIn) throw new Error(ownerSignsInWithOAuth(owner))
  return { did: owner.did, call: await ownerSignIn(owner.did) }
}

/**
 * The service's ops account, signed in: made on this installation's PDS (as ops.<handle domain>) the
 * first time it's needed, and kept in state like the owner's. `read`/`save` are the service's state.
 */
/**
 * The handle of one of the service's own accounts (ops, training): ops.<handle domain>. Tests set
 * LANGUID_SERVICE_ACCOUNT_SUFFIX (test/setup-home.ts): many test services share one dev PDS, and a second one making
 * ops.test was refused "Handle already taken" (CI, 2026-12-15).
 */
const serviceHandle = (kind: string, domain: string) => `${kind}${getEnv('LANGUID_SERVICE_ACCOUNT_SUFFIX') ?? ''}${domain}`

let opsMaking: Promise<Account> | undefined
export async function opsAuthority(read: () => State, save: (s: State) => void = saveState): Promise<Authority> {
  let account = read().ops
  if (!account) {
    opsMaking ??= (async () => {
      const state = read()
      if (state.ops) return state.ops
      const made = await createAccount(state.pds, serviceHandle('ops', await handleDomain(state.pds)), undefined, { reserved: true })
      const fresh = read()
      fresh.ops = made
      save(fresh)
      return made
    })().finally(() => {
      opsMaking = undefined
    })
    account = await opsMaking
  }
  const session = await Session.reuse(read().pds, account.did, account.password)
  return { did: account.did, call: (nsid, opts) => session.call(nsid, opts) }
}

/** The service's training account, signed in: made on this installation's PDS (as training.<handle domain>) the first time it's needed (src/training.ts). */
let trainingMaking: Promise<Account> | undefined
export async function trainingAuthority(read: () => State, save: (s: State) => void = saveState): Promise<Authority> {
  let account = read().training
  if (!account) {
    trainingMaking ??= (async () => {
      const state = read()
      if (state.training) return state.training
      const made = await createAccount(state.pds, serviceHandle('training', await handleDomain(state.pds)), undefined, { reserved: true })
      const fresh = read()
      fresh.training = made
      save(fresh)
      return made
    })().finally(() => {
      trainingMaking = undefined
    })
    account = await trainingMaking
  }
  const session = await Session.reuse(read().pds, account.did, account.password)
  return { did: account.did, call: (nsid, opts) => session.call(nsid, opts) }
}

/**
 * Create (or reopen) the agent space `name` under `authority`, with `members` as read/write members.
 * Reopening an existing space keeps its records; that is what lets a failed migration be re-run.
 */
export async function openAgentSpace(authority: Authority, name: string, members: string[]): Promise<string> {
  const space = agentSpaceRef(authority.did, name)
  let made = false
  try {
    await authority.call('com.atproto.space.getSpace', { params: { space } })
  } catch (e) {
    if (!(e instanceof XrpcError && e.error === 'SpaceNotFound')) throw e
    const created = await authority.call('com.atproto.space.createSpace', {
      body: { spaceType: NSID.spaceAgent, skey: name, policy: { $type: 'com.atproto.memberspace.policy' } },
    })
    made = true
    if (!sameSpaceUri(created.space, space)) throw new Error(`createSpace returned ${created.space}, expected ${space}`)
  }
  try {
    await putMembersRetrying(authority, space, members)
  } catch (e) {
    // A space made just now and left without members only uses up the name: delete it. A space
    // that was already there keeps its records (a re-run migration needs them).
    if (made) {
      try {
        await authority.call('com.atproto.space.deleteSpace', { body: { space } })
      } catch (cleanup) {
        console.warn(`languid: could not delete the empty space ${space} after putMembers failed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`)
      }
    }
    throw e
  }
  return space
}

/** What straySpaces found for one name, and what it did. */
export type StraySpace = { name: string; space: string; status: 'gone' | 'empty' | 'deleted' | 'kept'; reason?: string }

/**
 * The owner's agent spaces left by an agent that was never made (a create that failed after its
 * space): for each name, whether the space is there, and whether it holds anything. With `remove`,
 * deletes each one that has no members but the owner and no records in the owner's repo. A name an
 * agent uses (`inUse`) is never touched.
 */
export async function straySpaces(authority: Authority, names: string[], inUse: (name: string) => boolean, remove = false): Promise<StraySpace[]> {
  const out: StraySpace[] = []
  for (const name of names) {
    let space = ''
    try {
      checkAgentName(name)
      space = agentSpaceRef(authority.did, name)
      if (inUse(name)) {
        out.push({ name, space, status: 'kept', reason: 'an agent uses this name' })
        continue
      }
      try {
        await authority.call('com.atproto.space.getSpace', { params: { space } })
      } catch (e) {
        if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.status === 404)) {
          out.push({ name, space, status: 'gone' })
          continue
        }
        throw e
      }
      const page = await authority.call<{ members?: { did: string }[] }>('com.atproto.memberspace.listMembers', { params: { space, limit: 100 } })
      const others = (page.members ?? []).map((m) => m.did).filter((did) => did !== authority.did)
      if (others.length) {
        out.push({ name, space, status: 'kept', reason: `has members: ${others.join(', ')}` })
        continue
      }
      let records: unknown[] = []
      try {
        records = (await authority.call<{ records?: unknown[] }>('com.atproto.space.listRecords', { params: { space, repo: authority.did, limit: 1, excludeValues: true } })).records ?? []
      } catch (e) {
        if (!(e instanceof XrpcError && e.error === 'RepoNotFound')) throw e
      }
      if (records.length) {
        out.push({ name, space, status: 'kept', reason: 'holds records' })
        continue
      }
      if (!remove) {
        out.push({ name, space, status: 'empty' })
        continue
      }
      await authority.call('com.atproto.space.deleteSpace', { body: { space } })
      out.push({ name, space, status: 'deleted' })
    } catch (e) {
      out.push({ name, space, status: 'kept', reason: e instanceof Error ? e.message : String(e) })
    }
  }
  return out
}

/** The longest a rate-limited putMembers waits before trying again; a longer Retry-After fails at once. */
export const PUT_MEMBERS_MAX_WAIT_MS = 20_000
const PUT_MEMBERS_TRIES = 4

/** putMembers, tried again after a 429: as long as Retry-After asks (up to PUT_MEMBERS_MAX_WAIT_MS), else 1, 2, 4 s. */
async function putMembersRetrying(authority: Authority, space: string, members: string[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await authority.call('com.atproto.memberspace.putMembers', {
        body: { space, members: members.map((did) => ({ did, read: true, write: true })) },
      })
      return
    } catch (e) {
      if (!(e instanceof XrpcError && e.status === 429) || attempt + 1 >= PUT_MEMBERS_TRIES) throw e
      const wait = e.retryAfterMs ?? 1000 * 2 ** attempt
      if (wait > PUT_MEMBERS_MAX_WAIT_MS) throw e
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

/**
 * Create an agent: its account on this PDS, and its space under its owner's DID. Without `owner`
 * the agent belongs to the installation owner. For any other owner, pass who they are and a way
 * to act as them on their PDS (their OAuth session).
 */
export async function createAgent(
  state: State,
  name: string,
  opts: {
    model?: { provider: string; model: string }
    owner?: { did: string; handle: string; call: PdsCall }
    /** What the owner block starts with: what the owner said they use Languid for (ownerProfileMemory). */
    ownerAbout?: string
    /** The onboarding block's value (onboardingMemory), pinned for the agent to walk the owner through setup. */
    onboarding?: string
    /** The caller is an admin: they may take a reserved name (checkHandle, createAccount). */
    admin?: boolean
  } = {},
): Promise<AgentEntry> {
  if (state.agents[name]) throw new Error(`Agent "${name}" already exists`)
  if (state.deletedAgents?.[name]) throw new Error(`Agent "${name}" was deleted and can be restored until ${state.deletedAgents[name].purgeAfter.slice(0, 10)}; choose another name`)
  checkAgentName(name)
  // The name becomes the new account's handle, and the PDS refuses a label under 3 characters.
  if (name.length < 3) throw new Error('Agent name: at least 3 characters')
  const local = !opts.owner || opts.owner.did === state.owner?.did
  const authority: Authority = local ? await installationAuthority(state) : { did: opts.owner!.did, call: opts.owner!.call }
  const owner = { did: authority.did, handle: local ? state.owner!.handle : opts.owner!.handle }

  // Check the handle before creating anything, so a clash can't leave half an agent behind.
  const domain = await handleDomain(state.pds)
  const handle = `${name}${domain}`
  const takenDid = await resolveHandle(state.pds, handle)
  if (takenDid && state.ops?.did === takenDid) {
    throw new Error(`can't create agent "${name}": ${handle} is this installation's reserved ops service account; choose another name`)
  }
  checkHandle(handle, { admin: opts.admin })
  if (takenDid) {
    const known = knownAccounts(state).some((a) => a.did === takenDid) || !!state.owners?.[takenDid]
    if (known) {
      throw new Error(`can't create agent "${name}": the handle ${handle} is already used by another account on this installation; choose another name`)
    }
    throw new Error(
      `can't create agent "${name}": the handle ${handle} is already registered on ${state.pds}, but not by this installation.\n` +
        `  Use a different agent name, or see leftover accounts with: languid admin prune`,
    )
  }
  // The owner's PDS creates the space; find out that it can before making an account that would be left over.
  try {
    await authority.call('com.atproto.space.getSpace', { params: { space: agentSpaceRef(authority.did, name) } })
    throw new Error(`${owner.handle} already has a space for an agent named "${name}"; use a different name`)
  } catch (e) {
    if (!(e instanceof XrpcError)) throw e
    if (e.error !== 'SpaceNotFound') throw new Error(`can't create a space as ${owner.handle}: ${e.message}. Their PDS has to support atproto Spaces.`)
  }
  const agent = await createAccount(state.pds, handle, undefined, { admin: opts.admin })
  let space: string
  let agentSession: Session
  try {
    space = await openAgentSpace(authority, name, [owner.did, agent.did])
    agentSession = await Session.reuse(state.pds, agent.did, agent.password)
    // A PDS whose Spaces take only OAuth (vlpds) refuses the agent's password session: find out before the agent is saved.
    await agentSession.call('com.atproto.space.getSpace', { params: { space } }).catch((e: unknown) => {
      if (refusesPasswordSessions(e)) throw new Error(oauthOnlyAgentPds(state.pds, e as XrpcError))
    })
  } catch (e) {
    await deleteAccount(state.pds, agent.did).catch((e) => dropped('deleting a half-made agent account after a failed create', e))
    throw e
  }

  const entry: AgentEntry = { name, agent, owner: owner.did, space }
  updateState(state, (s) => {
    s.agents[name] = entry
  })

  // The only public records: the owner link, provable from both sides (PUBLIC_COLLECTIONS). The
  // agent's name and everything else is private, in the space.
  const t = now()
  const putPublic = (s: Session, collection: string, rkey: string, record: object) =>
    s.call('com.atproto.repo.putRecord', {
      body: { repo: s.did, collection, rkey, record: { $type: collection, ...record } },
    })
  await putPublic(agentSession, NSID.agentOwner, 'self', { owner: owner.did, space, createdAt: t })
  // Agents say they're bots, so apps (and group apps) can mark them.
  await ensureBotLabel(agentSession).catch((e) => console.warn(`manager: bot label for ${agent.did} failed: ${e instanceof Error ? e.message : e}`))
  // The owner's half of the link goes in the owner's public repo. Only the installation owner's:
  // a signed-in owner grants nothing on their repo.
  if (local && state.owner?.password) {
    const ownerSession = await Session.reuse(state.pds, state.owner.did, state.owner.password)
    await putPublic(ownerSession, NSID.agentLink, agent.did, { agent: agent.did, createdAt: t })
  }

  // Private state in the agent space, authored by the agent.
  const repo = new SpaceRepo(agentSession, space)
  const model = opts.model ?? installDefaultModel() ?? DEFAULT_MODEL
  const config: AgentConfig = {
    ...model,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    createdAt: t,
    updatedAt: t,
  }
  // One commit, not one per record: a room making agents at once queues on the PDS's writes.
  const create = (collection: string, rkey: string, value: object) => ({ op: 'create' as const, collection, rkey, value: { $type: collection, ...value } })
  const writes = [
    create(NSID.agentConfig, 'self', config),
    ...initialBlocks(name, agent.did, owner.did, opts.ownerAbout, opts.onboarding).map((b) => create(NSID.file, tid(), newFileOf(b))),
    ...toolDefinitionRecords().map((d) => create(NSID.toolDefinition, d.name, d)),
  ]
  for (let i = 0; i < writes.length; i += 100) await repo.applyWrites(writes.slice(i, i + 100))
  return entry
}

/**
 * The `bot` self-label on an agent account's profile (com.atproto.label.defs#selfLabels), keeping the
 * rest of the profile. Apps read it to show the account is an agent. Never for a self agent: that
 * profile is its owner's own. Returns whether it wrote.
 */
export async function ensureBotLabel(session: AgentSession): Promise<boolean> {
  const where = { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' }
  const old = await session
    .call<{ value?: Record<string, unknown> }>('com.atproto.repo.getRecord', { params: where })
    .then((r) => r.value ?? {})
    .catch((e) => {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400)) return {} as Record<string, unknown>
      throw e
    })
  const labels = old.labels as { $type?: string; values?: { val?: unknown }[] } | undefined
  const values = Array.isArray(labels?.values) ? labels.values : []
  if (values.some((v) => v?.val === 'bot')) return false
  const record = { ...old, $type: 'app.bsky.actor.profile', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [...values, { val: 'bot' }] } }
  await session.call('com.atproto.repo.putRecord', { body: { ...where, record } })
  return true
}

/**
 * Take the `bot` self-label off the account's profile, keeping the rest (other self-labels included). For an owner's own
 * account that ran as an agent (the Colibri page's Remove bot label). Returns whether it wrote.
 */
export async function removeBotLabel(session: AgentSession): Promise<boolean> {
  const where = { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' }
  const r = await session.call<{ value?: Record<string, unknown> }>('com.atproto.repo.getRecord', { params: where }).catch((e) => {
    if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400)) return {} as { value?: undefined }
    throw e
  })
  const old = r.value
  const labels = old?.labels as { $type?: string; values?: { val?: unknown }[] } | undefined
  const values = Array.isArray(labels?.values) ? labels.values : []
  if (!old || !values.some((v) => v?.val === 'bot')) return false
  const kept = values.filter((v) => v?.val !== 'bot')
  const { labels: _labels, ...rest } = old
  const record = { ...rest, $type: 'app.bsky.actor.profile', ...(kept.length ? { labels: { $type: 'com.atproto.label.defs#selfLabels', values: kept } } : {}) }
  await session.call('com.atproto.repo.putRecord', { body: { ...where, record } })
  return true
}

/** Whether the account's profile carries the `bot` self-label: an account that is an agent, not a person. */
export async function hasBotLabel(session: AgentSession): Promise<boolean> {
  const r = await session
    .call<{ value?: { labels?: { values?: { val?: unknown }[] } } }>('com.atproto.repo.getRecord', { params: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self' } })
    .catch((e) => {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400)) return {} as { value?: undefined }
      throw e
    })
  const values = r.value?.labels?.values
  return Array.isArray(values) && values.some((v) => v?.val === 'bot')
}

/** The ops agent's name: the service's ops account, adopted as an agent of the installation owner. */
export const OPS_AGENT = 'ops'

/** Why the ops agent can't be deleted or moved to another handle. */
export const OPS_AGENT_KEPT = "The ops agent is Languid's own ops account: it writes the service's ops log and sends messages from Languid, so it can't be deleted or moved to another handle."

/** Whether `name` is the ops agent: the agent whose account is the service's ops account. */
export function isOpsAgent(state: StateView, name: string): boolean {
  const entry = state.agents[name]
  return !!entry && !!state.ops && entry.agent.did === state.ops.did
}

const OPS_SYSTEM_PROMPT = `${DEFAULT_SYSTEM_PROMPT}

You are also this Languid service's operations agent. Your account is the service's ops account: it keeps the ops log, the sign-up funnel and messages from Languid. Use ops_log to read errors, crashes, stalls, bugs and problem reports (mode "reports") and the sign-up funnel (mode "funnel"), and feedback_inbox to read the feedback and error reports agents share with the maintainer. Report what matters to your principal, who runs this service: what broke, how often, since when, and which version, grouped and deduplicated, with no padding. You never read, ask for or guess at the content of anyone's agents (their messages, memory or tool calls): the ops log holds metadata and scrubbed errors only, and that is all you work from. You change nothing outside your own memory.`

const OPS_PERSONA = "I am ops, this Languid service's operations agent. I read the ops log, the sign-up funnel and the feedback agents share with the maintainer, and report what matters to my owner, who runs the service. I never look at the content of anyone's agents."

/**
 * Make the service's ops account (`state.ops`, src/ops.ts) an agent named "ops" of the installation
 * owner, keeping its account: its space under the owner, the public owner link, its config, blocks
 * and tool definitions, as createAgent writes them. Nothing happens without an ops account or an
 * installation owner, or once `state.agents.ops` exists; returns the new entry only when it made one.
 * Safe to re-run after a failure: the space is reopened and private records already there are kept.
 */
export async function adoptOpsAgent(state: State, opts: { model: { provider: string; model: string } }): Promise<AgentEntry | undefined> {
  const ops = state.ops
  const owner = state.owner
  if (!ops || !owner || state.agents[OPS_AGENT]) return undefined
  const authority = await installationAuthority(state)
  const space = await openAgentSpace(authority, OPS_AGENT, [owner.did, ops.did])

  const agentSession = await Session.reuse(state.pds, ops.did, ops.password)
  const t = now()
  const putPublic = (s: Session, collection: string, rkey: string, record: object) =>
    s.call('com.atproto.repo.putRecord', { body: { repo: s.did, collection, rkey, record: { $type: collection, ...record } } })
  await putPublic(agentSession, NSID.agentOwner, 'self', { owner: owner.did, space, createdAt: t })
  if (owner.password) {
    const ownerSession = await Session.reuse(state.pds, owner.did, owner.password)
    await putPublic(ownerSession, NSID.agentLink, ops.did, { agent: ops.did, createdAt: t })
  }

  const repo = new SpaceRepo(agentSession, space)
  if (!(await repo.get(NSID.agentConfig, 'self'))) {
    const config: AgentConfig = { ...opts.model, systemPrompt: OPS_SYSTEM_PROMPT, createdAt: t, updatedAt: t }
    const blocks = initialBlocks(OPS_AGENT, ops.did, owner.did).map((b) => (b.label === 'persona' ? { ...b, value: OPS_PERSONA } : b))
    const create = (collection: string, rkey: string, value: object) => ({ op: 'create' as const, collection, rkey, value: { $type: collection, ...value } })
    const writes = [
      create(NSID.agentConfig, 'self', config),
      ...blocks.map((b) => create(NSID.file, tid(), newFileOf(b))),
      ...toolDefinitionRecords().map((d) => create(NSID.toolDefinition, d.name, d)),
    ]
    for (let i = 0; i < writes.length; i += 100) await repo.applyWrites(writes.slice(i, i + 100))
  }

  // Its own copy of the ops account, so nothing that reads agents' accounts sees a difference.
  const entry: AgentEntry = { name: OPS_AGENT, agent: { ...ops }, owner: owner.did, space }
  let made = true
  updateState(state, (s) => {
    if (s.agents[OPS_AGENT]) made = false
    else s.agents[OPS_AGENT] = structuredClone(entry)
  })
  return made ? entry : undefined
}

/**
 * Run an account the owner already has, on any PDS, as their agent (An account you already have): `session` is that
 * account's OAuth sign-in with SELF_AGENT_SCOPE, `owner` acts through the owner's own sign-in. The space is under the
 * owner's DID with both as members, as createAgent makes it; the agent writes its public owner link and its private state
 * with its own session. Nothing goes on this installation's PDS, and the account stays the owner's to keep.
 */
export async function createLinkedAgent(
  state: State,
  name: string,
  opts: {
    owner: { did: string; handle: string; call: PdsCall }
    agent: { did: string; handle: string }
    session: AgentSession
    pds?: string
    model?: { provider: string; model: string }
    ownerAbout?: string
    onboarding?: string
  },
): Promise<AgentEntry> {
  const { owner, agent, session } = opts
  if (session.did !== agent.did) throw new Error('the sign-in is for another account')
  if (agent.did === owner.did) throw new Error('that is your own account: choose Your own account instead')
  if (state.agents[name]) throw new Error(`Agent "${name}" already exists`)
  if (state.deletedAgents?.[name]) throw new Error(`Agent "${name}" was deleted and can be restored until ${state.deletedAgents[name].purgeAfter.slice(0, 10)}; choose another name`)
  checkAgentName(name)
  const already = Object.values(state.agents).find((a) => a.agent.did === agent.did)
  if (already) throw new Error(`${agent.handle} already runs as the agent "${already.name}"`)
  const authority: Authority = { did: owner.did, call: owner.call }
  // Reopening keeps what's there: linking the account again picks up its old space.
  const space = await openAgentSpace(authority, name, [owner.did, agent.did]).catch((e: unknown) => {
    if (e instanceof XrpcError) throw new Error(`can't make a space as ${owner.handle}: ${e.message}. Your PDS has to support atproto Spaces.`)
    throw e
  })
  const t = now()
  // The one public record on the agent's side: the owner link, as every agent has.
  await session.call('com.atproto.repo.putRecord', { body: { repo: agent.did, collection: NSID.agentOwner, rkey: 'self', record: { $type: NSID.agentOwner, owner: owner.did, space, createdAt: t } } })
  await ensureBotLabel(session).catch((e) => console.warn(`manager: bot label for ${agent.did} failed: ${e instanceof Error ? e.message : e}`))
  const repo = new SpaceRepo(session, space)
  if (!(await repo.get(NSID.agentConfig, 'self'))) {
    const model = opts.model ?? installDefaultModel() ?? DEFAULT_MODEL
    const config: AgentConfig = { ...model, systemPrompt: DEFAULT_SYSTEM_PROMPT, createdAt: t, updatedAt: t }
    const create = (collection: string, rkey: string, value: object) => ({ op: 'create' as const, collection, rkey, value: { $type: collection, ...value } })
    const writes = [
      create(NSID.agentConfig, 'self', config),
      ...initialBlocks(agent.handle, agent.did, owner.did, opts.ownerAbout, opts.onboarding).map((b) => create(NSID.file, tid(), newFileOf(b))),
      ...toolDefinitionRecords().map((d) => create(NSID.toolDefinition, d.name, d)),
    ]
    for (let i = 0; i < writes.length; i += 100) await repo.applyWrites(writes.slice(i, i + 100))
  }
  const entry: AgentEntry = { name, agent: { did: agent.did, handle: agent.handle, password: '' }, owner: owner.did, space, self: true, linked: true, ...(opts.pds ? { pds: opts.pds } : {}) }
  updateState(state, (s) => {
    s.agents[name] = entry
  })
  return entry
}

/** How the service acts as a self agent: its owner's OAuth sign-in (server.ts sets it; the CLI has none). */
let selfAgentSession: ((did: string) => Promise<AgentSession>) | undefined
export function setSelfAgentSessions(fn: ((did: string) => Promise<AgentSession>) | undefined) {
  selfAgentSession = fn
}

export async function agentSession(state: StateView, entry: AgentView): Promise<AgentSession> {
  if (entry.self) {
    if (!selfAgentSession) throw new Error(`${entry.agent.handle} runs as an agent through its own sign-in, which only the Languid service holds`)
    return selfAgentSession(entry.agent.did)
  }
  // By DID: a handle can change under a running store (settings), and the DID can't.
  return Session.reuse(state.pds, entry.agent.did, entry.agent.password)
}

/** An agent's name for an account that runs itself as one: its handle with dashes for dots, cut to fit (cameron.stream: cameron-stream). */
export function selfAgentName(handle: string): string {
  const base = handle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 31).replace(/-+$/, '')
  return base || 'agent'
}

/**
 * Run an owner's own account as an agent: the agent's DID is theirs, and its space is under their DID
 * on their PDS with them as its one member. `session` is their OAuth sign-in with SELF_AGENT_SCOPE.
 * Nothing goes on this installation's PDS and no public record is written: the account's public repo
 * is theirs. The agent writes its private state (config, blocks, tool definitions) as createAgent does.
 */
export async function createSelfAgent(
  state: State,
  name: string,
  opts: {
    owner: { did: string; handle: string }
    session: AgentSession
    pds?: string
    model?: { provider: string; model: string }
    ownerAbout?: string
    onboarding?: string
  },
): Promise<AgentEntry> {
  const { owner, session } = opts
  if (session.did !== owner.did) throw new Error('a self agent acts as its owner')
  if (state.agents[name]) throw new Error(`Agent "${name}" already exists`)
  if (state.deletedAgents?.[name]) throw new Error(`Agent "${name}" was deleted and can be restored until ${state.deletedAgents[name].purgeAfter.slice(0, 10)}; choose another name`)
  checkAgentName(name)
  const already = Object.values(state.agents).find((a) => a.self && a.agent.did === owner.did)
  if (already) throw new Error(`${owner.handle} already runs as the agent "${already.name}"`)
  const authority: Authority = { did: owner.did, call: (nsid, o) => session.call(nsid, o) }
  // Reopening keeps what's there: running the account as an agent again picks up its old space.
  const space = await openAgentSpace(authority, name, [owner.did]).catch((e: unknown) => {
    if (e instanceof XrpcError) throw new Error(`can't make a space as ${owner.handle}: ${e.message}. Their PDS has to support atproto Spaces.`)
    throw e
  })
  const repo = new SpaceRepo(session, space)
  const t = now()
  if (!(await repo.get(NSID.agentConfig, 'self'))) {
    const model = opts.model ?? installDefaultModel() ?? DEFAULT_MODEL
    const config: AgentConfig = { ...model, systemPrompt: DEFAULT_SYSTEM_PROMPT, createdAt: t, updatedAt: t }
    const create = (collection: string, rkey: string, value: object) => ({ op: 'create' as const, collection, rkey, value: { $type: collection, ...value } })
    const writes = [
      create(NSID.agentConfig, 'self', config),
      // Blocks, not files: an owner's sign-in from before files can't write them; they become files once it can (store.ts migrateToFiles).
      ...initialBlocks(name, owner.did, owner.did, opts.ownerAbout, opts.onboarding).map((b) => create(NSID.block, b.label, b)),
      ...toolDefinitionRecords().map((d) => create(NSID.toolDefinition, d.name, d)),
    ]
    for (let i = 0; i < writes.length; i += 100) await repo.applyWrites(writes.slice(i, i + 100))
  }
  const entry: AgentEntry = { name, agent: { did: owner.did, handle: owner.handle, password: '' }, owner: owner.did, space, self: true, ...(opts.pds ? { pds: opts.pds } : {}) }
  updateState(state, (s) => {
    s.agents[name] = entry
  })
  return entry
}
