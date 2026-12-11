// Streamed transcript imports (src/import-jobs.ts, src/import-run.ts, src/import-cli.ts): the service writes whole
// transcripts while the upload goes on and drops each chunk once read, an upload call waits (429 ImportBusy) while
// too much is unread, a restart mid-upload goes on from the saved cursor, and the CLI sends one job and waits.
// Transcripts here are not in the source's format: each is read and noted as an error, which is enough to see which
// were read and when. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { type ImportJob, loadImportJob } from '../src/import-jobs.ts'
import { uploadTranscripts, type ImportClient, type LocalTranscript } from '../src/import-cli.ts'
import { createImportRunner, type ImportStore } from '../src/import-run.ts'
import { XrpcHttpError } from '../src/xrpc-error.ts'

const ENV = ['LANGUID_HOME', 'LANGUID_IMPORT_WINDOW_MB', 'LANGUID_IMPORT_MIN_FREE_MB'] as const
let saved: Record<string, string | undefined> = {}

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-stream-'))
  delete process.env.LANGUID_IMPORT_WINDOW_MB
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
})

afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const caller = { did: 'did:plc:owner' }
const store = { entry: { name: 'fern', agent: { did: 'did:plc:fern' } } } as unknown as ImportStore

/** A runner whose worker can be held before each pass (`gate`; the first store call is the import's own). */
function runner(gate?: () => Promise<void>) {
  let calls = 0
  return createImportRunner({
    store: async () => {
      if (calls++ > 0) await gate?.()
      return store
    },
    withLock: (_a, fn) => fn(),
    log: () => undefined,
  })
}

const item = (name: string, kb = 1) => ({ transcript: name, file: `${name}.jsonl`, text: 'x'.repeat(kb * 1024) })
const chunkFiles = (job: string) => fs.readdirSync(path.join(process.env.LANGUID_HOME!, 'import-jobs', job)).filter((f) => f.startsWith('chunk-')).sort()
/** Transcripts the worker has read (each, not being in the format, is noted as an error). */
const read = (j: ImportJob | undefined) => (j?.errors ?? []).map((e) => e.transcript)

