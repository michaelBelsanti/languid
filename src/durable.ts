// One way to write a file that a restart can't leave empty or half written: write a temporary file
// next to it, flush it to the disk, rename it over the old one, then flush the directory so the rename
// itself survives a power cut. A reader sees the old file or the new one, never a mix.
//
// Without the first flush, a machine stopped right after the rename can keep the new name pointing
// at blocks that never reached the disk: an empty file (2026-12-09, a tester's ChatGPT sign-in, after
// a deploy restarted the host). Every store the service keeps on its volume writes through here.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dropped } from './dropped.ts'

export interface DurableWriteOptions {
  /** File mode for a new file. 0o600 unless given: most of what the service writes holds something private. */
  mode?: number
  /** Make the parent directory first (mode 0o700). */
  mkdir?: boolean
}

/** Flush a directory's entries (a rename or a new file in it) to the disk. Not every platform can open a directory to flush it (Windows): skipped there. */
export function fsyncDir(dir: string) {
  let fd: number | undefined
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } catch (e) {
    dropped("Windows (EISDIR/EPERM) or a filesystem that won't: the file itself is already flushed", e)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Write `data` to `file` and flush it before returning; the file is created or truncated. For a temporary file about to be renamed. */
export function writeAndFlush(file: string, data: string | Uint8Array, mode = 0o600) {
  const fd = fs.openSync(file, 'w', mode)
  try {
    const buf = typeof data === 'string' ? Buffer.from(data) : data
    let off = 0
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Replace `file` with `data` atomically and durably (see the top of this file). Throws when it can't; the old file is then left as it was. */
export function writeFileAtomic(file: string, data: string | Uint8Array, o: DurableWriteOptions = {}) {
  const dir = path.dirname(file)
  if (o.mkdir) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    writeAndFlush(tmp, data, o.mode ?? 0o600)
    fs.renameSync(tmp, file)
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch (e) {
      dropped('removing a temporary file after a failed durable write', e)
    }
    throw e
  }
  fsyncDir(dir)
}

/** writeFileAtomic that never throws, for caches and markers whose loss only costs a recomputation. Says whether it wrote. */
export function writeFileAtomicQuiet(file: string, data: string | Uint8Array, o: DurableWriteOptions = {}): boolean {
  try {
    writeFileAtomic(file, data, o)
    return true
  } catch {
    return false
  }
}

/**
 * Temporary files a write left behind when the process died between writing and renaming them
 * (`<name>.<pid>.<hex>.tmp`, or the older `<name>.<pid>.tmp`). Removes those in `dir` older than a
 * minute, so a write in progress in another process keeps its own, `depth` levels of folders down.
 * Returns how many it removed.
 */
export function sweepTempFiles(dir: string, o: { olderThanMs?: number; depth?: number; now?: number } = {}): number {
  const olderThanMs = o.olderThanMs ?? 60_000
  const now = o.now ?? Date.now()
  let removed = 0
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const ent of entries) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      if ((o.depth ?? 0) > 0) removed += sweepTempFiles(p, { olderThanMs, now, depth: (o.depth ?? 0) - 1 })
      continue
    }
    if (!ent.isFile() || !/\.\d+(\.[0-9a-f]{12})?\.tmp$/.test(ent.name)) continue
    try {
      const st = fs.statSync(p)
      if (now - st.mtimeMs < olderThanMs) continue
      fs.rmSync(p, { force: true })
      removed++
    } catch (e) {
      dropped('Gone already, or not ours to remove', e)
    }
  }
  return removed
}
