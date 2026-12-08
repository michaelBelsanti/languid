// Git objects and packfiles, in memory, for the knotless repos agents keep (src/knotless.ts).
//
// Enough of git to read and write small repositories without a git binary: hashing objects,
// trees and commits, writing a version 2 pack of whole objects, and reading packs as real git
// writes them (ofs and ref deltas, and thin packs whose ref deltas name objects in other packs).

import crypto from 'node:crypto'
import zlib from 'node:zlib'

export type ObjectType = 'commit' | 'tree' | 'blob' | 'tag'
export interface GitObject {
  type: ObjectType
  data: Buffer
}

const TYPE_CODE: Record<ObjectType, number> = { commit: 1, tree: 2, blob: 3, tag: 4 }
const CODE_TYPE: Record<number, ObjectType> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' }
const OFS_DELTA = 6
const REF_DELTA = 7

export const SHA_RE = /^[0-9a-f]{40}$/

export function hashObject(type: ObjectType, data: Buffer): string {
  return crypto.createHash('sha1').update(`${type} ${data.length}\0`).update(data).digest('hex')
}

// ---- trees ----------------------------------------------------------------

export interface TreeEntry {
  mode: string
  name: string
  sha: string
}

export const isTreeMode = (mode: string) => mode === '40000' || mode === '040000'

export function parseTree(data: Buffer): TreeEntry[] {
  const out: TreeEntry[] = []
  let i = 0
  while (i < data.length) {
    const sp = data.indexOf(0x20, i)
    const nul = data.indexOf(0, sp)
    if (sp < 0 || nul < 0 || nul + 21 > data.length) throw new Error('malformed tree')
    out.push({ mode: data.toString('latin1', i, sp), name: data.toString('utf8', sp + 1, nul), sha: data.toString('hex', nul + 1, nul + 21) })
    i = nul + 21
  }
  return out
}

/** Git's order: by name bytes, a tree's name compared as though it ended in "/". */
const sortKey = (e: TreeEntry) => Buffer.from(isTreeMode(e.mode) ? `${e.name}/` : e.name)

export function encodeTree(entries: TreeEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) => Buffer.compare(sortKey(a), sortKey(b)))
  return Buffer.concat(sorted.flatMap((e) => [Buffer.from(`${isTreeMode(e.mode) ? '40000' : e.mode} ${e.name}\0`), Buffer.from(e.sha, 'hex')]))
}

// ---- commits --------------------------------------------------------------

export interface Person {
  name: string
  email: string
  /** Seconds since the epoch. */
  time: number
  /** As git writes it: +0000. */
  tz: string
}

export interface Commit {
  tree: string
  parents: string[]
  author: Person
  committer: Person
  message: string
}

const clean = (s: string) => s.replace(/[<>\n\0]/g, '').trim()
const personLine = (p: Person) => `${clean(p.name)} <${clean(p.email)}> ${p.time} ${p.tz}`

export function encodeCommit(c: Commit): Buffer {
  const head = [`tree ${c.tree}`, ...c.parents.map((p) => `parent ${p}`), `author ${personLine(c.author)}`, `committer ${personLine(c.committer)}`]
  const message = c.message.endsWith('\n') ? c.message : `${c.message}\n`
  return Buffer.from(`${head.join('\n')}\n\n${message}`)
}

function parsePerson(s: string): Person {
  const m = /^(.*?) ?<([^>]*)> (\d+) ([+-]\d{4})$/.exec(s)
  if (!m) return { name: s, email: '', time: 0, tz: '+0000' }
  return { name: m[1], email: m[2], time: Number(m[3]), tz: m[4] }
}

export function parseCommit(data: Buffer): Commit {
  const text = data.toString('utf8')
  const end = text.indexOf('\n\n')
  const head = end < 0 ? text : text.slice(0, end)
  const c: Commit = { tree: '', parents: [], author: parsePerson(''), committer: parsePerson(''), message: end < 0 ? '' : text.slice(end + 2) }
  for (const line of head.split('\n')) {
    // Continuation lines (a gpgsig) start with a space.
    if (line.startsWith(' ')) continue
    const sp = line.indexOf(' ')
    const key = line.slice(0, sp)
    const value = line.slice(sp + 1)
    if (key === 'tree') c.tree = value
    else if (key === 'parent') c.parents.push(value)
    else if (key === 'author') c.author = parsePerson(value)
    else if (key === 'committer') c.committer = parsePerson(value)
  }
  return c
}

// ---- packs ----------------------------------------------------------------

/** A version 2 pack of whole objects, with its SHA-1 trailer. */
export function writePack(objects: GitObject[]): Buffer {
  const parts: Buffer[] = []
  const header = Buffer.alloc(12)
  header.write('PACK', 0, 'latin1')
  header.writeUInt32BE(2, 4)
  header.writeUInt32BE(objects.length, 8)
  parts.push(header)
  for (const o of objects) {
    let size = o.data.length
    const bytes = [(TYPE_CODE[o.type] << 4) | (size & 0x0f)]
    size >>>= 4
    while (size > 0) {
      bytes[bytes.length - 1] |= 0x80
      bytes.push(size & 0x7f)
      size >>>= 7
    }
    parts.push(Buffer.from(bytes), zlib.deflateSync(o.data))
  }
  const body = Buffer.concat(parts)
  return Buffer.concat([body, crypto.createHash('sha1').update(body).digest()])
}

