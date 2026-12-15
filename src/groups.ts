// Languid in Groups (docs/site/groups.md, docs/context/product.md#groups): an agent joins an Atmosphere
// group (org.atgrp.*, spec 0885261, beta) as an ordinary member. This module is the part with no
// service state: talking to a group's host, the pointer index, the notify tokens, finding mentions,
// and the thread card records.
//
// What Languid keeps (Cameron, 2026-12-01): the group host and each member's PDS are the source of
// truth. Languid keeps a derived pointer index (groups.json beside state.json: group DID, host, roles,
// space URIs, a few record keys and times) that it rebuilds from the host and the agent's own
// ai.languid.group.settings records, and purges when the agent leaves. Nothing from inside a group's
// spaces is kept: a record is read when its space says it changed, held in memory for one step, and
// handed to the agent's run.
//
// Group spaces live on the group host. Reading another member's repo takes a space credential
// (getDelegationToken -> authorizeSpaceSync -> signed reads at each writer's PDS); Languid uses the
// credential flow to register for change notices (`notify` on authorizeSpaceSync), and reads through
// the host's own index of the space (org.atgrp.internal.listSpaceRecords, service auth, policy checked
// on every call), which the reference host serves. registerNotify returns the credential too: signed
// reads at each writer's PDS (@atproto/lex-space's SpaceReader) are the seam for a host with no index.
// Everything here needs the Spaces beta: the alpha speaks another URI form and has no notify.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { IdentityError, PLC_URL, resolveRepo, verifiedHandle } from './atproto/identity.ts'
import { safeFetch } from './net-guard.ts'
import type { AgentSession } from './atproto/xrpc.ts'
import { formatSpaceUri, parseSpaceUri, sameSpaceUri, spaceUriForm } from './space-uri.ts'
import { home } from './state.ts'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

/** The Atmosphere Groups methods and records Languid uses. Host-specific ones (org.atgrp.internal.*) are the reference host's. */
export const ATGRP = {
  requestJoin: 'org.atgrp.requestJoin',
  cancelJoinRequest: 'org.atgrp.cancelJoinRequest',
  leaveGroup: 'org.atgrp.leaveGroup',
  inbox: 'org.atgrp.inbox',
  invite: 'org.atgrp.invite',
  confirmation: 'org.atgrp.confirmation',
  members: 'org.atgrp.members',
  meta: 'org.atgrp.meta',
  getGroup: 'org.atgrp.internal.getGroup',
  listSpaceRecords: 'org.atgrp.internal.listSpaceRecords',
  getActorInvites: 'org.atgrp.internal.getActorInvites',
  declineInvite: 'org.atgrp.internal.declineInvite',
} as const

/** Languid's own group records. */
export const GROUP_NSID = {
  /** A thread card, in the agent's repo of the group's main space (lexicons/ai.languid.group.thread.json). */
  thread: 'ai.languid.group.thread',
  /** The owner's settings for one group, in the agent's private space, keyed by the group's DID. */
  settings: 'ai.languid.group.settings',
  /** What the agent writes down about one group: its private space for that group, deleted when it leaves. */
  notesSpace: 'ai.languid.space.group',
  note: 'ai.languid.group.note',
} as const

/** The states a thread card shows. */
export const CARD_STATES = ['working', 'needsYou', 'done', 'failed'] as const
export type CardState = (typeof CARD_STATES)[number]

/** How long a question waits on the member who asked before any admin may answer it. */
export const ADMIN_FALLBACK_MS = 24 * 60 * 60 * 1000

/**
 * Whether groups are on: LANGUID_GROUPS=1 and the installation's PDS speaks the Spaces beta (group
 * spaces are at:space/ URIs, and only the beta has authorizeSpaceSync's notify). The hosted PDS is
 * still on the alpha until its move (docs/context/spaces-compat.md), so groups stay off there.
 */
