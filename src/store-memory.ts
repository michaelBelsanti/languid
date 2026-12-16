// Memory files, full-text/frontmatter search, revisions, and legacy block compatibility for AgentStore.

import { gateText } from './redact.ts'
import type { SpaceRepo } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { tid } from './atproto/tid.ts'
import { ARCHIVE, FileIndex, fileDoc, PassageIndexer, type QueryRow, type SearchHit, type Where } from './file-index.ts'
import { DEFAULT_FILE_LIMIT, entryOf, FILE_ROOT, FILE_TEXT_MAX, labelOf, limitOf, PINNED_FILE_MAX, listing, normalizePath, numbered, parseDocument, pathOfLabel, renderDocument, REVISIONS_KEPT, shown, snippet, type FileEntry, type FileRecord, type FileRevision } from './files.ts'
import { NSID, now, type Block } from './records.ts'
import type { AgentEntry } from './state.ts'
import { blockOf, clean, contentChanged, type FileChange, type Rec, type Relation, type RevisionEntry } from './store-types.ts'

export interface MemoryHost {
  readonly entry: AgentEntry
  readonly repo: SpaceRepo
  readonly files: Map<string, Rec<FileRecord>>
  readonly handles: Map<string, string>
  filesRefused: boolean
  readonly sharedIndex: () => FileIndex | undefined
  readonly sharedIndexer: () => PassageIndexer | undefined
  relationOf(did: string): Relation
  resolveSubject(subject: string): Promise<string>
}

export class AgentMemory {
  private ownIndex?: FileIndex
  private ownIndexer?: PassageIndexer
  private indexSynced = false
  private revIndex?: Map<string, RevisionEntry[]>
  private readonly host: MemoryHost

  constructor(host: MemoryHost) {
    this.host = host
  }

  resetLoaded() {
    this.indexSynced = false
    this.revIndex = undefined
  }

  get index(): FileIndex {
    const shared = this.host.sharedIndex()
    if (shared) return shared
    this.ownIndex ??= new FileIndex(':memory:')
    return this.ownIndex
  }

  get indexer(): PassageIndexer {
    const shared = this.host.sharedIndexer()
    if (shared) return shared
    this.ownIndexer ??= new PassageIndexer(this.index, { pauseMs: 0 })
    return this.ownIndexer
  }

  requestPassages() {
    const space = this.host.entry.space
    const repo = this.host.repo
    this.indexer.request(space, async (cursor) => {
      try {
        return await repo.session.call('com.atproto.space.listRecords', { params: { space, repo: repo.repo, collection: NSID.passage, cursor, limit: 100 } })
      } catch (e) {
        if (e instanceof XrpcError && e.error === 'RepoNotFound') return { records: [] }
        throw e
      }
    })
  }

  reindexPassages() {
    this.index.resetPassages(this.host.entry.space)
    this.requestPassages()
  }

  passagesPending(): boolean {
    return this.indexer.pending(this.host.entry.space)
  }

  private syncIndex() {
    if (this.indexSynced) return
    this.index.syncFiles(this.host.entry.space, [...this.host.files.values()])
    this.indexSynced = true
  }

