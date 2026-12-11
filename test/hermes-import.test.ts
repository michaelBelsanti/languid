// Hermes Agent sessions (src/import/hermes.ts): its database, its export file and older Hermes's session files all
// come out the same, stripped of what the adapter never reads.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { localTranscripts, readFrom, type LocalTranscript } from '../src/import-cli.ts'
import { parseTranscript } from '../src/import/index.ts'
import { STRIP_RULES, checkRules, stripText } from '../src/import/strip.ts'
import type { ImportedSession, ImportedTurn } from '../src/import/types.ts'
import { sessionWrites } from '../src/import/write.ts'
import { NSID } from '../src/records.ts'
import { IMAGE, hermesHome, writeHermesExport } from './fixtures/hermes.ts'

const rules = checkRules(JSON.parse(JSON.stringify(STRIP_RULES.hermes)))!
const replies = (s: ImportedSession) => s.turns.filter((t): t is Extract<ImportedTurn, { role: 'assistant' }> => t.role === 'assistant')

async function read(where: string): Promise<{ transcripts: LocalTranscript[]; sent: string[]; sessions: ImportedSession[]; skipped: Record<string, number> }> {
  const transcripts: LocalTranscript[] = []
  for await (const t of localTranscripts('hermes', where, {})) transcripts.push(t)
  const sent: string[] = []
  const sessions: ImportedSession[] = []
  const skipped: Record<string, number> = {}
  for (const t of transcripts) {
    const files = await Promise.all(t.files.map(async (f) => ({ name: f.name, text: stripText(f.name, String(await f.read()), rules) })))
    sent.push(...files.map((f) => f.text))
    const r = parseTranscript('hermes', { name: t.name, files })
    sessions.push(...r.sessions)
    for (const [k, n] of Object.entries(r.skipped)) skipped[k] = (skipped[k] ?? 0) + n
  }
  return { transcripts, sent, sessions, skipped }
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'languid-hermes-'))

