// Imports from this computer (`languid import`), in the terminal or handed to the runner (Cameron, 2026-12-11: "can we
// make imports go through the runner/app tray thing"; "what if people don't install it").
//
// runImport is the one routine both use: it finds the tool's conversations, uploads them and waits for the service
// to write them (src/import-cli.ts importInJobs), saying how it goes through `ui`.
//
// The runner is optional. When one is running for this Languid home (its heartbeat in imports/runner.json is fresh),
// the CLI writes the import as a request file under imports/ and the runner does it in the background: closing the
// terminal doesn't stop it, and a runner restart (or the computer sleeping) goes on with it. The CLI follows the
// request file and can let go of it (Ctrl-C). Without a runner, the CLI runs the same routine itself, as before.
//
// The request files are this computer's: the service holds the jobs, their counts and their words ("waiting"), and
// each line shown here is made from what it answers. The trays (src/tray.ts, mac/Languid.swift) show each going
// import's `line` as it is (src/tray.ts importLines).

import fs from 'node:fs'
import path from 'node:path'
import { XrpcError } from './atproto/xrpc.ts'
import { writeFileAtomic } from './durable.ts'
import { bringsText, countTranscripts, importInJobs, isSource, leftOut, localTranscripts, NothingHere, readFrom, sizeText, stripRulesFor, unitOf, waitingLine, type Filters, type ImportClient, type ImportStatus } from './import-cli.ts'
import { sourceName, type TranscriptSource } from './import/types.ts'
import { tid } from './atproto/tid.ts'
import { home } from './state.ts'
import { QUIET_MS, SYNC_MS, type ShownSync } from './import-sync.ts'
import { dropped } from './dropped.ts'

/** What to import, as the CLI resolved it: the folder or file is absolute, the agent its name and handle. */
export interface ImportSpec {
  source: TranscriptSource
  where?: string
  agent: string
  handle: string
  filters: Filters
  /** The web app's address, for the "see them" link. */
  web?: string
  /** A sync round's import (src/import-sync.ts): its agent/tool key. Nothing new is no news. */
  sync?: string
}

export interface ImportUi {
  /** Where it is now (replaces the last). */
  step(text: string): void
  /** A line that stays. */
  line(text: string): void
  /** A service job it started. */
  job?(id: string): void
}