export function groupsEnabled(): { on: true } | { on: false; reason: string } {
  if (getEnv('LANGUID_GROUPS') !== '1') return { on: false, reason: 'Groups are off on this service.' }
  if (spaceUriForm() !== 'new') return { on: false, reason: 'Groups need the Spaces beta, and this service’s server is still on the alpha.' }
  return { on: true }
}

// ---- the group's host

/** A group, resolved: its DID, handle, and the host that answers for it (its #atproto_pds). */
export interface GroupHost {
  did: string
  handle?: string
  /** The host's origin. */
  endpoint: string
  /** The host's service DID: the audience of service auth sent to it (describeServer's did). */
  serviceDid: string
}

/** Origins the operator trusts without the public-address check: the installation's PDS and PLC, and LANGUID_GROUP_HOSTS (a dev group host on localhost). */
export function trustedOrigins(localPds: string): string[] {
  const extra = (getEnv('LANGUID_GROUP_HOSTS') ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((u) => {
    try {
      return new URL(u).origin
    } catch {
      return ''
    }
  })
  return [new URL(localPds).origin, new URL(PLC_URL()).origin, ...extra].filter(Boolean)
}

const XRPC_TIMEOUT_MS = 15_000
const MAX_ANSWER_BYTES = 1024 * 1024

export class GroupError extends Error {
  status: number
  error?: string
  constructor(message: string, status = 400, error?: string) {
    super(message)
    this.status = status
    this.error = error
  }
}

/** A response body, read until MAX_ANSWER_BYTES and no further. */
async function readAnswer(res: Response, origin: string): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel()
      throw new GroupError(`${origin} answered with too much`, 502)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** One XRPC call to a host outside the installation: address-checked as it connects, no redirects, capped answer. */
export async function remoteXrpc<T>(endpoint: string, nsid: string, opts: { params?: Record<string, string | number | undefined>; body?: unknown; token?: string; headers?: Record<string, string>; trusted: string[]; signal?: AbortSignal }): Promise<T> {
  const url = new URL(`/xrpc/${nsid}`, endpoint)
  for (const [k, v] of Object.entries(opts.params ?? {})) if (v !== undefined) url.searchParams.set(k, String(v))
  const timeout = AbortSignal.timeout(XRPC_TIMEOUT_MS)
  // identity: undici would inflate a gzip answer itself, before any size check could stop it.
  const headers: Record<string, string> = { accept: 'application/json', 'accept-encoding': 'identity' }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  Object.assign(headers, opts.headers)
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  // Checked as the socket connects (src/net-guard.ts), so a DNS answer can't change in between.
  const res = await safeFetch(url, {
    trusted: opts.trusted,
    error: (m) => new IdentityError(m),
    method: opts.body !== undefined ? 'POST' : 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
  })
  if (res.status >= 300 && res.status < 400) throw new GroupError(`${url.origin} answered with a redirect`, 502)
  if (res.headers.get('content-encoding') && res.headers.get('content-encoding') !== 'identity') {
    await res.body?.cancel()
    throw new GroupError(`${url.origin} answered compressed`, 502)
  }
  const text = await readAnswer(res, url.origin)
  let data: Record<string, unknown> = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    if (res.ok) throw new GroupError(`${url.origin} did not answer with JSON`, 502)
  }
  if (!res.ok) throw new GroupError(typeof data.message === 'string' ? data.message : `${nsid} failed (${res.status})`, res.status, typeof data.error === 'string' ? data.error : undefined)
  return data as T
}

