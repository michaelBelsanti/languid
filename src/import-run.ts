// The service's side of transcript imports (src/import-jobs.ts): the owner-only methods that take an upload and say
// how a job is going, and the background worker that writes each job's transcripts into the agent's private space.
// One job at a time across the service, one transcript at a time, yielding between them: imports stay well below
// the host's CPU baseline. Nothing here runs the agent, sends anything or notifies anyone: the records are history.

import { invalid, XrpcHttpError } from './xrpc-error.ts'
import { tid } from './atproto/tid.ts'
import type { SpaceRecord, SpaceWrite } from './atproto/space.ts'
import { APPLY_WRITES_CHUNK } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { parseTranscript } from './import/index.ts'
import { isTranscriptSource, TranscriptError, type ImportedSession } from './import/types.ts'
import { sessionWrites, type Write } from './import/write.ts'
import { addChunk, afterRestart, checkItems, dropChunks, ERRORS_MAX, freeBytes, importLimits, JOB_MAX_BYTES, listImportJobs, loadImportJob, MAX_RESTARTS, mbText, newImportJob, saveImportJob, stagedBytes, sweepImports, SWEEP_MS, TRANSCRIPT_MAX_BYTES, transcriptsFrom, type ImportJob } from './import-jobs.ts'
import { canonical } from './trace.ts'
import type { ImportOrigin, Thread, ToolCall } from './records.ts'

type Rec<T> = SpaceRecord<T>

/** What the worker needs of an agent's store. */
export interface ImportStore {
  entry: { name: string; agent: { did: string } }
  repo: { applyWrites(writes: SpaceWrite[]): Promise<{ uri: string; cid?: string }[]>; put(collection: string, rkey: string, record: Record<string, unknown>): Promise<{ uri: string; cid: string }> }
  threads: Rec<Thread>[]
  calls: Rec<ToolCall>[]
  historyRecord(collection: string, rkey: string): Rec<unknown> | undefined
  isStubRecord(collection: string, rec: Rec<unknown>): boolean
  absorbImported(recs: Rec<unknown>[]): void
}

export interface ImportHost {
  /** The owner's agent's store; throws when it isn't theirs. */
  store(agent: unknown, owner: string): Promise<ImportStore>
  withLock<T>(agent: string, fn: () => Promise<T>): Promise<T>
  log(line: string): void
  /** A job failed for good: for the ops log's error stream. */
  failed?(agent: string, what: string, error: unknown): void
}

/** Jobs an owner may have going (uploading, queued or running) at once. */
export const ACTIVE_PER_OWNER = 2
/** A job that met a write error waits this long before going on. */
const RETRY_MS = 60_000

const stripType = (v: unknown) => {
  const { $type: _t, ...rest } = (v ?? {}) as Record<string, unknown>
  return rest
}

/** The job as getImport shows it: no owner, and the cursor as progress. */
export function shownJob(j: ImportJob) {
  const { owner: _o, cursor: _c, ...rest } = j
  return rest
}