async function until(what: string, ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('a streamed job is written while it uploads: whole transcripts read, read chunks dropped, the last one waits for more', async () => {
  const r = runner()
  const a = await r.importTranscripts({ source: 'codex', stream: true, items: [item('t1'), item('t2')], chunk: 0 }, caller)
  assert.equal((a as { stream?: boolean }).stream, true)
  // t1 is whole (t2 began after it); t2 may go on in the next chunk.
  await until('t1 read', () => read(loadImportJob(a.job)).length === 1)
  assert.deepEqual(read(loadImportJob(a.job)), ['t1'])
  assert.equal(loadImportJob(a.job)!.status, 'uploading')

  // t2 goes on, then t3 begins: t2 is whole now, and chunk 0 has been read through.
  await r.importTranscripts({ job: a.job, items: [item('t2'), item('t3')], chunk: 1 }, caller)
  await until('t2 read', () => read(loadImportJob(a.job)).length === 2)
  await until('chunk 0 dropped', () => !chunkFiles(a.job).includes('chunk-000000.json'))
  assert.deepEqual(chunkFiles(a.job), ['chunk-000001.json'])
  assert.deepEqual(loadImportJob(a.job)!.cursor, { chunk: 1, item: 1 }, 'the cursor saved is past what was dropped')

  await r.importTranscripts({ job: a.job, items: [item('t3'), item('t4')], chunk: 2, done: true }, caller)
  await until('done', () => loadImportJob(a.job)!.status === 'done')
  assert.deepEqual(read(loadImportJob(a.job)), ['t1', 't2', 't3', 't4'], 'each read once, in order')
  assert.deepEqual(chunkFiles(a.job), [])
  r.stop()
})

test('an upload call waits (429 ImportBusy) while the worker is behind, and goes once it catches up', async () => {
  process.env.LANGUID_IMPORT_WINDOW_MB = String(8 / 1024)
  let open!: () => void
  let held = new Promise<void>((res) => (open = res))
  const r = runner(() => held)
  const a = await r.importTranscripts({ source: 'codex', stream: true, items: [item('t1', 6), item('t2', 6)], chunk: 0 }, caller)
  await r.importTranscripts({ job: a.job, items: [item('t3', 6)], chunk: 1 }, caller)
  // t1 and t2 (chunk 0, about 12 KB) are whole and unread, over the 8 KB window: the next part waits.
  await assert.rejects(r.importTranscripts({ job: a.job, items: [item('t4', 1)], chunk: 2 }, caller), (e: unknown) => e instanceof XrpcHttpError && e.status === 429 && e.error === 'ImportBusy')
  assert.equal(loadImportJob(a.job)!.chunks, 2, 'the refused part was not kept')
  assert.equal(loadImportJob(a.job)!.status, 'uploading', 'the job goes on')
  open()
  held = Promise.resolve()
  await until('chunk 0 read', () => !chunkFiles(a.job).includes('chunk-000000.json'))
  await r.importTranscripts({ job: a.job, items: [item('t4', 1)], chunk: 2, done: true }, caller)
  await until('done', () => loadImportJob(a.job)!.status === 'done')
  assert.deepEqual(read(loadImportJob(a.job)), ['t1', 't2', 't3', 't4'])
  r.stop()
})

test('a job without stream (an older CLI) is read only once its upload is done, and never answers 429', async () => {
  process.env.LANGUID_IMPORT_WINDOW_MB = String(1 / 1024)
  const r = runner()
  const a = await r.importTranscripts({ source: 'codex', items: [item('t1', 4), item('t2', 4)], chunk: 0 }, caller)
  assert.equal((a as { stream?: boolean }).stream, undefined)
  await r.importTranscripts({ job: a.job, items: [item('t3', 4)], chunk: 1 }, caller)
  await new Promise((res) => setTimeout(res, 50))
  assert.deepEqual(read(loadImportJob(a.job)), [])
  await r.importTranscripts({ job: a.job, done: true }, caller)
  await until('done', () => loadImportJob(a.job)!.status === 'done')
  assert.deepEqual(read(loadImportJob(a.job)), ['t1', 't2', 't3'])
  r.stop()
})

test('a restart mid-upload: the new service goes on from the saved cursor, and the upload finishes into the same job', async () => {
  const first = runner()
  const a = await first.importTranscripts({ source: 'codex', stream: true, items: [item('t1'), item('t2')], chunk: 0 }, caller)
  await first.importTranscripts({ job: a.job, items: [item('t2'), item('t3')], chunk: 1 }, caller)
  await until('t1 and t2 read', () => read(loadImportJob(a.job)).length === 2)
  first.stop()

  // The service restarts: a new runner with nothing in memory. The CLI's next call reaches it.
  const second = runner()
  second.resume()
  await second.importTranscripts({ job: a.job, items: [item('t3'), item('t4')], chunk: 2 }, caller)
  await second.importTranscripts({ job: a.job, done: true }, caller)
  await until('done', () => loadImportJob(a.job)!.status === 'done')
  assert.deepEqual(read(loadImportJob(a.job)), ['t1', 't2', 't3', 't4'])
  assert.deepEqual(chunkFiles(a.job), [])
  second.stop()
})

test('CLI: one job however big when the service streams; a busy answer is sent again; an older service still gets parts', async () => {
  const transcripts = (n: number): AsyncIterable<LocalTranscript> => ({
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < n; i++) yield { name: `t${i}`, files: [{ name: 'f', read: () => 'x'.repeat(2048) }] } as unknown as LocalTranscript
    },
  })
  const calls: Record<string, unknown>[] = []
  let busy = 2
  const streaming: ImportClient = {
    async importTranscripts(body) {
      if (body.items && busy > 0) {
        busy--
        throw new XrpcError('ai.languid.agent.importTranscripts', 429, 'ImportBusy', 'writing what came so far')
      }
      calls.push(body)
      return { job: 'j1', status: 'uploading', chunks: calls.length, stream: true }
    },
    getImport: async () => ({}) as never,
  }
  let waits = 0
  const up = await uploadTranscripts(streaming, 'codex', transcripts(20), { maxBytes: 4096, busyWaitMs: 1, busy: () => waits++ })
  assert.equal(up.done, true, 'not split, though far past maxBytes')
  assert.equal(up.transcripts, 20)
  assert.equal(calls[0].stream, true, 'the first call asks for a streamed job')
  assert.equal(waits, 2)

  const older: ImportClient = { importTranscripts: async () => ({ job: 'j2', status: 'uploading', chunks: 0 }), getImport: async () => ({}) as never }
  const part = await uploadTranscripts(older, 'codex', transcripts(20), { maxBytes: 4096 })
  assert.equal(part.done, false, 'an older service gets the import in parts')
})

