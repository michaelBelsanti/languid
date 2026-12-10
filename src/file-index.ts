// The memory index: full-text search and frontmatter queries over each agent's memory files and its archival
// passages (docs/design.md, "Records are the source of truth; indexes are caches"). It is derived from the PDS and
// rebuilt from it, so deleting the file is always safe. One SQLite file on the host (beside work-index.sqlite), rows
// keyed by space.
//
// Files are in each store's memory already: an agent's rows are brought up to date from them on its first search
// (syncFiles), then kept current on every write (putFile, deleteFiles). Passages aren't loaded with an agent (Void has
// 52,685), so they're read into the index in the background, a page at a time with a pause between pages
// (PassageIndexer), never on a turn or a page's path. They show to the agent as read-only files under archive/.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FileRecord, PropValue } from './files.ts'

/** Where passages appear: archive/<yyyy-mm>/<rkey>.md. */
export const ARCHIVE = 'archive'

export const archivePath = (rkey: string, createdAt: string) => {
  const month = /^\d{4}-\d{2}/.exec(createdAt)?.[0] ?? 'undated'
  return `${ARCHIVE}/${month}/${rkey}.md`
}

// WAL, without an fsync per commit: derived data, rebuilt from the PDS.
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY, space TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, rkey TEXT NOT NULL, cid TEXT NOT NULL, description TEXT NOT NULL, chars INTEGER NOT NULL, pinned INTEGER NOT NULL, updated_at TEXT NOT NULL, UNIQUE (space, path));
CREATE INDEX IF NOT EXISTS docs_kind ON docs (space, kind);
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(path, description, body, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS props (doc INTEGER NOT NULL, key TEXT NOT NULL, text TEXT, num INTEGER, PRIMARY KEY (doc, key, text));
CREATE INDEX IF NOT EXISTS props_key ON props (key, text);
CREATE TABLE IF NOT EXISTS passages (space TEXT PRIMARY KEY, cursor TEXT, done INTEGER NOT NULL, count INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`

export interface IndexDoc {
  path: string
  kind: 'file' | 'passage'
  rkey: string
  cid: string
  description: string
  body: string
  pinned: boolean
  updatedAt: string
  props?: Record<string, PropValue>
}

export interface SearchHit {
  path: string
  kind: 'file' | 'passage'
  description: string
  chars: number
  snippet: string
}

export interface QueryRow {
  path: string
  kind: 'file' | 'passage'
  description: string
  chars: number
  updatedAt: string
  props: Record<string, PropValue>
}

/** A frontmatter condition: a key equals a value (or any of a list's values contains it), or compares as a number. */
export type Where = Record<string, PropValue | { gt?: number; gte?: number; lt?: number; lte?: number; ne?: PropValue; contains?: string }>

/** Search text as an FTS5 query: each word a prefix match, all required, so punctuation in what a model types can't break it. */
export function ftsQuery(text: string): string {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
  return words.slice(0, 20).map((w) => `"${w}"*`).join(' ')
}

export class FileIndex {
  private db: DatabaseSync

  /** A file path, or ':memory:'. A file that won't open as this index is deleted and made again. */
  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      this.db = new DatabaseSync(file)
      this.db.exec(SCHEMA)
    } catch (e) {
      if (file === ':memory:') throw e
      for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) fs.rmSync(f, { force: true })
      this.db = new DatabaseSync(file)
      this.db.exec(SCHEMA)
    }
  }

  private idOf(space: string, p: string): number | undefined {
    return (this.db.prepare('SELECT id FROM docs WHERE space = ? AND path = ?').get(space, p) as { id: number } | undefined)?.id
  }

  private removeId(id: number) {
    this.db.prepare('DELETE FROM docs_fts WHERE rowid = ?').run(id)
    this.db.prepare('DELETE FROM props WHERE doc = ?').run(id)
    this.db.prepare('DELETE FROM docs WHERE id = ?').run(id)
  }

  /** Add or replace one document. */
  put(space: string, d: IndexDoc) {
    const old = this.idOf(space, d.path)
    if (old !== undefined) this.removeId(old)
    const r = this.db
      .prepare('INSERT INTO docs (space, path, kind, rkey, cid, description, chars, pinned, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(space, d.path, d.kind, d.rkey, d.cid, d.description, d.body.length, d.pinned ? 1 : 0, d.updatedAt)
    const id = Number(r.lastInsertRowid)
    this.db.prepare('INSERT INTO docs_fts (rowid, path, description, body) VALUES (?, ?, ?, ?)').run(id, d.path.replace(/[/._-]/g, ' '), d.description, d.body)
    const prop = this.db.prepare('INSERT OR IGNORE INTO props (doc, key, text, num) VALUES (?, ?, ?, ?)')
    for (const [k, v] of Object.entries(d.props ?? {})) {
      for (const one of Array.isArray(v) ? v : [v]) prop.run(id, k, String(one), typeof one === 'number' ? one : typeof one === 'string' && /^-?\d{1,15}$/.test(one) ? Number(one) : null)
    }
  }

  /** Remove one document by path. */
  remove(space: string, p: string) {
    const id = this.idOf(space, p)
    if (id !== undefined) this.removeId(id)
  }

  /** Bring a space's file rows to `files`: changed ones (by CID) replaced, gone ones dropped. Passages are left alone. */
  syncFiles(space: string, files: { cid: string; rkey: string; value: FileRecord }[]) {
    const have = new Map((this.db.prepare("SELECT path, cid FROM docs WHERE space = ? AND kind = 'file'").all(space) as { path: string; cid: string }[]).map((r) => [r.path, r.cid]))
    this.db.exec('BEGIN')
    try {
      for (const f of files) {
        if (have.get(f.value.path) === f.cid) {
          have.delete(f.value.path)
          continue
        }
        have.delete(f.value.path)
        this.put(space, fileDoc(f))
      }
      for (const p of have.keys()) this.remove(space, p)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  /** Passages read into the index so far, and whether all of them are. */
  passageState(space: string): { count: number; done: boolean; cursor?: string } | undefined {
    const r = this.db.prepare('SELECT cursor, done, count FROM passages WHERE space = ?').get(space) as { cursor: string | null; done: number; count: number } | undefined
    return r ? { count: r.count, done: r.done === 1, ...(r.cursor ? { cursor: r.cursor } : {}) } : undefined
  }

  /** Add a page of passages and move the cursor on. */
  addPassages(space: string, docs: IndexDoc[], cursor: string | undefined) {
    this.db.exec('BEGIN')
    try {
      for (const d of docs) this.put(space, d)
      const count = (this.db.prepare("SELECT count(*) n FROM docs WHERE space = ? AND kind = 'passage'").get(space) as { n: number }).n
      this.db
        .prepare('INSERT INTO passages (space, cursor, done, count, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (space) DO UPDATE SET cursor = excluded.cursor, done = excluded.done, count = excluded.count, updated_at = excluded.updated_at')
        .run(space, cursor ?? null, cursor ? 0 : 1, count, Date.now())
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  /** Forget a space's passages, so they're read again (after an import adds some). */
  resetPassages(space: string) {
    for (const r of this.db.prepare("SELECT id FROM docs WHERE space = ? AND kind = 'passage'").all(space) as { id: number }[]) this.removeId(r.id)
    this.db.prepare('DELETE FROM passages WHERE space = ?').run(space)
  }

  /** Forget a space entirely. */
  dropSpace(space: string) {
    for (const r of this.db.prepare('SELECT id FROM docs WHERE space = ?').all(space) as { id: number }[]) this.removeId(r.id)
    this.db.prepare('DELETE FROM passages WHERE space = ?').run(space)
  }

  /** The archive's months and how many passages each has. */
  archiveMonths(space: string): { month: string; count: number }[] {
    return (this.db.prepare("SELECT substr(path, 9, instr(substr(path, 9), '/') - 1) month, count(*) count FROM docs WHERE space = ? AND kind = 'passage' GROUP BY month ORDER BY month").all(space) as { month: string; count: number }[]).map((r) => ({ month: r.month, count: r.count }))
  }

  /** Passages under a prefix of the archive, newest first. */
  archiveList(space: string, prefix: string, limit = 200): { path: string; chars: number; description: string }[] {
    return this.db.prepare("SELECT path, chars, description FROM docs WHERE space = ? AND kind = 'passage' AND path LIKE ? ESCAPE '\\' ORDER BY path DESC LIMIT ?").all(space, `${like(prefix)}%`, limit).map((r) => ({ ...(r as { path: string; chars: number; description: string }) }))
  }

  /** One passage's row: its record key, to read it from the PDS. */
  passageAt(space: string, p: string): { rkey: string } | undefined {
    return this.db.prepare("SELECT rkey FROM docs WHERE space = ? AND path = ? AND kind = 'passage'").get(space, p) as { rkey: string } | undefined
  }

  /** Full-text search, best first. `prefix` limits it to a folder (stored form). */
  search(space: string, text: string, opts: { prefix?: string; limit?: number } = {}): SearchHit[] {
    const q = ftsQuery(text)
    if (!q) return []
    const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50)
    const where = opts.prefix ? " AND d.path LIKE ? ESCAPE '\\'" : ''
    const args: (string | number)[] = [q, space, ...(opts.prefix ? [`${like(opts.prefix)}/%`] : []), limit]
    return this.db
      .prepare(
        `SELECT d.path path, d.kind kind, d.description description, d.chars chars, snippet(docs_fts, 2, '«', '»', '…', 16) snippet FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid WHERE docs_fts MATCH ? AND d.space = ?${where} ORDER BY bm25(docs_fts, 2.0, 1.5, 1.0) LIMIT ?`,
      )
      .all(...args)
      .map((r) => ({ ...(r as unknown as SearchHit) }))
  }

  /**
   * Files under a folder whose frontmatter matches `where`, sorted by a key (or path), a page at a time. Keys compare
   * as text, or as whole numbers with gt/gte/lt/lte. A list value matches when any of its items does.
   */
  query(space: string, prefix: string, opts: { where?: Where; sort?: string; desc?: boolean; limit?: number; offset?: number } = {}): { rows: QueryRow[]; more: boolean } {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
    const conds: string[] = ['d.space = ?']
    const args: (string | number | null)[] = [space]
    if (prefix) {
      conds.push("d.path LIKE ? ESCAPE '\\'")
      args.push(`${like(prefix)}/%`)
    }
    for (const [key, cond] of Object.entries(opts.where ?? {})) {
      if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
        const c = cond as { gt?: number; gte?: number; lt?: number; lte?: number; ne?: PropValue; contains?: string }
        for (const [op, sql] of [['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<=']] as const) {
          if (c[op] === undefined) continue
          if (typeof c[op] !== 'number') throw new Error(`where.${key}.${op} is a whole number`)
          conds.push(`EXISTS (SELECT 1 FROM props p WHERE p.doc = d.id AND p.key = ? AND p.num ${sql} ?)`)
          args.push(key, c[op] as number)
        }
        if (c.ne !== undefined) {
          conds.push('NOT EXISTS (SELECT 1 FROM props p WHERE p.doc = d.id AND p.key = ? AND p.text = ?)')
          args.push(key, String(c.ne))
        }
        if (c.contains !== undefined) {
          conds.push("EXISTS (SELECT 1 FROM props p WHERE p.doc = d.id AND p.key = ? AND p.text LIKE ? ESCAPE '\\')")
          args.push(key, `%${like(String(c.contains))}%`)
        }
      } else {
        const values = Array.isArray(cond) ? cond : [cond]
        for (const v of values) {
          conds.push('EXISTS (SELECT 1 FROM props p WHERE p.doc = d.id AND p.key = ? AND p.text = ?)')
          args.push(key, String(v))
        }
      }
    }
    const sortKey = opts.sort && opts.sort !== 'path' ? opts.sort : undefined
    const order = sortKey
      ? `(SELECT coalesce(p.num, p.text) FROM props p WHERE p.doc = d.id AND p.key = ? ORDER BY p.text LIMIT 1) ${opts.desc ? 'DESC' : 'ASC'} NULLS LAST, d.path`
      : opts.sort === 'path' || !opts.sort
        ? `d.path ${opts.desc ? 'DESC' : 'ASC'}`
        : 'd.path'
    if (sortKey) args.push(sortKey)
    args.push(limit + 1, opts.offset ?? 0)
    const rows = this.db.prepare(`SELECT d.id id, d.path path, d.kind kind, d.description description, d.chars chars, d.updated_at updatedAt FROM docs d WHERE ${conds.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args) as {
      id: number
      path: string
      kind: 'file' | 'passage'
      description: string
      chars: number
      updatedAt: string
    }[]
    const more = rows.length > limit
    const props = this.db.prepare('SELECT key, text, num FROM props WHERE doc = ?')
    return {
      more,
      rows: rows.slice(0, limit).map((r) => {
        const out: Record<string, PropValue> = {}
        for (const p of props.all(r.id) as { key: string; text: string; num: number | null }[]) {
          const v: string | number = p.num !== null && String(p.num) === p.text ? p.num : p.text
          const had = out[p.key]
          out[p.key] = had === undefined ? v : Array.isArray(had) ? [...had, String(v)] : [String(had), String(v)]
        }
        return { path: r.path, kind: r.kind, description: r.description, chars: r.chars, updatedAt: r.updatedAt, props: out }
      }),
    }
  }

  close() {
    this.db.close()
  }
}