/** Find, upload and write one import. Resolves with an error (and what was saved stays) when the service stopped it. */
export async function runImport(client: ImportClient, spec: ImportSpec, ui: ImportUi): Promise<{ ok: true } | { ok: false; error: string }> {
  const { source, where, filters, handle } = spec
  const tool = sourceName(source)
  ui.step(`finding ${tool} conversations`)
  let total: number
  try {
    total = await countTranscripts(localTranscripts(source, where, filters))
  } catch (e) {
    // The tool's usual place has nothing: a fact, not a failure.
    if (!(e instanceof NothingHere)) throw e
    total = 0
  }
  const filtered = filters.since !== undefined || filters.until !== undefined || !!filters.project
  if (!total && spec.sync) return { ok: true }
  if (!total) {
    if (!where && !filtered) {
      ui.line(`No ${tool} conversations on this computer`)
      return { ok: true }
    }
    throw new Error(`no ${tool} conversations ${where ? 'there' : 'on this computer'}${filtered ? ' that match' : ''}`)
  }
  const n = (x: number) => x.toLocaleString('en-US')
  const many = (x: number, one: string, more = `${one}s`) => `${n(x)} ${x === 1 ? one : more}`
  const upTo = (k: number) => (k <= total ? `${n(k)} of ${n(total)}` : n(k))
  const from = readFrom(source, where)
  const unit = unitOf(source, { db: from.db })
  const units = (k: number) => (k === 1 ? unit.one : unit.many)
  const found = `${many(total, unit.one.startsWith(tool) ? unit.one : `${tool} ${unit.one}`, unit.many.startsWith(tool) ? unit.many : `${tool} ${unit.many}`)}${from.where ? ` in ${from.where}` : ''}`
  // What the service never reads is left out before upload (src/import/strip.ts); its rules, its say.
  const rules = await stripRulesFor(client, source)
  const sizes = (sent: number, raw: number) => `${sizeText(sent)} to send of ${sizeText(raw)} on disk`
  ui.line(`Importing ${found} into ${handle}'s private history`)
  // In jobs the service has room for, each written before the next is sent.
  const r = await importInJobs(client, source, localTranscripts(source, where, filters), {
    ...(rules ? { rules } : {}),
    ...(ui.job ? { onJob: ui.job } : {}),
    progress: (k, bytes, raw) => ui.step(`uploading: ${upTo(k)} ${units(total)} (${sizes(bytes, raw)})`),
    busy: (text) => ui.step(`uploading: ${text}`),
    each: (st, before) => {
      const waiting = waitingLine(st)
      ui.step(`${waiting ?? (st.status === 'queued' ? 'waiting its turn on Languid' : 'writing on Languid')}: ${upTo(before.transcripts + (st.counts.transcripts ?? 0))} ${units(total)}, ${many(st.counts.sessions ?? 0, 'conversation')}, ${many(st.counts.written ?? 0, 'record')} saved so far`)
    },
  })
  const sum = (key: string) => r.jobs.reduce((a, x) => a + (x.counts[key] ?? 0), 0)
  const errors = r.jobs.flatMap((x) => x.errors)
  const skipped: Record<string, number> = {}
  for (const x of r.jobs) for (const [key, v] of Object.entries(x.skipped)) skipped[key] = (skipped[key] ?? 0) + v
  const stopped: ImportStatus | undefined = r.jobs.find((x) => x.status !== 'done')
  const keys = ['sessions', 'threads', 'messages', 'calls', 'written', 'unchanged', 'transcripts'] as const
  const totals: Record<string, number> = Object.fromEntries(keys.map((k) => [k, sum(k)]))
  // An older service's job has no subagents count; left out, its conversations show as they were.
  if (r.jobs.every((x) => x.counts.subagents !== undefined)) totals.subagents = sum('subagents')
  const got = `${bringsText(totals)}, from ${many(totals.transcripts, unit.one, unit.many)}; ${many(totals.written, 'record')} saved, ${n(totals.unchanged)} already there`
  if (stopped) ui.line(`${handle}: the import ${stopped.status === 'failed' ? 'failed' : `was ${stopped.status}`} part way. So far: ${got}`)
  else ui.line(`${handle} has ${got} (${sizes(r.bytes, r.raw)})${r.jobs.length > 1 ? `, in ${r.jobs.length} parts` : ''}`)
  if (errors.length) ui.line(`${many(errors.length, 'file')} couldn't be read:`)
  for (const e of errors.slice(0, 10)) ui.line(`  ${e.transcript}: ${e.error}`)
  const left = Object.entries(skipped)
  if (left.length) ui.line(`left out: ${left.map(([key, v]) => leftOut(v, key)).join(', ')}`)
  if (stopped) return { ok: false, error: `${stopped.error ?? stopped.status}; run it again to go on (what's saved stays)` }
  if (spec.web) ui.line(`see them: ${spec.web.replace(/\/$/, '')}/agents/${encodeURIComponent(handle)}/threads?source=${source}`)
  return { ok: true }
}

// ---- Background imports on the runner ----

/** An import handed to the runner: a file under imports/ in the Languid home. */
export interface LocalImport extends ImportSpec {
  id: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  /** Where it is now. */
  step?: string
  /** What the trays show while it goes: the tool, the agent and the step. */
  line?: string
  /** Lines that stay: what it found, what it brought. */
  lines: string[]
  /** Service jobs it started, oldest first. */
  jobs: string[]
  error?: string
  /** The runner process doing it. */
  pid?: number
  /** Tries that met a passing error (the service away, the computer asleep). */
  attempts?: number
  retryAt?: string
  createdAt: string
  updatedAt: string
  endedAt?: string
}

/** A runner's heartbeat older than this is a runner that isn't there. */
export const BEAT_STALE_MS = 30_000
const BEAT_MS = 5000
/** Passing errors a background import retries before it fails. */
export const MAX_ATTEMPTS = 10
/** Finished imports are kept this long for `languid import status`. */
export const KEEP_MS = 7 * 24 * 3600_000

