// Git repositories kept the way knotless (knotless.dev) keeps them: as records in the account's own
// repo, or for a private repository in a dev.knotless.space space named for it. An agent reads and
// writes them on the host with its own session; knotless, git (through knotless's remote helper)
// and knotless.dev read the same records.
//
// Records (knotless's storage design, docs/design/storage): dev.knotless.repo keyed by the name,
// holding `key`, a TID never reused; dev.knotless.ref keyed `<key>.<h(ref)>`; dev.knotless.claim
// keyed `<key>.<h(ref)>.<generation moved from>`; dev.knotless.pack keyed `<key>.<tid>`, a git pack
// inline in `data` up to 192 KiB, else over `parts` blobs. A push is one applyWrites: the pack, a
// claim at the generation read, and the ref at generation + 1. Two writers that read the same
// generation both create the same claim key; the PDS takes only the first. h(ref) is the first 26
// characters of the lowercase unpadded base32 SHA-256 of the full ref name.

import crypto from 'node:crypto'
import { createTwoFilesPatch } from 'diff'
import { checkHost, guardedFetch, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { tid } from './atproto/tid.ts'
import { type AgentSession, XrpcError } from './atproto/xrpc.ts'
import { encodeCommit, encodeTree, type GitObject, hashObject, isTreeMode, parseCommit, parseTree, readPacks, SHA_RE, type TreeEntry, writePack, type Commit } from './git-objects.ts'
import { formatSpaceUri } from './space-uri.ts'

export const KNOTLESS = {
  repo: 'dev.knotless.repo',
  ref: 'dev.knotless.ref',
  claim: 'dev.knotless.claim',
  pack: 'dev.knotless.pack',
  space: 'dev.knotless.space',
} as const

/** knotless's default: a pack this small goes in the record itself, so a small push uploads no blobs. */
export const INLINE_MAX = 192 * 1024
const PART_SIZE = 4_000_000
const PACK_MIME = 'application/x-git-packed-objects'
/** What one read loads at most, packed: the repos agents keep are scripts, not monorepos. */
export const MAX_REPO_BYTES = 64 * 1024 * 1024
/** What one commit may carry, unpacked. */
export const MAX_COMMIT_BYTES = 8 * 1024 * 1024
const MAX_FILES = 20_000
const WEB = 'https://knotless.dev'

// ---- keys -----------------------------------------------------------------

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(bytes: Buffer): string {
  let out = ''
  let bits = 0
  let value = 0
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

/** 26 symbols of SHA-256: a ref name of any spelling, as a key fragment. */
export const refHash = (name: string) => base32(crypto.createHash('sha256').update(name).digest()).slice(0, 26)
export const refRkey = (key: string, name: string) => `${key}.${refHash(name)}`
export const claimRkey = (key: string, name: string, generation: number) => `${key}.${refHash(name)}.${generation}`
export const packRkey = (key: string) => `${key}.${tid()}`

/** A repository name doubles as its record key: 1-100 of A-Z a-z 0-9 . _ ~ -, not "." or "..". */
export const validName = (name: string) => name.length > 0 && name.length <= 100 && name !== '.' && name !== '..' && /^[A-Za-z0-9._~-]+$/.test(name)

/** A path git would check out: relative, no empty, "." or ".." segments, nothing naming .git. */
export const validPath = (path: string) =>
  path.length > 0 && path.length <= 4096 && !/[\0\n]/.test(path) && path.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git')

/** The space a private repository lives in. */
export const spaceOf = (did: string, name: string) => formatSpaceUri({ spaceDid: did, spaceType: KNOTLESS.space, skey: name })

// ---- where the records are --------------------------------------------------

export interface StoredRecord<T = unknown> {
  rkey: string
  cid?: string
  value: T
}

export type Write = { op: 'create' | 'update' | 'delete'; collection: string; rkey: string; value?: Record<string, unknown> }

/** One account's records of knotless, in its public repo or a private repository's space. */
export interface RecordStore {
  did: string
  /** The space, for a private repository. */
  space?: string
  get(collection: string, rkey: string): Promise<StoredRecord | null>
  /** The records of `collection` keyed `<key>.<suffix>`, newest key first. */
  scan(collection: string, key: string): Promise<StoredRecord[]>
  apply(writes: Write[]): Promise<void>
  blob(cid: string): Promise<Buffer>
  /** Uploads one part of a large pack; absent where packs can only be inline. */
  upload?(bytes: Buffer): Promise<unknown>
}

const notFound = (e: unknown) =>
  (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'RepoNotFound' || (e.status === 400 && /not found/i.test(e.detail ?? '')))) ||
  ((e as { error?: string })?.error === 'RecordNotFound')

const rkeyOfUri = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1)

