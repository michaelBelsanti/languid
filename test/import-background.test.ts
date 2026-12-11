// Imports from this computer, in the terminal or on the runner (src/import-background.ts): the same routine writes
// the same thing either way; with a runner the CLI's request is done in the background and followed; an import a
// runner was doing when it stopped goes on (its half-done upload cancelled on the service); a passing error waits
// and tries again; a cancelled one stays cancelled; the trays show each going import's line. The service here is
// the real import runner (src/import-run.ts) on an agent store in memory. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { cancelLocalImport, followImport, importRunner, importWorker, listLocalImports, loadLocalImport, localStatusLine, queueImport, runImport, type ImportSpec } from '../src/import-background.ts'
import { ImportBudget } from '../src/import-budget.ts'
import type { ImportClient, ImportStatus } from '../src/import-cli.ts'
import { loadImportJob, saveImportJob, newImportJob } from '../src/import-jobs.ts'
import { createImportRunner, type ImportStore } from '../src/import-run.ts'
import { importLines } from '../src/tray.ts'

const ENV = ['LANGUID_HOME', 'LANGUID_IMPORT_MIN_FREE_MB'] as const
let saved: Record<string, string | undefined> = {}
let src = ''
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-bg-'))
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
  // Claude Code's folder of projects, with two sessions.
  src = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-bg-src-'))
  fs.mkdirSync(path.join(src, 'proj'))
  for (const n of [1, 2]) fs.writeFileSync(path.join(src, 'proj', `sess-${n}.jsonl`), session(n))
})
afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  fs.rmSync(src, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const T = (s: number) => new Date(Date.UTC(2026, 0, 2, 3, 4, s)).toISOString()
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
function session(n: number) {
  const s = `sess-${n}`
  return jsonl([
    { type: 'user', uuid: `${s}-u0`, parentUuid: null, sessionId: s, timestamp: T(1), message: { role: 'user', content: `Fix test ${n}` } },
    { type: 'assistant', uuid: `${s}-a1`, parentUuid: `${s}-u0`, sessionId: s, timestamp: T(2), message: { id: `${s}-m1`, model: 'm', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
  ])
}

const owner = { did: 'did:plc:owner' }

/** The service's import methods on an agent in memory, as a client would call them. */
function service() {
  const records = new Map<string, unknown>()
  const store = {
    entry: { name: 'fern', agent: { did: 'did:plc:fern' } },
    threads: [],
    calls: [],
    repo: {
      async applyWrites(writes: { collection: string; rkey: string }[]) {
        return writes.map((w) => ({ uri: `at://did:plc:fern/${w.collection}/${w.rkey}`, cid: 'c' }))
      },
      async put(collection: string, rkey: string) {
        return { uri: `at://did:plc:fern/${collection}/${rkey}`, cid: 'c' }
      },
    },
    historyRecord: (collection: string, rkey: string) => records.get(`${collection}/${rkey}`),
    isStubRecord: () => false,
    absorbImported(recs: { collection: string; rkey: string }[]) {
      for (const r of recs) records.set(`${r.collection}/${r.rkey}`, r)
    },
  } as unknown as ImportStore
  const budget = new ImportBudget({ limits: { hourPoints: 1e9, dayPoints: 1e9, share: 1 } })
  const r = createImportRunner({ store: async () => store, withLock: (_a, fn) => fn(), log: () => undefined, budget })
  const client = {
    importTranscripts: (body: Record<string, unknown>) => r.importTranscripts({ agent: 'fern', ...body }, owner),
    getImport: async (job: string) => (await r.getImport({ job }, owner)) as unknown as ImportStatus,
    cancelImport: (job?: string) => r.cancelImport(job ? { job } : {}, owner),
  }
  return { r, client, records }
}

const spec = (): ImportSpec => ({ source: 'claude-code', where: src, agent: 'fern', handle: 'fern.test', filters: {} })
const lines = () => {
  const out: string[] = []
  return { out, ui: { step: () => undefined, line: (t: string) => void out.push(t) } }
}

async function until(what: string, ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('without a runner: the import runs here, as before, and a rerun finds its messages there', async () => {
  assert.equal(importRunner(), undefined, 'no runner for this home')
  const s = service()
  const a = lines()
  assert.deepEqual(await runImport(s.client, spec(), a.ui), { ok: true })
  assert.match(a.out[0], /^Importing 2 Claude Code files into fern\.test's private history$/)
  assert.match(a.out[1], /^fern\.test has 2 conversations: 4 messages, 0 tool calls, from 2 files; 6 records saved, 0 already there/)
  const b = lines()
  await runImport(s.client, spec(), b.ui)
  // Messages already there are left alone; only the threads take the new run's provenance.
  assert.match(b.out[1], /; 2 records saved, 4 already there/)
  s.r.stop()
})

test('with a runner: the request is done in the background and followed to its end; the tray shows it while it goes', async () => {
  const s = service()
  const stop = new AbortController()
  const worker = importWorker({ client: () => s.client, log: () => undefined, signal: stop.signal, pollMs: 20 })
  await until('the runner’s heartbeat', () => importRunner()?.pid === process.pid)
  const req = queueImport({ ...spec(), where: path.relative(process.cwd(), src) })
  assert.equal(req.where, src, 'the folder is kept absolute')
  assert.deepEqual(importLines(process.env.LANGUID_HOME!), ['Importing Claude Code into fern.test: waiting for the runner'])
  const shown = lines()
  const end = await followImport(req.id, shown.ui, { pollMs: 10 })
  assert.equal(end?.status, 'done')
  assert.match(shown.out.join('\n'), /fern\.test has 2 conversations/)
  assert.equal(end!.jobs.length, 1, 'one job on the service')
  assert.equal(loadImportJob(end!.jobs[0])?.status, 'done')
  assert.equal(s.records.size, 6)
  assert.deepEqual(importLines(process.env.LANGUID_HOME!), [], 'nothing going')
  assert.match(localStatusLine(end!), /^done \(\d\d:\d\d\): fern\.test has 2 conversations/)
  stop.abort()
  await worker
  assert.equal(importRunner(), undefined, 'its heartbeat goes with it')
  s.r.stop()
})

test('an import a runner was doing when it stopped goes on: its half-done upload is cancelled on the service', async () => {
  const s = service()
  // The service's job, left uploading by a runner that's gone.
  const old = newImportJob({ id: 'oldjob', owner: owner.did, agent: 'fern', source: 'claude-code' })
  saveImportJob(old)
  const req = queueImport(spec())
  fs.writeFileSync(path.join(process.env.LANGUID_HOME!, 'imports', `${req.id}.json`), JSON.stringify({ ...req, status: 'running', pid: 2 ** 22 + 12345, jobs: ['oldjob'], lines: ['Importing 2 files'] }))
  const stop = new AbortController()
  const worker = importWorker({ client: () => s.client, log: () => undefined, signal: stop.signal, pollMs: 20 })
  await until('done', () => loadLocalImport(req.id)?.status === 'done')
  assert.equal(loadImportJob('oldjob')?.status, 'cancelled')
  const r = loadLocalImport(req.id)!
  assert.equal(r.jobs.length, 2)
  assert.equal(r.attempts, 1)
  assert.equal(s.records.size, 6)
  stop.abort()
  await worker
  s.r.stop()
})

test('a passing error waits and tries again; an import cancelled before the runner takes it stays cancelled', async () => {
  const s = service()
  let fail = true
  const flaky: ImportClient & { cancelImport(job?: string): Promise<unknown> } = {
    ...s.client,
    // The network away when it asks for the service's rules (asked once per try, never retried inside it).
    importRules: async () => {
      if (fail) {
        fail = false
        throw new TypeError('fetch failed')
      }
      return {}
    },
  }
  const gone = queueImport(spec())
  assert.equal((await cancelLocalImport(gone.id, () => s.client))?.status, 'cancelled')
  const req = queueImport(spec())
  const stop = new AbortController()
  const worker = importWorker({ client: () => flaky, log: () => undefined, signal: stop.signal, pollMs: 20 })
  await until('waiting to try again', () => !!loadLocalImport(req.id)?.retryAt)
  const waiting = loadLocalImport(req.id)!
  assert.equal(waiting.status, 'queued')
  assert.match(localStatusLine(waiting), /^waiting to try again at \d\d:\d\d \(fetch failed\)$/)
  assert.match(importLines(process.env.LANGUID_HOME!)[0], /fetch failed; trying again at/)
  // Its time comes.
  fs.writeFileSync(path.join(process.env.LANGUID_HOME!, 'imports', `${req.id}.json`), JSON.stringify({ ...waiting, retryAt: new Date(Date.now() - 1000).toISOString() }))
  await until('done', () => loadLocalImport(req.id)?.status === 'done')
  assert.equal(loadLocalImport(req.id)!.attempts, 2)
  assert.equal(loadLocalImport(gone.id)!.status, 'cancelled', 'never taken')
  assert.equal(listLocalImports().length, 2)
  stop.abort()
  await worker
  s.r.stop()
})
