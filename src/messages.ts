// Messages from Languid: product updates and notes the operator sends from the ops account
// (ops.<handle domain>, src/ops.ts), shown on each owner's Notifications page until they archive (dismiss) them.
//
// Both live in the ops space, which is private (the ops account writes, the installation owner reads):
//   ai.languid.ops.message      one message: title, body, and `to` (an owner's DID), or no `to` for every
//                               owner who had signed up by then
//   ai.languid.ops.messageRead  one per owner who opened or archived something: the keys they archived (dismissed)
//                               and the keys they opened (read)
// The service keeps a copy of both in memory, read from the PDS on first use and refreshed every few
// minutes, so the sidebar can count without waiting; the PDS stays the source of truth.

import { createHash } from 'node:crypto'
import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { noop } from './noop.ts'

export const MESSAGE_COLLECTION = 'ai.languid.ops.message'
export const MESSAGE_READ_COLLECTION = 'ai.languid.ops.messageRead'

/** ai.languid.ops.message */
export interface OpsMessage {
  title: string
  body: string
  /** The one owner it's for. Absent: every owner who had signed up when it was sent. */
  to?: string
  createdAt: string
}

/** ai.languid.ops.messageRead: what one owner archived (dismissed) and opened (read). */
export interface OpsMessageRead {
  owner: string
  dismissed: string[]
  read?: string[]
  updatedAt: string
}

export interface InboxMessage extends OpsMessage {
  rkey: string
}

export const MESSAGE_LIMITS = { title: 200, body: 5000 }
const REFRESH_MS = 5 * 60_000
/** Dismissals kept per owner; the oldest go first (their messages are long gone by then). */
const MAX_DISMISSED = 500

/** A record key for an owner's read record: the DID when it is a valid key, else its hash. */
export function readKey(owner: string): string {
  return /^[A-Za-z0-9._:~-]{1,512}$/.test(owner) && owner !== '.' && owner !== '..' ? owner : 'h-' + createHash('sha256').update(owner).digest('hex').slice(0, 40)
}

export class OpsMessages {
  private messages: InboxMessage[] = []
  private reads = new Map<string, Set<string>>()
  private opened = new Map<string, Set<string>>()
  private loadedAt = 0
  private loading?: Promise<void>
  private space: () => Promise<SpaceRepo>
  private log: (line: string) => void
  private clock: () => number

  constructor(space: () => Promise<SpaceRepo>, log: (line: string) => void = noop, clock: () => number = Date.now) {
    this.space = space
    this.log = log
    this.clock = clock
  }

  /** Read both collections from the PDS (once at a time). Never throws; a failure keeps what was there. */
  load(force = false): Promise<void> {
    if (!force && this.loadedAt && this.clock() - this.loadedAt < REFRESH_MS) return Promise.resolve()
    this.loading ??= (async () => {
      try {
        const repo = await this.space()
        const [messages, reads] = await Promise.all([repo.list<OpsMessage>(MESSAGE_COLLECTION), repo.list<OpsMessageRead>(MESSAGE_READ_COLLECTION)])
        this.messages = messages
          .filter((r) => typeof r.value?.title === 'string' && typeof r.value?.body === 'string')
          .map((r) => ({ rkey: r.rkey, title: r.value.title, body: r.value.body, createdAt: r.value.createdAt, ...(typeof r.value.to === 'string' && r.value.to ? { to: r.value.to } : {}) }))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        const own = reads.filter((r) => typeof r.value?.owner === 'string')
        this.reads = new Map(own.map((r) => [r.value.owner, new Set(Array.isArray(r.value.dismissed) ? r.value.dismissed : [])]))
        this.opened = new Map(own.map((r) => [r.value.owner, new Set(Array.isArray(r.value.read) ? r.value.read : [])]))
        this.loadedAt = this.clock()
      } catch (e: any) {
        this.log(`messages: couldn't read: ${e?.message ?? e}`)
        // Try again in a minute, not on every page.
        this.loadedAt = this.clock() - REFRESH_MS + 60_000
      } finally {
        this.loading = undefined
      }
    })()
    return this.loading
  }

  /** Every message, newest first (for /admin/messages). */
  async all(): Promise<InboxMessage[]> {
    await this.load()
    return this.messages
  }

  /** How many owners dismissed each message, by key (from what is in memory). */
  dismissals(): Map<string, number> {
    const out = new Map<string, number>()
    for (const set of this.reads.values()) for (const k of set) out.set(k, (out.get(k) ?? 0) + 1)
    return out
  }

  /** What `owner` sees now from what is in memory: for them or everyone, sent after they signed up, not dismissed (or only those). */
  private visible(owner: string, since?: string, archived = false): InboxMessage[] {
    const gone = this.reads.get(owner)
    return this.messages.filter((m) => (!m.to || m.to === owner) && (!since || m.to || m.createdAt >= since) && !!gone?.has(m.rkey) === archived)
  }

  /** The messages the owner archived, newest first. */
  async archivedFor(owner: string, since?: string): Promise<InboxMessage[]> {
    await this.load()
    return this.visible(owner, since, true)
  }

