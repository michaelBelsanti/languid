// The work index: which threads of each agent have work left, and how far the service has read
// each space's op log. Pointers only (docs/work.md#index): space and repo identifiers, a rev, thread
// rkeys, the unfinished kind, head rkey and latency, and times. Never a record's value, text, config
// or prompt. It is derived from the PDS and rebuilt from it, so deleting the file is always safe.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { NSID } from './records.ts'
import type { AgentStore } from './store.ts'
import { unfinished, type AgentRecords, type Latency, type Unfinished, type UnfinishedKind } from './work.ts'

export interface IndexedThread {
  thread: string
  kind: UnfinishedKind
  head: string
  latency: Latency
  updatedAt: number
}

// WAL, without an fsync per commit: the index is derived and rebuilt from the PDS, so a power cut may lose its last
// writes and nothing else, and each tick's writes stop costing the host a disk flush.
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS repos (space TEXT NOT NULL, repo TEXT NOT NULL, rev TEXT NOT NULL, checked_at INTEGER NOT NULL, PRIMARY KEY (space, repo));
CREATE TABLE IF NOT EXISTS threads (space TEXT NOT NULL, thread TEXT NOT NULL, kind TEXT NOT NULL, head TEXT NOT NULL, latency TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (space, thread));
CREATE TABLE IF NOT EXISTS sweeps (space TEXT PRIMARY KEY, next_at INTEGER NOT NULL, always INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`

export class WorkIndex {
  private db: DatabaseSync
  /** The sweep time last written per space (setSweep). */
  private sweeps = new Map<string, string>()

  /** A file path, or ':memory:'. A file that won't open as this index is deleted and made again. */
  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      this.db = new DatabaseSync(file)
      this.db.exec(SCHEMA)
    } catch (e) {
      if (file === ':memory:') throw e
      // Derived data: start over rather than fail the service.
      for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) fs.rmSync(f, { force: true })
      this.db = new DatabaseSync(file)
      this.db.exec(SCHEMA)
    }
  }

  /** The op-log rev the service has read this space's repo up to. */
  rev(space: string, repo: string): string | undefined {
    const row = this.db.prepare('SELECT rev FROM repos WHERE space = ? AND repo = ?').get(space, repo) as { rev: string } | undefined
    return row?.rev
  }

  /** When the op log was last checked, in ms. */
  checkedAt(space: string, repo: string): number | undefined {
    const row = this.db.prepare('SELECT checked_at FROM repos WHERE space = ? AND repo = ?').get(space, repo) as { checked_at: number } | undefined
    return row?.checked_at
  }

  setRev(space: string, repo: string, rev: string, at = Date.now()) {
    this.db.prepare('INSERT INTO repos (space, repo, rev, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT (space, repo) DO UPDATE SET rev = excluded.rev, checked_at = excluded.checked_at').run(space, repo, rev, at)
  }

  /** Mark a check that found nothing new. */
  touch(space: string, repo: string, at = Date.now()) {
    this.db.prepare('UPDATE repos SET checked_at = ? WHERE space = ? AND repo = ?').run(at, space, repo)
  }

  /** Replace a space's unfinished threads. A row whose verdict didn't change keeps its updatedAt. */
  setThreads(space: string, items: Unfinished[], at = Date.now()) {
    const before = new Map(this.threads(space).map((t) => [t.thread, t]))
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM threads WHERE space = ?').run(space)
      const insert = this.db.prepare('INSERT INTO threads (space, thread, kind, head, latency, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      for (const u of items) {
        const old = before.get(u.thread)
        const same = old && old.kind === u.kind && old.head === u.head && old.latency === u.latency
        // Only the pointer fields: an Unfinished carries nothing else, and nothing else is stored.
        insert.run(space, u.thread, u.kind, u.head, u.latency, same ? old.updatedAt : at)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  threads(space: string): IndexedThread[] {
    const rows = this.db.prepare('SELECT thread, kind, head, latency, updated_at FROM threads WHERE space = ? ORDER BY thread').all(space) as any[]
    return rows.map((r) => ({ thread: r.thread, kind: r.kind, head: r.head, latency: r.latency, updatedAt: r.updated_at }))
  }

  /** When the wakeup sweep must next look at a space whose agent isn't loaded (src/wakeups.ts nextSweepAt). Times and a flag only. */
  setSweep(space: string, next: { at: number; always: boolean }, at = Date.now()) {
    // Every tick asks for every agent; a write only when the answer changed (each was a commit: 2026-12-10 profiles).
    const key = `${Math.round(next.at)}:${next.always ? 1 : 0}`
    if (this.sweeps.get(space) === key) return
    this.sweeps.set(space, key)
    this.db.prepare('INSERT INTO sweeps (space, next_at, always, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (space) DO UPDATE SET next_at = excluded.next_at, always = excluded.always, updated_at = excluded.updated_at').run(space, Math.round(next.at), next.always ? 1 : 0, at)
  }

  sweep(space: string): { at: number; always: boolean } | undefined {
    const row = this.db.prepare('SELECT next_at, always FROM sweeps WHERE space = ?').get(space) as { next_at: number; always: number } | undefined
    return row && { at: row.next_at, always: row.always === 1 }
  }

  /**
   * Whether the sweep must load a space's agent: no row yet (never swept, or the index was deleted),
   * triggers it can't time, its next time has come, or a thread with unfinished work.
   */
  sweepDue(space: string, at = Date.now()): boolean {
    const s = this.sweep(space)
    if (!s || s.always || s.at <= at) return true
    return this.threads(space).length > 0
  }

  /** Every space the index holds anything for. */
  spaces(): string[] {
    const rows = this.db.prepare('SELECT space FROM repos UNION SELECT space FROM threads UNION SELECT space FROM sweeps').all() as { space: string }[]
    return rows.map((r) => r.space)
  }

  /** Forget a space: its agent was deleted, or the space is gone. */
  purge(space: string) {
    this.sweeps.delete(space)
    this.db.prepare('DELETE FROM repos WHERE space = ?').run(space)
    this.db.prepare('DELETE FROM threads WHERE space = ?').run(space)
    this.db.prepare('DELETE FROM sweeps WHERE space = ?').run(space)
  }

  close() {
    this.db.close()
  }
}

/** The records unfinished() reads, as a harness holds them (src/store.ts). */
export function harnessRecords(h: AgentStore): AgentRecords {
  return {
    threads: h.threads,
    messages: h.messages,
    calls: h.calls,
    results: h.results,
    requests: h.approvalRequests(),
    approvals: h.approverApprovals(),
    wakeups: h.recordsOf(NSID.wakeup),
    summaries: h.summaries,
  } as unknown as AgentRecords
}

const indexed = new WeakMap<object, { key: string; at: number }>()

/**
 * Work out a harness's unfinished threads and store them, when anything they rest on may have changed:
 * a record added or removed, or REFRESH_MS gone by (an owner's ask expires with time alone).
 * Returns whether it wrote. Cheap when nothing changed: it compares counts and newest keys.
 */
export function indexAgent(index: WorkIndex, h: AgentStore, at = Date.now(), refreshMs = 10 * 60_000): boolean {
  const r = harnessRecords(h)
  const lists = [r.threads, r.messages, r.calls, r.results, r.requests, r.approvals, r.wakeups, r.summaries]
  const key = [h.removed, ...lists.map((l) => `${l.length}:${l.at(-1)?.rkey ?? ''}:${l.at(-1)?.cid ?? ''}`)].join('|')
  const last = indexed.get(h)
  if (last && last.key === key && at - last.at < refreshMs) return false
  index.setThreads(h.entry.space, unfinished(r, at), at)
  indexed.set(h, { key, at })
  return true
}
