// Record access inside a permissioned space (com.atproto.space.*), acting as
// one member writing and reading its own repo in that space.
//
// The alpha has no compare-and-swap on space writes (no swapRecord on
// putRecord, no swapCommit on applyWrites). Callers that need ordering must
// serialize writes per (space, repo) themselves; see Harness.

import { AsyncLocalStorage } from 'node:async_hooks'
import { isConnectionError } from '../run-error.ts'
import { XrpcError, type PdsCall } from './xrpc.ts'

/** Whoever writes: a password session, or an owner's OAuth session, as { did, call }. */
export interface Actor {
  did: string
  call: PdsCall
}

export interface SpaceRecord<T = any> {
  uri: string
  collection: string
  rkey: string
  cid: string
  value: T
}

export interface SpaceCommit {
  ver?: number
  repo: string
  space: string
  rev: string
  data?: string
}

/** One write in a repo's op log (com.atproto.space.listRepoOps). A null cid is a delete. */
export interface SpaceOp {
  rev: string
  collection: string
  rkey: string
  cid: string | null
  prev?: string | null
  value?: unknown
}

/** One write in an applyWrites transaction. A delete carries no value. */
export type SpaceWrite =
  | { op: 'create' | 'update'; collection: string; rkey: string; value: Record<string, unknown> }
  | { op: 'delete'; collection: string; rkey: string; value?: undefined }

/** Writes per applyWrites transaction when copying or clearing many records. */
export const APPLY_WRITES_CHUNK = 100

/** The longest a write waits out a PDS's rate limit (429) in all, before the 429 goes to the caller. */
export const RATE_LIMIT_PATIENCE_MS = 5 * 60_000

/** How long a write may wait out a 429 while a person's request waits for it (withWritePatience). */
const patienceScope = new AsyncLocalStorage<number>()

/**
 * Run `fn` with every rate-limited write inside it waiting at most `ms` in all (2026-12-13: a message sent from the
 * desktop app waited out the owner's PDS rate limit inside ai.languid.agent.run, holding the request past the app's
 * 30-second timeout). Background work keeps RATE_LIMIT_PATIENCE_MS; a request answers soon with the 429 instead.
 */
/** Accounts whose PDS refused writes with a 429, until when it said to wait (pdsLimit). */
const limited = new Map<string, { until: number; host?: string }>()

/**
 * When `did`'s PDS last refused writes with a 429 and that wait hasn't passed: until when, and the PDS's host. A request
 * that would write as `did` answers at once with this instead of queueing behind writes already waiting it out.
 */
export function pdsLimit(did: string, now = Date.now()): { until: number; host?: string } | undefined {
  const l = limited.get(did)
  if (l && l.until <= now) limited.delete(did)
  return l && l.until > now ? l : undefined
}

/** Note a 429 from `did`'s PDS (or, with `e` undefined, a write that went through). */
export function notePdsLimit(did: string, e?: XrpcError, now = Date.now()) {
  if (!e) return void limited.delete(did)
  limited.set(did, { until: now + (e.retryAfterMs ?? 60_000), ...(e.host ? { host: e.host } : {}) })
}

export function withWritePatience<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return patienceScope.run(ms, fn)
}

/**
 * A write that waits out a PDS's rate limit (Cameron's examiner run, 2026-12-11: a pass's case writes hit 429 and the
 * whole pass failed): on a 429 it waits as long as the PDS asked (Retry-After or RateLimit-Reset), else 2s doubling,
 * and tries again, for up to RATE_LIMIT_PATIENCE_MS in all. Any other failure goes straight to the caller.
 */
export async function withRateLimitPatience<T>(fn: () => Promise<T>, o: { patienceMs?: number; sleep?: (ms: number) => Promise<void>; did?: string; idempotent?: boolean } = {}): Promise<T> {
  const scoped = patienceScope.getStore()
  const patience = Math.min(o.patienceMs ?? RATE_LIMIT_PATIENCE_MS, scoped ?? Infinity)
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)))
  let waited = 0
  for (let n = 0; ; n++) {
    // A late success (e.g. storing the previous run) cannot clear a newer 429.
    // Only a write attempted after that refusal is evidence the PDS accepts writes again.
    const prior = o.did && limited.get(o.did)
    try {
      const out = await fn()
      if (o.did && prior && limited.get(o.did) === prior) notePdsLimit(o.did)
      return out
    } catch (e) {
      // A write that lands the same however often it's made (putRecord, deleteRecord) is tried again when the
      // connection dropped (UND_ERR_SOCKET on an approval answer, 2026-12-14): twice, after 0.5s and 1.5s.
      if (o.idempotent && !(e instanceof XrpcError) && n < 2 && isConnectionError(e instanceof Error ? `${e.message} ${(e as { code?: string }).code ?? ''}` : String(e))) {
        await sleep(500 * 3 ** n)
        continue
      }
      if (!(e instanceof XrpcError && e.status === 429)) throw e
      if (o.did) notePdsLimit(o.did, e)
      const ms = Math.min(e.retryAfterMs ?? 2000 * 2 ** n, 60_000) + Math.floor(Math.random() * 250)
      if (waited + ms > patience) throw e
      waited += ms
      await sleep(ms)
    }
  }
}

