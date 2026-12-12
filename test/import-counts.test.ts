// What an import says it brought (src/import/write.ts tallySession): the CLI's dry run and the service's worker count
// the same fixtures the same way, a restart in the middle of a transcript doesn't count it twice, a session's thread
// is the first record it writes, titles skip harness envelopes, attachments and local paths, and checkImport says
// how much is there already. Synthetic transcripts only. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { dryRunTranscripts, hhmm, statusLine, type ImportStatus, type LocalTranscript } from '../src/import-cli.ts'
import { loadImportJob, saveImportJob, sweepImports } from '../src/import-jobs.ts'
import { createImportRunner, type ImportStore } from '../src/import-run.ts'
import { STRIP_RULES, checkRules } from '../src/import/strip.ts'
import { cleanTitle, titleFrom, titleText, type TranscriptSource } from '../src/import/types.ts'
import { sessionWrites } from '../src/import/write.ts'
import { parseTranscript } from '../src/import/index.ts'
import { NSID } from '../src/records.ts'
import { localTranscripts } from '../src/import-cli.ts'
import { hermesHome } from './fixtures/hermes.ts'
import type { ImportBudget } from '../src/import-budget.ts'

let saved: string | undefined
beforeEach(() => {
  saved = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-counts-'))
})
afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  if (saved === undefined) delete process.env.LANGUID_HOME
  else process.env.LANGUID_HOME = saved
})

/** A time as hhmm prints it: HH:MM today, or YYYY-MM-DD HH:MM on another day (a pause that ends after midnight). */
const WHEN = String.raw`(?:\d{4}-\d\d-\d\d )?\d\d:\d\d`
const T = (s: number) => new Date(Date.UTC(2026, 0, 2, 3, 4, s)).toISOString()
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

/** A Claude Code session with a subagent, an envelope as its first message, log lines the strip rules drop, and no title line. */
function claudeSession(n: number) {
  const s = `sess-${n}`
  const main = jsonl([
    { type: 'api-request-blob', blob: 'x'.repeat(2000) },
    { type: 'user', uuid: `${s}-u0`, parentUuid: null, sessionId: s, timestamp: T(1), message: { role: 'user', content: `<wake reason="mention" current-time="${T(1)}"><project id="p"><message id="m">Fix test ${n}</message></project></wake>` } },
    { type: 'assistant', uuid: `${s}-a1`, parentUuid: `${s}-u0`, sessionId: s, timestamp: T(2), message: { id: `${s}-m1`, model: 'model-b', role: 'assistant', content: [{ type: 'tool_use', id: `${s}-t1`, name: 'Task', input: { prompt: 'look' } }] } },
    { type: 'user', uuid: `${s}-u1`, parentUuid: `${s}-a1`, sessionId: s, timestamp: T(4), toolUseResult: { agentId: `sub${n}`, stdout: 'y'.repeat(3000) }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `${s}-t1`, content: 'found' }] } },
    { type: 'assistant', uuid: `${s}-a2`, parentUuid: `${s}-u1`, sessionId: s, timestamp: T(5), message: { id: `${s}-m2`, model: 'model-b', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    { type: 'queue-operation', operation: 'enqueue', content: 'z' },
  ])
  const sub = jsonl([
    { type: 'user', uuid: `${s}-s1`, parentUuid: null, isSidechain: true, agentId: `sub${n}`, sessionId: s, timestamp: T(3), message: { role: 'user', content: 'look' } },
    { type: 'assistant', uuid: `${s}-s2`, parentUuid: `${s}-s1`, isSidechain: true, agentId: `sub${n}`, sessionId: s, timestamp: T(3), message: { id: `${s}-ms`, model: 'model-c', role: 'assistant', content: [{ type: 'text', text: 'found' }] } },
  ])
  return { name: `proj/${s}.jsonl`, files: { [`${s}.jsonl`]: main, [`subagents/agent-sub${n}.jsonl`]: sub } }
}

const local = (list: { name: string; files: Record<string, string> }[]): AsyncIterable<LocalTranscript> => (async function* () {
  for (const t of list) yield { name: t.name, files: Object.entries(t.files).map(([name, text]) => ({ name, read: () => text })) }
})()

