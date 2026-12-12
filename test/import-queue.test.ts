// How the service takes turns among imports (src/import-run.ts): a job paused for its account's write budget gives
// up its slot so other jobs run meanwhile, two imports into one paced account write the smaller first, and getImport
// says in words what a job waits for (the CLI shows it as it is). Synthetic transcripts only. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { statusLine, waitingLine, type ImportStatus } from '../src/import-cli.ts'
import { ImportBudget } from '../src/import-budget.ts'
import { loadImportJob } from '../src/import-jobs.ts'
import { createImportRunner, type ImportStore } from '../src/import-run.ts'

const ENV = ['LANGUID_HOME', 'LANGUID_IMPORT_JOBS', 'LANGUID_IMPORT_MIN_FREE_MB'] as const
let saved: Record<string, string | undefined> = {}
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-queue-'))
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
  delete process.env.LANGUID_IMPORT_JOBS
})
afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const T = (s: number) => new Date(Date.UTC(2026, 0, 2, 3, 4, s)).toISOString()
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

/** A small Claude Code session, uploaded as one transcript. */
const session = (n: number) => {
  const s = `sess-${n}`
  const text = jsonl([
    { type: 'user', uuid: `${s}-u0`, parentUuid: null, sessionId: s, timestamp: T(1), message: { role: 'user', content: `Fix test ${n}` } },
    { type: 'assistant', uuid: `${s}-a1`, parentUuid: `${s}-u0`, sessionId: s, timestamp: T(2), message: { id: `${s}-m1`, model: 'm', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
  ])
  return { transcript: `proj/${s}.jsonl`, file: `${s}.jsonl`, text }
}

/** An agent's store in memory; `hold(call)` keeps that applyWrites call waiting until the promise it returns settles. */
function memoryStore(name: string, did: string, hold?: (call: number) => Promise<void> | undefined) {
  const records = new Map<string, unknown>()
  let calls = 0
  const store = {
    entry: { name, agent: { did }, self: true as const },
    threads: [],
    calls: [],
    repo: {
      async applyWrites(writes: { collection: string; rkey: string }[]) {
        await hold?.(++calls)
        return writes.map((w) => ({ uri: `at://${did}/${w.collection}/${w.rkey}`, cid: 'c' }))
      },
      async put(collection: string, rkey: string) {
        return { uri: `at://${did}/${collection}/${rkey}`, cid: 'c' }
      },
    },
    historyRecord: (collection: string, rkey: string) => records.get(`${collection}/${rkey}`),
    isStubRecord: () => false,
    absorbImported(recs: { collection: string; rkey: string; value: unknown }[]) {
      for (const r of recs) records.set(`${r.collection}/${r.rkey}`, r)
    },
  }
  return { store: store as unknown as ImportStore, records }
}

/** A time as hhmm prints it: HH:MM today, or YYYY-MM-DD HH:MM on another day (a pause that ends after midnight). */
const WHEN = String.raw`(?:\d{4}-\d\d-\d\d )?\d\d:\d\d`

async function until(what: string, ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const owner = { did: 'did:plc:owner' }

test('a job paused for its account’s write budget gives up its slot, and says what it waits for', async () => {
  process.env.LANGUID_IMPORT_JOBS = '1'
  // fern's budget is spent for the hour; moss's is untouched.
  const budget = new ImportBudget({ limits: { hourPoints: 100, dayPoints: 10_000, share: 1 } })
  budget.spend('did:plc:fern', 100)
  const fern = memoryStore('fern', 'did:plc:fern')
  const moss = memoryStore('moss', 'did:plc:moss')
  const r = createImportRunner({ store: async (agent) => (agent === 'moss' ? moss.store : fern.store), withLock: (_a, fn) => fn(), log: () => undefined, budget })

  const a = await r.importTranscripts({ source: 'claude-code', agent: 'fern', items: [session(1)], chunk: 0, done: true }, owner)
  await until('fern paused, back in the queue', () => loadImportJob(a.job)?.status === 'queued' && !!loadImportJob(a.job)?.pausedUntil)
  const b = await r.importTranscripts({ source: 'claude-code', agent: 'moss', items: [session(2)], chunk: 0, done: true }, owner)
  await until('moss done while fern waits', () => loadImportJob(b.job)?.status === 'done')
  assert.equal(fern.records.size, 0, 'nothing written past the budget')
  assert.ok(moss.records.size > 0)

  const st = (await r.getImport({ job: a.job }, owner)) as unknown as ImportStatus
  assert.equal(st.status, 'queued')
  assert.match(st.waiting ?? '', /^imports may use only part of fern's PDS write budget/)
  assert.ok(Date.parse(st.pausedUntil!) > Date.now() + 30_000, 'paused for most of an hour')
  assert.match(waitingLine(st)!, new RegExp(String.raw` until ${WHEN}$`))
  assert.match(statusLine(st), new RegExp(String.raw`^queued \(imports may use only part of fern's PDS write budget, and it's spent for now until ${WHEN}`))
  r.stop()
})

test('two imports into one paced account: the smaller goes first, and the bigger says it is letting it', async () => {
  // The big one's first write and the small one's first write are held, so both are going at once.
  const gates: (() => void)[] = []
  const held = new Map<number, Promise<void>>()
  for (const n of [1, 2]) held.set(n, new Promise<void>((res) => gates.push(res)))
  const fern = memoryStore('fern', 'did:plc:fern', (call) => held.get(call))
  const free = new ImportBudget({ limits: { hourPoints: 1e9, dayPoints: 1e9, share: 1 } })
  const r = createImportRunner({ store: async () => fern.store, withLock: (_a, fn) => fn(), log: () => undefined, budget: free })

  const big = await r.importTranscripts({ source: 'claude-code', agent: 'fern', items: [session(1), session(2), session(3), session(4)], chunk: 0, done: true }, owner)
  await until('big writing', () => loadImportJob(big.job)?.status === 'running')
  const small = await r.importTranscripts({ source: 'claude-code', agent: 'fern', items: [session(9)], chunk: 0, done: true }, owner)
  await until('small writing', () => loadImportJob(small.job)?.status === 'running')
  // The big one's write goes through; at its next session it finds the smaller one going and lets it first.
  gates[0]()
  let said: string | undefined
  for (const end = Date.now() + 10_000; Date.now() < end && !/letting/.test(said ?? ''); await new Promise((res) => setTimeout(res, 20))) {
    said = ((await r.getImport({ job: big.job }, owner)) as unknown as ImportStatus).waiting
  }
  const st = (await r.getImport({ job: big.job }, owner)) as unknown as ImportStatus
  assert.equal(st.waiting, `letting your smaller import into fern (Claude Code, job ${small.job}) go first: they share fern's PDS write budget`)
  assert.equal(st.counts.transcripts, 1, 'the big one waits after its first session')
  gates[1]()
  await until('small done', () => loadImportJob(small.job)?.status === 'done')
  await until('big done', () => loadImportJob(big.job)?.status === 'done', 15_000)
  assert.equal(loadImportJob(big.job)!.counts.transcripts, 4)
  r.stop()
})

test('a queued job says how many imports are ahead of it; an older service’s pause still shows', async () => {
  process.env.LANGUID_IMPORT_JOBS = '1'
  let release: () => void = () => undefined
  const gate = new Promise<void>((res) => (release = res))
  const fern = memoryStore('fern', 'did:plc:fern', (call) => (call === 1 ? gate : undefined))
  const moss = memoryStore('moss', 'did:plc:moss')
  const free = new ImportBudget({ limits: { hourPoints: 1e9, dayPoints: 1e9, share: 1 } })
  const r = createImportRunner({ store: async (agent) => (agent === 'moss' ? moss.store : fern.store), withLock: (_a, fn) => fn(), log: () => undefined, budget: free })
  const a = await r.importTranscripts({ source: 'claude-code', agent: 'fern', items: [session(1)], chunk: 0, done: true }, owner)
  await until('a writing', () => loadImportJob(a.job)?.status === 'running')
  const b = await r.importTranscripts({ source: 'claude-code', agent: 'moss', items: [session(2)], chunk: 0, done: true }, owner)
  const st = (await r.getImport({ job: b.job }, owner)) as unknown as ImportStatus
  assert.equal(st.waiting, 'queued behind 1 other import on Languid')
  release()
  await until('both done', () => loadImportJob(a.job)?.status === 'done' && loadImportJob(b.job)?.status === 'done')
  assert.equal(((await r.getImport({ job: b.job }, owner)) as unknown as ImportStatus).waiting, undefined)
  r.stop()

  const old = { id: 'x', status: 'running', source: 'codex', agent: 'fern', chunks: 1, bytes: 1, counts: {}, skipped: {}, errors: [], pausedUntil: new Date(Date.now() + 3600_000).toISOString() } as ImportStatus
  assert.match(waitingLine(old)!, new RegExp(String.raw`^paused for the PDS rate limit until ${WHEN}$`))
})