const like = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/** A file record as an index row. */
export function fileDoc(f: { cid: string; rkey: string; value: FileRecord }): IndexDoc {
  const v = f.value
  return { path: v.path, kind: 'file', rkey: f.rkey, cid: f.cid, description: v.description ?? '', body: v.text ?? '', pinned: v.pinned === true, updatedAt: v.updatedAt, ...(v.props ? { props: v.props } : {}) }
}

/** A passage record as an index row: its text is the body, its tags a `tags` key. */
export function passageDoc(r: { rkey: string; cid: string; value: { text?: string; tags?: string[]; createdAt?: string } }): IndexDoc {
  const created = typeof r.value.createdAt === 'string' ? r.value.createdAt : ''
  const tags = Array.isArray(r.value.tags) ? r.value.tags.filter((t) => typeof t === 'string') : []
  return {
    path: archivePath(r.rkey, created),
    kind: 'passage',
    rkey: r.rkey,
    cid: r.cid,
    description: '',
    body: typeof r.value.text === 'string' ? r.value.text : '',
    pinned: false,
    updatedAt: created,
    props: { ...(tags.length ? { tags } : {}), ...(created ? { createdAt: created } : {}) },
  }
}

/** One page of a space's passages, newest first, as listRecords gives them. */
export type PassagePage = (cursor: string | undefined) => Promise<{ records: { rkey: string; cid: string; value: unknown }[]; cursor?: string }>