/** An agent's store in memory: what the worker wrote, and an applyWrites that can be held (`hold`) to stand for a restart. */
function memoryStore(hold?: (call: number) => boolean) {
  const records = new Map<string, { collection: string; rkey: string; value: Record<string, unknown> }>()
  let calls = 0
  const store = {
    entry: { name: 'fern', agent: { did: 'did:plc:fern' }, self: true as const },
    threads: [] as { rkey: string; value: Record<string, unknown> }[],
    calls: [] as { rkey: string; value: Record<string, unknown> }[],
    messages: [] as { rkey: string; value: { thread: string } }[],
    repo: {
      async applyWrites(writes: { collection: string; rkey: string; value: Record<string, unknown> }[]) {
        if (hold?.(++calls)) await new Promise(() => undefined)
        return writes.map((w) => ({ uri: `at://did:plc:fern/${w.collection}/${w.rkey}`, cid: 'c' }))
      },
      async put(collection: string, rkey: string) {
        return { uri: `at://did:plc:fern/${collection}/${rkey}`, cid: 'c' }
      },
    },
    historyRecord: (collection: string, rkey: string) => records.get(`${collection}/${rkey}`),
    isStubRecord: () => false,
    absorbImported(recs: { collection: string; rkey: string; value: Record<string, unknown> }[]) {
      for (const r of recs) {
        const { $type: _t, ...value } = r.value
        records.set(`${r.collection}/${r.rkey}`, { ...r, value })
        if (r.collection === NSID.thread) store.threads.push({ rkey: r.rkey, value })
        if (r.collection === NSID.toolCall) store.calls.push({ rkey: r.rkey, value })
        if (r.collection === NSID.message) store.messages.push({ rkey: r.rkey, value: value as { thread: string } })
      }
    },
  }
  return { store, records, order: () => [...records.values()] }
}

const freeBudget = { waitFor: () => 0, pausedUntil: () => undefined, pause: () => undefined, spend: () => undefined } as unknown as ImportBudget

function runner(store: unknown, budget = freeBudget) {
  return createImportRunner({ store: async () => store as ImportStore, withLock: (_a, fn) => fn(), log: () => undefined, budget })
}

