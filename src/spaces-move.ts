// Moving an installation's space data from a Spaces alpha PDS to the beta, on the same PDS.
//
// The beta can't run on alpha data (docs/context/spaces-compat.md): its spaces tables are rebuilt
// empty, while accounts, passwords, DIDs, public repos and OAuth sessions carry over. So before the
// PDS moves, `exportSpaces` reads every space the installation can act in, as each account that writes
// there: the space (type, key, policy, members) as its authority, and each member's own repo (records
// and the blobs they reference) as that member. After the PDS moves, `importSpaces` makes the spaces
// again under the same type and key, and writes each repo back with the same collections and rkeys,
// every alpha space URI in a value rewritten to the `at:space/` form. A record that names another by
// CID gets the new CID once the other is written (a few passes, until nothing changes).
//
// The export is a directory: manifest.json, one JSON file per repo, and the blobs. It holds private
// data: it lives in the service's home (a private volume) and is never sent anywhere.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { XrpcError, type AgentSession } from './atproto/xrpc.ts'
import { formatSpaceUri, parseSpaceUri } from './space-uri.ts'

/** An account the installation can act as on its PDS: a password session, or an OAuth sign-in. */
export interface MoveActor {
  did: string
  /** Who this is, for the report: a handle, or "agent scout". */
  label: string
  session: AgentSession
}

export interface MovedSpace {
  /** The space's alpha URI. */
  space: string
  spaceType: string
  skey: string
  authority: string
  policy: Record<string, unknown>
  members: { did: string; read?: boolean; write?: boolean }[]
}

export interface MovedRepo {
  space: string
  repo: string
  /** The repo's file in the export directory. */
  file: string
  records: number
  blobs: string[]
}

export interface MoveManifest {
  version: 1
  exportedAt: string
  pds: string
  spaces: MovedSpace[]
  repos: MovedRepo[]
  /** Blob CID: content type. Bytes are in blobs/<cid>. */
  blobTypes: Record<string, string>
  /** Accounts that could not be read (a lapsed sign-in): their spaces and repos aren't in the export. */
  skipped: { did: string; label: string; reason: string }[]
}

export interface ExportedRecord {
  collection: string
  rkey: string
  cid: string
  value: Record<string, unknown>
}

const ALPHA_REF = /at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/space\//g

/** `value` with every alpha space URI in its strings in the `at:space/` form. */
export function toNewForm(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(ALPHA_REF, 'at:space/$1/')
  if (Array.isArray(value)) return value.map(toNewForm)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toNewForm(v)]))
  return value
}

/** `value` with every string that is a key of `cids` replaced by its value. */
function remapCids(value: unknown, cids: Map<string, string>): unknown {
  if (typeof value === 'string') return cids.get(value) ?? value
  if (Array.isArray(value)) return value.map((v) => remapCids(v, cids))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remapCids(v, cids)]))
  return value
}

/** Every blob CID a record references ({ $type: 'blob', ref: { $link } }). */
export function blobCids(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) blobCids(v, out)
  else if (value && typeof value === 'object') {
    const o = value as { $type?: unknown; ref?: { $link?: unknown } }
    if (o.$type === 'blob' && typeof o.ref?.$link === 'string') out.add(o.ref.$link)
    else for (const v of Object.values(o)) blobCids(v, out)
  }
  return out
}

async function pages<T>(fetchPage: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>): Promise<T[]> {
  const out: T[] = []
  let cursor: string | undefined
  for (let i = 0; i < 10_000; i++) {
    const page = await fetchPage(cursor)
    out.push(...page.items)
    if (!page.cursor || page.cursor === cursor || !page.items.length) break
    cursor = page.cursor
  }
  return out
}

const fileOf = (space: string, repo: string) => `repos/${crypto.createHash('sha256').update(`${space} ${repo}`).digest('hex').slice(0, 24)}.json`

