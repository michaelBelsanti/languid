// Opt-in sync of a tool's new conversations (src/import-sync.ts, src/import-background.ts): turning one on or off,
// and a computer's sync rounds: each imports what changed since the last round got to and has been quiet since, so
// a conversation still going waits for the next round and nothing is imported twice; a round with nothing new leaves
// nothing behind; the trays show the syncs that are on. The service here is the real import runner on an agent in
// memory. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, beforeEach, test } from 'node:test'

// Claude Code's folder, where a sync looks (src/import-cli.ts DEFAULT_PATHS reads it once, on import).
const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-sync-claude-'))
process.env.CLAUDE_CONFIG_DIR = claude
after(() => fs.rmSync(claude, { recursive: true, force: true }))
const { importWorker, listLocalImports, readSyncState, syncRound } = await import('../src/import-background.ts')
const { ImportBudget } = await import('../src/import-budget.ts')
const { createImportRunner } = await import('../src/import-run.ts')
const { syncText, withSync } = await import('../src/import-sync.ts')
const { importLines } = await import('../src/tray.ts')
type ImportStore = import('../src/import-run.ts').ImportStore
type ImportStatus = import('../src/import-cli.ts').ImportStatus

const ENV = ['LANGUID_HOME', 'LANGUID_IMPORT_MIN_FREE_MB'] as const
let saved: Record<string, string | undefined> = {}
const proj = path.join(claude, 'projects', 'proj')
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-sync-'))
  process.env.LANGUID_IMPORT_MIN_FREE_MB = '0'
  fs.rmSync(path.join(claude, 'projects'), { recursive: true, force: true })
  fs.mkdirSync(proj, { recursive: true })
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
/** A Claude Code session file, last changed at `at` (ms). */
function session(n: number, at: number) {
  const s = `sess-${n}`
  const p = path.join(proj, `${s}.jsonl`)
  fs.writeFileSync(p, jsonl([
    { type: 'user', uuid: `${s}-u0`, parentUuid: null, sessionId: s, timestamp: T(1), message: { role: 'user', content: `Fix test ${n}` } },
    { type: 'assistant', uuid: `${s}-a1`, parentUuid: `${s}-u0`, sessionId: s, timestamp: T(2), message: { id: `${s}-m1`, model: 'm', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
  ]))
  fs.utimesSync(p, at / 1000, at / 1000)
}

const owner = { did: 'did:plc:owner' }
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

async function until(what: string, ok: () => boolean, ms = 15_000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('a sync is turned on once per tool, keeps when it began, and goes off', () => {
  const at = new Date('2026-12-11T06:00:00Z')
  const on = withSync([], 'claude-code', true, at)
  assert.deepEqual(on, [{ source: 'claude-code', since: '2026-12-11T06:00:00.000Z' }])
  assert.equal(withSync(on, 'claude-code', true, new Date()), on, 'on again changes nothing')
  assert.deepEqual(withSync([...on, { source: 'hermes', since: 'x' }], 'claude-code', false), [{ source: 'hermes', since: 'x' }])
  assert.throws(() => withSync([], 'notatool', true), /no such tool/)
  assert.equal(syncText(on[0], 'cameron.stream'), 'Claude Code into cameron.stream: new conversations import as they finish')
})

test('sync rounds import what finished since the last round, leave what is still going for the next, and never twice', async () => {
  const s = service()
  const t0 = Date.now()
  const MIN = 60_000
  // On since an hour ago: one session finished 30 minutes ago, one changed a minute ago (still going), one from
  // before the sync was on (an import of its own brings that).
  session(1, t0 - 30 * MIN)
  session(2, t0 - 1 * MIN)
  session(3, t0 - 120 * MIN)
  const syncs = [{ agent: 'fern', handle: 'fern.test', source: 'claude-code', since: new Date(t0 - 60 * MIN).toISOString(), text: 'Claude Code into fern.test: new conversations import as they finish' }]
  const host = { client: () => s.client, log: () => undefined, syncs: async () => ({ syncs }), quietMs: 10 * MIN }
  const stop = new AbortController()
  const worker = importWorker({ client: host.client, log: host.log, signal: stop.signal, pollMs: 20 })

  assert.equal(await syncRound(host, t0), 1)
  assert.equal(await syncRound(host, t0), 0, 'one round at a time for each sync')
  assert.deepEqual(importLines(process.env.LANGUID_HOME!, t0).slice(0, 1), ['Sync: Claude Code into fern.test: new conversations import as they finish'])
  await until('the first round', () => listLocalImports().every((r) => r.status === 'done'))
  const first = listLocalImports()
  assert.equal(first.length, 1)
  assert.match(first[0].lines.join('\n'), /fern\.test has 1 conversation:/, 'only the finished one')
  assert.equal(readSyncState().rounds['fern/claude-code'].until, t0 - 10 * MIN)

  // Twenty minutes on, the one that was going has finished: the next round brings it, and only it.
  assert.equal(await syncRound(host, t0 + 20 * MIN), 1)
  await until('the second round', () => listLocalImports().every((r) => r.status === 'done') && listLocalImports().length === 2)
  const second = listLocalImports()[1]
  assert.match(second.lines.join('\n'), /fern\.test has 1 conversation:/)
  assert.equal(s.records.size, 6, 'two conversations, each once; the one from before the sync not at all')

  // Nothing new: the round leaves no import behind.
  assert.equal(await syncRound(host, t0 + 40 * MIN), 1)
  await until('the empty round', () => readSyncState().rounds['fern/claude-code'].until === t0 + 30 * MIN)
  await until('its file gone', () => listLocalImports().length === 2)

  // Turned off: no rounds, and its place is forgotten.
  syncs.length = 0
  assert.equal(await syncRound(host, t0 + 60 * MIN), 0)
  assert.deepEqual(readSyncState().rounds, {})
  assert.deepEqual(importLines(process.env.LANGUID_HOME!, t0 + 60 * MIN), [])
  stop.abort()
  await worker
  s.r.stop()
})