async function until(what: string, ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const caller = { did: 'did:plc:owner' }
const COUNTED = ['sessions', 'threads', 'subagents', 'messages', 'calls', 'results', 'summaries', 'records'] as const
const pick = (c: Record<string, number>) => Object.fromEntries(COUNTED.map((k) => [k, c[k]]))

test('the dry run and the service count the same, across a restart in the middle of a transcript', async () => {
  const rules = checkRules(JSON.parse(JSON.stringify(STRIP_RULES['claude-code'])))!
  const list = [claudeSession(1), claudeSession(2), claudeSession(3)]
  const dry = await dryRunTranscripts('claude-code', local(list), undefined, rules)
  assert.deepEqual(pick(dry as unknown as Record<string, number>), { sessions: 6, threads: 3, subagents: 3, messages: 15, calls: 3, results: 3, summaries: 0, records: 27 })
  assert.equal(dry.transcripts, 3)

  // The service: the same files, stripped as the CLI sends them. The first service stops on its third write (inside
  // the second transcript), and a new one goes on from the saved cursor.
  const { stripText } = await import('../src/import/strip.ts')
  const items = list.flatMap((t) => Object.entries(t.files).map(([file, text]) => ({ transcript: t.name, file, text: stripText(file, text, rules) })))
  const mem = memoryStore((n) => n === 3)
  // Before that write, a short wait for the write budget: the job is saved mid-transcript, as a paced import's is.
  let asked = 0
  const first = runner(mem.store, { ...freeBudget, waitFor: () => (++asked === 3 ? 20 : 0) } as unknown as ImportBudget)
  const a = await first.importTranscripts({ source: 'claude-code', items, chunk: 0, done: true }, caller)
  await until('the hold, inside the second transcript', () => mem.records.size >= 9)
  first.stop()
  // A restart: a new service with nothing in memory finds the job running on disk, queues it again and goes on from
  // its saved cursor. The agent's records stay (the PDS kept them), so what was written comes back as already there.
  const again = runner({ ...mem.store, repo: { ...mem.store.repo, applyWrites: async (w: { collection: string; rkey: string }[]) => w.map((x) => ({ uri: `at://x/${x.collection}/${x.rkey}`, cid: 'c' })) } })
  again.resume()
  await until('done', () => loadImportJob(a.job)?.status === 'done', 30_000)
  const job = loadImportJob(a.job)!
  assert.deepEqual(pick(job.counts as unknown as Record<string, number>), pick(dry as unknown as Record<string, number>), 'counted once, as the dry run counts')
  assert.equal(job.counts.transcripts, dry.transcripts)
  assert.equal(job.counts.written + job.counts.unchanged, job.counts.records, 'every record saved or already there, once')
  assert.equal(mem.records.size, dry.records)
  assert.deepEqual(job.skipped, dry.skipped)
  again.stop()
})

test('hermes: the dry run and the service count the same, the subagent sits in its parent, and a rerun writes nothing', async () => {
  const dir = await hermesHome(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-hermes-counts-')))
  try {
    const rules = checkRules(JSON.parse(JSON.stringify(STRIP_RULES.hermes)))!
    const dry = await dryRunTranscripts('hermes', localTranscripts('hermes', dir, {}), undefined, rules)
    assert.deepEqual(pick(dry as unknown as Record<string, number>), { sessions: 3, threads: 2, subagents: 1, messages: 9, calls: 2, results: 2, summaries: 1, records: 17 })
    const { stripText } = await import('../src/import/strip.ts')
    const items: { transcript: string; file: string; text: string }[] = []
    for await (const t of localTranscripts('hermes', dir, {})) for (const f of t.files) items.push({ transcript: t.name, file: f.name, text: stripText(f.name, String(await f.read()), rules) })
    const mem = memoryStore()
    const r = runner(mem.store)
    const a = await r.importTranscripts({ source: 'hermes', items, chunk: 0, done: true }, caller)
    await until('done', () => loadImportJob(a.job)?.status === 'done')
    const job = loadImportJob(a.job)!
    assert.deepEqual(pick(job.counts as unknown as Record<string, number>), pick(dry as unknown as Record<string, number>))
    assert.deepEqual(job.skipped, dry.skipped)
    assert.equal(mem.records.size, dry.records)
    const child = mem.store.threads.find((t) => (t.value.imported as { session?: string }).session === '20260102_030406_bb22')!
    const call = mem.store.calls.find((c) => c.value.callId === 'call_1')!
    assert.deepEqual(child.value.parent, { thread: call.value.thread, call: call.rkey }, 'linked to the delegate call that started it')
    // Again: the same keys, so no duplicates; only each thread's provenance (the job that ran) is new.
    const b = await r.importTranscripts({ source: 'hermes', items, chunk: 0, done: true }, caller)
    await until('done again', () => loadImportJob(b.job)?.status === 'done')
    const again = loadImportJob(b.job)!
    assert.equal(again.counts.written, 3, 'the three threads, with the new job')
    assert.equal(again.counts.unchanged, dry.records - 3)
    assert.equal(mem.records.size, dry.records)
    r.stop()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a session\'s thread is the first record it writes, so a conversation cut short is a thread already', () => {
  const t = claudeSession(1)
  const { sessions } = parseTranscript('claude-code', { name: t.name, files: Object.entries(t.files).map(([name, text]) => ({ name, text })) })
  for (const s of sessions) {
    const w = sessionWrites(s, { source: 'claude-code', owner: 'did:plc:o', agent: 'did:plc:a', job: 'j', importedAt: T(0) })
    assert.equal(w.writes[0].collection, NSID.thread)
    assert.equal(w.writes[0].rkey, w.thread)
  }
})

test('titles: envelopes keep their words, harness blocks, attachments and local paths go, a source\'s own title wins', () => {
  assert.equal(titleText('<wake reason="mention" current-time="2026-12-11T04:12:34Z"><project id="p"><message id="m">Fix the build</message></project></wake>'), 'Fix the build')
  assert.equal(titleText('&lt;wake reason="mention" current-time="x"&gt;'), '')
  assert.equal(titleText('<system-reminder>Codebase notes</system-reminder>\nRename the flag'), 'Rename the flag')
  assert.equal(titleText('@"/Users/someone/.claude/uploads/abc/shot.png"'), '')
  assert.equal(titleText('look at ~/code/app/src/main.ts and /home/someone/notes.md please'), 'look at and please')
  assert.equal(titleText('<command-name>/clear</command-name>'), '')
  assert.equal(titleText('a ~5 minute fix'), 'a ~5 minute fix')
  assert.equal(cleanTitle('x'.repeat(100))?.length, 80)
  const turns = [
    { role: 'user' as const, text: '@"/Users/someone/.claude/uploads/abc/shot.png"' },
    { role: 'user' as const, text: '<local-command-stdout>ok</local-command-stdout>' },
    { role: 'user' as const, text: 'Why is the chart blank?' },
  ]
  assert.equal(titleFrom(turns), 'Why is the chart blank?')
  // Claude Code: its own ai-title wins over the first message; an envelope-only session takes the next words.
  const withTitle = jsonl([
    { type: 'ai-title', aiTitle: 'Chart fix', sessionId: 's' },
    { type: 'user', uuid: 'u', parentUuid: null, sessionId: 's', timestamp: T(1), message: { role: 'user', content: '<wake reason="x"></wake>' } },
    { type: 'assistant', uuid: 'a', parentUuid: 'u', sessionId: 's', timestamp: T(2), message: { id: 'm', model: 'm', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
  ])
  const parsed = (source: TranscriptSource, files: Record<string, string>) => parseTranscript(source, { name: 'x', files: Object.entries(files).map(([name, text]) => ({ name, text })) })
  assert.equal(parsed('claude-code', { 's.jsonl': withTitle }).sessions[0].title, 'Chart fix')
  const t = claudeSession(7)
  assert.equal(parsed('claude-code', t.files).sessions[0].title, 'Fix test 7')
})

test('checkImport: conversations already there, partly there (fewer messages) and new', async () => {
  const mem = memoryStore()
  const r = runner(mem.store)
  const t = claudeSession(1)
  const a = await r.importTranscripts({ source: 'claude-code', items: Object.entries(t.files).map(([file, text]) => ({ transcript: t.name, file, text })), chunk: 0, done: true }, caller)
  await until('done', () => loadImportJob(a.job)?.status === 'done')
  const have = await r.checkImport({ source: 'claude-code', sessions: [{ id: 'sess-1', messages: 3 }, { id: 'sess-1/sub1', messages: 9 }, { id: 'sess-9', messages: 2 }] }, caller)
  assert.deepEqual(have, { conversations: 3, imported: 1, partial: 1, new: 1 })
  await assert.rejects(r.checkImport({ source: 'nope', sessions: [] }, caller))
  r.stop()
})

test('hhmm: the time on the same day, the date and time on another (pinned clock)', () => {
  const now = new Date(2026, 11, 11, 23, 30)
  assert.equal(hhmm(new Date(2026, 11, 11, 23, 45).toISOString(), now), '23:45')
  assert.equal(hhmm(new Date(2026, 11, 12, 0, 4).toISOString(), now), '2026-12-12 00:04')
  assert.match(hhmm(new Date(2026, 11, 12, 0, 4).toISOString(), now), new RegExp(`^${WHEN}$`))
})

test('status: the last write, not the last save; a pause shown with its end; OpenCode counts sessions', () => {
  const base: ImportStatus = { id: 'j', status: 'running', source: 'claude-code', agent: 'fern', chunks: 1, bytes: 1, counts: { transcripts: 2, sessions: 5, threads: 2, subagents: 3, messages: 40, calls: 10, written: 30, unchanged: 0, records: 70 }, skipped: {}, errors: [] }
  const later = new Date(Date.now() + 3600_000).toISOString()
  const line = statusLine({ ...base, pausedUntil: later, movedAt: new Date(Date.now() - 600_000).toISOString(), updatedAt: new Date().toISOString() })
  assert.match(line, new RegExp(String.raw`^running \(paused for the PDS rate limit until ${WHEN}; last wrote ${WHEN}\): 2 files, 5 conversations \(2 threads, 3 subagent runs inside them\): 40 messages, 10 tool calls; 30 records saved of 70, 0 already there$`))
  assert.match(statusLine({ ...base, source: 'opencode' }), /: 2 OpenCode sessions, /)
  // An older service: no subagents, no movedAt.
  assert.match(statusLine({ ...base, counts: { transcripts: 1, sessions: 1, messages: 2, calls: 0 }, updatedAt: new Date().toISOString() }), new RegExp(String.raw`^running \(updated ${WHEN}\): 1 file, 1 conversation: 2 messages, 0 tool calls`))
})

test('an upload is given up after an hour with no call and no write, not while its worker still writes or waits', () => {
  const now = Date.now()
  const old = new Date(now - 2 * 3600_000).toISOString()
  const recent = new Date(now - 60_000).toISOString()
  const mk = (id: string, extra: Record<string, unknown>) => saveImportJob({ id, owner: 'o', agent: 'a', source: 'codex', status: 'uploading', chunks: 0, bytes: 0, cursor: { chunk: 0, item: 0 }, counts: { transcripts: 0, sessions: 0, threads: 0, subagents: 0, records: 0, messages: 0, calls: 0, results: 0, summaries: 0, written: 0, unchanged: 0 }, skipped: {}, errors: [], createdAt: old, updatedAt: old, ...extra } as never)
  mk('quiet', { calledAt: old })
  mk('writing', { calledAt: old, movedAt: recent })
  mk('waiting', { calledAt: old, pausedUntil: new Date(now + 600_000).toISOString() })
  // saveImportJob stamps updatedAt now; a job from before calledAt counts from it, as before.
  sweepImports(now)
  assert.equal(loadImportJob('quiet')!.status, 'abandoned')
  assert.equal(loadImportJob('writing')!.status, 'uploading')
  assert.equal(loadImportJob('waiting')!.status, 'uploading')
})
