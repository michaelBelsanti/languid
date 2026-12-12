// An agent's style profile (src/style-profile.ts), kept private: a blob in its holdout space (the owner its only
// member), under the episode sets' collection with the key `style`, which loadEpisodes and episodeCounts pass over.
// Records hold no floats, so the profile itself is the blob; the record carries counts and the fitting's validation
// in thousandths.

import type { Actor } from './atproto/space.ts'
import { SpaceRepo } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { NSID } from './records.ts'
import { parseProfile, type StyleProfile } from './style-profile.ts'

export const STYLE_KEY = 'style'

/** The record: what the page and CLI show without reading the blob. */
export interface StyleRecord {
  source: 'style'
  label: string
  count: number
  holdout: number
  kinds: Record<string, number>
  blob: unknown
  /** Per-reply checks and batch checks kept, and how the profile did on held-out text, in thousandths. */
  checks: number
  batch: number
  auc: number
  createdAt: string
}

const per1000 = (x: number) => Math.round(x * 1000)

export async function saveStyle(owner: Actor, space: string, p: StyleProfile, label: string): Promise<StyleRecord> {
  const blob = (await owner.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { body: p })).blob
  const rec: StyleRecord = { source: 'style', label: label.slice(0, 200), count: 0, holdout: 0, kinds: {}, blob, checks: p.checks.length, batch: p.batch.checks.length, auc: per1000(p.validation.auc), createdAt: new Date().toISOString() }
  await new SpaceRepo(owner, space, owner.did).put(NSID.trainEpisodes, STYLE_KEY, rec as unknown as Record<string, unknown>)
  return rec
}

const cache = new Map<string, StyleProfile>()

/** The agent's profile, or undefined when it has none. */
export async function loadStyle(owner: Actor, space: string): Promise<StyleProfile | undefined> {
  const r = await new SpaceRepo(owner, space, owner.did).get<StyleRecord>(NSID.trainEpisodes, STYLE_KEY).catch((e) => {
    if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RecordNotFound')) return null
    throw e
  })
  const ref = (r?.value.blob as { ref?: { $link?: string } | string } | undefined)?.ref
  const cid = typeof ref === 'string' ? ref : ref?.$link
  if (!cid) return undefined
  let p = cache.get(cid)
  if (!p) {
    p = parseProfile(await owner.call('com.atproto.space.getBlob', { params: { space, repo: owner.did, cid } }))
    cache.set(cid, p)
    for (const old of [...cache.keys()].slice(0, Math.max(0, cache.size - 20))) cache.delete(old)
  }
  return p
}

export async function deleteStyle(owner: Actor, space: string) {
  await new SpaceRepo(owner, space, owner.did).delete(NSID.trainEpisodes, STYLE_KEY)
}
