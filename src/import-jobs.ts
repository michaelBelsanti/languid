// Transcript imports as durable jobs (docs/site/import.md; Cameron, 2026-12-10: "robust to any kind of restart and
// operating asynchronously"). The owner's computer uploads a transcript's files in pieces (`languid import`); each
// upload call is kept as a numbered chunk file under the service's home on its volume, and the call answers at once.
// The last call queues the job, and the service works through it in the background: each transcript read by its
// source's adapter (src/import/), written as records (src/import/write.ts), and the job's cursor saved after each one.
// A restart resumes from the cursor; a transcript cut short by it is written again onto the same record keys.
//
// A streamed job (`stream`, CLI 1.20+; Cameron, 2026-12-11) is written while it uploads: the worker reads every
// transcript that is whole (one after it has begun) and drops each chunk once the cursor is past it, and an upload
// call waits (429 ImportBusy) while more than STREAM_WINDOW of whole transcripts are unread. So the volume holds a
// small window of any import, however big, and one import is one job.
//
// Pure file keeping lives here; server.ts runs the jobs (it has the agents' stores).

import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from './durable.ts'
import type { TranscriptSource } from './import/types.ts'
import { home } from './state.ts'
import { dropped } from './dropped.ts'
import { getEnv, processEnv } from './config.ts'

/** Bytes one job may upload in all (a streamed job holds only a window, so it may take more), and one transcript (read whole when it's written). */
export const JOB_MAX_BYTES = 1024 * 1024 * 1024
export const STREAM_JOB_MAX_BYTES = 16 * 1024 * 1024 * 1024
export const TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024
/** Items (file pieces) in one upload call. */
export const UPLOAD_MAX_ITEMS = 500
/** An upload with no call for this long was given up (the CLI calls every few seconds): it is dropped. */
export const STALE_UPLOAD_MS = 3600_000
/** How often the service drops given-up uploads and old jobs, besides at boot and before each new import. */
export const SWEEP_MS = 15 * 60_000
/** Finished jobs are kept this long, for getImport. */
export const KEEP_MS = 7 * 24 * 3600_000
/** A job a restart started this many times is failed instead. */
export const MAX_RESTARTS = 10
/** Errors kept per job. */
export const ERRORS_MAX = 50

/** One piece of an uploaded file: consecutive items with the same `transcript` are one transcript; pieces of a file join in order. */
export interface UploadItem {
  transcript: string
  file: string
  text: string
}

export interface ImportCounts {
  transcripts: number
  /** Conversations: threads of their own, and subagents' runs (threads inside their parent's, which lists leave out). Jobs before 2026-12-11 counted every conversation as a thread and had no subagents or records. */
  sessions: number
  threads: number
  subagents: number
  /** Records the conversations make (threads, messages, tool calls, results, summaries). */
  records: number
  messages: number
  calls: number
  results: number
  summaries: number
  /** Records written (new or changed), and left alone because they were already there as they are. */
  written: number
  unchanged: number
}

export interface ImportJob {
  id: string
  owner: string
  /** The agent's name. */
  agent: string
  source: TranscriptSource
  /** cancelled: by its owner (languid import cancel). abandoned: its upload stopped, no call for STALE_UPLOAD_MS. */
  status: 'uploading' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'abandoned'
  /** Read and count only: nothing is written. */
  dryRun?: boolean
  chunks: number
  bytes: number
  /** Where the work goes on: the chunk, and the item in it, where the next transcript starts. */
  cursor: { chunk: number; item: number }
  /** Written as it uploads (see the top of this file). */
  stream?: boolean
  /** Streamed: where the last transcript uploaded so far begins, and its name; everything before it is whole. */
  tail?: { chunk: number; item: number; name: string }
  counts: ImportCounts
  skipped: Record<string, number>
  errors: { transcript: string; error: string }[]
  /** How many times it went on after an unclean stop (a crash): what MAX_RESTARTS caps. Deploys aren't counted. */
  restarts?: number
  /** It was running when the service stopped cleanly (a deploy): its next start isn't counted against MAX_RESTARTS. */
  cleanStop?: boolean
  /** Records the transcript at the cursor has written so far: counted once however often it is read. */
  pending?: { written: number }
  /** The last time it wrote a record, or moved past a transcript: a pause or a save doesn't move it. */
  movedAt?: string
  /** The last upload call: an upload with none for STALE_UPLOAD_MS was given up. */
  calledAt?: string
  /** Waiting for the account's PDS write budget (src/import-budget.ts) until then. */
  pausedUntil?: string
  /** Why it's paused: imports' share of the budget is spent, the PDS answered 429, or a smaller import into the same account goes first. */
  pauseReason?: 'budget' | 'limit' | 'turn'
  error?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  endedAt?: string
}