test('a PDS rate limit is a wait, never a failure: the batch goes again after the asked time, or longer each time', async () => {
  const T = (s: number) => new Date(Date.UTC(2026, 0, 2, 3, 4, s)).toISOString()
  const rows = [
    { id: 'r1', message_type: 'user_message', date: T(1), content: 'Hey' },
    { id: 'r2', message_type: 'tool_call_message', date: T(2), step_id: 'st1', tool_call: { tool_call_id: 'tc1', name: 'send_message', arguments: '{"message":"Hello there."}' } },
    { id: 'r3', message_type: 'tool_return_message', date: T(3), tool_call_id: 'tc1', status: 'success', tool_return: 'Sent' },
  ]
  const text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  let refusals = 0
  const written: unknown[] = []
  const pds = {
    entry: { name: 'fern', agent: { did: 'did:plc:fern' } },
    threads: [],
    calls: [],
    historyRecord: () => undefined,
    isStubRecord: () => false,
    absorbImported: () => undefined,
    repo: {
      async applyWrites(batch: unknown[]) {
        if (refusals++ < 3) {
          const e = new XrpcError('com.atproto.space.applyWrites', 429, 'RateLimitExceeded', 'Rate Limit Exceeded')
          if (refusals === 1) e.retryAfterMs = 7000
          throw e
        }
        written.push(...batch)
        return batch.map((_, i) => ({ uri: `at://x/${i}`, cid: 'c' }))
      },
      put: async () => {
        throw new Error('not used: a rate limit must not fall back to one by one')
      },
    },
  } as unknown as ImportStore
  const waits: number[] = []
  const r = createImportRunner({ store: async () => pds, withLock: (_a, fn) => fn(), log: () => undefined, wait: async (ms) => void waits.push(ms) })
  const a = await r.importTranscripts({ source: 'letta', items: [{ transcript: 'rows.jsonl', file: 'messages.jsonl', text }], chunk: 0, done: true }, caller)
  await until('done', () => ['done', 'failed'].includes(loadImportJob(a.job)!.status))
  const j = loadImportJob(a.job)!
  assert.equal(j.status, 'done', j.error ?? '')
  assert.equal(j.restarts ?? 0, 0)
  assert.ok(written.length > 0 && j.counts.written === written.length)
  assert.equal(waits[0], 7000, 'the wait the PDS asked for')
  assert.ok(waits[1] >= 2000 && waits[2] >= 4000 && waits[2] > waits[1], `then longer each time: ${waits}`)
  r.stop()
})

test('Retry-After and RateLimit-Reset are read as waits', async () => {
  const { retryAfterOf } = await import('../src/atproto/xrpc.ts')
  const now = Date.UTC(2026, 11, 11)
  assert.equal(retryAfterOf(new Headers({ 'retry-after': '12' }), now), 12_000)
  assert.equal(retryAfterOf(new Headers({ 'retry-after': new Date(now + 5000).toUTCString() }), now), 5000)
  assert.equal(retryAfterOf(new Headers({ 'ratelimit-reset': String(now / 1000 + 30) }), now), 30_000)
  assert.equal(retryAfterOf(new Headers({ 'ratelimit-reset': '9' }), now), 9000)
  assert.equal(retryAfterOf(new Headers({ 'retry-after': '999999' }), now), 3600_000, 'at most an hour')
  assert.equal(retryAfterOf(new Headers({}), now), undefined)
})