/** Pages of a public listRecords, newest key first from `${key}.~`, until a key leaves the repository. */
async function scanPublic(list: (cursor: string) => Promise<{ records?: { uri: string; cid?: string; value: unknown }[]; cursor?: string }>, key: string): Promise<StoredRecord[]> {
  const out: StoredRecord[] = []
  let cursor = `${key}.~`
  for (let pages = 0; pages < 200; pages++) {
    const page = await list(cursor)
    const records = page.records ?? []
    for (const r of records) {
      const rkey = rkeyOfUri(r.uri)
      if (!rkey.startsWith(`${key}.`)) return out
      out.push({ rkey, cid: r.cid, value: r.value })
    }
    if (!records.length || !page.cursor) return out
    cursor = page.cursor
  }
  return out
}

/** The agent's own public repo, through its session. */
export function ownPublic(session: AgentSession): RecordStore {
  const did = session.did
  return {
    did,
    async get(collection, rkey) {
      try {
        const r = await session.call('com.atproto.repo.getRecord', { params: { repo: did, collection, rkey } })
        return { rkey, cid: r.cid, value: r.value }
      } catch (e) {
        if (notFound(e)) return null
        throw e
      }
    },
    scan: (collection, key) => scanPublic((cursor) => session.call('com.atproto.repo.listRecords', { params: { repo: did, collection, limit: 100, cursor } }), key),
    async apply(writes) {
      await session.call('com.atproto.repo.applyWrites', {
        body: { repo: did, validate: false, writes: writes.map((w) => ({ $type: `com.atproto.repo.applyWrites#${w.op}`, collection: w.collection, rkey: w.rkey, ...(w.value ? { value: w.value } : {}) })) },
      })
    },
    blob: async (cid) => (await session.download('com.atproto.sync.getBlob', { did, cid })).data,
    upload: async (bytes) => (await session.upload<{ blob: unknown }>('com.atproto.repo.uploadBlob', bytes, PACK_MIME)).blob,
  }
}

/** The agent's own repo of a private repository's space. */
export function ownSpace(session: AgentSession, space: string): RecordStore {
  const did = session.did
  return {
    did,
    space,
    async get(collection, rkey) {
      try {
        const r = await session.call('com.atproto.space.getRecord', { params: { space, repo: did, collection, rkey } })
        return { rkey, cid: r.cid, value: r.value }
      } catch (e) {
        if (notFound(e)) return null
        throw e
      }
    },
    async scan(collection, key) {
      // A space holds one repository, so its records of a collection are all of it.
      const out: StoredRecord[] = []
      let cursor: string | undefined
      for (let pages = 0; pages < 200; pages++) {
        const page = await session.call<{ records?: { rkey?: string; uri?: string; cid?: string; value: unknown }[]; cursor?: string }>('com.atproto.space.listRecords', {
          params: { space, repo: did, collection, limit: 100, cursor },
        })
        for (const r of page.records ?? []) {
          const rkey = r.rkey ?? rkeyOfUri(r.uri ?? '')
          if (rkey.startsWith(`${key}.`)) out.push({ rkey, cid: r.cid, value: r.value })
        }
        if (!page.records?.length || !page.cursor) break
        cursor = page.cursor
      }
      return out.sort((a, b) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0))
    },
    async apply(writes) {
      await session.call('com.atproto.space.applyWrites', {
        body: { space, repo: did, writes: writes.map((w) => ({ $type: `com.atproto.space.applyWrites#${w.op}`, collection: w.collection, rkey: w.rkey, ...(w.value ? { value: w.value } : {}) })) },
      })
    },
    blob: async (cid) => (await session.download('com.atproto.space.getBlob', { space, repo: did, cid })).data,
  }
}

