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
import { addTally, emptyTally, sessionWrites, tallySession, type Write } from './import/write.ts'
import { ended, volumeBytes, addChunk, advanceTail, afterRestart, checkItems, dropChunks, dropChunksBefore, ERRORS_MAX, freeBytes, hasWhole, importLimits, JOB_MAX_BYTES, listImportJobs, loadImportJob, MAX_RESTARTS, mbText, newImportJob, saveImportJob, stagedBytes, STREAM_JOB_MAX_BYTES, streamWindow, sweepImports, SWEEP_MS, TRANSCRIPT_MAX_BYTES, transcriptsFrom, unreadBytes, type ImportJob } from './import-jobs.ts'
import { canonical } from './trace.ts'
import { importBudget, pointsOf, type ImportBudget } from './import-budget.ts'
import { NSID, type ImportOrigin, type Thread, type ToolCall } from './records.ts'

type Rec<T> = SpaceRecord<T>

/** What the worker needs of an agent's store. */
export interface ImportStore {
  entry: { name: string; agent: { did: string }; self?: true }
  repo: { applyWrites(writes: SpaceWrite[], o?: { patienceMs?: number }): Promise<{ uri: string; cid?: string }[]>; put(collection: string, rkey: string, record: Record<string, unknown>): Promise<{ uri: string; cid: string }> }
  threads: Rec<Thread>[]
  calls: Rec<ToolCall>[]
  /** Only for checkImport: how many messages each imported thread has. */
  messages?: Rec<{ thread: string }>[]
  historyRecord(collection: string, rkey: string): Rec<unknown> | undefined
  isStubRecord(collection: string, rec: Rec<unknown>): boolean
  absorbImported(recs: Rec<unknown>[]): void
  /** Drop the bodies of threads idle this long that `busy` doesn't name (src/store.ts). */
  stubIdle?(idleMs: number, busy?: (thread: string) => boolean): number
}

export interface ImportHost {
  /** The owner's agent's store; throws when it isn't theirs. */
  store(agent: unknown, owner: string): Promise<ImportStore>
  withLock<T>(agent: string, fn: () => Promise<T>): Promise<T>
  log(line: string): void
  /** Tests: how a rate-limit wait passes. */
  wait?(ms: number): Promise<void>
  /** The accounts' import write budget (src/import-budget.ts); the service's own when not given. */
  budget?: ImportBudget
  /** A job failed for good: for the ops log's error stream. */
  failed?(agent: string, what: string, error: unknown): void
}

/** Conversations one checkImport call takes. */
export const CHECK_MAX = 5000
/** Jobs an owner may have going (uploading, queued or running) at once. */
export const ACTIVE_PER_OWNER = 2
/** A job that met a write error waits this long before going on. */
const RETRY_MS = 60_000
/** A PDS rate limit with no wait named: 2 s, doubling, at most 5 minutes (with jitter). */
const LIMIT_BASE_MS = 2000
const LIMIT_MAX_MS = 5 * 60_000
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** A PDS answer that says to slow down. */
export const rateLimited = (e: unknown) => e instanceof XrpcError && (e.status === 429 || e.error === 'RateLimitExceeded')

/** Whether an agent's imports are paced: a self agent writes on the owner's own PDS; an agent account on this installation's, which takes the service's bypass key. */
export const paced = (h: { entry: { self?: true } }) => !!h.entry.self || process.env.LANGUID_IMPORT_PACE_ALL === '1'

/** Its owner cancelled it, or its upload was abandoned: the worker stops at the next step. */
const stopped = (j: ImportJob) => j.status === 'cancelled' || j.status === 'abandoned'

const stripType = (v: unknown) => {
  const { $type: _t, ...rest } = (v ?? {}) as Record<string, unknown>
  return rest
}

/** The job as getImport shows it: no owner, and the cursor as progress. */
export function shownJob(j: ImportJob) {
  const { owner: _o, cursor: _c, tail: _t, pending: _p, calledAt: _a, ...rest } = j
  // A pause that has passed isn't one.
  if (rest.pausedUntil && Date.parse(rest.pausedUntil) <= Date.now()) delete rest.pausedUntil
  return rest
}