const dir = () => path.join(home(), 'imports')
const fileOf = (id: string) => path.join(dir(), `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
const beatFile = () => path.join(dir(), 'runner.json')
const syncFile = () => path.join(dir(), 'sync.json')
/** A tray menu line, kept short enough to read. */
const clip = (s: string, n = 100) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const going = (r: LocalImport) => r.status === 'queued' || r.status === 'running'

function save(r: LocalImport) {
  r.updatedAt = new Date().toISOString()
  writeFileAtomic(fileOf(r.id), JSON.stringify(r, null, 2), { mkdir: true })
}

export function loadLocalImport(id: string): LocalImport | undefined {
  try {
    const r = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as LocalImport
    return r && typeof r.id === 'string' && Array.isArray(r.lines) ? r : undefined
  } catch {
    return undefined
  }
}

/** This home's background imports, oldest first. */
export function listLocalImports(): LocalImport[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir())
  } catch {
    return []
  }
  const out: LocalImport[] = []
  for (const f of names) {
    if (!f.endsWith('.json') || f === 'runner.json' || f === 'sync.json') continue
    const r = loadLocalImport(f.slice(0, -5))
    if (r) out.push(r)
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: there, but someone else's.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The runner taking imports for this home, if one is: its heartbeat is fresh and its process is there. */
export function importRunner(now = Date.now()): { pid: number; at: string } | undefined {
  try {
    const b = JSON.parse(fs.readFileSync(beatFile(), 'utf8')) as { pid: number; at: string }
    if (typeof b.pid !== 'number' || now - Date.parse(b.at) > BEAT_STALE_MS || !alive(b.pid)) return undefined
    return b
  } catch {
    return undefined
  }
}

/** Hand an import to the runner. */
export function queueImport(spec: ImportSpec): LocalImport {
  const at = new Date().toISOString()
  const r: LocalImport = { ...spec, ...(spec.where ? { where: path.resolve(spec.where) } : {}), id: tid(), status: 'queued', lines: [], jobs: [], createdAt: at, updatedAt: at }
  r.line = `${sourceName(r.source)} into ${r.handle}: waiting for the runner`
  save(r)
  return r
}

/**
 * Cancel a background import: it stops at its next step, and the service jobs it has going are cancelled (what
 * they saved stays). Returns it, or undefined when there's no such import here.
 */
export async function cancelLocalImport(id: string, client: (agent: string) => { cancelImport(job?: string): Promise<unknown> }): Promise<LocalImport | undefined> {
  const r = loadLocalImport(id)
  if (!r) return undefined
  if (!going(r)) return r
  Object.assign(r, { status: 'cancelled', endedAt: new Date().toISOString() })
  delete r.line
  save(r)
  for (const job of r.jobs) {
    // An ended job answers with its status; one the service can't be asked about now ends on its own (an upload
    // with no calls is given up after an hour).
    await client(r.agent).cancelImport(job).catch((e: unknown) => console.error(`import ${r.id}: job ${job} not cancelled: ${e instanceof Error ? e.message : e}`))
  }
  return r
}

/** A passing error (try again later), not the import's own: the service away or busy, the network gone. */
export const passing = (e: unknown) => !(e instanceof XrpcError) || e.status === 429 || e.status >= 500

export interface WorkerHost {
  client(agent: string): ImportClient & { cancelImport(job?: string): Promise<unknown> }
  log(line: string): void
  signal?: AbortSignal
  /** How often it looks for imports (ms). */
  pollMs?: number
  /** The owner's syncs, from the service (ai.languid.agent.listImportSync); none without it. */
  syncs?(): Promise<{ syncs: ShownSync[] }>
  /** How often a sync round goes (ms; SYNC_MS), and how long a conversation is left alone first (QUIET_MS). */
  syncMs?: number
  quietMs?: number
}

/** This computer's sync rounds: where each agent/tool's last one got to (ms), and the syncs the service said are on. */
export interface SyncState {
  rounds: Record<string, { until: number }>
  /** The service's words for each sync on, for the trays. */
  shown: string[]
  at?: string
}

export function readSyncState(): SyncState {
  try {
    const s = JSON.parse(fs.readFileSync(syncFile(), 'utf8')) as Partial<SyncState>
    return { rounds: s.rounds && typeof s.rounds === 'object' ? s.rounds : {}, shown: Array.isArray(s.shown) ? s.shown : [], ...(s.at ? { at: s.at } : {}) }
  } catch {
    return { rounds: {}, shown: [] }
  }
}

const writeSyncState = (s: SyncState) => writeFileAtomic(syncFile(), JSON.stringify(s, null, 2), { mkdir: true })

/**
 * One sync round: for each sync on, an import of what changed since the last round got to and has been quiet since
 * (the one before `now - quiet`), unless one is going already. Rounds of syncs turned off are forgotten.
 */
export async function syncRound(o: WorkerHost, now = Date.now()): Promise<number> {
  if (!o.syncs) return 0
  const { syncs } = await o.syncs()
  const st = readSyncState()
  st.shown = syncs.map((s) => s.text)
  st.at = new Date(now).toISOString()
  const busy = new Set(listLocalImports().filter(going).map((r) => r.sync))
  let queued = 0
  for (const s of syncs) {
    const key = `${s.agent}/${s.source}`
    if (busy.has(key) || !isSource(s.source)) continue
    const since = st.rounds[key]?.until ?? Date.parse(s.since)
    const until = now - (o.quietMs ?? QUIET_MS)
    if (!(until > since)) continue
    queueImport({ source: s.source, agent: s.agent, handle: s.handle, filters: { since, until }, sync: key })
    queued++
  }
  for (const key of Object.keys(st.rounds)) if (!syncs.some((s) => `${s.agent}/${s.source}` === key)) delete st.rounds[key]
  writeSyncState(st)
  return queued
}

/** A sync round's import is done: the next round starts where it ended. */
function syncDone(r: LocalImport) {
  if (!r.sync || r.filters.until === undefined) return
  const st = readSyncState()
  st.rounds[r.sync] = { until: Math.max(st.rounds[r.sync]?.until ?? 0, r.filters.until) }
  writeSyncState(st)
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res) => {
    const t = setTimeout(res, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), res()), { once: true })
  })

/**
 * The runner's import worker: one import at a time, oldest first. An import a runner was doing when it stopped
 * (its process is gone) goes on: an upload it left half done is cancelled on the service and sent again, which
 * writes only what isn't there yet. A passing error waits and tries again, longer each time.
 */
export async function importWorker(o: WorkerHost): Promise<void> {
  let beatAt = 0
  const beat = () => {
    // Another runner process has this home's imports: leave them to it.
    const other = importRunner()
    if (other && other.pid !== process.pid) return false
    if (Date.now() - beatAt >= BEAT_MS || other?.pid !== process.pid) {
      writeFileAtomic(beatFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { mkdir: true })
      beatAt = Date.now()
    }
    return true
  }
  const timer = setInterval(() => {
    try {
      if (beatAt) beat()
    } catch (e) {
      dropped('A full disk: the next beat tries again', e)
    }
  }, BEAT_MS)
  timer.unref()
  let syncedAt = 0
  try {
    while (!o.signal?.aborted) {
      let mine = false
      try {
        mine = beat()
      } catch (e) {
        o.log(`imports: ${e instanceof Error ? e.message : e}`)
      }
      if (mine && o.syncs && Date.now() - syncedAt >= (o.syncMs ?? SYNC_MS)) {
        syncedAt = Date.now()
        await syncRound(o).catch((e: unknown) => o.log(`imports: no sync round: ${e instanceof Error ? e.message : e}`))
      }
      const now = Date.now()
      const next = mine ? listLocalImports().find((r) => (r.status === 'queued' && (!r.retryAt || Date.parse(r.retryAt) <= now)) || (r.status === 'running' && r.pid !== process.pid)) : undefined
      if (!next) {
        if (mine) sweepLocalImports(now)
        await sleep(o.pollMs ?? 2000, o.signal)
        continue
      }
      await work(next, o)
    }
  } finally {
    clearInterval(timer)
    try {
      if (importRunner()?.pid === process.pid) fs.rmSync(beatFile(), { force: true })
    } catch (e) {
      dropped("removing the import runner's heartbeat file (gone already)", e)
    }
  }
}

/** Finished imports past KEEP_MS go. */
export function sweepLocalImports(now = Date.now()) {
  for (const r of listLocalImports()) if (!going(r) && now - Date.parse(r.endedAt ?? r.updatedAt) > KEEP_MS) fs.rmSync(fileOf(r.id), { force: true })
}

async function work(r: LocalImport, o: WorkerHost) {
  const client = o.client(r.agent)
  const tool = sourceName(r.source)
  // Changes from here on go to disk unless its owner cancelled it meanwhile.
  const cancelled = () => loadLocalImport(r.id)?.status === 'cancelled'
  const keep = () => {
    if (cancelled()) return false
    save(r)
    return true
  }
  if (r.status === 'running') {
    o.log(`import ${r.id}: going on after a restart`)
    // Uploads it left half done are given up on the service, so they don't hold its room; the rerun sends them again.
    const note = (job: string) => (e: unknown) => {
      o.log(`import ${r.id}: job ${job} not checked: ${e instanceof Error ? e.message : e}`)
      return undefined
    }
    for (const job of r.jobs) {
      const st = await client.getImport(job).catch(note(job))
      if (st?.status === 'uploading') await client.cancelImport(job).catch(note(job))
    }
  }
  Object.assign(r, { status: 'running', pid: process.pid, attempts: (r.attempts ?? 0) + 1 })
  delete r.retryAt
  delete r.error
  r.line = `${tool} into ${r.handle}: starting`
  if (!keep()) return
  o.log(`import ${r.id}: ${r.source} into ${r.handle}`)
  let savedAt = 0
  const ui: ImportUi = {
    step: (text) => {
      r.step = text
      r.line = clip(`${tool} into ${r.handle}: ${text}`)
      if (Date.now() - savedAt > 1000) {
        savedAt = Date.now()
        keep()
      }
    },
    line: (text) => {
      r.lines.push(text)
      keep()
    },
    job: (id) => {
      if (!r.jobs.includes(id)) r.jobs.push(id)
      keep()
    },
  }
  try {
    const out = await runImport(client, r, ui)
    if (cancelled()) return
    Object.assign(r, out.ok ? { status: 'done' } : { status: 'failed', error: out.error }, { endedAt: new Date().toISOString() })
    o.log(`import ${r.id}: ${r.status}${out.ok ? '' : `: ${out.error}`}`)
    if (out.ok) syncDone(r)
    // A sync round that found nothing new leaves nothing behind.
    if (out.ok && r.sync && !r.lines.length) {
      fs.rmSync(fileOf(r.id), { force: true })
      return
    }
  } catch (e) {
    if (cancelled()) return
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500)
    if (passing(e) && (r.attempts ?? 0) < MAX_ATTEMPTS) {
      const wait = Math.min(30 * 60_000, 60_000 * 2 ** ((r.attempts ?? 1) - 1))
      Object.assign(r, { status: 'queued', retryAt: new Date(Date.now() + wait).toISOString(), error: msg })
      r.line = `${tool} into ${r.handle}: ${msg}; trying again at ${new Date(Date.now() + wait).toTimeString().slice(0, 5)}`
      o.log(`import ${r.id}: ${msg}; trying again in ${Math.round(wait / 60_000)} min`)
    } else {
      Object.assign(r, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
      o.log(`import ${r.id}: failed: ${msg}`)
    }
  }
  delete r.step
  if (!going(r)) delete r.line
  keep()
}

/**
 * Follow a background import in the terminal until it ends: its step as a status line, its lines as they come.
 * Resolves with it at its end, or undefined when the terminal let go (`detach`) first.
 */
export async function followImport(id: string, ui: { step(text: string): void; line(text: string): void }, o: { pollMs?: number; signal?: AbortSignal } = {}): Promise<LocalImport | undefined> {
  let shown = 0
  let last = ''
  for (;;) {
    const r = loadLocalImport(id)
    if (!r) throw new Error(`import ${id} is gone from this computer`)
    for (; shown < r.lines.length; shown++) ui.line(r.lines[shown])
    if (!going(r)) return r
    const text = r.step ?? (r.status === 'queued' ? (r.retryAt ? (r.line ?? 'waiting to try again') : 'waiting for the runner') : 'starting')
    if (text !== last) ui.step(text)
    last = text
    if (o.signal?.aborted) return undefined
    await sleep(o.pollMs ?? 500, o.signal)
    if (o.signal?.aborted) return undefined
  }
}

/** A background import as `languid import status` shows it. */
export function localStatusLine(r: LocalImport): string {
  const when = (iso?: string) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '')
  if (r.status === 'running') return `running: ${r.step ?? 'starting'}`
  if (r.status === 'queued') return r.retryAt ? `waiting to try again at ${when(r.retryAt)}${r.error ? ` (${r.error})` : ''}` : 'waiting for the runner'
  const last = r.lines.filter((l) => !l.startsWith('  ') && !l.startsWith('see them:')).at(-1)
  return `${r.status} (${when(r.endedAt)})${r.error ? `: ${r.error}` : last ? `: ${last}` : ''}`
}