/**
 * Read every space the actors write in, as each of them, into `dir`. Spaces of an authority none of
 * the actors is are still exported repo by repo (the import then needs that space to exist).
 */
export async function exportSpaces(actors: MoveActor[], dir: string, pds: string, log: (s: string) => void = () => undefined, candidates: string[] = []): Promise<MoveManifest> {
  fs.mkdirSync(path.join(dir, 'repos'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(path.join(dir, 'blobs'), { recursive: true, mode: 0o700 })
  const manifest: MoveManifest = { version: 1, exportedAt: new Date().toISOString(), pds, spaces: [], repos: [], blobTypes: {}, skipped: [] }
  const seenSpaces = new Set<string>()
  const seenRepos = new Set<string>()
  for (const actor of actors) {
    // listSpaces needs a grant on every space type (space:*), which owners' sign-ins don't have:
    // the spaces the installation knows of (agents', owners') stand in.
    let listed: { space: string }[] = []
    try {
      listed = await pages(async (cursor) => {
        const r = await actor.session.call('com.atproto.space.listSpaces', { params: { limit: 100, cursor } })
        return { items: r.spaces ?? [], cursor: r.cursor }
      })
    } catch (e) {
      if (!(e instanceof XrpcError && (e.error === 'ScopeMissingError' || e.status === 403))) {
        manifest.skipped.push({ did: actor.did, label: actor.label, reason: e instanceof Error ? e.message : String(e) })
        log(`skipped ${actor.label}: ${e instanceof Error ? e.message : e}`)
        continue
      }
    }
    const known = new Set(listed.map((l) => l.space))
    const guessed = new Set(candidates.filter((c) => !known.has(c)))
    for (const c of guessed) listed.push({ space: c })
    for (const { space } of listed) {
      const parts = parseSpaceUri(space)
      if (!parts) continue
      // The space itself, from its authority.
      if (parts.spaceDid === actor.did && !seenSpaces.has(space)) {
        const got = await actor.session.call('com.atproto.space.getSpace', { params: { space } }).catch((e: unknown) => {
          if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || (guessed.has(space) && e.status < 500))) return undefined
          throw e
        })
        if (!got) continue
        seenSpaces.add(space)
        const policy = (got.policy ?? { $type: 'com.atproto.memberspace.policy' }) as Record<string, unknown>
        let members: MovedSpace['members'] = []
        if (policy.$type === 'com.atproto.memberspace.policy') {
          members = await pages(async (cursor) => {
            const r = await actor.session.call('com.atproto.memberspace.listMembers', { params: { space, limit: 100, cursor } })
            return { items: r.members ?? [], cursor: r.cursor }
          })
        }
        manifest.spaces.push({ space, spaceType: parts.spaceType, skey: parts.skey, authority: actor.did, policy, members })
      }
      // The actor's own repo in it.
      const key = `${space} ${actor.did}`
      if (seenRepos.has(key)) continue
      seenRepos.add(key)
      let records: ExportedRecord[]
      try {
        records = await pages(async (cursor) => {
          const r = await actor.session.call('com.atproto.space.listRecords', { params: { space, repo: actor.did, limit: 1000, cursor } })
          return { items: (r.records ?? []).map((x: ExportedRecord) => ({ collection: x.collection, rkey: x.rkey, cid: x.cid, value: x.value })), cursor: r.cursor }
        })
      } catch (e) {
        if (e instanceof XrpcError && (e.error === 'RepoNotFound' || e.error === 'SpaceNotFound')) continue
        // A space this account is no member of, guessed from the installation's state.
        if (e instanceof XrpcError && guessed.has(space) && e.status < 500) continue
        throw e
      }
      if (!records.length) continue
      const blobs = new Set<string>()
      for (const r of records) blobCids(r.value, blobs)
      for (const cid of blobs) {
        const file = path.join(dir, 'blobs', cid)
        if (fs.existsSync(file)) continue
        try {
          const { data, contentType } = await actor.session.download('com.atproto.space.getBlob', { space, repo: actor.did, cid })
          fs.writeFileSync(file, data, { mode: 0o600 })
          manifest.blobTypes[cid] = contentType
        } catch (e) {
          log(`blob ${cid} in ${actor.label}'s repo of ${space}: ${e instanceof Error ? e.message : e}`)
        }
      }
      const file = fileOf(space, actor.did)
      fs.writeFileSync(path.join(dir, file), JSON.stringify(records), { mode: 0o600 })
      manifest.repos.push({ space, repo: actor.did, file, records: records.length, blobs: [...blobs] })
      log(`exported ${actor.label}'s repo of ${space}: ${records.length} records, ${blobs.size} blobs`)
    }
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1), { mode: 0o600 })
  return manifest
}