/**
 * Reads passages into the index in the background, one space at a time, a page at a time with a pause between pages,
 * so a 52,685-passage archive costs a trickle of CPU for a few minutes, not a stall. A space whose passages are all in
 * is skipped; one part way through carries on from its cursor after a restart.
 */
export class PassageIndexer {
  private queue: { space: string; page: PassagePage }[] = []
  private queued = new Set<string>()
  private running = false
  private index: FileIndex
  private opts: { pauseMs?: number; log?: (line: string) => void }
  constructor(index: FileIndex, opts: { pauseMs?: number; log?: (line: string) => void } = {}) {
    this.index = index
    this.opts = opts
  }

  /** Index a space's passages if they aren't yet. Returns at once. */
  request(space: string, page: PassagePage) {
    if (this.queued.has(space) || this.index.passageState(space)?.done) return
    this.queued.add(space)
    this.queue.push({ space, page })
    if (!this.running) void this.drain()
  }

  /** Whether a space is waiting or being read. */
  pending(space: string): boolean {
    return this.queued.has(space)
  }

  private async drain() {
    this.running = true
    try {
      while (this.queue.length) {
        const { space, page } = this.queue[0]
        try {
          let cursor = this.index.passageState(space)?.cursor
          for (;;) {
            const p = await page(cursor)
            const docs = p.records.map((r) => passageDoc(r as { rkey: string; cid: string; value: { text?: string; tags?: string[]; createdAt?: string } }))
            this.index.addPassages(space, docs, p.cursor)
            cursor = p.cursor
            if (!cursor || !p.records.length) {
              if (cursor) this.index.addPassages(space, [], undefined)
              break
            }
            await new Promise((ok) => setTimeout(ok, this.opts.pauseMs ?? 250))
          }
        } catch (e) {
          this.opts.log?.(`passages of ${space} not indexed yet: ${e instanceof Error ? e.message : String(e)}`)
        }
        this.queue.shift()
        this.queued.delete(space)
      }
    } finally {
      this.running = false
    }
  }
}