/** Someone else's public repo, read without credentials, guarded like any outside read. */
export function otherPublic(did: string, pds: string, localPds: string): RecordStore {
  const trusted = [new URL(localPds).origin]
  const read = (nsid: string, params: Record<string, unknown>) => guardedFetch(xrpcUrl(pds, nsid, params), trusted)
  return {
    did,
    async get(collection, rkey) {
      try {
        const r = await read('com.atproto.repo.getRecord', { repo: did, collection, rkey })
        return { rkey, cid: r.cid, value: r.value }
      } catch (e) {
        if (notFound(e)) return null
        throw e
      }
    },
    // Small pages: an inline pack is up to 256 KiB, and an outside read is capped at 4 MB.
    scan: (collection, key) => scanPublic((cursor) => read('com.atproto.repo.listRecords', { repo: did, collection, limit: collection === KNOTLESS.pack ? 10 : 100, cursor }), key),
    apply: async () => {
      throw new Error("an agent writes only to its own repositories")
    },
    async blob(cid) {
      const u = new URL(xrpcUrl(pds, 'com.atproto.sync.getBlob', { did, cid }))
      await checkHost(u, trusted)
      const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      if (!res.ok) throw new Error(`getBlob ${cid}: ${res.status}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.length > MAX_REPO_BYTES) throw new Error(`blob ${cid} is too large`)
      return bytes
    },
  }
}

// ---- records ----------------------------------------------------------------

export interface RepoRecord {
  key: string
  name: string
  description?: string
  defaultBranch?: string
  archivedAt?: string
  createdAt: string
  [k: string]: unknown
}

export interface RefRecord {
  repo: string
  name: string
  target?: string
  generation: number
  updatedAt: string
  createdAt?: string
  pusher?: string
  pack?: string
  [k: string]: unknown
}

interface PackRecord {
  repo: string
  tips: string[]
  bases?: string[]
  size: number
  objects: number
  data?: { $bytes: string } | Uint8Array
  parts?: { ref: { $link: string } | string }[]
  createdAt: string
}

/** atproto JSON bytes: unpadded standard base64. */
const toBytes = (b: Buffer) => ({ $bytes: b.toString('base64').replace(/=+$/, '') })
function fromBytes(v: unknown): Buffer | undefined {
  if (!v) return undefined
  if (v instanceof Uint8Array) return Buffer.from(v)
  const s = (v as { $bytes?: unknown }).$bytes
  return typeof s === 'string' ? Buffer.from(s, 'base64') : undefined
}
const cidOf = (part: { ref: { $link: string } | string }) => (typeof part.ref === 'string' ? part.ref : part.ref.$link)

const now = () => new Date().toISOString()

// ---- reading a repository -----------------------------------------------------

export interface Repo {
  store: RecordStore
  record: StoredRecord<RepoRecord>
  key: string
  refs: StoredRecord<RefRecord>[]
}

export async function openRepo(store: RecordStore, name: string): Promise<Repo | null> {
  if (!validName(name)) throw new Error(`"${name}" isn't a repository name: 1-100 of A-Z a-z 0-9 . _ ~ -`)
  const record = (await store.get(KNOTLESS.repo, name)) as StoredRecord<RepoRecord> | null
  if (!record || typeof record.value?.key !== 'string') return null
  const key = record.value.key
  const refs = ((await store.scan(KNOTLESS.ref, key)) as StoredRecord<RefRecord>[]).filter((r) => r.value?.repo === key && typeof r.value.name === 'string')
  return { store, record, key, refs }
}

/** Raw pack bytes by where they came from (a record's CID, or its blobs'), so reads don't fetch the same pack twice. */
const packCache = new Map<string, Buffer>()
let packCacheBytes = 0
const PACK_CACHE_MAX = 64 * 1024 * 1024

function remember(id: string, bytes: Buffer) {
  if (bytes.length > PACK_CACHE_MAX / 4 || packCache.has(id)) return
  packCache.set(id, bytes)
  packCacheBytes += bytes.length
  for (const [k, v] of packCache) {
    if (packCacheBytes <= PACK_CACHE_MAX) break
    packCache.delete(k)
    packCacheBytes -= v.length
  }
}

async function packBytes(store: RecordStore, p: StoredRecord<PackRecord>): Promise<Buffer> {
  const inline = fromBytes(p.value.data)
  if (inline) return inline
  const parts = Array.isArray(p.value.parts) ? p.value.parts : []
  if (!parts.length) throw new Error(`pack ${p.rkey} has neither data nor parts`)
  const id = `${store.did}:${parts.map(cidOf).join(',')}`
  const cached = packCache.get(id)
  if (cached) return cached
  const bytes = Buffer.concat(await Promise.all(parts.map((part) => store.blob(cidOf(part)))))
  remember(id, bytes)
  return bytes
}

/** Every object of the repository: all its packs, read and indexed in memory. */
export async function loadObjects(repo: Repo): Promise<Map<string, GitObject>> {
  const packs = (await repo.store.scan(KNOTLESS.pack, repo.key)) as StoredRecord<PackRecord>[]
  const total = packs.reduce((n, p) => n + (Number(p.value?.size) || 0), 0)
  if (total > MAX_REPO_BYTES) throw new Error(`the repository is ${Math.round(total / 1024 / 1024)} MB packed; Languid reads repositories up to ${MAX_REPO_BYTES / 1024 / 1024} MB`)
  const bytes: Buffer[] = []
  for (let i = 0; i < packs.length; i += 4) bytes.push(...(await Promise.all(packs.slice(i, i + 4).map((p) => packBytes(repo.store, p)))))
  return readPacks(bytes)
}

// ---- revisions, trees, files ----------------------------------------------------

export const defaultBranch = (repo: Repo) => repo.record.value.defaultBranch || 'main'
const live = (repo: Repo) => repo.refs.filter((r) => typeof r.value.target === 'string' && SHA_RE.test(r.value.target))
export const findRef = (repo: Repo, name: string) => repo.refs.find((r) => r.value.name === name)

function need(objects: Map<string, GitObject>, sha: string, type: GitObject['type']): GitObject {
  const o = objects.get(sha)
  if (!o) throw new Error(`object ${sha.slice(0, 12)} isn't in the repository's packs`)
  if (o.type !== type) throw new Error(`${sha.slice(0, 12)} is a ${o.type}, not a ${type}`)
  return o
}

export const readCommit = (objects: Map<string, GitObject>, sha: string) => parseCommit(need(objects, sha, 'commit').data)

/** A tag object points at what it tags; follow it to a commit. */
function peel(objects: Map<string, GitObject>, sha: string): string {
  for (let i = 0; i < 10; i++) {
    const o = objects.get(sha)
    if (!o || o.type !== 'tag') return sha
    const m = /^object ([0-9a-f]{40})$/m.exec(o.data.toString('utf8'))
    if (!m) return sha
    sha = m[1]
  }
  return sha
}

/**
 * The commit a revision names: a branch, tag or full ref name, a commit SHA or a prefix of one
 * (4+ characters), with ~N or ^ to step back through first parents. Omitted: the default branch.
 */
export function resolveRev(repo: Repo, objects: Map<string, GitObject>, rev?: string): string {
  const spec = (rev ?? '').trim() || defaultBranch(repo)
  const m = /^(.*?)((?:[~^]\d*)*)$/.exec(spec)!
  const base = m[1]
  let sha: string | undefined
  for (const name of [base, `refs/heads/${base}`, `refs/tags/${base}`]) {
    const r = findRef(repo, name)
    if (r?.value.target) {
      sha = r.value.target
      break
    }
  }
  if (!sha && /^[0-9a-f]{4,40}$/i.test(base)) {
    const lower = base.toLowerCase()
    const hits = [...objects.keys()].filter((k) => k.startsWith(lower) && objects.get(k)!.type === 'commit')
    if (hits.length > 1) throw new Error(`${base} is ambiguous: ${hits.length} commits start with it`)
    sha = hits[0]
  }
  if (!sha) {
    if (!rev && !live(repo).length) throw new Error('the repository has no commits yet')
    throw new Error(`no branch, tag or commit named ${base}`)
  }
  let at: string = peel(objects, sha)
  for (const step of m[2].match(/[~^]\d*/g) ?? []) {
    const n = step.length > 1 ? Number(step.slice(1)) : 1
    if (step[0] === '^' && n !== 1) throw new Error(`${spec}: only ^ (the first parent) is supported; use ~N`)
    for (let i = 0; i < n; i++) {
      const parent: string | undefined = readCommit(objects, at).parents[0]
      if (!parent) throw new Error(`${spec}: goes back past the first commit`)
      at = parent
    }
  }
  need(objects, at, 'commit')
  return at
}

export interface FileEntry {
  mode: string
  sha: string
}

/** Every file under a tree, by path (symlinks and submodules too, as entries). */
export function flatten(objects: Map<string, GitObject>, tree: string, prefix = '', out = new Map<string, FileEntry>()): Map<string, FileEntry> {
  for (const e of parseTree(need(objects, tree, 'tree').data)) {
    const path = prefix ? `${prefix}/${e.name}` : e.name
    if (isTreeMode(e.mode)) flatten(objects, e.sha, path, out)
    else out.set(path, { mode: e.mode, sha: e.sha })
    if (out.size > MAX_FILES) throw new Error(`more than ${MAX_FILES} files`)
  }
  return out
}

/** The entries of the tree at `path` ('' for the root), or undefined when there's no directory there. */
export function treeAt(objects: Map<string, GitObject>, root: string, path: string): TreeEntry[] | undefined {
  let sha = root
  for (const seg of path.split('/').filter(Boolean)) {
    const e = parseTree(need(objects, sha, 'tree').data).find((x) => x.name === seg)
    if (!e || !isTreeMode(e.mode)) return undefined
    sha = e.sha
  }
  return parseTree(need(objects, sha, 'tree').data)
}

/** Trees for a flat file list, the new objects added to `add`; the root tree's SHA. */
export function buildTree(files: Map<string, FileEntry>, add: Map<string, GitObject>): string {
  type Dir = { files: TreeEntry[]; dirs: Map<string, Dir> }
  const root: Dir = { files: [], dirs: new Map() }
  for (const [path, f] of files) {
    const segs = path.split('/')
    let d = root
    for (const s of segs.slice(0, -1)) {
      let next = d.dirs.get(s)
      if (!next) d.dirs.set(s, (next = { files: [], dirs: new Map() }))
      d = next
    }
    d.files.push({ mode: f.mode, name: segs.at(-1)!, sha: f.sha })
  }
  const write = (d: Dir): string => {
    const entries = [...d.files, ...[...d.dirs].map(([name, sub]) => ({ mode: '40000', name, sha: write(sub) }))]
    const names = new Set<string>()
    for (const e of entries) {
      if (names.has(e.name)) throw new Error(`${e.name} is both a file and a directory`)
      names.add(e.name)
    }
    const data = encodeTree(entries)
    const sha = hashObject('tree', data)
    add.set(sha, { type: 'tree', data })
    return sha
  }
  return write(root)
}

/** Text for a reader: UTF-8 without NUL bytes. */
export const isText = (b: Buffer) => !b.includes(0) && Buffer.from(b.toString('utf8'), 'utf8').equals(b)

// ---- committing -------------------------------------------------------------------

export type Change =
  | { path: string; put: Buffer; executable?: boolean }
  | { path: string; delete: true }
  | { path: string; edits: { old: string; new: string }[] }

export interface CommitSpec {
  branch: string
  message: string
  changes: Change[]
  /** The commit the changes were made against: a path changed since then that they touch too is a conflict. */
  base?: string
  author: { name: string; email: string }
  /** Times to replay onto a branch that moved meanwhile. */
  retries?: number
}

export interface Committed {
  sha: string
  parent?: string
  changed: boolean
  attempts: number
  pack?: string
}

class Conflict extends Error {}

/** `text` with each edit made in turn: each `old` must be there exactly once. */
export function applyEdits(path: string, text: string, edits: { old: string; new: string }[]): string {
  edits.forEach((e, i) => {
    const which = `edit ${i + 1} of ${path}`
    if (!e.old) throw new Error(`${which}: old is empty`)
    const n = text.split(e.old).length - 1
    if (n === 0) throw new Error(`${which}: old isn't in the file`)
    if (n > 1) throw new Error(`${which}: old is in the file ${n} times; include lines around it`)
    text = text.replace(e.old, () => e.new)
  })
  return text
}

/** Paths that differ between two commits. */
function changedPaths(objects: Map<string, GitObject>, a: string, b: string): Set<string> {
  const fa = flatten(objects, readCommit(objects, a).tree)
  const fb = flatten(objects, readCommit(objects, b).tree)
  const out = new Set<string>()
  for (const [p, e] of fa) if (fb.get(p)?.sha !== e.sha || fb.get(p)?.mode !== e.mode) out.add(p)
  for (const p of fb.keys()) if (!fa.has(p)) out.add(p)
  return out
}

function backoff(attempt: number) {
  const ceiling = 20 * 2 ** Math.min(attempt, 6)
  return new Promise((r) => setTimeout(r, Math.random() * ceiling))
}

/**
 * Commits `spec` to the branch and pushes it as knotless does: one applyWrites of the pack, the
 * claim and the ref. Replays onto the branch when another writer moved it meanwhile.
 */
export async function commit(store: RecordStore, name: string, spec: CommitSpec): Promise<Committed> {
  if (!/^[A-Za-z0-9._/-]{1,255}$/.test(spec.branch) || spec.branch.split('/').some((s) => !s || s.startsWith('.') || s.endsWith('.lock')) || spec.branch.includes('..')) {
    throw new Error(`"${spec.branch}" isn't a branch name`)
  }
  for (const c of spec.changes) if (!validPath(c.path)) throw new Error(`bad path ${JSON.stringify(c.path)}`)
  const refname = `refs/heads/${spec.branch}`
  const retries = spec.retries ?? 3
  for (let attempt = 1; ; attempt++) {
    const repo = await openRepo(store, name)
    if (!repo) throw new Error(`there's no repository named ${name}; create it first`)
    if (repo.record.value.archivedAt) throw new Error(`${name} is archived`)
    const objects = await loadObjects(repo)
    const current = findRef(repo, refname)
    const tip = current?.value.target
    const parent = tip ?? spec.base ?? findRef(repo, `refs/heads/${defaultBranch(repo)}`)?.value.target
    if (spec.base && tip && spec.base !== tip) {
      need(objects, spec.base, 'commit')
      const moved = changedPaths(objects, spec.base, tip)
      const stale = spec.changes.map((c) => c.path).filter((p) => moved.has(p))
      if (stale.length) throw new Error(`conflict: ${stale.join(', ')} changed on ${spec.branch} since ${spec.base.slice(0, 12)}`)
    }
    const parentTree = parent ? readCommit(objects, parent).tree : undefined
    const files = parentTree ? flatten(objects, parentTree) : new Map<string, FileEntry>()
    const fresh = new Map<string, GitObject>()
    for (const c of spec.changes) {
      if ('delete' in c) {
        if (!files.delete(c.path)) {
          // Deleting a directory deletes what's under it.
          const under = [...files.keys()].filter((p) => p.startsWith(`${c.path}/`))
          if (!under.length) throw new Error(`${c.path}: nothing there to delete`)
          for (const p of under) files.delete(p)
        }
        continue
      }
      let data: Buffer
      let mode: string
      if ('edits' in c) {
        const at = files.get(c.path)
        if (!at || (at.mode !== '100644' && at.mode !== '100755')) throw new Error(`${c.path}: no file there to edit`)
        const before = fresh.get(at.sha) ?? need(objects, at.sha, 'blob')
        if (!isText(before.data)) throw new Error(`${c.path}: not text, so give its content rather than edits`)
        data = Buffer.from(applyEdits(c.path, before.data.toString('utf8'), c.edits))
        mode = at.mode
      } else {
        data = c.put
        mode = c.executable ? '100755' : '100644'
      }
      const sha = hashObject('blob', data)
      if (!objects.has(sha)) fresh.set(sha, { type: 'blob', data })
      for (const p of files.keys()) if (p.startsWith(`${c.path}/`)) files.delete(p)
      files.set(c.path, { mode, sha })
    }
    const trees = new Map<string, GitObject>()
    const tree = buildTree(files, trees)
    if (parentTree === tree) return { sha: parent!, parent, changed: false, attempts: attempt }
    for (const [sha, o] of trees) if (!objects.has(sha)) fresh.set(sha, o)
    const when = Math.floor(Date.now() / 1000)
    const person = { name: spec.author.name, email: spec.author.email, time: when, tz: '+0000' }
    const c: Commit = { tree, parents: parent ? [parent] : [], author: person, committer: person, message: spec.message }
    const data = encodeCommit(c)
    const sha = hashObject('commit', data)
    fresh.set(sha, { type: 'commit', data })
    try {
      const pack = await push(repo, objects, [...fresh.values()], sha, refname, current)
      return { sha, parent, changed: true, attempts: attempt, pack }
    } catch (e) {
      if (!(e instanceof Conflict) || attempt > retries) throw e instanceof Conflict ? new Error(`${refname} kept moving under the commit; try again`) : e
      await backoff(attempt)
    }
  }
}

/** Writes the pack, claim and ref; a Conflict when the ref moved since it was read. */
async function push(repo: Repo, objects: Map<string, GitObject>, fresh: GitObject[], to: string, refname: string, current: StoredRecord<RefRecord> | undefined): Promise<string> {
  const pack = writePack(fresh)
  const bases = [...new Set(live(repo).map((r) => r.value.target!))].filter((s) => objects.has(s)).sort()
  const rkey = packRkey(repo.key)
  const record: Record<string, unknown> = { $type: KNOTLESS.pack, repo: repo.key, tips: [to], ...(bases.length ? { bases } : {}), size: pack.length, objects: fresh.length, createdAt: now() }
  if (pack.length <= INLINE_MAX) record.data = toBytes(pack)
  else if (!repo.store.upload) throw new Error(`the commit packs to ${Math.ceil(pack.length / 1024)} KB; a private repository takes at most ${INLINE_MAX / 1024} KB per commit, so commit it in parts`)
  else {
    const parts: unknown[] = []
    for (let at = 0; at < pack.length; at += PART_SIZE) parts.push(await repo.store.upload(pack.subarray(at, at + PART_SIZE)))
    record.parts = parts
  }
  const at = now()
  const ref: Record<string, unknown> = {
    $type: KNOTLESS.ref,
    repo: repo.key,
    name: refname,
    target: to,
    generation: current ? current.value.generation + 1 : Date.now(),
    updatedAt: at,
    createdAt: current?.value.createdAt ?? at,
    pack: rkey,
  }
  const writes: Write[] = [{ op: 'create', collection: KNOTLESS.pack, rkey, value: record }]
  const refKey = refRkey(repo.key, refname)
  if (current) {
    const generation = current.value.generation
    const claim = { $type: KNOTLESS.claim, repo: repo.key, name: refname, generation, ...(current.value.target ? { from: current.value.target } : {}), to, pack: rkey, createdAt: at }
    writes.push({ op: 'create', collection: KNOTLESS.claim, rkey: claimRkey(repo.key, refname, generation), value: claim })
    writes.push({ op: 'update', collection: KNOTLESS.ref, rkey: refKey, value: ref })
  } else {
    // A new ref's own create is its compare-and-swap.
    writes.push({ op: 'create', collection: KNOTLESS.ref, rkey: refKey, value: ref })
  }
  try {
    await repo.store.apply(writes)
  } catch (e) {
    const now = (await repo.store.get(KNOTLESS.ref, refKey)) as StoredRecord<RefRecord> | null
    const moved = current ? now?.value.generation !== current.value.generation : now !== null
    if (moved) throw new Conflict(String(e))
    throw e
  }
  return rkey
}

// ---- creating -------------------------------------------------------------------

export interface CreateSpec {
  name: string
  description?: string
  private?: boolean
}

/** A repository record, in the public repo or a new space of its own. Empty: the first commit makes its default branch. */
export async function createRepo(session: AgentSession, spec: CreateSpec): Promise<{ store: RecordStore; key: string }> {
  if (!validName(spec.name)) throw new Error(`"${spec.name}" isn't a repository name: 1-100 of A-Z a-z 0-9 . _ ~ -`)
  const did = session.did
  if ((await ownPublic(session).get(KNOTLESS.repo, spec.name)) !== null) throw new Error(`you already have a repository named ${spec.name}`)
  let store: RecordStore
  if (spec.private) {
    const space = spaceOf(did, spec.name)
    try {
      await session.call('com.atproto.space.createSpace', { body: { spaceType: KNOTLESS.space, skey: spec.name, policy: { $type: 'com.atproto.memberspace.policy' } } })
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw privateError(e)
    }
    store = ownSpace(session, space)
  } else {
    store = ownPublic(session)
  }
  if ((await store.get(KNOTLESS.repo, spec.name).catch((e) => Promise.reject(privateError(e)))) !== null) throw new Error(`you already have a repository named ${spec.name}`)
  const key = tid()
  const value = { $type: KNOTLESS.repo, key, name: spec.name, ...(spec.description ? { description: spec.description.slice(0, 3000) } : {}), defaultBranch: 'main', createdAt: now() }
  if (spec.private) await store.apply([{ op: 'create', collection: KNOTLESS.repo, rkey: spec.name, value }])
  // A null swapRecord: refused if a record is there by now, where a create might write over it.
  else await session.call('com.atproto.repo.putRecord', { body: { repo: did, collection: KNOTLESS.repo, rkey: spec.name, record: value, swapRecord: null, validate: false } })
  return { store, key }
}

/** A space call refused for want of permission, in words an agent can act on. */
export function privateError(e: unknown): unknown {
  if (e instanceof XrpcError && (e.status === 401 || e.status === 403 || e.error === 'ScopeMissingError' || e.error === 'InvalidToken')) {
    return new Error(`this account's sign-in doesn't cover private repositories (${e.error ?? e.status}); make it public, or ask your owner`)
  }
  return e
}

// ---- finding repositories ------------------------------------------------------------

export interface Located {
  store: RecordStore
  repo: Repo
  owner: string
  /** The owner's handle, when known. */
  handle?: string
  private: boolean
}

/**
 * `ref`: a name of the agent's own, "handle/name" or "did/name", or a knotless.dev URL. Its own
 * repositories are looked for in public, then in their space; others' in public only.
 */
export async function locate(session: AgentSession, ref: string, localPds: string, self: { did: string; handle: string }): Promise<Located> {
  let s = ref.trim().replace(/^https?:\/\/knotless\.dev\//, '').replace(/\.git$/, '').replace(/\/+$/, '')
  s = s.replace(/^at:\/\//, '')
  const slash = s.lastIndexOf('/')
  const owner = slash < 0 ? '' : s.slice(0, slash).replace(/^@/, '')
  const name = slash < 0 ? s : s.slice(slash + 1)
  if (!validName(name)) throw new Error(`"${ref}" doesn't name a repository: give its name, or owner/name`)
  const mine = !owner || owner === self.did || owner.toLowerCase() === self.handle.toLowerCase()
  if (mine) {
    const pub = ownPublic(session)
    const found = await openRepo(pub, name)
    if (found) return { store: pub, repo: found, owner: self.did, handle: self.handle, private: false }
    const space = ownSpace(session, spaceOf(self.did, name))
    const hidden = await openRepo(space, name).catch((e) => {
      if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.status === 404 || e.status === 401 || e.status === 403 || e.error === 'InvalidToken')) return null
      throw e
    })
    if (hidden) return { store: space, repo: hidden, owner: self.did, handle: self.handle, private: true }
    throw new Error(`you have no repository named ${name}`)
  }
  const { did, pds } = await resolveRepo(owner, localPds)
  const store = otherPublic(did, pds, localPds)
  const found = await openRepo(store, name)
  if (!found) throw new Error(`${owner} has no public repository named ${name}`)
  return { store, repo: found, owner: did, handle: owner.startsWith('did:') ? undefined : owner, private: false }
}

/** The agent's repositories: public ones from its repo, private ones from its spaces. */
export async function listOwn(session: AgentSession): Promise<{ name: string; description?: string; private: boolean; createdAt?: string }[]> {
  const out: { name: string; description?: string; private: boolean; createdAt?: string }[] = []
  let cursor: string | undefined
  for (let pages = 0; pages < 20; pages++) {
    const page: { records?: { uri: string; value?: { description?: string; createdAt?: string } }[]; cursor?: string } = await session.call('com.atproto.repo.listRecords', { params: { repo: session.did, collection: KNOTLESS.repo, limit: 100, cursor } })
    for (const r of page.records ?? []) out.push({ name: rkeyOfUri(r.uri), ...(r.value?.description ? { description: r.value.description } : {}), private: false, createdAt: r.value?.createdAt })
    if (!page.records?.length || !page.cursor) break
    cursor = page.cursor
  }
  try {
    cursor = undefined
    for (let pages = 0; pages < 20; pages++) {
      const page: { spaces?: { space?: string; uri?: string }[]; cursor?: string } = await session.call('com.atproto.space.listSpaces', { params: { limit: 100, cursor } })
      for (const row of page.spaces ?? []) {
        const uri = String(row.space ?? row.uri ?? '')
        const m = /\/dev\.knotless\.space\/([^/]+)$/.exec(uri)
        if (!m || !uri.includes(session.did)) continue
        type Row = StoredRecord<{ description?: string; createdAt?: string }>
        let rec: Row | null = null
        try {
          rec = (await ownSpace(session, spaceOf(session.did, m[1])).get(KNOTLESS.repo, m[1])) as Row | null
        } catch (e) {
          console.warn(`git: reading the repository in ${uri}: ${e instanceof Error ? e.message : e}`)
        }
        if (rec) out.push({ name: m[1], ...(rec.value?.description ? { description: rec.value.description } : {}), private: true, createdAt: rec.value?.createdAt })
      }
      if (!page.spaces?.length || !page.cursor) break
      cursor = page.cursor
    }
  } catch {
    // A sign-in that can't list spaces has no private repositories to show.
  }
  return out
}

export const webUrl = (handleOrDid: string, name: string) => `${WEB}/${handleOrDid}/${name}`

// ---- diffs ----------------------------------------------------------------------

export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
}

export function diffTrees(objects: Map<string, GitObject>, from: string | undefined, to: string, opts: { path?: string; maxChars?: number } = {}): { files: FileChange[]; patch: string; truncated: boolean } {
  const a = from ? flatten(objects, readCommit(objects, from).tree) : new Map<string, FileEntry>()
  const b = flatten(objects, readCommit(objects, to).tree)
  const within = (p: string) => !opts.path || p === opts.path || p.startsWith(`${opts.path.replace(/\/$/, '')}/`)
  const files: FileChange[] = []
  for (const [p, e] of b) if (within(p) && (!a.has(p) || a.get(p)!.sha !== e.sha || a.get(p)!.mode !== e.mode)) files.push({ path: p, status: a.has(p) ? 'modified' : 'added' })
  for (const p of a.keys()) if (within(p) && !b.has(p)) files.push({ path: p, status: 'deleted' })
  files.sort((x, y) => (x.path < y.path ? -1 : 1))
  const max = opts.maxChars ?? 60_000
  let patch = ''
  let truncated = false
  for (const f of files) {
    const before = a.get(f.path)
    const after = b.get(f.path)
    const text = (e?: FileEntry) => (e ? objects.get(e.sha)?.data : undefined)
    const ta = text(before)
    const tb = text(after)
    let piece: string
    if ((ta && !isText(ta)) || (tb && !isText(tb))) piece = `Binary file ${f.path} ${f.status}\n`
    else piece = createTwoFilesPatch(before ? `a/${f.path}` : '/dev/null', after ? `b/${f.path}` : '/dev/null', ta?.toString('utf8') ?? '', tb?.toString('utf8') ?? '', '', '', { context: 3 })
    if (patch.length + piece.length > max) {
      truncated = true
      break
    }
    patch += piece
  }
  return { files, patch, truncated }
}