export class SpaceRepo {
  session: Actor
  space: string
  repo: string

  constructor(session: Actor, space: string, repo?: string) {
    this.session = session
    this.space = space
    this.repo = repo ?? session.did
  }

  async create(collection: string, record: Record<string, unknown>, rkey?: string) {
    return withRateLimitPatience(() => this.session.call<{ uri: string; cid: string }>('com.atproto.space.createRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey, record: withType(collection, record) },
    }), { did: this.session.did })
  }

  async put(collection: string, rkey: string, record: Record<string, unknown>) {
    return withRateLimitPatience(() => this.session.call<{ uri: string; cid: string }>('com.atproto.space.putRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey, record: withType(collection, record) },
    }), { did: this.session.did, idempotent: true })
  }

  /**
   * Creates, updates and deletes in one transaction; values are written as given (with their $type).
   * Returns each write's uri and cid where the PDS says (a delete has no cid; an older PDS may say nothing).
   * `patienceMs: 0` hands a 429 straight back: imports wait it out themselves, outside the agent's lock.
   */
  async applyWrites(writes: SpaceWrite[], o: { patienceMs?: number } = {}): Promise<{ uri: string; cid?: string }[]> {
    const out = await withRateLimitPatience(() => this.session.call<{ results?: { cid?: string }[] } | undefined>('com.atproto.space.applyWrites', {
      body: {
        space: this.space,
        repo: this.repo,
        writes: writes.map((w) =>
          w.op === 'delete'
            ? { $type: 'com.atproto.space.applyWrites#delete', collection: w.collection, rkey: w.rkey }
            : { $type: `com.atproto.space.applyWrites#${w.op}`, collection: w.collection, rkey: w.rkey, value: w.value },
        ),
      },
    }), { ...o, did: this.session.did })
    const results = Array.isArray(out?.results) ? out.results : []
    return writes.map((w, i) => ({ uri: `${this.space}/${this.repo}/${w.collection}/${w.rkey}`, ...(typeof results[i]?.cid === 'string' ? { cid: results[i].cid } : {}) }))
  }

  /** applyWrites in transactions of at most `size` writes, in order. */
  async applyWritesChunked(writes: SpaceWrite[], size = APPLY_WRITES_CHUNK): Promise<{ uri: string; cid?: string }[]> {
    const out: { uri: string; cid?: string }[] = []
    for (let i = 0; i < writes.length; i += size) out.push(...(await this.applyWrites(writes.slice(i, i + size))))
    return out
  }

  async get<T = any>(collection: string, rkey: string): Promise<SpaceRecord<T> | null> {
    try {
      const r = await this.session.call('com.atproto.space.getRecord', {
        params: { space: this.space, repo: this.repo, collection, rkey },
      })
      return { uri: r.uri, cid: r.cid, collection, rkey, value: r.value }
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'RepoNotFound')) return null
      throw e
    }
  }

  async delete(collection: string, rkey: string) {
    await withRateLimitPatience(() => this.session.call('com.atproto.space.deleteRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey },
    }), { did: this.session.did, idempotent: true })
  }

  /** The repo's latest commit in this space (com.atproto.space.getLatestCommit). */
  async latestCommit(): Promise<SpaceCommit> {
    const r = await this.session.call<{ commit: SpaceCommit }>('com.atproto.space.getLatestCommit', { params: { space: this.space, repo: this.repo } })
    return r.commit
  }

  /**
   * Every op since `since` (a rev), oldest first, and the first page's commit: an op newer than it
   * is read again next time, never skipped. Ops sharing a rev were one commit; a null
   * cid is a delete. Throws if the log no longer reaches back to `since` (compacted, or the repo
   * moved): read the whole repo instead. Stops early once more than `max` ops were read.
   */
  async opsSince(since: string, opts: { excludeValues?: boolean; max?: number } = {}): Promise<{ ops: SpaceOp[]; commit: SpaceCommit; complete: boolean }> {
    const ops: SpaceOp[] = []
    let cursor: string | undefined
    let commit: SpaceCommit | undefined
    do {
      const page = await this.session.call<{ ops: SpaceOp[]; commit: SpaceCommit; cursor?: string }>('com.atproto.space.listRepoOps', {
        params: { space: this.space, repo: this.repo, since, limit: 1000, cursor, ...(opts.excludeValues ? { excludeValues: true } : {}) },
      })
      ops.push(...page.ops)
      commit ??= page.commit
      cursor = page.ops.length ? page.cursor : undefined
      if (cursor && opts.max !== undefined && ops.length > opts.max) return { ops, commit, complete: false }
    } while (cursor)
    return { ops, commit: commit!, complete: true }
  }

  /** Every record's collection and rkey, without values (cheap: for finding which collections a space has). */
  async keys(): Promise<{ collection: string; rkey: string }[]> {
    const out: { collection: string; rkey: string }[] = []
    let cursor: string | undefined
    do {
      let page: { records?: { collection: string; rkey: string }[]; cursor?: string }
      try {
        page = await this.session.call('com.atproto.space.listRecords', { params: { space: this.space, repo: this.repo, cursor, limit: 1000, excludeValues: true } })
      } catch (e) {
        if (e instanceof XrpcError && e.error === 'RepoNotFound') return out
        throw e
      }
      for (const r of page.records ?? []) out.push({ collection: r.collection, rkey: r.rkey })
      cursor = page.records?.length ? page.cursor : undefined
    } while (cursor)
    return out
  }

  /**
   * One page of a collection's records, newest first (the PDS orders by URI, descending, and rkeys are
   * TIDs), and the cursor for the page before it. For reading back from the newest without listing all.
   */
  async page<T = unknown>(collection: string, cursor?: string, limit = 500): Promise<{ records: SpaceRecord<T>[]; cursor?: string }> {
    let page: { records?: { collection: string; rkey: string; cid: string; value: T }[]; cursor?: string }
    try {
      page = await this.session.call('com.atproto.space.listRecords', { params: { space: this.space, repo: this.repo, collection, cursor, limit } })
    } catch (e) {
      if (e instanceof XrpcError && e.error === 'RepoNotFound') return { records: [] }
      throw e
    }
    const records = (page.records ?? []).map((r) => ({ uri: `${this.space}/${this.repo}/${r.collection}/${r.rkey}`, collection: r.collection, rkey: r.rkey, cid: r.cid, value: r.value }))
    return { records, ...(page.cursor ? { cursor: page.cursor } : {}) }
  }

  /**
   * List all records, optionally in one collection, sorted by collection then rkey. The order is
   * imposed here: listRecords has no ordering parameter since the Nov 12 alpha.
   */
  async list<T = any>(collection?: string): Promise<SpaceRecord<T>[]> {
    const out: SpaceRecord<T>[] = []
    let cursor: string | undefined
    do {
      let page: any
      try {
        page = await this.session.call('com.atproto.space.listRecords', {
          params: {
            space: this.space,
            repo: this.repo,
            collection,
            cursor,
            limit: 1000,
          },
        })
      } catch (e) {
        // A member that has never written has no repo in the space yet.
        if (e instanceof XrpcError && e.error === 'RepoNotFound') return out
        throw e
      }
      for (const r of page.records) {
        out.push({
          uri: `${this.space}/${this.repo}/${r.collection}/${r.rkey}`,
          collection: r.collection,
          rkey: r.rkey,
          cid: r.cid,
          value: r.value,
        })
      }
      cursor = page.cursor
    } while (cursor)
    const key = (r: SpaceRecord) => `${r.collection}/${r.rkey}`
    return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  }

  /**
   * One collection's records with an rkey at or after `from` (TIDs: written at or after that time), oldest
   * first. listRecords pages newest first, so this stops at the first older record instead of reading the
   * whole collection: eval results carry transcripts, and reading every one to find a run's took up to 70s
   * (ops log, 2026-12-09). Pages that aren't newest first fall back to reading everything.
   */
  async listFrom<T = unknown>(collection: string, from: string, pageSize = 100): Promise<SpaceRecord<T>[]> {
    const out: SpaceRecord<T>[] = []
    let cursor: string | undefined
    let last: string | undefined
    let ordered = true
    do {
      let page: { records: { collection: string; rkey: string; cid: string; value: T }[]; cursor?: string }
      try {
        page = await this.session.call('com.atproto.space.listRecords', { params: { space: this.space, repo: this.repo, collection, cursor, limit: pageSize } })
      } catch (e) {
        if (e instanceof XrpcError && e.error === 'RepoNotFound') return out
        throw e
      }
      let older = false
      for (const r of page.records) {
        if (last !== undefined && r.rkey > last) ordered = false
        last = r.rkey
        if (r.rkey < from) older = true
        else out.push({ uri: `${this.space}/${this.repo}/${r.collection}/${r.rkey}`, collection: r.collection, rkey: r.rkey, cid: r.cid, value: r.value })
      }
      if (older && ordered) break
      cursor = page.cursor
    } while (cursor)
    return out.sort((a, b) => (a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0))
  }
}

function withType(collection: string, record: Record<string, unknown>) {
  return { $type: collection, ...record }
}