export function createImportRunner(host: ImportHost) {
  let running: Promise<void> | undefined
  let again = false
  // One object per job while the service runs, so the upload calls and the worker (which both change a streamed
  // job at once) never save over each other's changes. What's on disk decides whether a job still exists.
  const live = new Map<string, ImportJob>()
  const jobOf = (id: string): ImportJob | undefined => {
    const disk = loadImportJob(id)
    if (!disk) {
      live.delete(id)
      return undefined
    }
    const j = live.get(id)
    if (j) return j
    live.set(id, disk)
    return disk
  }
  const jobs = () => listImportJobs().map((d) => jobOf(d.id) ?? d)

  /** Wait `ms`, in steps, ending early when the job is cancelled or abandoned meanwhile. */
  async function waitUnless(ms: number, job: ImportJob) {
    if (host.wait) return host.wait(ms)
    const end = Date.now() + ms
    while (!stopped(job) && Date.now() < end) await sleep(Math.min(5000, end - Date.now()))
  }

  /** Write one session's records: new and changed ones only, in transactions, then into the live store. */
  async function writeSession(h: ImportStore, writes: Write[], job: ImportJob) {
    const todo: SpaceWrite[] = []
    for (const w of writes) {
      const have = h.historyRecord(w.collection, w.rkey)
      // Already there as it is. A stub (a body only on the PDS) is the record a rerun makes too, since the keys
      // and records are made the same way each time: left alone rather than written again.
      if (have && (h.isStubRecord(w.collection, have) || canonical(stripType(have.value)) === canonical(w.value))) continue
      todo.push({ op: have ? 'update' : 'create', collection: w.collection, rkey: w.rkey, value: { $type: w.collection, ...w.value } } as SpaceWrite)
    }
    let limited = 0
    const budget = host.budget ?? importBudget()
    const did = h.entry.agent.did
    // Set once this batch has waited: it goes then (the PDS says again if it's still too soon).
    let waited = false
    for (let i = 0; i < todo.length; i += APPLY_WRITES_CHUNK) {
      const batch = todo.slice(i, i + APPLY_WRITES_CHUNK)
      const points = pointsOf(batch)
      // Imports use only a share of the account's PDS write budget, so its own writes keep room.
      const wait = waited ? 0 : paced(h) ? budget.waitFor(did, points) : Math.max(0, (budget.pausedUntil(did) ?? 0) - Date.now())
      waited = false
      if (wait > 0) {
        waited = true
        job.pausedUntil = new Date(Date.now() + wait).toISOString()
        saveImportJob(job)
        host.log(`import ${job.id}: within ${h.entry.name}'s PDS write budget, going on at ${job.pausedUntil}`)
        await waitUnless(wait, job)
        if (stopped(job)) return
        delete job.pausedUntil
        i -= APPLY_WRITES_CHUNK
        continue
      }
      let recs: Rec<unknown>[]
      try {
        recs = await host.withLock(h.entry.name, () => writeBatch(h, batch))
      } catch (e) {
        if (!rateLimited(e)) throw e
        // The PDS's rate limit is a wait, never a failure: as long as it asks (or longer each time), then the same
        // batch again, outside the agent's lock. The cursor is saved first, so a restart meanwhile goes on from it.
        const ms = (e as XrpcError).retryAfterMs ?? Math.min(LIMIT_MAX_MS, LIMIT_BASE_MS * 2 ** limited) * (1 + Math.random() / 4)
        limited++
        budget.pause(did, ms)
        job.pausedUntil = new Date(Date.now() + ms).toISOString()
        saveImportJob(job)
        host.log(`import ${job.id}: the PDS asked it to slow down; going on in ${Math.round(ms / 1000)}s`)
        await waitUnless(ms, job)
        if (stopped(job)) return
        waited = true
        i -= APPLY_WRITES_CHUNK
        continue
      }
      limited = 0
      delete job.pausedUntil
      budget.spend(did, points)
      h.absorbImported(recs)
      job.counts.written += batch.length
      // What this transcript wrote so far (kept with the job, so a restart mid-transcript still counts it once).
      job.pending = { written: (job.pending?.written ?? 0) + batch.length }
      job.movedAt = new Date().toISOString()
    }
  }

  /** One applyWrites; when some records were already there unknown to the store, one by one, replacing. */
  async function writeBatch(h: ImportStore, batch: SpaceWrite[]): Promise<Rec<unknown>[]> {
    try {
      const out = await h.repo.applyWrites(batch, { patienceMs: 0 })
      return batch.map((w, k) => ({ uri: out[k].uri, cid: out[k].cid ?? '', collection: w.collection, rkey: w.rkey, value: (w as { value: Record<string, unknown> }).value }))
    } catch (e) {
      // Some are there already though the store didn't know (a write the store missed): one by one, replacing.
      if (!(e instanceof XrpcError) || e.status >= 500 || rateLimited(e)) throw e
      const out: Rec<unknown>[] = []
      for (const w of batch) {
        const value = (w as { value: Record<string, unknown> }).value
        const r = await h.repo.put(w.collection, w.rkey, value)
        out.push({ uri: r.uri, cid: r.cid, collection: w.collection, rkey: w.rkey, value })
      }
      return out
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
    // A streamed job still uploading stays 'uploading' (upload calls go on) while its whole transcripts are written.
    if (job.status !== 'uploading') job.status = 'running'
    job.startedAt ??= new Date().toISOString()
    saveImportJob(job)
    let h: ImportStore | undefined
    if (!job.dryRun) h = await host.store(job.agent, job.owner)
    const did = h?.entry.agent.did ?? ''
    let saved = Date.now()
    for (const t of transcriptsFrom(job)) {
      if (stopped(job)) return
      let sessions: ImportedSession[] = []
      // What this transcript adds to the job's counts goes in only with the cursor past it: a transcript read again
      // after a restart or a pause is counted once (the CLI's dry run counts with the same tallySession).
      const tally = emptyTally()
      let skipped: Record<string, number> = {}
      let read = false
      try {
        if (t.tooBig) throw new TranscriptError(`over ${TRANSCRIPT_MAX_BYTES / 1024 / 1024} MB`)
        const parsed = parseTranscript(job.source, { name: t.name, files: t.files })
        skipped = parsed.skipped
        // Parents before their subagents, so a subagent's thread can name the call that started it.
        sessions = [...parsed.sessions].sort((a, b) => Number(!!a.parent) - Number(!!b.parent))
        read = true
      } catch (e) {
        // What the adapter couldn't read is the transcript's own problem: noted, and the job goes on.
        if (job.errors.length < ERRORS_MAX) job.errors.push({ transcript: t.name.slice(0, 300), error: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
        else job.skipped['transcripts with errors past the first 50'] = (job.skipped['transcripts with errors past the first 50'] ?? 0) + 1
      }
      for (const s of sessions) {
        const sw = sessionWrites(s, { source: job.source, owner: job.owner, agent: did, job: job.id, importedAt: job.startedAt, ...(h ? { parentOf: parentOf(h, job.source) } : {}) })
        tallySession(tally, s, sw)
        if (h) await writeSession(h, sw.writes, job)
        if (stopped(job)) return
      }
      if (read) job.counts.transcripts++
      for (const [k, n] of Object.entries(skipped)) job.skipped[k] = (job.skipped[k] ?? 0) + n
      addTally(job.counts, tally)
      if (!job.dryRun) job.counts.unchanged += Math.max(0, tally.records - (job.pending?.written ?? 0))
      delete job.pending
      job.cursor = t.next
      if (h) job.movedAt = new Date().toISOString()
      // Going on: earlier errors were passing ones, so they don't add up toward failing the job.
      if (job.restarts) job.restarts = 0
      if (job.stream && job.cursor.chunk > 0) {
        // Chunks the cursor is past go now, once the cursor that says so is saved.
        saveImportJob(job)
        saved = Date.now()
        dropChunksBefore(job.id, job.cursor.chunk)
      } else if (Date.now() - saved > 5000) {
        saveImportJob(job)
        saved = Date.now()
      }
      // Let requests in between transcripts.
      await new Promise((r) => setTimeout(r, 5))
    }
    if (stopped(job)) return
    if (job.status === 'uploading') {
      // The rest hasn't come yet: the next upload call wakes the worker again.
      saveImportJob(job)
      return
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
        for (const job of jobs().filter((j) => j.status === 'queued' || (j.status === 'uploading' && j.stream && hasWhole(j)))) {
          try {
            await run(job)
          } catch (e) {
            if (stopped(job)) continue
            const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500)
            // A rate limit that got this far still isn't the job's fault: it waits like any other write error.
            if (!rateLimited(e)) job.restarts = (job.restarts ?? 0) + 1
            if ((job.restarts ?? 0) >= MAX_RESTARTS || (e instanceof XrpcHttpError && e.status === 404)) {
              Object.assign(job, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
              dropChunks(job.id)
            } else {
              // A write that failed (the PDS busy or away): the job waits and goes on from its cursor. A streamed
              // job still uploading stays so; its upload calls wait meanwhile.
              if (job.status !== 'uploading') job.status = 'queued'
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
    const n = sweepImports(Date.now(), (id) => live.get(id))
    if (n) host.log(`imports: removed ${n} given-up upload(s) and old job(s)`)
  }

  let sweeping: ReturnType<typeof setInterval> | undefined
  /** On boot: jobs a restart stopped go on from their cursors, and given-up uploads are swept from then on. */
  function resume() {
    const vol = volumeBytes()
    if (vol) host.log(`imports: the volume has ${mbText(vol.free)} free of ${mbText(vol.size)}`)
    const back = afterRestart()
    for (const j of back) host.log(`import ${j.id}: going on after a restart (${j.restarts ?? 0} so far)`)
    // Streamed jobs a restart caught mid-upload go on too: their whole transcripts are written, and the CLI's next
    // call adds the rest.
    if (back.length || jobs().some((j) => j.status === 'uploading' && j.stream && hasWhole(j))) kick()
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
      const active = jobs().filter((j) => j.owner === caller.did && (j.status === 'uploading' || j.status === 'queued' || j.status === 'running'))
      if (active.length >= ACTIVE_PER_OWNER) throw new XrpcHttpError(429, 'TooManyImports', `${active.length} imports are going already; wait for one to finish (languid import status ${active[0].id})`)
      const full = roomFor(caller.did, 0)
      if (full) throw full
      job = newImportJob({ id: tid(), owner: caller.did, agent: h.entry.name, source: input.source, ...(input?.dryRun === true ? { dryRun: true } : {}), ...(input?.stream === true ? { stream: true } : {}) })
      saveImportJob(job)
      live.set(job.id, job)
    } else {
      job = typeof input.job === 'string' ? jobOf(input.job) : undefined
      if (!job || job.owner !== caller.did) throw new XrpcHttpError(404, 'ImportNotFound', 'no such import')
    }
    job.calledAt = new Date().toISOString()
    if (stopped(job)) throw new XrpcHttpError(409, 'ImportStopped', job.status === 'cancelled' ? 'this import was cancelled' : `this import was given up: ${job.error ?? 'its upload stopped'}; run it again to go on (what's saved stays)`)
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
        const max = job.stream ? STREAM_JOB_MAX_BYTES : JOB_MAX_BYTES
        if (job.bytes + bytes > max) throw new XrpcHttpError(413, 'ImportTooLarge', `an import takes at most ${mbText(max)}: split it`)
        if (job.stream && job.tail && unreadBytes(job.id, job.tail.chunk) > streamWindow()) {
          // The worker is behind: the CLI waits and sends this chunk again. The job counts as alive meanwhile.
          saveImportJob(job)
          kick()
          const paused = job.pausedUntil && Date.parse(job.pausedUntil) > Date.now() ? `; paused for the PDS rate limit until ${job.pausedUntil}` : ''
          throw Object.assign(new XrpcHttpError(429, 'ImportBusy', `writing what came so far (${mbText(unreadBytes(job.id, job.tail.chunk))} waiting${paused}); send this part again in a few seconds`), { retryAfter: paused ? 30 : 3 })
        }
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
        if (job.stream) advanceTail(job, items, n)
        job.chunks++
        job.bytes += bytes
        saveImportJob(job)
        if (job.stream && hasWhole(job)) kick()
      }
    }
    if (input?.done === true && job.status === 'uploading') {
      job.status = 'queued'
      saveImportJob(job)
      host.log(`import ${job.id}: ${job.source} into ${job.agent}, ${job.chunks} chunks, ${Math.round(job.bytes / 1024)} KB queued`)
      kick()
    }
    return { job: job.id, status: job.status, chunks: job.chunks, ...(job.stream ? { stream: true } : {}) }
  }

  /**
   * ai.languid.agent.cancelImport: stop one of the caller's imports (`languid import cancel`). Its uploads go; what
   * it wrote stays. Without `job`, the caller's one import going, when there is just one.
   */
  async function cancelImport(input: Record<string, unknown> | undefined, caller: { did: string }) {
    let job: ImportJob | undefined
    if (typeof input?.job === 'string') {
      job = jobOf(input.job)
      if (!job || job.owner !== caller.did) throw new XrpcHttpError(404, 'ImportNotFound', 'no such import')
    } else {
      const going = jobs().filter((j) => j.owner === caller.did && !ended(j))
      if (!going.length) throw new XrpcHttpError(404, 'ImportNotFound', 'no import is going')
      if (going.length > 1) throw new XrpcHttpError(409, 'WhichImport', `${going.length} imports are going: ${going.map((j) => j.id).join(', ')}; say which`)
      job = going[0]
    }
    if (ended(job)) return { job: job.id, status: job.status }
    Object.assign(job, { status: 'cancelled', endedAt: new Date().toISOString() })
    delete job.pausedUntil
    saveImportJob(job)
    dropChunks(job.id)
    host.log(`import ${job.id}: cancelled by its owner`)
    return { job: job.id, status: job.status }
  }

  /**
   * ai.languid.agent.checkImport: how much of what a dry run found is already in the agent (`languid import --dry-run`).
   * `sessions` are the source's conversation ids with the messages each would bring; an imported thread with fewer
   * is partly imported (a rerun completes it). Reads only.
   */
  async function checkImport(input: Record<string, unknown> | undefined, caller: { did: string }) {
    if (!isTranscriptSource(input?.source)) throw invalid('source must be one of: chatgpt, claude-code, codex, opencode, pi, letta, letta-code, atif')
    const list = input?.sessions
    if (!Array.isArray(list) || list.length > CHECK_MAX) throw invalid(`sessions must be a list of at most ${CHECK_MAX}`)
    const h = await host.store(input?.agent, caller.did)
    const source = input.source
    const threadOf = new Map<string, string>()
    for (const t of h.threads) {
      const o = t.value.imported as ImportOrigin | undefined
      if (o?.source === source && o.session) threadOf.set(o.session, t.rkey)
    }
    const counts = new Map<string, number>()
    for (const m of h.messages ?? []) counts.set(m.value.thread, (counts.get(m.value.thread) ?? 0) + 1)
    const out = { conversations: 0, imported: 0, partial: 0, new: 0 }
    for (const x of list) {
      const id = typeof x?.id === 'string' ? x.id : undefined
      if (!id) continue
      out.conversations++
      const th = threadOf.get(id)
      if (!th) out.new++
      else if ((counts.get(th) ?? 0) < (typeof x.messages === 'number' ? x.messages : 0)) out.partial++
      else out.imported++
    }
    return out
  }

  /** ai.languid.agent.getImport: one of the caller's imports, or (no `job`) their latest ones. */
  async function getImport(input: Record<string, unknown> | undefined, caller: { did: string }) {
    if (typeof input?.job === 'string') {
      const j = jobOf(input.job)
      if (!j || j.owner !== caller.did) throw new XrpcHttpError(404, 'ImportNotFound', 'no such import')
      return shownJob(j)
    }
    return { imports: jobs().filter((j) => j.owner === caller.did).slice(-20).reverse().map(shownJob) }
  }

  return { kick, resume, stop, sweep, importTranscripts, getImport, cancelImport, checkImport }
}

/**
 * One ai.languid.agent.importRecords batch (src/letta-import.ts), written within the account's import budget
 * (src/import-budget.ts): records already there as they are are left alone (a rerun costs nothing), the rest go
 * in applyWrites transactions. Over budget, or when the PDS says to slow down, it answers 429 RateLimited with
 * Retry-After before writing anything more; the CLI waits and sends the batch again.
 */
export async function writeImportRecords(
  h: ImportStore,
  clean: { collection: string; rkey: string; value: Record<string, unknown> }[],
  o: { budget: ImportBudget; paced: boolean; withLock<T>(agent: string, fn: () => Promise<T>): Promise<T> },
): Promise<{ written: number; unchanged: number }> {
  const todo: SpaceWrite[] = []
  let unchanged = 0
  for (const w of clean) {
    // The conversion is deterministic (same source, same keys and records), so a record already there, even as a
    // stub whose body is only on the PDS, is the one this batch would write: left alone.
    if (h.historyRecord(w.collection, w.rkey)) {
      unchanged++
      continue
    }
    todo.push({ op: 'create', collection: w.collection, rkey: w.rkey, value: w.value } as SpaceWrite)
  }
  const did = h.entry.agent.did
  const busy = (ms: number) => {
    const until = new Date(Date.now() + ms)
    return Object.assign(new XrpcHttpError(429, 'RateLimited', `imports may use only part of ${h.entry.name}'s PDS write budget; paused until ${until.toISOString()}`), { retryAfter: Math.max(1, Math.ceil(ms / 1000)), pausedUntil: until.toISOString() })
  }
  let written = 0
  for (let i = 0; i < todo.length; i += APPLY_WRITES_CHUNK) {
    const batch = todo.slice(i, i + APPLY_WRITES_CHUNK)
    const points = pointsOf(batch)
    const paused = o.budget.pausedUntil(did)
    const wait = o.paced ? o.budget.waitFor(did, points) : paused ? paused - Date.now() : 0
    // What's written so far stays: the rerun of this batch finds it there and skips it.
    if (wait > 0) throw busy(wait)
    let recs: Rec<unknown>[]
    try {
      recs = await o.withLock(h.entry.name, async () => {
        try {
          const out = await h.repo.applyWrites(batch, { patienceMs: 0 })
          return batch.map((w, k) => ({ uri: out[k].uri, cid: out[k].cid ?? '', collection: w.collection, rkey: w.rkey, value: (w as { value: Record<string, unknown> }).value }))
        } catch (e) {
          // Some are there already though the store didn't know (blocks, passages): one by one, replacing.
          if (!(e instanceof XrpcError) || e.status >= 500 || rateLimited(e)) throw e
          const out: Rec<unknown>[] = []
          for (const w of batch) {
            const value = (w as { value: Record<string, unknown> }).value
            const r = await h.repo.put(w.collection, w.rkey, value)
            out.push({ uri: r.uri, cid: r.cid, collection: w.collection, rkey: w.rkey, value })
          }
          return out
        }
      })
    } catch (e) {
      if (!rateLimited(e)) throw e
      const ms = (e as XrpcError).retryAfterMs ?? 60_000
      o.budget.pause(did, ms)
      throw busy(ms)
    }
    o.budget.spend(did, points)
    h.absorbImported(recs)
    // Imported history is old: its bodies go at once rather than sit in memory until the next sweep.
    const threads = new Set(recs.map((r) => (r.value as { thread?: string }).thread ?? (r.collection === NSID.thread ? r.rkey : '')))
    h.stubIdle?.(0, (t) => !threads.has(t))
    written += batch.length
  }
  return { written, unchanged }
}
