// An owner's own private space: at://<owner DID>/space/ai.languid.space.owner/self.
//
// It holds what Languid keeps about the owner rather than about one agent: today the owner profile
// (what they use Languid for). The owner is its authority and only member, and the service writes
// it as them (their OAuth session, or the installation owner's password session).
//
// The profile was in the owner's public repo until Nov 19, 2026. Reading it finds it in either
// place; `moveOwnerProfile` copies a public one into the space and then deletes the public copy.

import type { Actor } from './atproto/space.ts'
import { SpaceRepo } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { NSID, ownerSpaceRef, parseOwnerProfile, type OwnerProfile } from './records.ts'
import { sameSpaceUri } from './space-uri.ts'

export type FoundProfile = { profile: OwnerProfile; where: 'space' | 'public'; raw: Record<string, unknown> }

const notFound = (e: unknown) =>
  e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'RepoNotFound' || e.error === 'SpaceNotFound' || (e.status === 400 && /not found/i.test(e.message)))

/** Create the owner's space if it isn't there, with the owner as its member. Safe to repeat. */
export async function openOwnerSpace(owner: Actor): Promise<string> {
  const space = ownerSpaceRef(owner.did)
  try {
    await owner.call('com.atproto.space.getSpace', { params: { space } })
  } catch (e) {
    if (!(e instanceof XrpcError && e.error === 'SpaceNotFound')) throw e
    try {
      const created = await owner.call('com.atproto.space.createSpace', {
        body: { spaceType: NSID.spaceOwner, skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } },
      })
      if (!sameSpaceUri(created.space, space)) throw new Error(`createSpace returned ${created.space}, expected ${space}`)
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw e
    }
  }
  // Adds, never removes (putMembers merges on this PDS).
  await owner.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: owner.did, read: true, write: true }] } })
  return space
}

/**
 * The owner's profile: from their space, else from the old public copy. null when there's neither.
 * A space this sign-in can't read (one from before the permission existed) counts as empty, so the
 * public copy still answers. Throws only when neither place can be read.
 */
export async function readOwnerProfile(owner: Actor): Promise<FoundProfile | null> {
  let spaceError: unknown
  try {
    const r = await new SpaceRepo(owner, ownerSpaceRef(owner.did)).get(NSID.ownerProfile, 'self')
    const p = r && parseOwnerProfile(r.value)
    if (p) return { profile: p, where: 'space', raw: r.value }
  } catch (e) {
    // A sign-in from before the permission can't read the space: as far as it can tell, it's empty.
    const unauthorized = e instanceof XrpcError && (e.status === 401 || e.status === 403)
    if (!notFound(e) && !unauthorized) spaceError = e
  }
  try {
    const r = await owner.call('com.atproto.repo.getRecord', { params: { repo: owner.did, collection: NSID.ownerProfile, rkey: 'self' } })
    const p = parseOwnerProfile(r?.value)
    return p ? { profile: p, where: 'public', raw: r.value } : null
  } catch (e) {
    if (notFound(e)) {
      if (spaceError) throw spaceError
      return null
    }
    throw e
  }
}

/** Write the profile into the owner's space. Throws XrpcError 401/403 when the sign-in can't. */
export async function writeOwnerProfile(owner: Actor, record: Record<string, unknown>): Promise<void> {
  const space = await openOwnerSpace(owner)
  await new SpaceRepo(owner, space).put(NSID.ownerProfile, 'self', record)
}

/**
 * The owner's product analytics choice (ai.languid.analytics.consent), kept in their own space so the
 * choice is theirs to read; the service reads its mirror in state. Throws when this sign-in can't
 * write it (web sign-ins grant only the profile's collection there).
 */
export async function writeOwnerConsent(owner: Actor, collection: string, usage: boolean, at: string): Promise<void> {
  const space = await openOwnerSpace(owner)
  await new SpaceRepo(owner, space).put(collection, 'self', { usage, updatedAt: at })
}

/** Whether moving a profile also deletes its public copy (Cameron, Nov 19: yes). */
export const DELETE_PUBLIC_PROFILES = true

/**
 * Move a public profile into the owner's space: copy it, read it back, then delete the public copy.
 * Returns false when this sign-in can't write the space yet. The public copy is deleted anyway
 * (Cameron, Nov 19): it shouldn't be public, and Home asks the owner again once it's gone.
 */
export async function moveOwnerProfile(owner: Actor, found: FoundProfile): Promise<boolean> {
  if (found.where !== 'public') return true
  const { $type: _, ...record } = found.raw
  try {
    await writeOwnerProfile(owner, record)
  } catch (e) {
    if (e instanceof XrpcError && (e.status === 401 || e.status === 403)) {
      if (DELETE_PUBLIC_PROFILES) await deletePublicProfile(owner)
      return false
    }
    throw e
  }
  const back = await new SpaceRepo(owner, ownerSpaceRef(owner.did)).get(NSID.ownerProfile, 'self')
  if (!back || !parseOwnerProfile(back.value)) throw new Error(`the copy of ${owner.did}'s profile didn't read back from their space; the public copy stays`)
  if (DELETE_PUBLIC_PROFILES) await deletePublicProfile(owner)
  return true
}

/** Delete the old public copy, if there is one. */
export async function deletePublicProfile(owner: Actor): Promise<void> {
  try {
    await owner.call('com.atproto.repo.deleteRecord', { body: { repo: owner.did, collection: NSID.ownerProfile, rkey: 'self' } })
  } catch (e) {
    if (!notFound(e)) throw e
  }
}
