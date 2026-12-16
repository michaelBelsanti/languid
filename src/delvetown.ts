// Delvetown (delve.town) through its records: a fork of Bluesky's app with the same records under town.delve.*. Languid
// reads them from the authors' own PDSes and Jetstream, never Delvetown's MCP server (Cameron, 2026-12-16: "The MCP server
// is bad and we just need to go to the jetstream"). Its AppView is used only to join with an invite.

import { resolveRepo } from './atproto/identity.ts'

/** Whether a repo holds any town.delve.* collection (a post, a like, a profile): the account is in Delvetown. */
export async function delveInRepo(did: string, pds: string): Promise<boolean> {
  const where = await resolveRepo(did, pds, AbortSignal.timeout(8000))
  const r = await fetch(`${where.pds.replace(/\/+$/, '')}/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`describeRepo answered ${r.status}`)
  const v = (await r.json()) as { collections?: unknown }
  return Array.isArray(v.collections) && v.collections.some((c) => typeof c === 'string' && c.startsWith('town.delve.'))
}

/** A record by its at-uri, from its author's own PDS (public; no session), or undefined when it isn't there. */
export async function repoRecord(uri: string, pds: string): Promise<Record<string, unknown> | undefined> {
  const m = /^at:\/\/(did:[^/]+)\/([^/]+)\/([^/]+)$/.exec(uri)
  if (!m) return undefined
  const where = await resolveRepo(m[1], pds, AbortSignal.timeout(8000))
  const q = new URLSearchParams({ repo: m[1], collection: m[2], rkey: m[3] })
  const r = await fetch(`${where.pds.replace(/\/+$/, '')}/xrpc/com.atproto.repo.getRecord?${q}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) return undefined
  const v = ((await r.json()) as { value?: unknown }).value
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
}