const root = () => path.join(home(), 'import-jobs')
const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_')
const dirOf = (id: string) => path.join(root(), safe(id))
const jobFile = (id: string) => path.join(dirOf(id), 'job.json')
const chunkFile = (id: string, n: number) => path.join(dirOf(id), `chunk-${String(n).padStart(6, '0')}.json`)

export const emptyCounts = (): ImportCounts => ({ transcripts: 0, sessions: 0, threads: 0, subagents: 0, records: 0, messages: 0, calls: 0, results: 0, summaries: 0, written: 0, unchanged: 0 })

export function newImportJob(o: { id: string; owner: string; agent: string; source: TranscriptSource; dryRun?: boolean }): ImportJob {
  const at = new Date().toISOString()
  return { ...o, status: 'uploading', chunks: 0, bytes: 0, cursor: { chunk: 0, item: 0 }, counts: emptyCounts(), skipped: {}, errors: [], createdAt: at, updatedAt: at }
}

/** Keep a job (atomically). */
export function saveImportJob(job: ImportJob): void {
  fs.mkdirSync(dirOf(job.id), { recursive: true, mode: 0o700 })
  job.updatedAt = new Date().toISOString()
  writeFileAtomic(jobFile(job.id), JSON.stringify(job))
}

export function loadImportJob(id: string): ImportJob | undefined {
  try {
    return JSON.parse(fs.readFileSync(jobFile(id), 'utf8')) as ImportJob
  } catch {
    return undefined
  }
}