export function createImportRunner(host: ImportHost) {
  let running: Promise<void> | undefined
  let again = false

  /** Write one session's records: new and changed ones only, in transactions, then into the live store. */
  async function writeSession(h: ImportStore, writes: Write[], job: ImportJob) {
    const todo: SpaceWrite[] = []
    for (const w of writes) {
      const have = h.historyRecord(w.collection, w.rkey)
      if (have && !h.isStubRecord(w.collection, have) && canonical(stripType(have.value)) === canonical(w.value)) {
        job.counts.unchanged++
        continue
      }
      todo.push({ op: have ? 'update' : 'create', collection: w.collection, rkey: w.rkey, value: { $type: w.collection, ...w.value } } as SpaceWrite)
    }
    for (let i = 0; i < todo.length; i += APPLY_WRITES_CHUNK) {
      const batch = todo.slice(i, i + APPLY_WRITES_CHUNK)
      const recs = await host.withLock(h.entry.name, async () => {
        try {
          const out = await h.repo.applyWrites(batch)
          return batch.map((w, k) => ({ uri: out[k].uri, cid: out[k].cid ?? '', collection: w.collection, rkey: w.rkey, value: (w as { value: Record<string, unknown> }).value }))
        } catch (e) {
          // Some are there already though the store didn't know (a write the store missed): one by one, replacing.
          if (!(e instanceof XrpcError) || e.status >= 500) throw e
          const out: Rec<unknown>[] = []
          for (const w of batch) {
            const value = (w as { value: Record<string, unknown> }).value
            const r = await h.repo.put(w.collection, w.rkey, value)
            out.push({ uri: r.uri, cid: r.cid, collection: w.collection, rkey: w.rkey, value })
          }
          return out
        }
      })
      h.absorbImported(recs)
      job.counts.written += batch.length
    }
  }

  /** The parent's thread and call for a subagent's session, when the parent was imported (into this agent). */
  const parentOf = (h: ImportStore, source: string) => (session: string, callId?: string, child?: string) => {
    const th = h.threads.find((t) => {
      const o = t.value.imported as ImportOrigin | undefined
      return o?.source === source && o.session === session
    })
    if (!th) return undefined
    const call = h.calls.find((c) => c.value.thread === th.rkey && (callId ? c.value.callId === callId : (c.value.imported as ImportOrigin | undefined)?.child === child))
    return call ? { thread: th.rkey, call: call.rkey } : undefined
  }

  async function run(job: ImportJob) {
    job.status = 'running'
    job.startedAt ??= new Date().toISOString()
    saveImportJob(job)
    let h: ImportStore | undefined
    if (!job.dryRun) h = await host.store(job.agent, job.owner)
    const did = h?.entry.agent.did ?? ''
    let saved = Date.now()
    for (const t of transcriptsFrom(job)) {
      let sessions: ImportedSession[] = []
      try {
        if (t.tooBig) throw new TranscriptError(`over ${TRANSCRIPT_MAX_BYTES / 1024 / 1024} MB`)
        const parsed = parseTranscript(job.source, { name: t.name, files: t.files })
        for (const [k, n] of Object.entries(parsed.skipped)) job.skipped[k] = (job.skipped[k] ?? 0) + n
        // Parents before their subagents, so a subagent's thread can name the call that started it.
        sessions = [...parsed.sessions].sort((a, b) => Number(!!a.parent) - Number(!!b.parent))
        job.counts.transcripts++
      } catch (e) {
        // What the adapter couldn't read is the transcript's own problem: noted, and the job goes on.
        if (job.errors.length < ERRORS_MAX) job.errors.push({ transcript: t.name.slice(0, 300), error: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
        else job.skipped['transcripts with errors past the first 50'] = (job.skipped['transcripts with errors past the first 50'] ?? 0) + 1
      }
      for (const s of sessions) {
        const sw = sessionWrites(s, { source: job.source, owner: job.owner, agent: did, job: job.id, importedAt: job.startedAt, ...(h ? { parentOf: parentOf(h, job.source) } : {}) })
        job.counts.sessions++
        job.counts.threads++
        job.counts.messages += sw.counts.messages
        job.counts.calls += sw.counts.calls
        job.counts.results += sw.counts.results
        job.counts.summaries += sw.counts.summaries
        if (h) await writeSession(h, sw.writes, job)
      }
      job.cursor = t.next
      if (Date.now() - saved > 5000) {
        saveImportJob(job)
        saved = Date.now()
      }
      // Let requests in between transcripts.
      await new Promise((r) => setTimeout(r, 5))
    }
    Object.assign(job, { status: 'done', endedAt: new Date().toISOString() })
    saveImportJob(job)
    dropChunks(job.id)
    host.log(`import ${job.id}: ${job.source} into ${job.agent}${job.dryRun ? ' (dry run)' : ''}: ${job.counts.sessions} sessions, ${job.counts.written} records written, ${job.counts.unchanged} unchanged, ${job.errors.length} errors`)
  }

  /** Work through queued jobs, oldest first, until none are left. */
  function kick() {
    if (running) {
      again = true
      return
    }
    running = (async () => {
      do {
        again = false
        for (const job of listImportJobs().filter((j) => j.status === 'queued')) {
          try {
            await run(job)
          } catch (e) {
            const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500)
            job.restarts = (job.restarts ?? 0) + 1
            if (job.restarts >= MAX_RESTARTS || (e instanceof XrpcHttpError && e.status === 404)) {
              Object.assign(job, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
              dropChunks(job.id)
            } else {
              // A write that failed (the PDS busy or away): the job waits and goes on from its cursor.
              job.status = 'queued'
              setTimeout(kick, RETRY_MS).unref()
            }
            saveImportJob(job)
            host.log(`import ${job.id}: ${job.status === 'failed' ? 'failed' : 'will retry'}: ${msg}`)
            if (job.status === 'failed') host.failed?.(job.agent, `import ${job.source}`, e)
          }
        }
      } while (again)
    })().finally(() => {
      running = undefined
    })
  }

  /** Drop uploads nobody finished and old jobs (sweepImports). */
  function sweep() {
    const n = sweepImports()
    if (n) host.log(`imports: removed ${n} given-up upload(s) and old job(s)`)
  }

  let sweeping: ReturnType<typeof setInterval> | undefined
  /** On boot: jobs a restart stopped go on from their cursors, and given-up uploads are swept from then on. */
  function resume() {
    const jobs = afterRestart()
    for (const j of jobs) host.log(`import ${j.id}: going on after a restart (${j.restarts ?? 0} so far)`)
    if (jobs.length) kick()
    sweeping ??= setInterval(sweep, SWEEP_MS)
    sweeping.unref()
  }

  /** Stop the periodic sweep (a service closing). */
  function stop() {
    if (sweeping) clearInterval(sweeping)
    sweeping = undefined
  }

  /**
   * Why `bytes` more of `owner`'s upload may not be kept, from what is on disk now (importLimits): the owner's
   * uploads waiting to be read, everyone's, and the volume's free room. Undefined when there's room.
   */
  function roomFor(owner: string, bytes: number): XrpcHttpError | undefined {
    const lim = importLimits()
    const staged = stagedBytes()
    if ((staged.byOwner.get(owner) ?? 0) + bytes > lim.owner) {
      return new XrpcHttpError(413, 'ImportTooLarge', `That import is too big: the service keeps at most ${mbText(lim.owner)} of your uploads at a time until they're read. Import less at once (--since or --project), or let an import you have going finish first.`)
    }
    if (staged.total + bytes > lim.total || freeBytes() - bytes < lim.minFree) {
      return new XrpcHttpError(413, 'ImportSpaceFull', 'The service has no room for more imports right now. Try again later.')
    }
    return undefined
  }

  /**
   * ai.languid.agent.importTranscripts: the first call (no `job`) makes the job for `source`; each call adds its
   * `items` as chunk number `chunk` (a repeated chunk is taken once, so a retried call is safe); `done` queues it.
   */
  async function importTranscripts(input: Record<string, unknown> | undefined, caller: { did: string }) {
    let job: ImportJob | undefined
    if (input?.job === undefined) {
      if (!isTranscriptSource(input?.source)) throw invalid('source must be one of: chatgpt, claude-code, codex, opencode, pi, letta, letta-code, atif')
      const h = await host.store(input?.agent, caller.did)
      sweep()
      const active = listImportJobs().filter((j) => j.owner === caller.did && (j.status === 'uploading' || j.status === 'queued' || j.status === 'running'))
      if (active.length >= ACTIVE_PER_OWNER) throw new XrpcHttpError(429, 'TooManyImports', `${active.length} imports are going already; wait for one to finish (languid import status ${active[0].id})`)
      const full = roomFor(caller.did, 0)
      if (full) throw full
      job = newImportJob({ id: tid(), owner: caller.did, agent: h.entry.name, source: input.source, ...(input?.dryRun === true ? { dryRun: true } : {}) })
      saveImportJob(job)
    } else {
      job = typeof input.job === 'string' ? loadImportJob(input.job) : undefined
      if (!job || job.owner !== caller.did) throw new XrpcHttpError(404, 'ImportNotFound', 'no such import')
    }
    if (input?.items !== undefined) {
      if (job.status !== 'uploading') throw new XrpcHttpError(409, 'ImportStarted', 'this import has started: begin a new one to add more')
      let items
      try {
        items = checkItems(input.items)
      } catch (e) {
        throw invalid(e instanceof Error ? e.message : 'bad items')
      }
      const n = input.chunk === undefined ? job.chunks : Number(input.chunk)
      if (!Number.isInteger(n) || n < 0) throw invalid('chunk must be a whole number')
      if (n > job.chunks) throw new XrpcHttpError(409, 'ChunkGap', `the next chunk is ${job.chunks}`)
      if (n === job.chunks) {
        const bytes = items.reduce((a, x) => a + x.text.length, 0)
        if (job.bytes + bytes > JOB_MAX_BYTES) throw new XrpcHttpError(413, 'ImportTooLarge', `an import takes at most ${JOB_MAX_BYTES / 1024 / 1024} MB: split it`)
        // Measured as it will sit on disk, and checked and written with nothing in between (both synchronous), so
        // calls at once can't each find the same room.
        const data = JSON.stringify(items)
        const full = roomFor(caller.did, Buffer.byteLength(data))
        if (full) {
          // What it uploaded so far goes too: a part of an import is no use, and it would hold the room.
          Object.assign(job, { status: 'failed', error: full.message, endedAt: new Date().toISOString() })
          saveImportJob(job)
          dropChunks(job.id)
          host.log(`import ${job.id}: refused: ${full.message}`)
          throw full
        }
        addChunk(job, data, n)
        job.chunks++
        job.bytes += bytes
        saveImportJob(job)
      }
    }
    if (input?.done === true && job.status === 'uploading') {
      job.status = 'queued'
      saveImportJob(job)
      host.log(`import ${job.id}: ${job.source} into ${job.agent}, ${job.chunks} chunks, ${Math.round(job.bytes / 1024)} KB queued`)
      kick()
    }
    return { job: job.id, status: job.status, chunks: job.chunks }
  }

  /** ai.languid.agent.getImport: one of the caller's imports, or (no `job`) their latest ones. */
  async function getImport(input: Record<string, unknown> | undefined, caller: { did: string }) {
    if (typeof input?.job === 'string') {
      const j = loadImportJob(input.job)
      if (!j || j.owner !== caller.did) throw new XrpcHttpError(404, 'ImportNotFound', 'no such import')
      return shownJob(j)
    }
    return { imports: listImportJobs().filter((j) => j.owner === caller.did).slice(-20).reverse().map(shownJob) }
  }

  return { kick, resume, stop, sweep, importTranscripts, getImport }
}
