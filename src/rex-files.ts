// Shared by the runner and small Rex-side programs. No runner credentials or
// service dependencies here. Never follow a link supplied in place of a job.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { JobMeta } from './jobs.ts'

export const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
export type Origin = { agent: string; thread: string; call: string }
export type Ref = { dir: string; id: string; stamp: string }
export type Binding = { session: string; block: string; stamp: string }
export const isJob = (id: unknown): id is string => typeof id === 'string' && /^job_[0-9a-f]{10}$/.test(id)

export function full(kind: 'block' | 'session', id: unknown) {
  if (typeof id !== 'string' || !new RegExp(`^${kind}:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`).test(id)) throw Error('Invalid Rex ID')
  return id
}

function privateEntry(st: fs.Stats) {
  return st.uid === process.getuid?.() && !(st.mode & 0o077)
}

export function privateDir(dir: string) {
  const st = fs.lstatSync(dir)
  if (!st.isDirectory() || !privateEntry(st)) throw Error('Expected a private directory')
  return fs.realpathSync.native(dir)
}

export function openFile(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  const st = fs.fstatSync(fd)
  if (st.isFile() && st.nlink === 1 && privateEntry(st)) return fd
  fs.closeSync(fd)
  throw Error('Expected a private file')
}

export function readJson<T>(file: string): T | undefined {
  let fd: number
  try {
    fd = openFile(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  try {
    if (fs.fstatSync(fd).size > 1024 * 1024) throw Error('Job metadata too large')
    const value = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid metadata')
    return value
  } finally {
    fs.closeSync(fd)
  }
}

export async function waitJson<T>(file: string, signal?: AbortSignal, accept?: (value: T) => boolean) {
  const end = Date.now() + 6000
  do {
    signal?.throwIfAborted()
    const result = readJson<T>(file)
    if (result && (!accept || accept(result))) return result
    await sleep(25)
  } while (Date.now() < end)
  throw Error('Missing Rex receipt')
}

// The runner creates the log before launching a PTY. Its device and inode pin
// even the first handoff, before meta.json exists. Never put the command in Rex's argv.
export function reference(root: string, id: string, m: Pick<JobMeta, 'command' | 'cwd' | 'origin' | 'interactive' | 'startedAt'>, fd?: number): Ref {
  if (!isJob(id) || privateDir(root) !== root) throw Error('Invalid job path')
  const dir = path.join(root, id)
  if (privateDir(dir) !== dir) throw Error('Invalid job directory')
  const log = fd ?? openFile(path.join(dir, 'output.log'))
  try {
    const { dev, ino } = fs.fstatSync(log, { bigint: true })
    const stamp = digest(dir, String(dev), String(ino), m.origin?.agent, m.origin?.thread, m.origin?.call, m.command, m.cwd, m.interactive ? 'pty' : m.startedAt)
    return { dir, id, stamp }
  } finally {
    if (fd === undefined) fs.closeSync(log)
  }
}

export function metadata(root: string, id: string) {
  if (!isJob(id) || privateDir(root) !== root || privateDir(path.join(root, id)) !== path.join(root, id)) throw Error('Invalid job')
  const meta = readJson<JobMeta>(path.join(root, id, 'meta.json'))
  if (!meta || meta.id !== id || !meta.startedAt || !meta.origin?.agent || !meta.origin.thread || !meta.origin.call) throw Error('Missing job origin')
  return meta
}

export function pinned(ref: Ref, fd?: number) {
  const root = path.dirname(ref.dir)
  const meta = metadata(root, ref.id)
  if (reference(root, ref.id, meta, fd).stamp !== ref.stamp) throw Error('Job identity changed')
  return meta
}
