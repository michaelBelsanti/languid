// An agent's space held in memory, behind the same session interface as the PDS (AgentSession), for an eval
// trial on a job worker (src/remote-jobs.ts, src/job-worker.ts): the Harness and runTrial run unchanged against
// it, and nothing they write reaches a PDS. It answers the com.atproto.space.* methods the store uses for one
// space and one repo (the agent's), and uploadBlob and getBlob. Every other query goes to `read` (the service
// answers it as the agent, within the job's lease); every other procedure is refused, so a trial can't post,
// write another repo, or reach the agent's real space.
//
// CIDs here are well-formed CIDv1s over the value's canonical JSON (not its DAG-CBOR): equal values get equal CIDs and
// changed ones new CIDs, which is all the store and the graders compare, and a result citing one passes the lexicon.

import crypto from 'node:crypto'
import { XrpcError } from './atproto/xrpc.ts'
import type { AgentSession } from './atproto/xrpc.ts'

export interface MemoryRecord {
  collection: string
  rkey: string
  value: Record<string, unknown>
}

interface Stored {
  cid: string
  value: Record<string, unknown>
}

interface Op {
  rev: string
  collection: string
  rkey: string
  cid: string | null
  prev: string | null
  value?: unknown
}

/** A call's params or body, as the space methods take them (unchecked: whatever the caller sent). */
interface Args {
  space?: string
  repo?: string
  collection: string
  rkey: string
  cursor?: string
  limit?: number
  excludeValues?: boolean
  since?: string
  record?: Record<string, unknown>
  writes?: { $type?: string; collection: string; rkey: string; value?: Record<string, unknown> }[]
}

/** A query the memory space doesn't hold: the service reads it as the agent. */
export type Reader = (nsid: string, params: Record<string, unknown>) => Promise<unknown>

/** Canonical JSON: sorted keys, so equal values hash the same. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))
}

const b32 = (buf: Buffer) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31]
  return out
}

/** A well-formed CIDv1 (dag-cbor, sha2-256) over the bytes given: results that cite it pass the lexicon's cid format. */
export const memoryCid = (bytes: string | Uint8Array) => `b${b32(Buffer.concat([Buffer.from([0x01, 0x71, 0x12, 0x20]), crypto.createHash('sha256').update(bytes).digest()]))}`

const notFound = (nsid: string, what: string) => new XrpcError(nsid, 400, 'RecordNotFound', `${what} not found`)
const refused = (nsid: string, why: string) => new XrpcError(nsid, 403, 'NotAllowed', why)

/** Whether a session is a MemorySpace: a trial's, which reaches nothing real. */
export const isMemorySpace = (session: unknown): session is MemorySpace => !!session && (session as { inMemory?: unknown }).inMemory === true

export class MemorySpace implements AgentSession {
  /** Marks a trial's session (isMemorySpace): its store keeps state.json and every real write out of reach. */
  readonly inMemory = true
  readonly did: string
  readonly space: string
  private records = new Map<string, Stored>()
  private blobs = new Map<string, { data: Buffer; mimeType: string }>()
  private ops: Op[] = []
  private revN = 0
  private read?: Reader
  /** How many writes the trial made, for the worker's log. */
  writes = 0

  constructor(o: { did: string; space: string; records?: MemoryRecord[]; read?: Reader }) {
    this.did = o.did
    this.space = o.space
    this.read = o.read
    for (const r of o.records ?? []) this.set(r.collection, r.rkey, r.value)
    this.ops = []
  }

  private key = (collection: string, rkey: string) => `${collection}/${rkey}`
  private uri = (collection: string, rkey: string) => `${this.space}/${this.did}/${collection}/${rkey}`
  private nextRev() {
    this.revN++
    return `3m${String(Date.now()).padStart(13, '0')}${String(this.revN).padStart(6, '0')}`
  }

  private set(collection: string, rkey: string, value: Record<string, unknown>, rev?: string) {
    const k = this.key(collection, rkey)
    const prev = this.records.get(k)?.cid ?? null
    const v = { ...value, $type: (value.$type as string | undefined) ?? collection }
    const cid = memoryCid(canonical(v))
    this.records.set(k, { cid, value: JSON.parse(JSON.stringify(v)) })
    if (rev) this.ops.push({ rev, collection, rkey, cid, prev, value: v })
    return cid
  }

  private drop(collection: string, rkey: string, rev: string) {
    const k = this.key(collection, rkey)
    const prev = this.records.get(k)?.cid
    if (!prev) return false
    this.records.delete(k)
    this.ops.push({ rev, collection, rkey, cid: null, prev })
    return true
  }

  /** Every record, for the worker's report. */
  list(): (MemoryRecord & { cid: string })[] {
    return [...this.records.entries()].map(([k, s]) => {
      const i = k.lastIndexOf('/')
      return { collection: k.slice(0, i), rkey: k.slice(i + 1), cid: s.cid, value: s.value }
    })
  }

  private mine(nsid: string, p: { space?: unknown; repo?: unknown }) {
    if (p.space !== undefined && p.space !== this.space) throw refused(nsid, `this trial can reach only its own space (${String(p.space)})`)
    if (p.repo !== undefined && p.repo !== this.did) throw new XrpcError(nsid, 400, 'RepoNotFound', `no repo ${String(p.repo)} in this space`)
  }

  // biome-ignore lint/suspicious/noExplicitAny: as Session.call
  async call<T = any>(nsid: string, opts: { params?: Record<string, unknown>; body?: unknown } = {}): Promise<T> {
    const params = opts.params ?? {}
    const out = await this.answer(nsid, params as unknown as Args, (opts.body ?? {}) as Args, opts.body !== undefined, params)
    return JSON.parse(JSON.stringify(out ?? {})) as T
  }

