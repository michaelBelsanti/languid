// An agent asks to join a Space it isn't in (ai.languid.auth.requestScopes, kind "space"): read, or read and write.
//
// The request is an ai.languid.space.accessRequest in the agent's own space (private: the Space and the reason say
// what the agent is working on), and the answer an ai.languid.space.accessDecision under the same record key. The
// service keeps no copy: the public page at /space-requests/<agent DID>/<rkey> reads both from the agent's space.
//
// How the agent joins depends on who keeps the member list (spaceHostOf):
// - `members`: a member-list Space (com.atproto.memberspace.policy). The Space's authority (its DID in the URI), or the
//   owner of an agent that is the authority, decides; joining is putMembers as the authority, which needs `manage=update`
//   on the Space's type: a sign-in grants it with SPACE_MEMBERS_SCOPE (any type, the signer's own Spaces only).
// - `colibri`: a Colibri community (its channels are social.colibri.beta.* Spaces under the community's DID). The agent
//   asks Colibri itself (community.join, with an invite code if it has one). Colibri admits it, or files an application
//   that a moderator approves, in Colibri or on the request page (approveApplication, COLIBRI_MOD_SCOPE); Colibri checks
//   the moderator's approval.manage permission.
// - `group`: an Atmosphere group (org.atgrp.* Spaces). The agent sends requestJoin with the reason; the group's admins
//   decide in the group's own app (approving means writing a membership as the group account, which Languid can't sign
//   in as for them).
// docs/context/spaces-compat.md.

import { randomBytes } from 'node:crypto'
import type { Actor } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { parseSpaceUri, spaceRefOf } from './space-uri.ts'
import { dropped } from './dropped.ts'

export type SpaceAccess = 'read' | 'write'

/**
 * Managing the members of the signer's own Spaces, of any type (`*` skips the host's type lookup, so a Space type
 * without a published declaration still works). Asked for only by the sign-in that approves a request (Logins
 * intent "space-grant"). `action=read_self` keeps it from granting any record access.
 */
export const SPACE_MEMBERS_SCOPE = 'space:*?action=read_self&manage=update'

/** A Colibri moderator approving (or hiding) an agent's application on the request page: those two calls, at Colibri's AppView. */
export const COLIBRI_MOD_SCOPE = 'rpc?lxm=social.colibri.beta.community.approveApplication&lxm=social.colibri.beta.community.dismissApplication&aud=did:web:api.colibri.social%23colibri_appview'

/** Who keeps a Space's member list, from its type: Colibri, an Atmosphere group's host, or the Space's own authority. */
export type SpaceHost = 'colibri' | 'group' | 'members'
export function spaceHostOf(space: string): SpaceHost {
  const type = parseSpaceUri(space)?.spaceType ?? ''
  if (type.startsWith('social.colibri.')) return 'colibri'
  if (type.startsWith('org.atgrp.') || type.startsWith('fyi.opensocial.')) return 'group'
  return 'members'
}

export interface AccessRequest {
  /** The Space, as at:space/<authority>/<type>/<skey>. */
  space: string
  access: SpaceAccess
  /** Why, in the agent's words, for the person deciding. */
  reason: string
  /** The agent's DID. */
  requester: string
  /** The thread that asked: the answer wakes it. */
  thread?: string
  createdAt: string
}

export interface AccessDecision {
  /** The request's URI. */
  request: string
  decision: 'approved' | 'denied'
  /** Who decided: the Space's authority, or the owner of the agent that is. */
  by: string
  /** What was granted, when approved. */
  access?: SpaceAccess
  createdAt: string
}

export interface SpaceAccessArgs {
  space: string
  access: SpaceAccess
  reason: string
  /** A Colibri invite code, when the agent has one: joining with it skips the moderators. */
  invite?: string
}

/** What a request came to, for the agent's tool result. */
export interface SpaceAccessOutcome {
  status: 'added' | 'already' | 'pending'
  space: string
  access: SpaceAccess
  /** pending: the page where the Space's owner decides. */
  link?: string
  note: string
}

/** The service side: write the request, add the member when it can, or say where the decision is made. */
export interface SpaceAccessHost {
  request(args: SpaceAccessArgs, origin: { thread?: string; call?: string }): Promise<SpaceAccessOutcome>
}

/** A request's arguments, checked: a Space (any URI inside one names it), read or write, and a reason. */
export function spaceAccessArgs(x: { space?: unknown; access?: unknown; reason?: unknown }): SpaceAccessArgs {
  const space = spaceRefOf(typeof x.space === 'string' ? x.space.trim() : x.space, 'new')
  if (!space) throw new Error('space must be a Space URI, like at:space/did:plc:.../<type>/<key>')
  const access = x.access ?? 'read'
  if (access !== 'read' && access !== 'write') throw new Error('access must be "read" or "write"')
  const reason = typeof x.reason === 'string' ? x.reason.trim().slice(0, 500) : ''
  if (!reason) throw new Error('reason is required: a sentence for whoever decides')
  return { space, access, reason }
}

/** A record key nobody can guess: the page that shows a request is public to whoever has its link. */
export const requestKey = () => randomBytes(12).toString('base64url').replace(/[-_]/g, 'x').toLowerCase()

export const requestPath = (agentDid: string, rkey: string) => `/space-requests/${encodeURIComponent(agentDid)}/${encodeURIComponent(rkey)}`

/** The page's path parts, or undefined for anything else. */
export function parseRequestPath(pathname: string): { agentDid: string; rkey: string } | undefined {
  const m = /^\/space-requests\/([^/]+)\/([a-z0-9]{8,32})\/?$/.exec(pathname)
  if (!m) return undefined
  const agentDid = decodeURIComponent(m[1])
  return agentDid.startsWith('did:') ? { agentDid, rkey: m[2] } : undefined
}

/** "read" or "read and write", for sentences. */
export const accessWords = (a: SpaceAccess) => (a === 'write' ? 'read and write' : 'read')

/** A Space in a few words: its key and type, as "general (social.colibri.beta.channel.text)". */
export function spaceWords(space: string): string {
  const p = parseSpaceUri(space)
  return p ? `${p.skey} (${p.spaceType})` : space
}

/** Whether a call failed for want of permission to manage the Space's members, rather than anything else. */
export function lacksManage(e: unknown): boolean {
  if (!(e instanceof XrpcError)) return false
  if (e.status === 401 || e.status === 403) return true
  return /scope|forbidden|not authorized|authority/i.test(`${e.error} ${e.detail ?? ''}`)
}

/**
 * Make `member` a member of `space` as its authority (`actor`), with `access`. A member who already has as much keeps
 * it ("already"); one with write keeps write. putMembers merges: nobody else's membership changes.
 */
export async function addMember(actor: Actor, space: string, member: string, access: SpaceAccess): Promise<'added' | 'already'> {
  let write = access === 'write'
  try {
    let cursor: string | undefined
    do {
      const page = await actor.call<{ members?: { did: string; read?: boolean; write?: boolean }[]; cursor?: string }>('com.atproto.memberspace.listMembers', {
        params: { space, limit: 100, ...(cursor ? { cursor } : {}) },
      })
      const m = page.members?.find((x) => x.did === member)
      if (m) {
        if (m.write || (!write && m.read !== false)) return 'already'
        write ||= !!m.write
        break
      }
      cursor = page.members?.length === 100 ? page.cursor : undefined
    } while (cursor)
  } catch (e) {
    dropped('Listing may need more than managing does; putMembers says whether this sign-in can', e)
  }
  await actor.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: member, read: true, write }] } })
  return 'added'
}