/** Find a group by handle or DID, and its host. */
export async function resolveGroup(identifier: string, localPds: string): Promise<GroupHost> {
  const trusted = trustedOrigins(localPds)
  let repo
  try {
    repo = await resolveRepo(identifier, localPds)
  } catch (e) {
    throw new GroupError(e instanceof IdentityError ? `No group found at ${identifier}.` : `Couldn’t look up ${identifier}.`, 404, 'GroupNotFound')
  }
  const desc = await remoteXrpc<{ did?: unknown }>(repo.pds, 'com.atproto.server.describeServer', { trusted }).catch(() => ({ did: undefined }))
  const serviceDid = typeof desc.did === 'string' && desc.did.startsWith('did:') ? desc.did : `did:web:${new URL(repo.pds).host}`
  const handle = await verifiedHandle(repo.did, localPds).catch((e) => {
    console.warn(`groups: verifiedHandle(${repo.did}) failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  })
  return { did: repo.did, ...(handle ? { handle } : {}), endpoint: repo.pds, serviceDid }
}

/** A method of the group's host, called as the agent with service auth from the agent's own PDS. */
export async function hostCall<T>(session: AgentSession, host: GroupHost, nsid: string, opts: { params?: Record<string, string | number | undefined>; body?: unknown; localPds: string }): Promise<T> {
  const { token } = await session.call<{ token: string }>('com.atproto.server.getServiceAuth', { params: { aud: host.serviceDid, lxm: nsid } })
  return remoteXrpc<T>(host.endpoint, nsid, { params: opts.params, body: opts.body, token, trusted: trustedOrigins(opts.localPds) })
}

// ---- what the host says about a group

export interface GroupSpace {
  uri: string
  /** The space type (an NSID), and a short name for it: the type's last segment, or its key when that says more. */
  type: string
  name: string
  read: boolean
  write: boolean
}

export interface GroupView {
  did: string
  handle: string
  displayName?: string
  description?: string
  joinPolicy?: string
  member: boolean
  roles: string[]
  /** Roles the host marks as bots (the reference host's roleView.bot). */
  botRoles: string[]
  pending: boolean
  spaces: GroupSpace[]
}

interface RawGrant { role?: unknown; read?: unknown; write?: unknown }
interface RawSpace { uri?: unknown; spaceType?: unknown; policy?: { publicRead?: unknown; grants?: RawGrant[] } }
interface RawGroup {
  group?: { did?: unknown; handle?: unknown; displayName?: unknown; description?: unknown; joinPolicy?: unknown; viewer?: { member?: unknown; roles?: { role?: unknown }[]; request?: unknown } }
  roles?: { key?: unknown; bot?: unknown }[]
  spaces?: RawSpace[]
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** A space's short name: the type's last segment (events, forum), or the key when it isn't `self`. */
export function spaceName(uri: string): string {
  const p = parseSpaceUri(uri)
  if (!p) return uri
  const last = p.spaceType.split('.').pop() ?? p.spaceType
  return p.skey && p.skey !== 'self' ? `${last}/${p.skey}` : last
}

/** What getGroup says, as Languid uses it: the group, the agent's standing, and what each space lets it do. */
export function groupView(raw: RawGroup, fallback: { did: string; handle?: string }): GroupView {
  const g = raw.group ?? {}
  const viewer = g.viewer ?? {}
  const roles = (viewer.roles ?? []).map((r) => str(r.role)).filter((r): r is string => !!r)
  const mine = new Set(roles)
  const spaces: GroupSpace[] = []
  for (const s of raw.spaces ?? []) {
    const uri = str(s.uri)
    const type = str(s.spaceType)
    if (!uri || !type || type === ATGRP.meta || type === ATGRP.members) continue
    const grants = (s.policy?.grants ?? []).filter((x) => typeof x.role === 'string' && mine.has(x.role))
    const read = s.policy?.publicRead === true || grants.some((x) => x.read === true)
    const write = grants.some((x) => x.write === true)
    if (!read && !write) continue
    spaces.push({ uri, type, name: spaceName(uri), read, write })
  }
  return {
    did: str(g.did) ?? fallback.did,
    handle: str(g.handle) ?? fallback.handle ?? fallback.did,
    ...(str(g.displayName) ? { displayName: str(g.displayName) } : {}),
    ...(str(g.description) ? { description: str(g.description)!.slice(0, 500) } : {}),
    ...(str(g.joinPolicy) ? { joinPolicy: str(g.joinPolicy) } : {}),
    member: viewer.member === true,
    roles,
    botRoles: (raw.roles ?? []).filter((r) => r.bot === true).map((r) => str(r.key)).filter((r): r is string => !!r),
    pending: !!viewer.request,
    spaces,
  }
}

/** The space the coordinator works in: the one the owner picked, else the first the agent can read and write, else the first it reads. */
export function pickMainSpace(spaces: GroupSpace[], picked?: string): string | undefined {
  if (picked && spaces.some((s) => sameSpaceUri(s.uri, picked))) return picked
  return (spaces.find((s) => s.read && s.write) ?? spaces.find((s) => s.read))?.uri
}

// ---- the pointer index

/** A question a group thread asked a member: answered by the member, or by an admin after a day. */
export interface OpenQuestion {
  /** The question's record, in the agent's repo of the main space. */
  uri: string
  thread: string
  requester: string
  askedAt: string
}

/** One group thread's card: pointers only. */
export interface CardPointer {
  /** The task thread's rkey; also the card's rkey. */
  thread: string
  requester: string
  /** The request the thread answers. */
  request: string
  state: CardState
  updatedAt: string
}

/** One agent's standing in one group. Everything here can be read again from the host and the agent's own records. */
export interface GroupPointer {
  group: string
  handle: string
  displayName?: string
  host: string
  hostDid: string
  status: 'member' | 'pending'
  roles: string[]
  spaces: GroupSpace[]
  mainSpace?: string
  /** The coordinator's thread (agent space rkey), once a mention started it. */
  coordinator?: string
  /** The agent's private space for this group. */
  notesSpace?: string
  /** The newest record in each space the coordinator has seen, by space URI: a record URI and its time. */
  seen?: Record<string, { uri: string; at: string }>
  questions?: OpenQuestion[]
  cards?: CardPointer[]
  /** When the agent's registrations for change notices run out, by space URI (ms). */
  registered?: Record<string, number>
  joinedAt?: string
  checkedAt: string
}

/** An invite waiting in the agent's inbox: who sent it, and when. The message is read when shown. */
export interface InvitePointer {
  group: string
  handle: string
  displayName?: string
  host: string
  hostDid: string
  createdAt: string
}

export interface AgentGroups {
  groups: Record<string, GroupPointer>
  invites: Record<string, InvitePointer>
  /** The agent's inbox space, once made, and when its notice registration runs out (ms). */
  inbox?: { uri: string; registeredUntil?: number }
}

/** groups.json: the pointer index, by agent DID. Derived: deleting it loses nothing the host and the PDS don't hold. */
export class GroupIndex {
  private file: string
  private data: Record<string, AgentGroups>

  constructor(file = path.join(home(), 'groups.json')) {
    this.file = file
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      this.data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    } catch {
      this.data = {}
    }
  }

  of(agentDid: string): AgentGroups {
    return this.data[agentDid] ?? { groups: {}, invites: {} }
  }

  groups(agentDid: string): GroupPointer[] {
    return Object.values(this.of(agentDid).groups)
  }

  group(agentDid: string, group: string): GroupPointer | undefined {
    return this.data[agentDid]?.groups[group]
  }

  /** Change one agent's entry and save. */
  update(agentDid: string, fn: (a: AgentGroups) => void) {
    const a = this.data[agentDid] ?? { groups: {}, invites: {} }
    fn(a)
    if (!Object.keys(a.groups).length && !Object.keys(a.invites).length && !a.inbox) delete this.data[agentDid]
    else this.data[agentDid] = a
    this.save()
  }

  /** Every agent with a group or invite, for routing notices. */
  agents(): string[] {
    return Object.keys(this.data)
  }

  private save() {
    writeFileAtomic(this.file, JSON.stringify(this.data), { mkdir: true })
  }
}

// ---- notice registrations

/**
 * The token Languid registers for notices about one space for one agent: who it's for and a MAC, so
 * a notice (or a confirmation) names the agent and space it's about and can't be forged.
 */
export function notifyToken(secret: string, agentDid: string, space: string): string {
  const mac = crypto.createHmac('sha256', secret).update(`groups-notify\u0000${agentDid}\u0000${formatSpaceUri(parseSpaceUri(space)!, 'new')}`).digest('base64url')
  return `${Buffer.from(agentDid).toString('base64url')}.${mac}`
}

/** The agent a notice token was made for, if it was made by this service for `space`. */
export function checkNotifyToken(secret: string, token: unknown, space: unknown): string | undefined {
  if (typeof token !== 'string' || typeof space !== 'string' || token.length > 512 || !parseSpaceUri(space)) return undefined
  const dot = token.indexOf('.')
  if (dot <= 0) return undefined
  let agentDid: string
  try {
    agentDid = Buffer.from(token.slice(0, dot), 'base64url').toString('utf8')
  } catch {
    return undefined
  }
  if (!agentDid.startsWith('did:')) return undefined
  const want = Buffer.from(notifyToken(secret, agentDid, space))
  const got = Buffer.from(token)
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? agentDid : undefined
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function base58(bytes: Uint8Array): string {
  let n = 0n
  for (const b of bytes) n = n * 256n + BigInt(b)
  let out = ''
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = `1${out}`
  }
  return out
}

/** A fresh P-256 key for a space credential, and its did:key (multicodec p256-pub, compressed point). */
export function credentialKey(): { did: string; privateKey: crypto.KeyObject } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const x = Buffer.from(jwk.x!, 'base64url')
  const y = Buffer.from(jwk.y!, 'base64url')
  const compressed = Buffer.concat([Buffer.from([y[y.length - 1] & 1 ? 3 : 2]), x])
  return { did: `did:key:z${base58(Buffer.concat([Buffer.from([0x80, 0x24]), compressed]))}`, privateKey }
}

/**
 * Register for notices about a space: a delegation token from the agent's own PDS, then
 * authorizeSpaceSync at the space's host with a fresh credential key and `notify`. The host calls
 * confirmRegistration on `endpoint` before it registers, then notifySpaceUpdate on each change while
 * the credential lasts. Returns when the registration runs out (ms) and the credential, for the
 * signed-read seam.
 */
export async function registerNotify(session: AgentSession, space: string, spaceHost: string | 'own', notify: { endpoint: string; token: string }, localPds: string): Promise<{ until: number; credential: string; spaceRev?: string }> {
  const ref = formatSpaceUri(parseSpaceUri(space)!, 'new')
  const key = credentialKey()
  const body: Record<string, unknown> = { space: ref, credentialKey: key.did, notify }
  // The space's authority checks the delegation token; on the agent's own PDS (its inbox) it's the same server.
  const { token } = await session.call<{ token: string }>('com.atproto.space.getDelegationToken', { params: { space: ref } })
  body.delegationToken = token
  const out = spaceHost === 'own'
    ? await session.call<{ credential: string; spaceRev?: string }>('com.atproto.space.authorizeSpaceSync', { body })
    : await remoteXrpc<{ credential: string; spaceRev?: string }>(spaceHost, 'com.atproto.space.authorizeSpaceSync', { body, trusted: trustedOrigins(localPds) })
  return { until: Date.now() + credentialLifetime(out.credential), credential: out.credential, ...(out.spaceRev ? { spaceRev: out.spaceRev } : {}) }
}

/** How long a credential lasts, from its exp (10 minutes when unreadable). */
function credentialLifetime(jwt: string): number {
  try {
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'))
    if (typeof claims.exp === 'number') return Math.max(60_000, claims.exp * 1000 - Date.now())
  } catch (e) {
    dropped("a group token whose expiry won't parse: use the default lifetime", e)
  }
  return 10 * 60_000
}

// ---- reading a group's space

/** One record of a group space, as the host's index lists it. Held in memory for one step, never kept. */
export interface GroupRecord {
  uri: string
  cid: string
  repo: string
  collection: string
  rkey: string
  value: Record<string, unknown>
  createdAt: string
}

/** The newest records of a space, through the host's index (newest first). */
export async function readSpace(session: AgentSession, host: GroupHost, space: string, opts: { limit?: number; collection?: string; cursor?: string; uri?: string; localPds: string }): Promise<{ records: GroupRecord[]; cursor?: string }> {
  const out = await hostCall<{ records?: { uri?: unknown; cid?: unknown; repo?: unknown; value?: unknown; createdAt?: unknown }[]; cursor?: unknown }>(session, host, ATGRP.listSpaceRecords, {
    params: { group: host.did, space: formatSpaceUri(parseSpaceUri(space)!, 'new'), limit: Math.min(100, opts.limit ?? 25), collection: opts.collection, cursor: opts.cursor, uri: opts.uri },
    localPds: opts.localPds,
  })
  const records: GroupRecord[] = []
  for (const r of out.records ?? []) {
    const uri = str(r.uri)
    const p = parseSpaceUri(uri)
    if (!uri || !p?.collection || !p.rkey || !r.value || typeof r.value !== 'object') continue
    records.push({ uri, cid: str(r.cid) ?? '', repo: str(r.repo) ?? p.authorDid ?? '', collection: p.collection, rkey: p.rkey, value: r.value as Record<string, unknown>, createdAt: str(r.createdAt) ?? '' })
  }
  return { records, ...(str(out.cursor) ? { cursor: str(out.cursor) } : {}) }
}

/** Records newer than the last one seen, oldest first; the first read sees only the newest. */
export function newRecords(records: GroupRecord[], seen: { uri: string; at: string } | undefined): GroupRecord[] {
  if (!seen) return records.slice(0, 1)
  const out: GroupRecord[] = []
  for (const r of records) {
    if (r.uri === seen.uri) break
    if (r.createdAt && seen.at && r.createdAt < seen.at) break
    out.push(r)
  }
  return out.reverse()
}

/** The text of a record, for the agent: the usual text fields, else nothing. */
export function recordText(value: Record<string, unknown>): string {
  for (const k of ['text', 'body', 'content', 'message', 'title', 'name', 'description']) {
    const v = value[k]
    if (typeof v === 'string' && v.trim()) return v.slice(0, 4000)
  }
  return ''
}

/**
 * Whether a record mentions the agent: a facet or field naming its DID, or its @handle in the text.
 * Group apps differ, so this reads the record loosely; an @handle must stand alone (not part of a
 * longer handle).
 */
export function mentions(value: unknown, agent: { did: string; handle?: string }): boolean {
  const json = JSON.stringify(value ?? {})
  if (json.includes(`"${agent.did}"`) || json.includes(`at://${agent.did}`)) return true
  if (!agent.handle) return false
  const h = agent.handle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w.-])@${h}(?![\\w-]|\\.[\\w])`, 'i').test(json)
}

/** Whether a record answers a question: it names the question's record (a reply, a quote). */
export function answers(value: unknown, question: string): boolean {
  return JSON.stringify(value ?? {}).includes(question)
}

// ---- thread cards

export interface CardStep {
  text: string
  done: boolean
}

/** An ai.languid.group.thread record: what a group app shows for one piece of work. */
export function cardRecord(c: { title: string; requester: string; request: string; state: CardState; steps?: CardStep[]; note?: string; result?: string; agent: string; thread: string; createdAt: string }) {
  return {
    $type: GROUP_NSID.thread,
    title: c.title.slice(0, 300),
    requester: c.requester,
    request: c.request,
    state: c.state,
    ...(c.steps?.length ? { checklist: c.steps.slice(0, 30).map((s) => ({ text: s.text.slice(0, 300), done: s.done })) } : {}),
    ...(c.note ? { note: c.note.slice(0, 1000) } : {}),
    ...(c.result ? { result: c.result } : {}),
    createdAt: c.createdAt,
    updatedAt: new Date().toISOString(),
  }
}

/** Sort for the owner's group thread list: who it waits on first (needs someone, working, done, failed), newest first within each. */
export function sortCards<T extends { state: CardState; updatedAt: string }>(cards: T[]): T[] {
  const rank: Record<CardState, number> = { needsYou: 0, working: 1, done: 2, failed: 3 }
  return [...cards].sort((a, b) => rank[a.state] - rank[b.state] || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}