  private async answer(nsid: string, p: Args, b: Args, hasBody: boolean, raw: Record<string, unknown>): Promise<unknown> {
    switch (nsid) {
      case 'com.atproto.space.getRecord': {
        this.mine(nsid, p)
        const s = this.records.get(this.key(p.collection, p.rkey))
        if (!s) throw notFound(nsid, `${p.collection}/${p.rkey}`)
        return { uri: this.uri(p.collection, p.rkey), cid: s.cid, value: s.value }
      }
      case 'com.atproto.space.listRecords': {
        this.mine(nsid, p)
        // As the PDS: newest first (by collection, then rkey, descending), cursor the last key returned.
        const all = [...this.records.entries()]
          .filter(([k]) => p.collection === undefined || k.startsWith(`${p.collection}/`))
          .sort(([a], [z]) => (a < z ? 1 : a > z ? -1 : 0))
        const cursor = p.cursor
        const from = typeof cursor === 'string' ? all.findIndex(([k]) => k < cursor) : 0
        const limit = Math.max(1, Math.min(1000, Number(p.limit ?? 50)))
        const page = from < 0 ? [] : all.slice(from, from + limit)
        const records = page.map(([k, s]) => {
          const i = k.lastIndexOf('/')
          const collection = k.slice(0, i)
          const rkey = k.slice(i + 1)
          return { uri: this.uri(collection, rkey), collection, rkey, cid: s.cid, ...(p.excludeValues ? {} : { value: s.value }) }
        })
        const last = page.at(-1)
        return { records, ...(last && from + limit < all.length ? { cursor: last[0] } : {}) }
      }
      case 'com.atproto.space.createRecord':
      case 'com.atproto.space.putRecord': {
        this.mine(nsid, b)
        const rkey = typeof b.rkey === 'string' && b.rkey ? b.rkey : `${this.nextRev()}`
        if (nsid.endsWith('createRecord') && this.records.has(this.key(b.collection, rkey))) throw new XrpcError(nsid, 400, 'RecordAlreadyExists', `${b.collection}/${rkey} exists`)
        this.writes++
        const cid = this.set(b.collection, rkey, b.record ?? {}, this.nextRev())
        return { uri: this.uri(b.collection, rkey), cid }
      }
      case 'com.atproto.space.deleteRecord': {
        this.mine(nsid, b)
        this.writes++
        this.drop(b.collection, b.rkey, this.nextRev())
        return {}
      }
      case 'com.atproto.space.applyWrites': {
        this.mine(nsid, b)
        const writes = Array.isArray(b.writes) ? b.writes : []
        // All or nothing, as on the PDS: check every write before applying any.
        for (const w of writes) {
          const exists = this.records.has(this.key(w.collection, w.rkey))
          if (String(w.$type).endsWith('#create') && exists) throw new XrpcError(nsid, 400, 'RecordAlreadyExists', `${w.collection}/${w.rkey} exists`)
          if (String(w.$type).endsWith('#update') && !exists) throw notFound(nsid, `${w.collection}/${w.rkey}`)
        }
        const rev = this.nextRev()
        this.writes += writes.length
        const results = writes.map((w) => (String(w.$type).endsWith('#delete') ? (this.drop(w.collection, w.rkey, rev), {}) : { uri: this.uri(w.collection, w.rkey), cid: this.set(w.collection, w.rkey, w.value ?? {}, rev) }))
        return { results }
      }
      case 'com.atproto.space.clearRecords': {
        this.mine(nsid, b)
        const rev = this.nextRev()
        for (const r of this.list()) this.drop(r.collection, r.rkey, rev)
        return {}
      }
      case 'com.atproto.space.getLatestCommit': {
        this.mine(nsid, p)
        return { commit: { repo: this.did, space: this.space, rev: this.ops.at(-1)?.rev ?? '3m0' } }
      }
      case 'com.atproto.space.listRepoOps': {
        this.mine(nsid, p)
        const since = typeof p.since === 'string' ? p.since : ''
        const ops = this.ops.filter((o) => o.rev > since).map((o) => (p.excludeValues ? { ...o, value: undefined } : o))
        return { ops, commit: { repo: this.did, space: this.space, rev: this.ops.at(-1)?.rev ?? '3m0' } }
      }
      case 'com.atproto.space.getBlob':
        throw new XrpcError(nsid, 400, 'InvalidRequest', 'use download')
    }
    if (nsid.startsWith('com.atproto.space.') || hasBody) throw refused(nsid, `a trial can't call ${nsid}: it writes outside the trial`)
    if (!this.read) throw refused(nsid, `a trial can't read ${nsid} here`)
    return this.read(nsid, raw)
  }

  // biome-ignore lint/suspicious/noExplicitAny: as Session.upload
  async upload<T = any>(nsid: string, data: Uint8Array, contentType: string): Promise<T> {
    if (nsid !== 'com.atproto.repo.uploadBlob') throw refused(nsid, `a trial can't call ${nsid}`)
    const cid = memoryCid(data)
    this.blobs.set(cid, { data: Buffer.from(data), mimeType: contentType })
    return { blob: { $type: 'blob', ref: { $link: cid }, mimeType: contentType, size: data.byteLength } } as T
  }

  async download(nsid: string, params: Record<string, string>): Promise<{ data: Buffer; contentType: string }> {
    if (nsid !== 'com.atproto.space.getBlob') throw refused(nsid, `a trial can't call ${nsid}`)
    this.mine(nsid, params)
    const b = this.blobs.get(params.cid)
    if (!b) throw new XrpcError(nsid, 400, 'BlobNotFound', `no blob ${params.cid}`)
    return { data: b.data, contentType: b.mimeType }
  }
}
