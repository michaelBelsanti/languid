// Reading big local exports without holding them whole (`languid import`): the files of a zip (ChatGPT's export),
// and the elements of a top-level JSON list one at a time (conversations.json runs to hundreds of MB).

import fs from 'node:fs'
import zlib from 'node:zlib'
import type { Readable } from 'node:stream'

export interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  size: number
  offset: number
}

const readAt = (fd: number, pos: number, len: number) => {
  const b = Buffer.alloc(len)
  const n = fs.readSync(fd, b, 0, len, pos)
  return b.subarray(0, n)
}

/** The entries of a zip file, from its central directory (zip64 too). */
export function zipEntries(file: string): ZipEntry[] {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const tail = readAt(fd, Math.max(0, size - 65_557), Math.min(size, 65_557))
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error(`${file} is not a zip file`)
    let count = tail.readUInt16LE(eocd + 10)
    let cdSize = tail.readUInt32LE(eocd + 12)
    let cdOffset = tail.readUInt32LE(eocd + 16)
    const loc = eocd - 20
    if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
      const z = readAt(fd, Number(tail.readBigUInt64LE(loc + 8)), 56)
      count = Number(z.readBigUInt64LE(32))
      cdSize = Number(z.readBigUInt64LE(40))
      cdOffset = Number(z.readBigUInt64LE(48))
    }
    const cd = readAt(fd, cdOffset, cdSize)
    const out: ZipEntry[] = []
    let p = 0
    for (let i = 0; i < count && p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50; i++) {
      const method = cd.readUInt16LE(p + 10)
      let compressedSize = cd.readUInt32LE(p + 20)
      let usize = cd.readUInt32LE(p + 24)
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      let offset = cd.readUInt32LE(p + 42)
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8')
      // Zip64: the sizes and offset that didn't fit are in the extra field, in this order.
      let e = p + 46 + nameLen
      const end = e + extraLen
      while (e + 4 <= end) {
        const id = cd.readUInt16LE(e)
        const len = cd.readUInt16LE(e + 2)
        if (id === 1) {
          let q = e + 4
          if (usize === 0xffffffff) (usize = Number(cd.readBigUInt64LE(q))), (q += 8)
          if (compressedSize === 0xffffffff) (compressedSize = Number(cd.readBigUInt64LE(q))), (q += 8)
          if (offset === 0xffffffff) offset = Number(cd.readBigUInt64LE(q))
        }
        e += 4 + len
      }
      out.push({ name, method, compressedSize, size: usize, offset })
      p = end + commentLen
    }
    return out
  } finally {
    fs.closeSync(fd)
  }
}

/** One zip entry's bytes as a stream. */
export function zipStream(file: string, e: ZipEntry): Readable {
  const fd = fs.openSync(file, 'r')
  const head = readAt(fd, e.offset, 30)
  fs.closeSync(fd)
  if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`${file}: ${e.name} has no local header`)
  const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  const raw = fs.createReadStream(file, { start, end: start + e.compressedSize - 1 })
  if (e.method === 0) return raw
  if (e.method !== 8) throw new Error(`${file}: ${e.name} uses a compression this can't read (${e.method})`)
  return raw.pipe(zlib.createInflateRaw())
}

/**
 * The elements of a top-level JSON list, as text, one at a time, from a stream of its text. Strings are tracked so
 * brackets inside them don't count.
 */
export async function* jsonListItems(chunks: AsyncIterable<string | Buffer>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  const space = (ch: string) => ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\ufeff'
  let depth = 0
  let started = false
  let inString = false
  let escaped = false
  let inItem = false
  let parts: string[] = []
  const take = () => {
    const item = parts.join('').trim()
    parts = []
    inItem = false
    return item
  }
  for await (const raw of chunks) {
    const s = typeof raw === 'string' ? raw : decoder.decode(raw, { stream: true })
    let from = inItem ? 0 : -1
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (!started) {
        if (ch === '[') (started = true), (depth = 1)
        else if (!space(ch)) throw new Error('expected a JSON list')
        continue
      }
      if (depth === 1 && !inItem && !space(ch) && ch !== ',' && ch !== ']') (inItem = true), (from = i)
      if (ch === '"') inString = true
      else if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') {
        depth--
        if (depth === 0) {
          if (inItem) {
            parts.push(s.slice(from, i))
            const item = take()
            if (item) yield item
          }
          return
        }
      } else if (ch === ',' && depth === 1 && inItem) {
        parts.push(s.slice(from, i))
        const item = take()
        if (item) yield item
        from = -1
      }
    }
    if (inItem && from >= 0) parts.push(s.slice(from))
  }
  if (started) throw new Error('the JSON list ends early')
}