test('hermes: state.db read on this computer, one transcript per session, the platform, prompt and subagent kept', async () => {
  const dir = await hermesHome(tmp())
  try {
    assert.deepEqual(readFrom('hermes', dir), { db: true, where: 'state.db' })
    const { transcripts, sent, sessions, skipped } = await read(dir)
    assert.equal(transcripts.length, 3)
    assert.equal(sessions.length, 3)
    const [p, child, cli] = sessions
    assert.equal(p.id, '20260102_030400_aa11')
    assert.equal(p.title, 'Plan the trip')
    assert.equal(p.platform, 'telegram')
    assert.equal(p.system, 'You are Hermes, a helpful agent.', 'the prompt by its hash')
    assert.equal(p.model, 'anthropic/claude-sonnet-4')
    assert.equal(p.cwd, '/home/me')
    assert.equal(p.createdAt, '2026-01-02T03:04:00.000Z')
    assert.equal(p.updatedAt, '2026-01-02T03:04:20.000Z')
    assert.deepEqual(p.turns.map((t) => t.role), ['user', 'assistant', 'assistant', 'user'], 'a row compaction archived is still history')
    const first = p.turns[0] as Extract<ImportedTurn, { role: 'user' }>
    assert.equal(first.text, 'Plan a trip to Lisbon')
    assert.equal(first.images, 1)
    const [r1, r2] = replies(p)
    assert.deepEqual(r1.thinking, ['Delegate the research.'])
    assert.equal(r1.stopReason, 'tool_calls')
    assert.deepEqual(r1.calls.map((c) => [c.id, c.name, c.args, c.child]), [['call_1', 'delegate_task', '{"goal":"find flights"}', child.id]])
    assert.match(r1.calls[0].result!.output, /Flights from \$400/)
    assert.equal(r2.text, 'Flights start at $400.')

    assert.deepEqual(child.parent, { session: p.id }, 'a delegate is a subagent of the session that started it')
    assert.equal(child.platform, 'subagent')
    assert.equal(child.system, 'You are a research subagent.')
    assert.equal(child.title, 'find flights', 'no title of its own: the first thing said')

    assert.equal(cli.title, 'Run the tests', 'a compaction summary is not what the owner said')
    assert.deepEqual(cli.turns.map((t) => t.role), ['summary', 'user', 'assistant', 'assistant'])
    assert.equal(cli.system, 'Context was compressed.', 'no stored prompt: the system rows')
    assert.deepEqual(replies(cli)[0].calls[0].result, { output: '3 passing', isError: false, at: '2026-01-02T03:04:34.000Z' })
    assert.deepEqual(skipped, { 'undone message': 1 })

    // What goes over the wire: no image data, none of Hermes's own copies.
    const all = sent.join('')
    assert.ok(!all.includes(IMAGE) && all.includes('data:image/png;base64,'), 'the image is cut to its type')
    assert.ok(!all.includes('message_uid') && !all.includes('reasoning_details') && !all.includes('api_content'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('hermes: an export file (hermes sessions export) reads as the database does, its bulk stripped', async () => {
  const dir = tmp()
  try {
    const db = await read(await hermesHome(dir))
    const file = writeHermesExport(dir)
    const raw = fs.readFileSync(file, 'utf8')
    const ex = await read(file)
    assert.equal(ex.transcripts.length, 3, 'one transcript per line')
    assert.deepEqual(ex.sessions, db.sessions)
    assert.deepEqual(ex.skipped, db.skipped)
    const sent = ex.sent.join('')
    assert.ok(sent.length < raw.length / 2, `stripped: ${sent.length} of ${raw.length}`)
    assert.ok(!sent.includes('yyyy') && !sent.includes('xxxx'))
    // The whole file as one upload (a path given to the service as it is) reads the same.
    assert.deepEqual(parseTranscript('hermes', { name: 'export.jsonl', files: [{ name: 'export.jsonl', text: raw }] }).sessions, db.sessions)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('hermes: a profile has its own state.db; --since and --project filter sessions', async () => {
  const dir = await hermesHome(tmp())
  try {
    fs.mkdirSync(path.join(dir, 'profiles', 'work'), { recursive: true })
    await hermesHome(path.join(dir, 'profiles', 'work'))
    assert.deepEqual(readFrom('hermes', dir), { db: true, where: '2 databases' })
    const names: string[] = []
    for await (const t of localTranscripts('hermes', dir, {})) names.push(t.name)
    assert.equal(names.length, 6)
    assert.ok(names.every((n) => n.startsWith('state.db:') || n.startsWith('profiles/work/state.db:')))
    let n = 0
    for await (const _ of localTranscripts('hermes', dir, { since: Date.UTC(2026, 0, 2, 3, 4, 30) })) n++
    assert.equal(n, 2, 'only the CLI session ended after then, in each database')
    n = 0
    for await (const _ of localTranscripts('hermes', dir, { project: 'trip' })) n++
    assert.equal(n, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('hermes: older Hermes\'s session log and transcript files', async () => {
  const dir = tmp()
  try {
    const sessions = path.join(dir, 'sessions')
    fs.mkdirSync(sessions)
    fs.writeFileSync(path.join(sessions, 'session_20250901_101010_x1.json'), JSON.stringify({ session_id: '20250901_101010_x1', model: 'nous/hermes-4', platform: 'discord', session_start: '2025-09-01T10:10:10', system_prompt: 'Be brief.', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] }, null, 2))
    // Its transcript too: the log wins.
    fs.writeFileSync(path.join(sessions, '20250901_101010_x1.jsonl'), `${JSON.stringify({ role: 'user', content: 'hi' })}\n`)
    fs.writeFileSync(path.join(sessions, '20250902_090000_y2.jsonl'), [{ role: 'session_meta', platform: 'cli', model: 'nous/hermes-4' }, { role: 'user', content: 'what time is it', timestamp: '2025-09-02T09:00:01' }, { role: 'assistant', content: 'Noon.', timestamp: '2025-09-02T09:00:02' }].map((l) => JSON.stringify(l)).join('\n'))
    fs.writeFileSync(path.join(sessions, 'sessions.json'), '{}')
    assert.deepEqual(readFrom('hermes', dir), { db: false, where: '' })
    const { transcripts, sessions: got } = await read(dir)
    assert.deepEqual(transcripts.map((t) => t.name), ['20250902_090000_y2.jsonl', 'session_20250901_101010_x1.json'])
    const [y, x] = got
    assert.equal(x.id, '20250901_101010_x1')
    assert.equal(x.platform, 'discord')
    assert.equal(x.system, 'Be brief.')
    assert.deepEqual(x.turns.map((t) => t.role), ['user', 'assistant'])
    assert.equal(y.id, '20250902_090000_y2')
    assert.equal(y.platform, 'cli')
    assert.equal(replies(y)[0].model, 'nous/hermes-4')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('hermes: not a Hermes file is refused with its name; records carry the platform', async () => {
  assert.throws(() => parseTranscript('hermes', { name: 'x', files: [{ name: 'notes.json', text: '{"a":1}' }] }), /notes\.json: not a Hermes session/)
  const dir = await hermesHome(tmp())
  try {
    const { sessions } = await read(dir)
    const w = sessionWrites(sessions[0], { source: 'hermes', owner: 'did:plc:owner', agent: 'did:plc:agent', job: 'j', importedAt: '2026-12-11T00:00:00.000Z' })
    const thread = w.writes.find((x) => x.collection === NSID.thread)!
    assert.equal((thread.value.imported as { platform?: string; source: string }).platform, 'telegram')
    assert.equal((thread.value.imported as { source: string }).source, 'hermes')
    assert.deepEqual(w.counts, { messages: 4, calls: 1, results: 1, summaries: 0 })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