  /** Whether the owner opened a message. */
  isRead(owner: string, rkey: string): boolean {
    return this.opened.get(owner)?.has(rkey) ?? false
  }

  /** The Notifications row's count: messages not archived and not yet opened, from memory without waiting. */
  unread(owner: string, since?: string): number {
    void this.load()
    return this.visible(owner, since).filter((m) => !this.isRead(owner, m.rkey)).length
  }

  /** The owner's messages, newest first, read fresh enough. */
  async for(owner: string, since?: string): Promise<InboxMessage[]> {
    await this.load()
    return this.visible(owner, since)
  }

  /** The sidebar's count, from memory without waiting (and a refresh started if it's stale). */
  count(owner: string, since?: string): number {
    void this.load()
    return this.visible(owner, since).length
  }

  /**
   * Send a message. Throws when the PDS refuses. With `rkey`, sending is idempotent: when a message
   * with that key is already there, it is returned as it is and nothing is written.
   */
  async send(input: { title: string; body: string; to?: string; rkey?: string }): Promise<InboxMessage & { existing?: boolean }> {
    const title = input.title.trim().slice(0, MESSAGE_LIMITS.title)
    const body = input.body.replace(/\r\n?/g, '\n').trim().slice(0, MESSAGE_LIMITS.body)
    if (!title || !body) throw new Error('A message needs a title and a body.')
    const value: OpsMessage = { title, body, createdAt: new Date(this.clock()).toISOString(), ...(input.to ? { to: input.to } : {}) }
    const rkey = input.rkey ?? tid()
    const repo = await this.space()
    if (input.rkey) {
      const had = (await repo.get<OpsMessage>(MESSAGE_COLLECTION, rkey))?.value
      if (had) return { rkey, title: had.title, body: had.body, createdAt: had.createdAt, ...(had.to ? { to: had.to } : {}), existing: true }
    }
    await repo.put(MESSAGE_COLLECTION, rkey, { ...value })
    await this.load()
    const m = { rkey, ...value }
    this.messages = [m, ...this.messages.filter((x) => x.rkey !== rkey)]
    return m
  }

  /** Delete a sent message, so nobody sees it any more. */
  async remove(rkey: string): Promise<void> {
    const repo = await this.space()
    await repo.delete(MESSAGE_COLLECTION, rkey)
    this.messages = this.messages.filter((m) => m.rkey !== rkey)
  }

  /** One of the owner's messages (archived or not), or undefined. */
  async one(owner: string, rkey: string, since?: string): Promise<InboxMessage | undefined> {
    await this.load()
    return [...this.visible(owner, since), ...this.visible(owner, since, true)].find((m) => m.rkey === rkey)
  }

  /** Hide a message from one owner's Notifications (archive it). Returns false when it isn't one of theirs. */
  dismiss(owner: string, rkey: string): Promise<boolean> {
    return this.change(owner, rkey, (archived, read) => { archived.add(rkey); read.add(rkey) })
  }

  /** Archive every message the owner sees now (or those `only` picks), read and hidden, in one write. Returns how many it archived. */
  async dismissAll(owner: string, since?: string, only?: (m: InboxMessage) => boolean): Promise<number> {
    await this.load()
    const keys = this.visible(owner, since).filter((m) => !only || only(m)).map((m) => m.rkey)
    if (!keys.length) return 0
    const archived = new Set(this.reads.get(owner) ?? [])
    const read = new Set(this.opened.get(owner) ?? [])
    for (const k of keys) {
      archived.add(k)
      read.add(k)
    }
    await this.save(owner, archived, read)
    return keys.length
  }

  /** Bring an archived message back. */
  restore(owner: string, rkey: string): Promise<boolean> {
    return this.change(owner, rkey, (archived) => { archived.delete(rkey) })
  }

  /** Mark a message opened. */
  markRead(owner: string, rkey: string): Promise<boolean> {
    return this.change(owner, rkey, (_archived, read) => { read.add(rkey) })
  }

  /** Change one owner's read record for one of their messages, writing it only when something changed. */
  private async change(owner: string, rkey: string, edit: (archived: Set<string>, read: Set<string>) => void): Promise<boolean> {
    await this.load()
    const m = this.messages.find((x) => x.rkey === rkey)
    if (!m || (m.to && m.to !== owner)) return false
    const archived = new Set(this.reads.get(owner) ?? [])
    const read = new Set(this.opened.get(owner) ?? [])
    const before = `${[...archived]}|${[...read]}`
    edit(archived, read)
    if (`${[...archived]}|${[...read]}` === before) return true
    await this.save(owner, archived, read)
    return true
  }

  /** Write one owner's read record (the newest MAX_DISMISSED of each list) and keep it in memory. */
  private async save(owner: string, archived: Set<string>, read: Set<string>): Promise<void> {
    const dismissed = [...archived].slice(-MAX_DISMISSED)
    const opened = [...read].slice(-MAX_DISMISSED)
    const repo = await this.space()
    await repo.put(MESSAGE_READ_COLLECTION, readKey(owner), { owner, dismissed, read: opened, updatedAt: new Date(this.clock()).toISOString() })
    this.reads.set(owner, new Set(dismissed))
    this.opened.set(owner, new Set(opened))
  }
}
