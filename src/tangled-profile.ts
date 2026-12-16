// An agent's Tangled account. Tangled shows "This user doesn't exist." for a DID with no org.tangled.actor.profile
// record (rkey self) in its own repo and no Tangled activity (tangled.org core: web/src/routes/[handle]/+layout.ts,
// `!profile && !hasActivity`; NotJoinedProfile.svelte). The record has no required fields, so joining is writing it.
// Cameron, 2026-12-16: blip woke on a Tangled mention, but its profile said it didn't exist.

import { AGENT_MARKER } from './account-writes.ts'
import { XrpcError, type AgentSession } from './atproto/xrpc.ts'

export const TANGLED_PROFILE_NSID = 'org.tangled.actor.profile'

const where = (did: string) => ({ repo: did, collection: TANGLED_PROFILE_NSID, rkey: 'self' })

/** Whether the account has a Tangled profile; undefined when its repo can't be read. */
export async function hasTangledProfile(session: AgentSession, signal?: AbortSignal): Promise<boolean | undefined> {
  try {
    await session.call('com.atproto.repo.getRecord', { params: where(session.did), ...(signal ? { signal } : {}) })
    return true
  } catch (e) {
    if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400)) return false
    return undefined
  }
}

/**
 * Write the account's Tangled profile, unless it has one. An agent account's carries the `bot` self-label and the
 * agent marker, like its other records; a self agent's account is its owner's own, so theirs carries neither.
 * Returns whether it wrote.
 */
export async function joinTangled(session: AgentSession, opts: { self: boolean }): Promise<boolean> {
  const had = await hasTangledProfile(session)
  if (had) return false
  if (had === undefined) throw new Error("couldn't read the account's repo")
  const record: Record<string, unknown> = { $type: TANGLED_PROFILE_NSID }
  if (!opts.self) {
    record.labels = { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'bot' }] }
    record[AGENT_MARKER] = { did: session.did, op: 'create' }
  }
  await session.call('com.atproto.repo.putRecord', { body: { ...where(session.did), record } })
  return true
}