/** Every job on this service, oldest first. A file that doesn't read is reported and left alone. */
export function listImportJobs(): ImportJob[] {
  let names: string[]
  try {
    names = fs.readdirSync(root())
  } catch {
    return []
  }
  const out: ImportJob[] = []
  for (const n of names) {
    const j = loadImportJob(n)
    if (j && typeof j.id === 'string') out.push(j)
    else if (fs.existsSync(jobFile(n))) console.error(`import job ${n} unreadable`)
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** Keep an upload call's items (or their JSON, as measured for the quotas) as the job's chunk number `n`. */
export function addChunk(job: ImportJob, items: UploadItem[] | string, n: number): void {
  fs.mkdirSync(dirOf(job.id), { recursive: true, mode: 0o700 })
  writeFileAtomic(chunkFile(job.id, n), typeof items === 'string' ? items : JSON.stringify(items))
}

/** Streamed: move the job's tail to the last transcript that starts in chunk `n`'s items. */
export function advanceTail(job: ImportJob, items: UploadItem[], n: number): void {
  items.forEach((it, i) => {
    if (it.transcript !== job.tail?.name) job.tail = { chunk: n, item: i, name: it.transcript }
  })
}

/** Whether `a` comes after `b`. */
export const after = (a: { chunk: number; item: number }, b: { chunk: number; item: number }) => a.chunk > b.chunk || (a.chunk === b.chunk && a.item > b.item)

/** Streamed: whether the worker has whole transcripts to read (the tail is past the cursor). */
export const hasWhole = (job: ImportJob) => !!job.tail && after(job.tail, job.cursor)

/** Bytes of a job's chunk files before chunk `end`: what the worker can read now and hasn't. */
export function unreadBytes(id: string, end: number): number {
  let bytes = 0
  let files: string[]
  try {
    files = fs.readdirSync(dirOf(id))
  } catch {
    return 0
  }
  for (const f of files) {
    const m = /^chunk-(\d+)\.json$/.exec(f)
    if (!m || Number(m[1]) >= end) continue
    try {
      bytes += fs.statSync(path.join(dirOf(id), f)).size
    } catch (e) {
      dropped("an import part removed while its size was counted (read meanwhile)", e)
    }
  }
  return bytes
}

/** Streamed: drop the chunks before `end`, every item of which has been read. The cursor must be saved first. */
export function dropChunksBefore(id: string, end: number): void {
  let files: string[]
  try {
    files = fs.readdirSync(dirOf(id))
  } catch {
    return
  }
  for (const f of files) {
    const m = /^chunk-(\d+)\.json$/.exec(f)
    if (m && Number(m[1]) < end) fs.rmSync(path.join(dirOf(id), f), { force: true })
  }
}

/**
 * How many bytes of whole transcripts a streamed job may hold unread before an upload call waits
 * (LANGUID_IMPORT_WINDOW_MB, 32).
 */
export function streamWindow(): number {
  const v = Number(getEnv('LANGUID_IMPORT_WINDOW_MB'))
  return Math.floor((Number.isFinite(v) && v > 0 ? v : 32) * 1024 * 1024)
}

export function readChunk(id: string, n: number): UploadItem[] {
  return JSON.parse(fs.readFileSync(chunkFile(id, n), 'utf8')) as UploadItem[]
}

/** The uploaded chunks go once the job is over; job.json stays for getImport. */
export function dropChunks(id: string): void {
  try {
    for (const n of fs.readdirSync(dirOf(id))) if (n.startsWith('chunk-')) fs.rmSync(path.join(dirOf(id), n), { force: true })
  } catch (e) {
    console.error(`import job ${id}: chunks not removed: ${e instanceof Error ? e.message : e}`)
  }
}

export function removeImportJob(id: string): void {
  fs.rmSync(dirOf(id), { recursive: true, force: true })
}

/**
 * What imports may keep on the service's volume, in bytes as written to disk (the host's volume is 5 GB on
 * languid.ai since 2026-12-11, was 1 GB; shared with everything else the service keeps). A streamed import (CLI
 * 1.20+) holds only its window of this. Each is set in MB by its env var:
 * - request: one upload call's body, counted while it streams in (LANGUID_IMPORT_REQUEST_MB, 16; the CLI sends 10).
 * - owner: an account's uploaded files waiting to be read, all its imports together (LANGUID_IMPORT_OWNER_MB, 1024).
 * - total: every account's together (LANGUID_IMPORT_TOTAL_MB, 2048).
 * - minFree: room an upload must leave free on the volume (LANGUID_IMPORT_MIN_FREE_MB, 512; 0 turns it off).
 */
export function importLimits() {
  const mb = (name: string, fallback: number, zero = false) => {
    const raw = processEnv()[name]
    const v = raw === undefined || raw === '' ? Number.NaN : Number(raw)
    return Math.floor((Number.isFinite(v) && (v > 0 || (zero && v === 0)) ? v : fallback) * 1024 * 1024)
  }
  return { request: mb('LANGUID_IMPORT_REQUEST_MB', 16), owner: mb('LANGUID_IMPORT_OWNER_MB', 1024), total: mb('LANGUID_IMPORT_TOTAL_MB', 2048), minFree: mb('LANGUID_IMPORT_MIN_FREE_MB', 512, true) }
}

/** A size in MB for a message, without a trailing .0. */
export const mbText = (bytes: number) => `${Number((bytes / 1024 / 1024).toFixed(1))} MB`

/**
 * The uploaded files on disk now, in all and by owner: the sizes of the chunk files themselves (and of any a write
 * is making), so it is right after a restart and counts what JSON adds to the text.
 */
export function stagedBytes(): { total: number; byOwner: Map<string, number> } {
  const byOwner = new Map<string, number>()
  let total = 0
  let names: string[]
  try {
    names = fs.readdirSync(root())
  } catch {
    return { total, byOwner }
  }
  for (const n of names) {
    let files: string[]
    try {
      files = fs.readdirSync(path.join(root(), n))
    } catch {
      continue
    }
    let bytes = 0
    for (const f of files) {
      if (!f.startsWith('chunk-')) continue
      try {
        bytes += fs.statSync(path.join(root(), n, f)).size
      } catch (e) {
        dropped('Removed meanwhile: it holds no room', e)
      }
    }
    if (!bytes) continue
    total += bytes
    const owner = loadImportJob(n)?.owner ?? ''
    byOwner.set(owner, (byOwner.get(owner) ?? 0) + bytes)
  }
  return { total, byOwner }
}

/** The size of the volume that holds the jobs and its free bytes, for the boot log; undefined when it can't be told. */
export function volumeBytes(): { size: number; free: number } | undefined {
  try {
    const s = fs.statfsSync(home())
    return { size: s.blocks * s.bsize, free: s.bavail * s.bsize }
  } catch {
    return undefined
  }
}

/** Free bytes on the volume that holds the jobs (Infinity when it can't be told). */
export function freeBytes(): number {
  for (const dir of [root(), home()]) {
    try {
      const s = fs.statfsSync(dir)
      return s.bavail * s.bsize
    } catch (e) {
      dropped("Not made yet: try the service's home", e)
    }
  }
  return Number.POSITIVE_INFINITY
}

/** Drop uploads nobody finished (STALE_UPLOAD_MS) and finished jobs past KEEP_MS. Returns how many went. */
/** A job that ended, one way or another: its record stays KEEP_MS for getImport, its uploads are gone. */
export const ended = (j: { status: string }) => j.status === 'done' || j.status === 'failed' || j.status === 'cancelled' || j.status === 'abandoned'

/**
 * Finished jobs past KEEP_MS go. An upload with no call for STALE_UPLOAD_MS (the CLI stopped or the computer went
 * away) is marked abandoned and its uploads dropped; what it wrote stays, and running the import again goes on from
 * there (records already saved are left alone). `live` hands back the object the worker shares, so the mark reaches it.
 */
export function sweepImports(now = Date.now(), live: (id: string) => ImportJob | undefined = () => undefined): number {
  let n = 0
  for (const d of listImportJobs()) {
    const j = live(d.id) ?? d
    const age = now - Date.parse(j.updatedAt)
    // Quiet: no upload call and no record written since then, and no rate-limit pause still to run (a job from
    // before calledAt counts from its last save, as it did).
    const last = Math.max(...[j.calledAt ?? j.updatedAt, j.movedAt, j.pausedUntil].map((x) => (x ? Date.parse(x) : 0)).filter(Number.isFinite))
    const quiet = now - last
    if (ended(j) && age > KEEP_MS) {
      removeImportJob(j.id)
      n++
    } else if (j.status === 'uploading' && quiet > STALE_UPLOAD_MS) {
      Object.assign(j, { status: 'abandoned', error: `no upload for ${Math.round(STALE_UPLOAD_MS / 60_000)} minutes: the import stopped on the computer sending it`, endedAt: new Date(now).toISOString() })
      saveImportJob(j)
      dropChunks(j.id)
      n++
    }
  }
  return n
}

/**
 * What a boot does with each job: a running one goes back to the queue (under MAX_RESTARTS), an upload left too
 * long and a finished job past KEEP_MS go (sweepImports). Returns the jobs to run, oldest first.
 */
export function afterRestart(now = Date.now()): ImportJob[] {
  sweepImports(now)
  const run: ImportJob[] = []
  for (const j of listImportJobs()) {
    if (j.status === 'running' || j.status === 'queued') {
      const clean = j.cleanStop === true
      delete j.cleanStop
      if (j.status === 'running' && !clean && (j.restarts ?? 0) >= MAX_RESTARTS) {
        Object.assign(j, { status: 'failed', error: `it kept stopping the service (${MAX_RESTARTS} tries): run it again`, endedAt: new Date(now).toISOString() })
        saveImportJob(j)
        dropChunks(j.id)
        continue
      }
      if (j.status === 'running' && !clean) j.restarts = (j.restarts ?? 0) + 1
      j.status = 'queued'
      saveImportJob(j)
      run.push(j)
    }
  }
  return run
}

/**
 * The job's transcripts from its cursor on, each with the cursor just past it. Consecutive items naming the same
 * transcript are one; pieces of the same file join. A transcript over TRANSCRIPT_MAX_BYTES comes back as an error.
 * While the job is still uploading, the last transcript isn't whole yet and is left for later. The job's chunk
 * count is read as it goes, so chunks uploaded meanwhile are read too.
 */
export function* transcriptsFrom(job: ImportJob): Generator<{ name: string; files: { name: string; text: string }[]; next: { chunk: number; item: number }; tooBig?: boolean }> {
  let cur: { name: string; files: Map<string, string[]>; bytes: number } | undefined
  let chunk = job.cursor.chunk
  let item = job.cursor.item
  const out = (next: { chunk: number; item: number }) => {
    const c = cur!
    cur = undefined
    return { name: c.name, files: [...c.files].map(([name, parts]) => ({ name, text: parts.join('') })), next, ...(c.bytes > TRANSCRIPT_MAX_BYTES ? { tooBig: true } : {}) }
  }
  for (; chunk < job.chunks; chunk++, item = 0) {
    const items = readChunk(job.id, chunk)
    for (; item < items.length; item++) {
      const it = items[item]
      if (cur && cur.name !== it.transcript) yield out({ chunk, item })
      cur ??= { name: it.transcript, files: new Map(), bytes: 0 }
      cur.bytes += it.text.length
      // Past the limit, stop keeping its text (it is reported, not read).
      if (cur.bytes <= TRANSCRIPT_MAX_BYTES) cur.files.set(it.file, [...(cur.files.get(it.file) ?? []), it.text])
    }
  }
  if (cur && job.status !== 'uploading') yield out({ chunk: job.chunks, item: 0 })
}

/** Check one upload call's items. Throws with a message for the caller. */
export function checkItems(items: unknown): UploadItem[] {
  if (!Array.isArray(items) || items.length > UPLOAD_MAX_ITEMS) throw new Error(`items must be a list of at most ${UPLOAD_MAX_ITEMS}`)
  return items.map((x, i) => {
    const o = x as Record<string, unknown>
    if (!o || typeof o !== 'object' || typeof o.transcript !== 'string' || typeof o.file !== 'string' || typeof o.text !== 'string') throw new Error(`items[${i}] must be { transcript, file, text }`)
    if (!o.transcript || o.transcript.length > 1000 || o.file.length > 1000) throw new Error(`items[${i}]: transcript and file are names of at most 1000 characters`)
    return { transcript: o.transcript, file: o.file, text: o.text }
  })
}