/** The object count a pack's header gives. */
export const packCount = (pack: Buffer) => pack.readUInt32BE(8)

interface RawEntry {
  offset: number
  type: number
  data: Buffer
  baseOffset?: number
  baseSha?: string
}

function readEntries(pack: Buffer): RawEntry[] {
  if (pack.length < 32 || pack.toString('latin1', 0, 4) !== 'PACK') throw new Error('not a git pack')
  const version = pack.readUInt32BE(4)
  if (version !== 2 && version !== 3) throw new Error(`pack version ${version} is not supported`)
  const sum = crypto.createHash('sha1').update(pack.subarray(0, pack.length - 20)).digest()
  if (!sum.equals(pack.subarray(pack.length - 20))) throw new Error('pack checksum does not match')
  const count = pack.readUInt32BE(8)
  const entries: RawEntry[] = []
  let pos = 12
  for (let n = 0; n < count; n++) {
    const offset = pos
    let c = pack[pos++]
    const type = (c >> 4) & 7
    let size = c & 0x0f
    let shift = 4
    while (c & 0x80) {
      c = pack[pos++]
      size += (c & 0x7f) * 2 ** shift
      shift += 7
    }
    const entry: RawEntry = { offset, type, data: Buffer.alloc(0) }
    if (type === OFS_DELTA) {
      c = pack[pos++]
      let ofs = c & 0x7f
      while (c & 0x80) {
        c = pack[pos++]
        ofs = (ofs + 1) * 128 + (c & 0x7f)
      }
      entry.baseOffset = offset - ofs
    } else if (type === REF_DELTA) {
      entry.baseSha = pack.toString('hex', pos, pos + 20)
      pos += 20
    } else if (!CODE_TYPE[type]) {
      throw new Error(`unknown object type ${type} in pack`)
    }
    const { buffer, engine } = zlib.inflateSync(pack.subarray(pos, pack.length - 20), { info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
    if (buffer.length !== size) throw new Error('pack entry size does not match')
    entry.data = buffer
    pos += engine.bytesWritten
    entries.push(entry)
  }
  return entries
}

function varint(buf: Buffer, at: number): [number, number] {
  let value = 0
  let shift = 0
  let c: number
  do {
    c = buf[at++]
    value += (c & 0x7f) * 2 ** shift
    shift += 7
  } while (c & 0x80)
  return [value, at]
}

export function applyDelta(base: Buffer, delta: Buffer): Buffer {
  let [srcSize, at] = varint(delta, 0)
  if (srcSize !== base.length) throw new Error('delta base size does not match')
  let dstSize: number
  ;[dstSize, at] = varint(delta, at)
  const out = Buffer.alloc(dstSize)
  let o = 0
  while (at < delta.length) {
    const op = delta[at++]
    if (op & 0x80) {
      let off = 0
      let len = 0
      for (let i = 0; i < 4; i++) if (op & (1 << i)) off += delta[at++] * 2 ** (8 * i)
      for (let i = 0; i < 3; i++) if (op & (0x10 << i)) len += delta[at++] * 2 ** (8 * i)
      if (len === 0) len = 0x10000
      if (off + len > base.length || o + len > dstSize) throw new Error('delta copies out of range')
      base.copy(out, o, off, off + len)
      o += len
    } else if (op) {
      if (o + op > dstSize || at + op > delta.length) throw new Error('delta inserts out of range')
      delta.copy(out, o, at, at + op)
      at += op
      o += op
    } else {
      throw new Error('delta has a reserved opcode')
    }
  }
  if (o !== dstSize) throw new Error('delta result size does not match')
  return out
}

/**
 * Every object in `packs`, by SHA. A delta may name a base in another pack (a thin pack), or in
 * `known`; one whose base is nowhere is left out.
 */
export function readPacks(packs: Buffer[], known?: (sha: string) => GitObject | undefined): Map<string, GitObject> {
  const objects = new Map<string, GitObject>()
  const pending: { entries: Map<number, RawEntry>; resolved: Map<number, GitObject>; todo: RawEntry[] }[] = []
  for (const pack of packs) {
    const entries = readEntries(pack)
    const byOffset = new Map(entries.map((e) => [e.offset, e]))
    const resolved = new Map<number, GitObject>()
    const todo: RawEntry[] = []
    for (const e of entries) {
      if (e.type === OFS_DELTA || e.type === REF_DELTA) {
        todo.push(e)
        continue
      }
      const o = { type: CODE_TYPE[e.type], data: e.data }
      resolved.set(e.offset, o)
      objects.set(hashObject(o.type, o.data), o)
    }
    pending.push({ entries: byOffset, resolved, todo })
  }
  // Deltas resolve in rounds: a base can be another delta, in this pack or another.
  for (let progress = true; progress; ) {
    progress = false
    for (const p of pending) {
      const still: RawEntry[] = []
      for (const e of p.todo) {
        const base = e.baseOffset !== undefined ? p.resolved.get(e.baseOffset) : (objects.get(e.baseSha!) ?? known?.(e.baseSha!))
        if (!base) {
          still.push(e)
          continue
        }
        const o = { type: base.type, data: applyDelta(base.data, e.data) }
        p.resolved.set(e.offset, o)
        objects.set(hashObject(o.type, o.data), o)
        progress = true
      }
      p.todo = still
    }
  }
  return objects
}
