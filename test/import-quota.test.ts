// What transcript imports may keep on the service's volume (src/import-jobs.ts importLimits, src/import-run.ts):
// quotas on the uploaded files as they sit on disk, per owner and in all, the volume's free room, and the sweep
// that drops uploads nobody finished. The request body cap is in test/transcript-import.test.ts (it needs the service).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { describeError } from '../src/cli-errors.ts'
import { addChunk, importLimits, KEEP_MS, listImportJobs, loadImportJob, newImportJob, saveImportJob, stagedBytes, STALE_UPLOAD_MS, sweepImports } from '../src/import-jobs.ts'
import { createImportRunner, type ImportStore } from '../src/import-run.ts'
import { XrpcHttpError } from '../src/xrpc-error.ts'

const ENV = ['LANGUID_HOME', 'LANGUID_IMPORT_REQUEST_MB', 'LANGUID_IMPORT_OWNER_MB', 'LANGUID_IMPORT_TOTAL_MB', 'LANGUID_IMPORT_MIN_FREE_MB'] as const
let saved: Record<string, string | undefined> = {}

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-quota-'))
  for (const k of ENV.slice(1)) delete process.env[k]
  // The test machine's disk is not what's tested here (its own test below).
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
})

afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const runner = () => {
  const store = { entry: { name: 'fern', agent: { did: 'did:plc:fern' } } } as unknown as ImportStore
  const r = createImportRunner({ store: async () => store, withLock: (_a, fn) => fn(), log: () => undefined })
  return r
}
const items = (kb: number, name = 't') => [{ transcript: name, file: `${name}.jsonl`, text: 'x'.repeat(kb * 1024) }]
const refused = (code: string) => (e: unknown) => e instanceof XrpcHttpError && e.status === 413 && e.error === code

test('limits: defaults well under the 1 GB volume, each set in MB by env', () => {
  delete process.env.LANGUID_IMPORT_MIN_FREE_MB
  const MB = 1024 * 1024
  assert.deepEqual(importLimits(), { request: 16 * MB, owner: 1024 * MB, total: 2048 * MB, minFree: 512 * MB })
  process.env.LANGUID_IMPORT_OWNER_MB = '0.5'
  process.env.LANGUID_IMPORT_TOTAL_MB = 'lots'
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
  const l = importLimits()
  assert.equal(l.owner, MB / 2)
  assert.equal(l.total, 2048 * MB, 'a value that is not a number keeps the default')
  assert.equal(l.minFree, 0)
})

test('per-owner quota: counted as bytes on disk across the owner\'s imports; a refused upload is failed and its files go', async () => {
  process.env.LANGUID_IMPORT_OWNER_MB = String(20 / 1024)
  const r = runner()
  const caller = { did: 'did:plc:owner' }
  const a = await r.importTranscripts({ source: 'codex', items: items(8), chunk: 0 }, caller)
  // JSON escaping counts: 3 KB of quotes is about 6 KB on disk.
  const b = await r.importTranscripts({ source: 'codex' }, caller)
  await assert.rejects(r.importTranscripts({ job: b.job, items: [{ transcript: 't', file: 'f', text: '"'.repeat(7 * 1024) }], chunk: 0 }, caller), refused('ImportTooLarge'))
  const failed = loadImportJob(b.job)!
  assert.equal(failed.status, 'failed')
  assert.match(failed.error ?? '', /^That import is too big: the service keeps at most .* of your uploads at a time/)
  // The first job is untouched; another account has its own room.
  assert.equal(loadImportJob(a.job)!.status, 'uploading')
  const staged = stagedBytes()
  assert.ok(staged.byOwner.get(caller.did)! > 8 * 1024 && staged.byOwner.get(caller.did)! < 9 * 1024, `${staged.byOwner.get(caller.did)}`)
  await r.importTranscripts({ source: 'codex', items: items(8), chunk: 0 }, { did: 'did:plc:other' })
  // Within the job too: one more 8 KB chunk is fine, a third is over.
  await r.importTranscripts({ job: a.job, items: items(8), chunk: 1 }, caller)
  await assert.rejects(r.importTranscripts({ job: a.job, items: items(8), chunk: 2 }, caller), refused('ImportTooLarge'))
  assert.equal(stagedBytes().byOwner.get(caller.did) ?? 0, 0, 'a refused import keeps nothing')
})

