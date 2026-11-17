// Record access inside a permissioned space (com.atproto.space.*), acting as
// one member writing and reading its own repo in that space.
//
// The alpha has no compare-and-swap on space writes (no swapRecord on
// putRecord, no swapCommit on applyWrites). Callers that need ordering must
// serialize writes per (space, repo) themselves; see Harness.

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
    return this.session.call<{ uri: string; cid: string }>('com.atproto.space.createRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey, record: withType(collection, record) },
    })
  }

  async put(collection: string, rkey: string, record: Record<string, unknown>) {
    return this.session.call<{ uri: string; cid: string }>('com.atproto.space.putRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey, record: withType(collection, record) },
    })
  }

  /** Creates and updates in one transaction; values are written as given (with their $type). */
  async applyWrites(writes: { op: 'create' | 'update'; collection: string; rkey: string; value: Record<string, unknown> }[]) {
    await this.session.call('com.atproto.space.applyWrites', {
      body: {
        space: this.space,
        repo: this.repo,
        writes: writes.map((w) => ({
          $type: `com.atproto.space.applyWrites#${w.op}`,
          collection: w.collection,
          rkey: w.rkey,
          value: w.value,
        })),
      },
    })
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
    await this.session.call('com.atproto.space.deleteRecord', {
      body: { space: this.space, repo: this.repo, collection, rkey },
    })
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
}

function withType(collection: string, record: Record<string, unknown>) {
  return { $type: collection, ...record }
}