export interface ImportReport {
  spacesMade: number
  spacesThere: number
  records: number
  rewrites: number
  /** Repos whose account isn't among the actors (a lapsed sign-in): left in the export for later. */
  waiting: { space: string; repo: string }[]
  /** Spaces whose authority isn't among the actors. */
  spacesWaiting: string[]
}

/**
 * Re-sign a record the service had signed (its `serviceProof` binds the space URI and the value, both
 * of which change): given the alpha space and the old value, the new space and value, return the new
 * value with a fresh proof if the old proof was valid, else the new value unchanged.
 */
export type Resign = (old: { space: string; value: Record<string, unknown> }, next: { space: string; value: Record<string, unknown> }, collection: string, rkey: string) => Record<string, unknown>

/**
 * Make the exported spaces again in the `at:space/` form and write their repos back, as their
 * accounts. Idempotent: a space that exists is kept, and records are put (not created), so a run cut
 * short can run again. `only` limits it to some accounts (a sign-in that came back later).
 */
export async function importSpaces(actors: MoveActor[], dir: string, log: (s: string) => void = () => undefined, only?: Set<string>, resign: Resign = (_old, next) => next.value): Promise<ImportReport> {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as MoveManifest
  const byDid = new Map(actors.map((a) => [a.did, a]))
  const report: ImportReport = { spacesMade: 0, spacesThere: 0, records: 0, rewrites: 0, waiting: [], spacesWaiting: [] }
  const newRef = (space: string) => formatSpaceUri(parseSpaceUri(space)!, 'new')

  for (const s of manifest.spaces) {
    if (only && !only.has(s.authority)) continue
    const actor = byDid.get(s.authority)
    if (!actor) {
      report.spacesWaiting.push(s.space)
      continue
    }
    const space = newRef(s.space)
    try {
      await actor.session.call('com.atproto.space.getSpace', { params: { space } })
      report.spacesThere++
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceNotFound')) throw e
      const made = await actor.session.call('com.atproto.space.createSpace', { body: { spaceType: s.spaceType, skey: s.skey, policy: s.policy } })
      if (made.space !== space) throw new Error(`createSpace made ${made.space}, expected ${space}`)
      report.spacesMade++
    }
    if (s.members.length) {
      await actor.session.call('com.atproto.memberspace.putMembers', { body: { space, members: s.members.map((m) => ({ did: m.did, read: m.read ?? true, write: m.write ?? true })) } })
    }
    log(`space ${space}: ${s.members.length} members`)
  }

  // Write every repo, then fix records that name another record's old CID, until none do.
  const cids = new Map<string, string>()
  const written: { repo: MovedRepo; actor: MoveActor; records: ExportedRecord[] }[] = []
  for (const repo of manifest.repos) {
    if (only && !only.has(repo.repo)) continue
    const actor = byDid.get(repo.repo)
    if (!actor) {
      report.waiting.push({ space: repo.space, repo: repo.repo })
      continue
    }
    const space = newRef(repo.space)
    const records = JSON.parse(fs.readFileSync(path.join(dir, repo.file), 'utf8')) as ExportedRecord[]
    for (const cid of repo.blobs) {
      const file = path.join(dir, 'blobs', cid)
      if (!fs.existsSync(file)) continue
      const up = await actor.session.upload('com.atproto.repo.uploadBlob', fs.readFileSync(file), manifest.blobTypes[cid] ?? 'application/octet-stream')
      const got = up?.blob?.ref?.$link
      if (got && got !== cid) log(`blob ${cid} uploaded as ${got}`)
    }
    // What a run cut short already wrote is updated; the rest is created.
    const there = new Set<string>()
    try {
      const listed = await pages(async (cursor) => {
        const r = await actor.session.call('com.atproto.space.listRecords', { params: { space, repo: actor.did, limit: 1000, cursor, excludeValues: true } })
        return { items: (r.records ?? []) as { collection: string; rkey: string }[], cursor: r.cursor }
      })
      for (const r of listed) there.add(`${r.collection}/${r.rkey}`)
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'RepoNotFound')) throw e
    }
    // Batches of at most 100 records and about 64 KB of JSON (the PDS caps a request's body).
    const batches: ExportedRecord[][] = []
    let size = 0
    for (const r of records) {
      const n = JSON.stringify(r.value).length
      const last = batches.at(-1)
      if (!last || last.length >= 100 || size + n > 64_000) {
        batches.push([r])
        size = n
      } else {
        last.push(r)
        size += n
      }
    }
    for (const batch of batches) {
      if (batch.length === 1 && JSON.stringify(batch[0].value).length > 64_000) {
        // One big record: put it on its own.
        const r = batch[0]
        const out = await actor.session.call('com.atproto.space.putRecord', {
          body: { space, repo: actor.did, collection: r.collection, rkey: r.rkey, record: resign({ space: repo.space, value: r.value }, { space, value: toNewForm(r.value) as Record<string, unknown> }, r.collection, r.rkey) },
        })
        if (out?.cid && out.cid !== r.cid) cids.set(r.cid, out.cid)
        continue
      }
      const out = await actor.session.call('com.atproto.space.applyWrites', {
        body: {
          space,
          repo: actor.did,
          writes: batch.map((r) => ({
            $type: there.has(`${r.collection}/${r.rkey}`) ? 'com.atproto.space.applyWrites#update' : 'com.atproto.space.applyWrites#create',
            collection: r.collection,
            rkey: r.rkey,
            value: resign({ space: repo.space, value: r.value }, { space, value: toNewForm(r.value) as Record<string, unknown> }, r.collection, r.rkey),
          })),
        },
      })
      const results: { cid?: string }[] = out?.results ?? []
      batch.forEach((r, j) => {
        const cid = results[j]?.cid
        if (cid && cid !== r.cid) cids.set(r.cid, cid)
      })
    }
    report.records += records.length
    written.push({ repo, actor, records })
    log(`wrote ${actor.label}'s repo of ${space}: ${records.length} records`)
  }
  for (let pass = 0; pass < 5; pass++) {
    let changed = 0
    for (const { repo, actor, records } of written) {
      const space = newRef(repo.space)
      for (const r of records) {
        const first = toNewForm(r.value)
        const remapped = remapCids(first, cids)
        if (JSON.stringify(remapped) === JSON.stringify(first)) continue
        const next = resign({ space: repo.space, value: r.value }, { space, value: remapped as Record<string, unknown> }, r.collection, r.rkey)
        const out = await actor.session.call('com.atproto.space.putRecord', { body: { space, repo: actor.did, collection: r.collection, rkey: r.rkey, record: next } })
        const prev = cids.get(r.cid)
        if (out?.cid && out.cid !== prev) {
          cids.set(r.cid, out.cid)
          changed++
        }
        report.rewrites++
      }
    }
    if (!changed) break
  }
  return report
}

/** The state file's text with every alpha space URI in the `at:space/` form. */
export function stateInNewForm(text: string): string {
  return text.replace(ALPHA_REF, 'at:space/$1/')
}