test('service-wide quota: every owner\'s uploads together; a new import is refused while it is full', async () => {
  process.env.LANGUID_IMPORT_TOTAL_MB = String(20 / 1024)
  const r = runner()
  await r.importTranscripts({ source: 'codex', items: items(12), chunk: 0 }, { did: 'did:plc:a' })
  const b = await r.importTranscripts({ source: 'codex', items: items(6), chunk: 0 }, { did: 'did:plc:b' })
  await assert.rejects(r.importTranscripts({ job: b.job, items: items(6), chunk: 1 }, { did: 'did:plc:b' }), refused('ImportSpaceFull'))
  assert.equal(loadImportJob(b.job)!.status, 'failed')
  await r.importTranscripts({ source: 'codex', items: items(7), chunk: 0 }, { did: 'did:plc:c' })
  // Now at 19 of 20 KB: a new import can start, but its first chunk has no room.
  await assert.rejects(r.importTranscripts({ source: 'codex', items: items(2), chunk: 0 }, { did: 'did:plc:d' }), refused('ImportSpaceFull'))
  process.env.LANGUID_IMPORT_TOTAL_MB = String(19 / 1024)
  await assert.rejects(r.importTranscripts({ source: 'codex' }, { did: 'did:plc:e' }), refused('ImportSpaceFull'))
  assert.equal(listImportJobs().filter((j) => j.owner === 'did:plc:e').length, 0, 'no job is made when there is no room')
})

test('the volume\'s free room: an upload that would leave less than the floor is refused', async () => {
  process.env.LANGUID_IMPORT_MIN_FREE_MB = String(1024 * 1024 * 1024)
  const r = runner()
  await assert.rejects(r.importTranscripts({ source: 'codex', items: items(1), chunk: 0 }, { did: 'did:plc:a' }), refused('ImportSpaceFull'))
})

test('sweep: an upload nobody finished is abandoned and its files go; uploads going, queued jobs and recent results stay', async () => {
  const at = Date.now()
  const old = new Date(at - STALE_UPLOAD_MS - 60_000).toISOString()
  const mk = (id: string, status: 'uploading' | 'queued' | 'done', updatedAt: string) => {
    const j = { ...newImportJob({ id, owner: 'did:plc:o', agent: 'fern', source: 'codex' }), status }
    saveImportJob(j)
    addChunk(j, items(4), 0)
    // saveImportJob stamps now: set the age by hand.
    const file = path.join(process.env.LANGUID_HOME!, 'import-jobs', id, 'job.json')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), updatedAt }))
  }
  mk('given-up', 'uploading', old)
  mk('going', 'uploading', new Date(at - 60_000).toISOString())
  mk('queued', 'queued', old)
  mk('done', 'done', old)
  assert.equal(sweepImports(at), 1)
  // Its record stays, marked, so languid import status says what happened; its uploads are gone.
  assert.equal(loadImportJob('given-up')?.status, 'abandoned')
  assert.match(loadImportJob('given-up')?.error ?? '', /no upload for 60 minutes/)
  assert.ok(!fs.readdirSync(path.join(process.env.LANGUID_HOME!, 'import-jobs', 'given-up')).some((f) => f.startsWith('chunk-')))
  assert.equal(stagedBytes().total, fs.statSync(path.join(process.env.LANGUID_HOME!, 'import-jobs', 'going', 'chunk-000000.json')).size * 3)
  // The runner sweeps before each new import too: a given-up upload doesn't hold an owner's room or count as going.
  mk('given-up-2', 'uploading', old)
  await runner().importTranscripts({ source: 'codex' }, { did: 'did:plc:o2' })
  assert.equal(loadImportJob('given-up-2')?.status, 'abandoned')
  // Ended jobs go after KEEP_MS.
  assert.equal(sweepImports(at + KEEP_MS + 3600_000) >= 2, true)
  assert.equal(loadImportJob('given-up'), undefined)
})

test('cancel: the owner stops an import; its uploads go, further parts are refused, other owners can\'t', async () => {
  const r = runner()
  const owner = { did: 'did:plc:o3' }
  const a = await r.importTranscripts({ source: 'codex', stream: true, items: items(2), chunk: 0 }, owner)
  await assert.rejects(r.cancelImport({ job: a.job }, { did: 'did:plc:someone' }), /no such import/)
  assert.deepEqual(await r.cancelImport({}, owner), { job: a.job, status: 'cancelled' })
  assert.equal(loadImportJob(a.job)?.status, 'cancelled')
  assert.ok(!fs.readdirSync(path.join(process.env.LANGUID_HOME!, 'import-jobs', a.job)).some((f) => f.startsWith('chunk-')))
  await assert.rejects(r.importTranscripts({ job: a.job, items: items(1), chunk: 1 }, owner), /was cancelled/)
  // Again: it already ended. And with nothing going, there's nothing to cancel.
  assert.deepEqual(await r.cancelImport({ job: a.job }, owner), { job: a.job, status: 'cancelled' })
  await assert.rejects(r.cancelImport({}, owner), /no import is going/)
})

test('CLI: a refused import shows the service\'s own words', () => {
  const msg = 'That import is too big: the limit is 16 MB a request.'
  assert.equal(describeError(new XrpcError('ai.languid.agent.importTranscripts', 413, 'PayloadTooLarge', msg)), msg)
  const full = 'The service has no room for more imports right now. Try again later.'
  assert.equal(describeError(new XrpcError('ai.languid.agent.importTranscripts', 413, 'ImportSpaceFull', full)), full)
})