  indexFile(rec: Rec<FileRecord>, oldPath?: string) {
    if (!this.indexSynced) return
    try {
      if (oldPath && oldPath !== rec.value.path) this.index.remove(this.host.entry.space, oldPath)
      this.index.put(this.host.entry.space, fileDoc(rec))
    } catch (e) {
      this.indexSynced = false
      console.error(`${this.host.entry.name}: memory index not updated: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  unindexFile(path: string) {
    if (!this.indexSynced) return
    try {
      this.index.remove(this.host.entry.space, path)
    } catch (e) {
      this.indexSynced = false
      console.error(`${this.host.entry.name}: memory index not updated: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  archiveCount(): number {
    try {
      return this.index.passageState(this.host.entry.space)?.count ?? 0
    } catch {
      return 0
    }
  }

  searchMemory(query: string, opts: { path?: unknown; limit?: number } = {}): { hits: SearchHit[]; indexing: boolean } {
    if (typeof query !== 'string' || !query.trim()) throw new Error('query is required: words to look for')
    this.syncIndex()
    if (!this.host.sharedIndex() && !this.index.passageState(this.host.entry.space)) this.requestPassages()
    const prefix = opts.path === undefined ? '' : normalizePath(opts.path, { folder: true })
    return { hits: this.index.search(this.host.entry.space, query, { ...(prefix ? { prefix } : {}), limit: opts.limit }), indexing: this.passagesPending() }
  }

  queryMemory(path: unknown, opts: { where?: Where; sort?: string; desc?: boolean; limit?: number; cursor?: string } = {}): { rows: QueryRow[]; cursor?: string } {
    this.syncIndex()
    const prefix = normalizePath(path ?? FILE_ROOT, { folder: true })
    if (opts.where !== undefined && (typeof opts.where !== 'object' || opts.where === null || Array.isArray(opts.where))) throw new Error('where is an object of frontmatter keys and the values they must have')
    const offset = opts.cursor ? Number(opts.cursor) : 0
    if (!Number.isInteger(offset) || offset < 0) throw new Error('cursor is from the last page')
    const { rows, more } = this.index.query(this.host.entry.space, prefix, { ...opts, offset })
    return { rows, ...(more ? { cursor: String(offset + rows.length) } : {}) }
  }

  grepMemory(pattern: unknown, opts: { path?: unknown; ignoreCase?: boolean; limit?: number } = {}): { path: string; line: number; text: string }[] {
    if (typeof pattern !== 'string' || !pattern) throw new Error('pattern is required: a regular expression')
    if (pattern.length > 500) throw new Error('pattern is longer than 500 characters')
    let re: RegExp
    try {
      re = new RegExp(pattern, opts.ignoreCase ? 'i' : '')
    } catch (e) {
      throw new Error(`pattern isn't a regular expression: ${e instanceof Error ? e.message : String(e)}`)
    }
    const prefix = opts.path === undefined ? '' : normalizePath(opts.path, { folder: true })
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
    const out: { path: string; line: number; text: string }[] = []
    for (const r of [...this.host.files.values()].sort((a, b) => (a.value.path < b.value.path ? -1 : 1))) {
      if (prefix && r.value.path !== prefix && !r.value.path.startsWith(`${prefix}/`)) continue
      if (r.value.blob) continue
      const lines = this.documentOf(r.value).split('\n')
      for (const [i, l] of lines.entries()) {
        if (!re.test(l)) continue
        out.push({ path: r.value.path, line: i + 1, text: l.length > 300 ? `${l.slice(0, 300)}…` : l })
        if (out.length >= limit) return out
      }
    }
    return out
  }

  memorySearchTool(args: Record<string, unknown> | undefined): string {
    const limit = typeof args?.limit === 'number' ? args.limit : undefined
    const { hits, indexing } = this.searchMemory(args?.query as string, { path: args?.path, limit })
    const tail = indexing ? `\n(Your archive is still being indexed: ${this.archiveCount()} passages so far. Search again in a few minutes for the rest.)` : ''
    if (!hits.length) return `Nothing in your memory matches "${String(args?.query)}".${tail}`
    const lines = hits.map((h) => `${shown(h.path)}${h.kind === 'passage' ? ' (archive, read only)' : ''}${h.description ? `: ${h.description}` : ''}\n  ${h.snippet.replace(/\s+/g, ' ')}`)
    return `${hits.length} match${hits.length === 1 ? '' : 'es'}, best first (view a file to read it whole):\n${lines.join('\n')}${tail}`
  }

  memoryQueryTool(args: Record<string, unknown> | undefined): string {
    const { rows, cursor } = this.queryMemory(args?.path, {
      ...(args?.where !== undefined ? { where: args.where as Where } : {}),
      ...(typeof args?.sort === 'string' ? { sort: args.sort.replace(/^-/, ''), desc: args.sort.startsWith('-') } : {}),
      ...(typeof args?.limit === 'number' ? { limit: args.limit } : {}),
      ...(typeof args?.cursor === 'string' ? { cursor: args.cursor } : {}),
    })
    if (!rows.length) return 'No files match.'
    const fmt = (v: unknown) => (Array.isArray(v) ? `[${v.join(', ')}]` : String(v))
    const lines = rows.map((r) => `${shown(r.path)}${Object.keys(r.props).length ? ` | ${Object.entries(r.props).map(([k, v]) => `${k}: ${fmt(v)}`).join(' | ')}` : ''}`)
    return `${lines.join('\n')}${cursor ? `\n(more: pass cursor "${cursor}")` : ''}`
  }

  private async viewArchive(p: string, range?: unknown): Promise<string> {
    this.requestPassages()
    const count = this.archiveCount()
    const pending = this.passagesPending() ? ` (still being indexed: ${count} so far)` : ''
    if (p === ARCHIVE) {
      const months = this.index.archiveMonths(this.host.entry.space)
      if (!months.length) return `${shown(ARCHIVE)}/ is empty${pending}.`
      return `Here're the folders in ${shown(ARCHIVE)}/, read only${pending}:\n${months.map((m) => `${shown(`${ARCHIVE}/${m.month}`)}/ (${m.count} passage${m.count === 1 ? '' : 's'})`).join('\n')}\nmemory_search finds passages by their words.`
    }
    const parts = p.split('/')
    if (parts.length === 2) {
      const list = this.index.archiveList(this.host.entry.space, `${p}/`)
      if (!list.length) throw new Error(this.missing(p))
      return `Here're the passages in ${shown(p)}/, newest first, read only:\n${list.map((r) => `${r.chars}\t${shown(r.path)}`).join('\n')}`
    }
    const row = this.index.passageAt(this.host.entry.space, p)
    if (!row) throw new Error(this.missing(p))
    const rec = await this.host.repo.get<{ text?: string; tags?: string[]; createdAt?: string }>(NSID.passage, row.rkey)
    if (!rec) throw new Error(this.missing(p))
    const v = rec.value
    const front = ['---', 'description: "An archived passage"', 'pinned: false', ...(v.createdAt ? [`createdAt: ${JSON.stringify(v.createdAt)}`] : []), ...(v.tags?.length ? [`tags: [${v.tags.map((t) => JSON.stringify(t)).join(', ')}]`] : []), '---']
    return `${numbered(p, `${front.join('\n')}\n${v.text ?? ''}`, range)}\n(read only: the archive)`
  }

  fileByLabel(label: string): Rec<FileRecord> | undefined {
    return this.host.files.get(pathOfLabel(label)) ?? this.host.files.get(label) ?? [...this.host.files.values()].find((r) => r.value.block === label)
  }

  fileEntries(): FileEntry[] {
    return [...this.host.files.values()].map((r) => entryOf(r.value))
  }

  private isFolder(path: string): boolean {
    const prefix = `${path}/`
    for (const p of this.host.files.keys()) if (p.startsWith(prefix)) return true
    return false
  }

  private assertFree(path: string) {
    if (path === ARCHIVE || path.startsWith(`${ARCHIVE}/`)) throw new Error(`${shown(ARCHIVE)}/ is your archive, read only; put new files somewhere else`)
    if (this.host.files.has(path)) throw new Error(`${shown(path)} already exists`)
    if (this.isFolder(path)) throw new Error(`${shown(path)} is a folder`)
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const up = parts.slice(0, i).join('/')
      if (this.host.files.has(up)) throw new Error(`${shown(up)} is a file, so it can't hold ${shown(path)}`)
    }
  }

  async putFile(next: FileRecord, prev: Rec<FileRecord> | undefined, how: FileChange = {}): Promise<Rec<FileRecord>> {
    // Memory is in every prompt: no key goes into it, whoever writes (src/redact.ts gateSecrets).
    if (next.text) next = { ...next, text: gateText(next.text) }
    if (next.description) next = { ...next, description: gateText(next.description) }
    if (!next.blob) {
      const len = (next.text ?? '').length
      if (how.limit !== undefined) {
        if (prev?.value.readOnly) throw new Error(`${shown(next.path)} is read-only, so its limit can't change`)
        next = { ...next, limit: how.limit }
      }
      if (how.pinnedMax && next.pinned) {
        if (how.limit !== undefined && how.limit > PINNED_FILE_MAX)
          throw new Error(`${shown(next.path)} is pinned, so its limit can be at most ${PINNED_FILE_MAX}. Unpin it (pinned: false) for a limit up to ${FILE_TEXT_MAX}.`)
        if (!prev?.value.pinned) {
          if (len > PINNED_FILE_MAX) throw new Error(`${shown(next.path)} would be ${len} characters; a pinned file holds at most ${PINNED_FILE_MAX}. Keep it unpinned and view it when you need it, or split it.`)
          if (limitOf(next) > PINNED_FILE_MAX) next = { ...next, limit: PINNED_FILE_MAX }
        }
      }
      const limit = limitOf(next)
      if (len > limit) {
        const cap = next.pinned ? PINNED_FILE_MAX : FILE_TEXT_MAX
        const raise = how.pinnedMax && limit < cap && !next.readOnly ? `, or pass a higher limit (up to ${cap}${next.pinned ? ' while pinned' : ''})` : ''
        throw new Error(`${shown(next.path)} would be ${len} characters; its limit is ${limit}. Shorten it, split it into more files${raise}.`)
      }
    }
    if (this.host.filesRefused) return this.putAsBlock(next, prev)
    const value = { $type: NSID.file, ...next, updatedAt: now() } as FileRecord
    const rkey = prev && prev.collection === NSID.file ? prev.rkey : tid()
    if (prev && how.revision !== false && contentChanged(prev.value, value)) await this.saveRevision(prev, how)
    const { uri, cid } = await this.host.repo.put(NSID.file, rkey, { ...value })
    if (prev && prev.value.path !== value.path) this.host.files.delete(prev.value.path)
    const rec = { uri, cid, collection: NSID.file, rkey, value }
    this.host.files.set(value.path, rec)
    this.indexFile(rec, prev?.value.path)
    return rec
  }

  private async putAsBlock(next: FileRecord, prev: Rec<FileRecord> | undefined): Promise<Rec<FileRecord>> {
    const same = prev && prev.collection === NSID.block && prev.value.path === next.path
    const label = same ? prev.rkey : labelOf(next.path)
    if (!same && (!/^[A-Za-z0-9_-]{1,64}$/.test(label) || pathOfLabel(label) !== next.path))
      throw new Error(`${shown(next.path)}: your sign-in doesn't cover memory files yet, so only names like notes.md (letters, digits, - and _) work for now. Your principal can sign in to Languid again to allow folders.`)
    if (next.props && Object.keys(next.props).length) throw new Error(`frontmatter keys of your own need memory files, which your sign-in doesn't cover yet; keep description, pinned and subject for now`)
    const block: Block = {
      label,
      description: next.description ?? '',
      value: next.text ?? '',
      limit: limitOf(next),
      readOnly: next.readOnly === true,
      pinned: next.pinned === true,
      ...(next.subject ? { subject: next.subject } : {}),
      ...(next.imported ? { imported: next.imported } : {}),
      updatedAt: now(),
    }
    const { uri, cid } = await this.host.repo.put(NSID.block, label, { $type: NSID.block, ...block })
    if (prev && prev.collection === NSID.block && prev.rkey !== label) await this.host.repo.delete(NSID.block, prev.rkey)
    if (prev && prev.value.path !== next.path) this.host.files.delete(prev.value.path)
    const rec = { uri, cid, collection: NSID.block, rkey: label, value: { ...next, block: label, updatedAt: block.updatedAt } }
    this.host.files.set(next.path, rec)
    this.indexFile(rec, prev?.value.path)
    return rec
  }

  private async revisionIndex(): Promise<Map<string, RevisionEntry[]>> {
    if (this.revIndex) return this.revIndex
    const m = new Map<string, RevisionEntry[]>()
    const all = (await this.host.repo.list<FileRevision>(NSID.fileRevision)).sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
    for (const r of all) {
      const v = r.value
      const list = m.get(v.file) ?? []
      list.push({ rkey: r.rkey, file: v.file, path: v.path, chars: (v.text ?? '').length, by: v.by, via: v.via, createdAt: v.createdAt, ...(v.undoneAt ? { undoneAt: v.undoneAt } : {}), ...(v.deleted ? { deleted: true } : {}) })
      m.set(v.file, list)
    }
    this.revIndex = m
    return m
  }

  private async saveRevision(prev: Rec<FileRecord>, how: FileChange, deleted = false) {
    if (prev.value.blob || this.host.filesRefused) return
    const p = prev.value
    const rev: FileRevision = {
      file: prev.uri,
      path: p.path,
      text: p.text ?? '',
      ...(p.description ? { description: p.description } : {}),
      ...(p.pinned ? { pinned: true } : {}),
      ...(p.props && Object.keys(p.props).length ? { props: p.props } : {}),
      ...(deleted ? { deleted: true } : {}),
      by: how.by ?? this.host.entry.agent.did,
      via: how.via ?? 'agent',
      createdAt: now(),
    }
    const index = await this.revisionIndex()
    const rkey = tid()
    await this.host.repo.put(NSID.fileRevision, rkey, { $type: NSID.fileRevision, ...rev })
    const list = index.get(prev.uri) ?? []
    list.push({ rkey, file: rev.file, path: rev.path, chars: rev.text.length, by: rev.by, via: rev.via, createdAt: rev.createdAt, ...(deleted ? { deleted: true } : {}) })
    index.set(prev.uri, list)
    while (list.length > REVISIONS_KEPT) {
      const old = list.shift()!
      try {
        await this.host.repo.delete(NSID.fileRevision, old.rkey)
      } catch (e) {
        console.error(`${this.host.entry.name}: couldn't delete old revision ${old.rkey}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  async listRevisions(path: string): Promise<RevisionEntry[]> {
    const p = normalizePath(path)
    const index = await this.revisionIndex()
    const uri = this.host.files.get(p)?.uri
    const out = [...index.values()].flat().filter((r) => (uri ? r.file === uri : r.path === p))
    return out.sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
  }

  async restoreRevision(rkey: string, how: FileChange = {}): Promise<Rec<FileRecord>> {
    const rev = await this.host.repo.get<FileRevision>(NSID.fileRevision, rkey)
    if (!rev) throw new Error(`no revision ${rkey}`)
    const v = rev.value
    const current = [...this.host.files.values()].find((r) => r.uri === v.file)
    const fields = { text: v.text, description: v.description, pinned: v.pinned === true, props: v.props }
    let rec: Rec<FileRecord>
    if (current) {
      if (current.value.readOnly) throw new Error(`${shown(current.value.path)} is read-only`)
      rec = await this.putFile(clean({ ...current.value, ...fields }), current, how)
    } else {
      this.assertFree(v.path)
      rec = await this.putFile(clean({ path: v.path, mimeType: 'text/markdown', ...fields, createdAt: now(), updatedAt: now() }), undefined, how)
    }
    const undoneAt = now()
    await this.host.repo.put(NSID.fileRevision, rkey, { ...(rev.value as unknown as Record<string, unknown>), $type: NSID.fileRevision, undoneAt })
    const entry = (await this.revisionIndex()).get(v.file)?.find((r) => r.rkey === rkey)
    if (entry) entry.undoneAt = undoneAt
    return rec
  }

  private async fromDocument(base: FileRecord, doc: string): Promise<FileRecord> {
    const { front, body } = parseDocument(doc)
    if (!front) return { ...base, text: body }
    let subject: string | undefined
    if (front.subject) subject = front.subject === base.subject ? base.subject : await this.host.resolveSubject(front.subject)
    return clean({ ...base, text: body, description: front.description, pinned: front.pinned === true, props: front.props, subject })
  }

  private checkWritable(prev: FileRecord, next: FileRecord) {
    if (!prev.readOnly) return
    const same = prev.text === next.text && (prev.description ?? '') === (next.description ?? '') && JSON.stringify(prev.props ?? {}) === JSON.stringify(next.props ?? {}) && prev.subject === next.subject
    if (!same) throw new Error(`${shown(prev.path)} is read-only; you can change only its pinned line`)
  }

  async writeFile(path: string, doc: string, how: FileChange = {}, init: Partial<FileRecord> = {}): Promise<{ rec: Rec<FileRecord>; created: boolean }> {
    const p = normalizePath(path)
    const prev = this.host.files.get(p)
    if (prev) {
      if (prev.value.blob) throw new Error(`${shown(p)} isn't a text file`)
      let next = await this.fromDocument(prev.value, doc)
      if (init.limit && init.limit > limitOf(prev.value)) next = { ...next, limit: init.limit }
      this.checkWritable(prev.value, next)
      return { rec: await this.putFile(next, prev, how), created: false }
    }
    this.assertFree(p)
    const t = now()
    const next = await this.fromDocument(clean({ path: p, mimeType: 'text/markdown', pinned: false, ...init, createdAt: t, updatedAt: t }), doc)
    return { rec: await this.putFile(next, undefined, how), created: true }
  }

  async editDocument(path: string, edit: (doc: string) => string, how: FileChange = {}): Promise<Rec<FileRecord>> {
    const p = normalizePath(path)
    const prev = this.host.files.get(p)
    if (!prev) throw new Error(this.missing(p))
    if (prev.value.blob) throw new Error(`${shown(p)} isn't a text file`)
    const doc = this.documentOf(prev.value)
    const changed = edit(doc)
    if (parseDocument(doc).front && !parseDocument(changed).front && /^---\s*$/m.test(changed))
      throw new Error(`that edit would break ${shown(p)}'s frontmatter (the lines between the --- lines at the top); keep it first in the file`)
    const next = await this.fromDocument(prev.value, changed)
    this.checkWritable(prev.value, next)
    return this.putFile(next, prev, how)
  }

  async deleteFiles(path: string, how: FileChange = {}): Promise<number> {
    const p = normalizePath(path)
    const recs = this.host.files.has(p) ? [this.host.files.get(p)!] : [...this.host.files.values()].filter((r) => r.value.path.startsWith(`${p}/`))
    if (!recs.length) throw new Error(this.missing(p))
    const fixed = recs.find((r) => r.value.readOnly)
    if (fixed) throw new Error(`${shown(fixed.value.path)} is read-only, so it can't be deleted`)
    for (const r of recs) {
      await this.saveRevision(r, how, true)
      await this.host.repo.delete(r.collection === NSID.block ? NSID.block : NSID.file, r.rkey)
      this.host.files.delete(r.value.path)
      this.unindexFile(r.value.path)
    }
    return recs.length
  }

  async renameFiles(from: string, to: string, how: FileChange = {}): Promise<number> {
    const a = normalizePath(from)
    const b = normalizePath(to)
    if (a === b) throw new Error('old_path and new_path are the same')
    const single = this.host.files.get(a)
    const recs = single ? [single] : [...this.host.files.values()].filter((r) => r.value.path.startsWith(`${a}/`))
    if (!recs.length) throw new Error(this.missing(a))
    if (!single && b.startsWith(`${a}/`)) throw new Error(`can't move ${shown(a)}/ into itself`)
    const fixed = recs.find((r) => r.value.readOnly)
    if (fixed) throw new Error(`${shown(fixed.value.path)} is read-only, so it can't be moved`)
    const moves = recs.map((r) => ({ r, path: single ? b : `${b}/${r.value.path.slice(a.length + 1)}` }))
    const moving = new Set(recs.map((r) => r.value.path))
    for (const m of moves) {
      normalizePath(m.path)
      if (this.host.files.has(m.path) && !moving.has(m.path)) throw new Error(`${shown(m.path)} already exists`)
      const parts = m.path.split('/')
      for (let i = 1; i < parts.length; i++) {
        const up = parts.slice(0, i).join('/')
        if (this.host.files.has(up) && !moving.has(up)) throw new Error(`${shown(up)} is a file, so it can't hold ${shown(m.path)}`)
      }
      if (!single) continue
      if (this.isFolder(m.path)) throw new Error(`${shown(m.path)} is a folder`)
    }
    for (const m of moves) await this.putFile({ ...m.r.value, path: m.path }, m.r, { ...how, revision: false })
    return moves.length
  }

  documentOf(f: FileRecord): string {
    return renderDocument(f, f.subject ? this.host.handles.get(f.subject) : undefined)
  }

  private missing(p: string): string {
    return `The path ${shown(p)} does not exist. View ${FILE_ROOT}/ to list your files.`
  }

  async viewPath(path: unknown, range?: unknown): Promise<string> {
    const p = normalizePath(path ?? FILE_ROOT, { folder: true })
    if ((p === ARCHIVE || p.startsWith(`${ARCHIVE}/`)) && !this.host.files.has(p) && !this.isFolder(p)) return this.viewArchive(p, range)
    const f = this.host.files.get(p)
    if (f) {
      if (f.value.blob) return `${shown(p)} is a ${f.value.blob.mimeType} file of ${f.value.blob.size} bytes, with no text to show.`
      const v = f.value
      const flags = [`${(v.text ?? '').length}/${limitOf(v)} characters`, v.readOnly ? 'read-only: only its pinned line can change' : ''].filter(Boolean).join('; ')
      return `${numbered(p, this.documentOf(v), range)}\n(${flags})`
    }
    if (p === '') {
      const n = this.archiveCount()
      return `${listing(p, this.fileEntries())}${n ? `\n${shown(ARCHIVE)}/ (${n} passages, read only)` : ''}`
    }
    if (this.isFolder(p)) return listing(p, this.fileEntries())
    throw new Error(this.missing(p))
  }

  async memoryTool(args: Record<string, unknown> | undefined, how: FileChange = {}): Promise<string> {
    const size = (r: Rec<FileRecord>) => `${(r.value.text ?? '').length}/${limitOf(r.value)} characters`
    const pinNote = (before: boolean | undefined, r: Rec<FileRecord>) =>
      !!before === !!r.value.pinned ? '' : r.value.pinned ? ' Pinned: shown in full every turn from your next turn.' : ' Unpinned: listed by path from your next turn.'
    const str = (k: string, required = true): string => {
      const v = args?.[k]
      if (typeof v === 'string') return v
      if (!required && v === undefined) return ''
      throw new Error(`${k} is required (a string)`)
    }
    const lim = args?.limit
    if (lim !== undefined && lim !== null) {
      if (typeof lim !== 'number' || !Number.isInteger(lim) || lim < 1 || lim > FILE_TEXT_MAX)
        throw new Error(`limit is a whole number of characters from 1 to ${FILE_TEXT_MAX} (${PINNED_FILE_MAX} for a pinned file; ${DEFAULT_FILE_LIMIT} when not set)`)
      if (!['create', 'str_replace', 'insert'].includes(args?.command as string)) throw new Error('limit goes with create, str_replace or insert')
      how = { ...how, limit: lim }
    }
    how = { ...how, pinnedMax: true }
    switch (args?.command) {
      case 'view':
        return this.viewPath(args?.path, args?.view_range)
      case 'create': {
        const before = this.host.files.get(normalizePath(str('path')))?.value.pinned
        const { rec, created } = await this.writeFile(str('path'), str('file_text'), how)
        return `${created ? `File created successfully at: ${shown(rec.value.path)}` : `File ${shown(rec.value.path)} has been overwritten.`} (${size(rec)}).${pinNote(before, rec)}`
      }
      case 'str_replace': {
        const p = normalizePath(str('path'))
        const oldStr = str('old_str')
        const newStr = str('new_str', false)
        if (!oldStr) throw new Error('old_str is empty; give the exact text to replace')
        const before = this.host.files.get(p)?.value.pinned
        let line = 1
        const rec = await this.editDocument(p, (doc) => {
          const at = doc.indexOf(oldStr)
          if (at < 0) throw new Error(`No replacement was performed, old_str \`${oldStr}\` did not appear verbatim in ${shown(p)}.`)
          if (doc.indexOf(oldStr, at + 1) >= 0) {
            const lines: number[] = []
            for (let i = doc.indexOf(oldStr); i >= 0; i = doc.indexOf(oldStr, i + 1)) lines.push(doc.slice(0, i).split('\n').length)
            throw new Error(`No replacement was performed. Multiple occurrences of old_str \`${oldStr}\` in lines: ${lines.join(', ')}. Include more of the text around it so it occurs once.`)
          }
          line = doc.slice(0, at).split('\n').length
          return doc.slice(0, at) + newStr + doc.slice(at + oldStr.length)
        }, how)
        return `${snippet(p, this.documentOf(rec.value), line)}\n(${size(rec)}).${pinNote(before, rec)}`
      }
      case 'insert': {
        const p = normalizePath(str('path'))
        const text = str('insert_text')
        const n = args?.insert_line
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error('insert_line is the line to insert after: 0 for the top, up to the last line')
        const before = this.host.files.get(p)?.value.pinned
        const rec = await this.editDocument(p, (doc) => {
          const lines = doc.split('\n')
          if (n > lines.length) throw new Error(`insert_line is ${n}; ${shown(p)} has ${lines.length} lines`)
          const front = parseDocument(doc).front ? lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---') + 1 : 0
          if (front && n < front && n === 0) throw new Error(`line 0 is above the frontmatter; insert after line ${front} to add to the top of the text`)
          return [...lines.slice(0, n), ...text.replace(/\n$/, '').split('\n'), ...lines.slice(n)].join('\n')
        }, how)
        return `${snippet(p, this.documentOf(rec.value), n + 1)}\n(${size(rec)}).${pinNote(before, rec)}`
      }
      case 'delete': {
        const p = normalizePath(str('path'))
        const n = await this.deleteFiles(p, how)
        return `Successfully deleted ${shown(p)}${n > 1 ? ` (${n} files)` : ''}. Its last text is kept as a revision.`
      }
      case 'rename': {
        const a = normalizePath(str('old_path'))
        const b = normalizePath(str('new_path'))
        const n = await this.renameFiles(a, b, how)
        return `Successfully renamed ${shown(a)} to ${shown(b)}${n > 1 ? ` (${n} files)` : ''}.`
      }
    }
    throw new Error('command is one of view, create, str_replace, insert, delete, rename')
  }

  get blocks(): Map<string, Rec<Block>> {
    const out = new Map<string, Rec<Block>>()
    for (const r of [...this.host.files.values()].sort((a, b) => (a.value.path < b.value.path ? -1 : 1))) {
      if (r.value.blob) continue
      const label = labelOf(r.value.path)
      if (!out.has(label)) out.set(label, { uri: r.uri, cid: r.cid, collection: NSID.block, rkey: label, value: { $type: NSID.block, ...blockOf(r.value) } as Block })
    }
    return out
  }

  writeBlock(b: Block, how: FileChange = {}) {
    const rec = this.fileByLabel(b.label)
    if (!rec) throw new Error(`no block "${b.label}"`)
    return this.putFile(clean({ ...rec.value, text: b.value, description: b.description, pinned: b.pinned, limit: b.limit, readOnly: b.readOnly || undefined, subject: b.subject }), rec, how)
  }

  private editable(label: string): Block {
    const rec = this.blocks.get(label) ?? (this.fileByLabel(label) ? this.blocks.get(labelOf(this.fileByLabel(label)!.value.path)) : undefined)
    if (!rec) throw new Error(`no block "${label}"; existing: ${[...this.blocks.keys()].slice(0, 50).join(', ')}`)
    if (rec.value.readOnly) throw new Error(`block "${label}" is read-only`)
    return { ...rec.value }
  }

  async appendBlock(label: string, text: string, how: FileChange = {}): Promise<Block> {
    const b = this.editable(label)
    b.value = b.value ? `${b.value}\n${text}` : text
    await this.writeBlock(b, how)
    return b
  }

  async replaceBlock(label: string, oldText: string, newText: string, how: FileChange = {}): Promise<Block> {
    const b = this.editable(label)
    const n = b.value.split(oldText).length - 1
    if (n !== 1) throw new Error(`the text to replace occurs ${n} times in ${b.label}; it must occur exactly once`)
    b.value = b.value.replace(oldText, () => newText)
    await this.writeBlock(b, how)
    return b
  }

  async rewriteBlock(label: string, value: string, how: FileChange = {}): Promise<Block> {
    const b = this.editable(label)
    b.value = value
    await this.writeBlock(b, how)
    return b
  }

  async createBlock(label: string, description: string, value: string, pinned: boolean, subject?: string, how: FileChange = {}): Promise<Block> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(label)) throw new Error('label: 1-64 letters, digits, dashes, underscores')
    if (this.fileByLabel(label)) throw new Error(`block "${label}" already exists`)
    const did = subject ? await this.host.resolveSubject(subject) : undefined
    const t = now()
    const rec = await this.putFile(clean({ path: pathOfLabel(label), description, text: value, mimeType: 'text/markdown', pinned, subject: did, createdAt: t, updatedAt: t }), undefined, how)
    return blockOf(rec.value)
  }

  async pinBlock(label: string, pinned: boolean, how: FileChange = {}): Promise<boolean> {
    if (typeof pinned !== 'boolean') throw new Error('pinned is required (true or false)')
    const rec = this.fileByLabel(label)
    if (!rec) throw new Error(`no block "${label}"; existing: ${[...this.blocks.keys()].slice(0, 50).join(', ')}`)
    if (!!rec.value.pinned === pinned) return false
    await this.putFile({ ...rec.value, pinned }, rec, { ...how, revision: false })
    return true
  }

  async runHarnessTool(tool: string, args: Record<string, unknown> | undefined): Promise<string | undefined> {
    const size = (b: Block) => `${b.value.length}/${b.limit} chars`
    switch (tool) {
      case 'memory':
        return this.memoryTool(args)
      case 'memory_search':
        return this.memorySearchTool(args)
      case 'memory_query':
        return this.memoryQueryTool(args)
      case 'block_read': {
        if (typeof args?.label !== 'string' || !args.label) throw new Error('label is required')
        const rec = this.fileByLabel(args.label)
        if (!rec) throw new Error(`no block "${args.label}"; existing: ${[...this.blocks.keys()].slice(0, 50).join(', ')}`)
        const b = blockOf(rec.value)
        const about = b.subject ? `, about ${this.host.handles.get(b.subject) ?? b.subject} (${this.host.relationOf(b.subject)})` : ''
        return `${b.label} (${b.pinned ? 'pinned' : 'unpinned'}, ${size(b)}${b.readOnly ? ', read-only' : ''}${about})\ndescription: ${b.description}\n\n${b.value}`
      }
      case 'block_append': {
        const b = await this.appendBlock(args?.label as string, args?.text as string)
        return `appended to ${b.label} (${size(b)})`
      }
      case 'block_replace': {
        const b = await this.replaceBlock(args?.label as string, args?.old_text as string, args?.new_text as string)
        return `replaced in ${b.label} (${size(b)})`
      }
      case 'block_rewrite': {
        const b = await this.rewriteBlock(args?.label as string, args?.value as string)
        return `rewrote ${b.label} (${size(b)})`
      }
      case 'block_create': {
        const b = await this.createBlock(args?.label as string, args?.description as string, args?.value as string, args?.pinned === true, (args?.subject as string | undefined) || undefined)
        return `created block ${b.label}${b.subject ? ` about ${this.host.handles.get(b.subject) ?? b.subject}` : ''}`
      }
      case 'block_pin': {
        const label = args?.label as string
        const changed = await this.pinBlock(label, args?.pinned as boolean)
        const b = blockOf(this.fileByLabel(label)!.value)
        const what = b.pinned ? `pinned ${b.label}: shown in full every turn from your next turn (${size(b)})` : `unpinned ${b.label}: listed by label only; read it with block_read`
        return changed ? what : `${b.label} was already ${b.pinned ? 'pinned' : 'unpinned'}; nothing changed`
      }
    }
    return undefined
  }
}
