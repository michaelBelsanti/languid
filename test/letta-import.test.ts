// Letta import (src/letta-import.ts): a Letta export becomes Languid records, checked and written by
// ai.languid.agent.importRecords, and the agent loads with them. The conversion tests are pure; the
// service test runs on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { cleanImportWrite, ImportInputError, LettaConverter, PINNED_MAX, tidAt, type ImportWrite } from '../src/letta-import.ts'
import { NSID } from '../src/records.ts'
import { skipWithoutStack } from './stack.ts'

const AGENT = 'agent-0000'
const day1 = '2025-08-01T22:13:'
const messages = [
  { id: 'message-u1', message_type: 'user_message', date: `${day1}20.000Z`, content: 'You received a mention on Bluesky.' },
  // A reasoning message and its tool call share an id; both are one step with its assistant text.
  { id: 'message-a1', message_type: 'reasoning_message', date: `${day1}24.314Z`, step_id: 'step-1', run_id: 'run-1', reasoning: 'I should search first.' },
  { id: 'message-a1', message_type: 'tool_call_message', date: `${day1}24.314Z`, step_id: 'step-1', run_id: 'run-1', tool_call: { tool_call_id: 'tc-1', name: 'archival_memory_search', arguments: '{"query":"cats"}' } },
  { id: 'message-r1', message_type: 'tool_return_message', date: `${day1}24.900Z`, step_id: 'step-1', tool_call_id: 'tc-1', status: 'success', tool_return: '([{"content":"cats are fine"}])' },
  { id: 'message-a2', message_type: 'tool_call_message', date: `${day1}25.000Z`, step_id: 'step-2', tool_calls: [{ tool_call_id: 'tc-2', name: 'send_message', arguments: '{"message":"Hello from the void."}' }] },
  // Letta wouldn't render this result: the export rebuilt it from the stored payload.
  { id: 'letta-damaged-tc-2', message_type: 'tool_return_message', date: `${day1}25.000Z`, tool_call_id: 'tc-2', status: 'success', tool_return: '', stdout: null, stderr: null, letta_damaged: true },
  { id: 'message-s', message_type: 'system_message', date: `${day1}26.000Z`, content: 'old prompt' },
  { id: 'message-u2', message_type: 'user_message', date: '2025-08-02T01:00:00.000Z', content: [{ type: 'text', text: 'Next day.' }] },
  { id: 'message-a3', message_type: 'assistant_message', date: '2025-08-02T01:00:05.000Z', step_id: 'step-3', content: 'Morning.' },
  { id: 'message-r9', message_type: 'tool_return_message', date: '2025-08-02T01:00:06.000Z', tool_call_id: 'tc-unknown', status: 'success', tool_return: 'x' },
]

function convert() {
  const c = new LettaConverter({ id: AGENT, model: 'gemini-x' }, { owner: 'did:plc:owner', agent: 'did:plc:agent' })
  const out: ImportWrite[] = []
  for (const m of messages) out.push(...c.add(m))
  out.push(...c.finish())
  const blocks = Array.from({ length: PINNED_MAX + 5 }, (_, i) => ({ id: `block-${i}`, label: i === 0 ? 'persona' : `user_x.${i}`, value: 'v', limit: 100, read_only: false }))
  out.push(...c.blocks(blocks, 'Letta system prompt'))
  out.push(...c.passage({ id: 'passage-1', text: 'A memory.', created_at: '2025-06-02T00:00:00Z', tags: ['bsky'] }))
  return { c, out }
}

test('a Letta history becomes threads, step messages, calls and results', () => {
  const { c, out } = convert()
  const of = (col: string) => out.filter((w) => w.collection === col)
  const threads = of(NSID.thread)
  assert.equal(threads.length, 2, 'one thread per day')
  assert.deepEqual(threads.map((t) => t.value.title), ['2025-08-01', '2025-08-02'])
  const msgs = of(NSID.message)
  assert.deepEqual(msgs.map((m) => m.value.role), ['user', 'assistant', 'assistant', 'user', 'assistant'])
  const step1 = msgs[1].value as Record<string, unknown>
  assert.deepEqual(step1.parts, [{ type: 'thinking', thinking: 'I should search first.' }])
  assert.equal(step1.stopReason, 'toolUse')
  assert.deepEqual(step1.imported, { source: 'letta', agent: AGENT, id: 'message-a1', run: 'run-1', step: 'step-1' })
  // send_message's words show as text too.
  assert.deepEqual(msgs[2].value.parts, [{ type: 'text', text: 'Hello from the void.' }])
  const calls = of(NSID.toolCall)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].value.message, msgs[1].rkey)
  assert.equal(calls[0].value.argumentsJson, '{"query":"cats"}')
  const results = of(NSID.toolResult)
  assert.equal(results.length, 2)
  assert.equal(results[0].value.call, calls[0].rkey)
  assert.equal(results[0].value.output, '([{"content":"cats are fine"}])')
  assert.deepEqual(results[1].value.imported, { source: 'letta', agent: AGENT, damaged: true })
  assert.equal(c.stats.orphanResults, 1)
  assert.equal(c.stats.skipped.system_message, 1)
  // Keys sort as the history happened, and come from its times.
  const keys = msgs.map((m) => m.rkey)
  assert.deepEqual([...keys].sort(), keys)
  assert.equal(msgs[0].rkey, tidAt(Date.parse(`${day1}20.000Z`) * 1000))
  assert.equal(msgs[3].value.thread, threads[1].rkey)
  // Deterministic: the same export makes the same keys.
  assert.deepEqual(convert().out.map((w) => `${w.collection}/${w.rkey}`), out.map((w) => `${w.collection}/${w.rkey}`))
})

test('blocks past the pinned limit come in unpinned; the Letta prompt is a read-only block', () => {
  const { out } = convert()
  const blocks = out.filter((w) => w.collection === NSID.block)
  assert.equal(blocks.filter((b) => b.value.pinned).length, PINNED_MAX)
  assert.equal(blocks.find((b) => b.rkey === 'user_x_1')?.value.label, 'user_x_1', 'labels become record keys')
  const prompt = blocks.find((b) => b.rkey === 'letta_system_prompt')!
  assert.equal(prompt.value.readOnly, true)
  assert.equal(prompt.value.pinned, false)
  const p = out.find((w) => w.collection === NSID.passage)!
  assert.deepEqual(p.value, { text: 'A memory.', tags: ['bsky'], createdAt: '2025-06-02T00:00:00Z', imported: { source: 'letta', agent: AGENT, id: 'passage-1' } })
})

test('importRecords input: authors from the caller, service-only fields dropped, other collections refused', () => {
  const who = { owner: 'did:plc:me', agent: 'did:plc:bot' }
  const { out } = convert()
  const user = out.find((w) => w.collection === NSID.message && w.value.role === 'user')!
  const clean = cleanImportWrite({ ...user, value: { ...user.value, author: 'did:plc:someone', serviceProof: 'x', context: {} } }, 0, who)
  assert.equal(clean.value.author, 'did:plc:me')
  assert.equal(clean.value.$type, NSID.message)
  assert.ok(!('serviceProof' in clean.value) && !('context' in clean.value))
  const bot = out.find((w) => w.collection === NSID.message && w.value.role === 'assistant')!
  assert.equal(cleanImportWrite(bot, 0, who).value.author, 'did:plc:bot')
  assert.throws(() => cleanImportWrite({ collection: NSID.agentConfig, rkey: 'self', value: { imported: { source: 'letta', agent: 'a' } } }, 3, who), ImportInputError)
  assert.throws(() => cleanImportWrite({ ...user, value: { ...user.value, imported: undefined } }, 0, who), /imported/)
  assert.throws(() => cleanImportWrite({ ...user, value: { ...user.value, parts: [{ type: 'image', mimeType: 'image/png', size: 1 }] } }, 0, who), /text and thinking/)
  const block = out.find((w) => w.collection === NSID.block)!
  assert.throws(() => cleanImportWrite({ ...block, rkey: 'other' }, 0, who), /label/)
})

/** Folders the export test made. */
const t_cleanup: string[] = []
process.on('exit', () => { for (const d of t_cleanup) fs.rmSync(d, { recursive: true, force: true }) })
/** Progress lines, not asserted on. */
const quiet = (_line: string) => undefined
const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('agent import: written by the service, rerunnable, loaded as history, refused into a used agent', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-letta-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { importLetta } = await import('../src/letta-import-cli.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `li${sfx}.test`)
  const entry = await createAgent(state, `l${sfx}`)
  const used = await createAgent(loadState(), `u${sfx}`)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, discord: false } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-letta-export-'))
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, used.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'letta-export/1' }))
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ id: AGENT, name: 'void', system: 'You are a Letta agent.', llm_config: { model: 'gemini-x' } }))
  fs.writeFileSync(path.join(dir, 'blocks.json'), JSON.stringify([{ id: 'block-1', label: 'persona', value: 'I am void.', limit: 5000 }]))
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), messages.map((m) => JSON.stringify(m)).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'passages.jsonl'), JSON.stringify({ id: 'passage-1', text: 'A memory.', created_at: '2025-06-02T00:00:00Z' }) + '\n')

  const client = new LanguidClient(url, token, entry.name)
  const first = await importLetta(dir, client, quiet, { agentName: entry.name })
  // threads 2, messages 5, calls 2, results 2, blocks 2 (persona, letta_system_prompt), passage 1
  assert.equal(first.written, 14)
  // Again from the start: the same keys; history already there is left alone (blocks and the passage are put again).
  const again = await importLetta(dir, client, quiet, { agentName: entry.name, restart: true })
  assert.equal(again.unchanged, 11)
  assert.equal(again.written, 3)
  const threads = await client.listThreads()
  assert.equal(threads.length, 2)
  const trajectory = await client.exportTrajectory(threads.find((x) => x.title === '2025-08-01')!.rkey)
  const text = JSON.stringify(trajectory)
  assert.match(text, /I should search first/)
  assert.match(text, /cats are fine/)
  assert.match(text, /Hello from the void/)

  // An agent with a thread of its own is refused.
  const other = new LanguidClient(url, token, used.name)
  await other.createThread('mine')
  await assert.rejects(importLetta(dir, other, quiet, { agentName: used.name }), /NotEmpty|of its own/)
})

const silent = { step: () => undefined, line: () => undefined, done: () => undefined }

/** An importRecords stand-in that keeps what it was sent by key, as the service does (a record already there is left alone). */
function memoryTarget() {
  const keys = new Set<string>()
  const calls: number[] = []
  return {
    keys,
    calls,
    async describe() {
      return { did: 'did:plc:agent' }
    },
    async importRecords(writes: ImportWrite[]) {
      calls.push(writes.length)
      let written = 0
      for (const w of writes) {
        const k = `${w.collection}/${w.rkey}`
        if (!keys.has(k)) written++
        keys.add(k)
      }
      return { written, unchanged: writes.length - written }
    },
  }
}

test('Letta pull: inclusive cursors, and damaged tool returns fetched one by one', async () => {
  const { pullLetta, LettaError } = await import('../src/letta-export.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-letta-pull-'))
  t_cleanup.push(dir)
  // The history above, as Letta stores it: tc-2's return is malformed, so any page holding it fails.
  const stored = messages.filter((m) => m.message_type !== 'system_message' && !m.id.startsWith('letta-damaged')).concat([{ id: 'message-r2', message_type: 'tool_return_message', date: `${day1}25.000Z`, tool_call_id: 'tc-2', status: 'success', tool_return: '' }])
  const bad = (m: { id: string }) => m.id === 'message-r2'
  const asked: string[] = []
  const api = {
    async get<T>(p: string, q: Record<string, unknown> = {}): Promise<T> {
      asked.push(p)
      if (p.endsWith('/messages')) {
        const types = q.include_return_message_types === undefined ? undefined : ([] as unknown[]).concat(q.include_return_message_types)
        const start = q.after ? stored.findIndex((m) => m.id === q.after) : 0 // inclusive, as Letta's is
        const raw = stored.slice(Math.max(0, start), Math.max(0, start) + Number(q.limit ?? 100))
        if (raw.some(bad) && !(types && !types.includes('tool_return_message'))) throw new LettaError(p, 400, JSON.stringify({ error: 'Invalid tool return: {"status":"success","stdout":null,"stderr":null}' }))
        return raw.filter((m) => !types || types.includes(m.message_type)) as T
      }
      if (p.includes('/archival-memory')) return (q.after ? [] : [{ id: 'passage-1', text: 'A memory.', created_at: '2025-06-02T00:00:00Z' }]) as T
      if (p.startsWith('/v1/conversations')) return [] as T
      if (p.endsWith('/context')) throw new LettaError(p, 404, 'gone')
      return { id: AGENT, name: 'void', system: 'prompt', memory: { blocks: [{ id: 'b', label: 'persona', value: 'v' }] }, secrets: { KEY: 'x' } } as T
    },
  }
  const target = memoryTarget()
  const m = await pullLetta(api, AGENT.replace('0000', '0a0b'), target, silent, { agentName: 'void', dir })
  assert.equal(m.damaged, 1)
  const rows = fs.readFileSync(path.join(dir, 'history-default.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const ret = rows.filter((r) => r.message_type === 'tool_return_message')
  assert.deepEqual(ret.map((r) => [r.tool_call_id, !!r.letta_damaged]), [['tc-1', false], ['tc-2', true]])
  assert.equal(m.stats.results, 2)
  assert.ok(!fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('"KEY"')), 'credentials never written')
  // A rerun reads what it kept and asks Letta only past its cursors; nothing is sent twice.
  const before = asked.length
  const sent = target.calls.length
  const again = await pullLetta(api, AGENT.replace('0000', '0a0b'), target, silent, { agentName: 'void', dir })
  assert.ok(asked.length - before <= 4, `asked again: ${asked.slice(before).join(', ')}`)
  assert.deepEqual(target.calls.slice(sent), [0], 'only the finishing call')
  assert.equal(again.stats.messages, m.stats.messages)
  // A dry run keeps nothing.
  const dry = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-letta-dry-'))
  t_cleanup.push(dry)
  const d = await pullLetta(api, AGENT.replace('0000', '0a0b'), undefined, silent, { agentName: 'void', dir: path.join(dry, 'x') })
  assert.equal(d.stats.messages, m.stats.messages)
  assert.ok(!fs.existsSync(path.join(dry, 'x')))
})

test('Letta pull: 200,000 messages stream through in bounded memory, and a stopped pull resumes without sending twice', async () => {
  // In a Node of its own whose heap can't hold the 400 MB of history: it finishes only if the pull streams.
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync(process.execPath, ['--max-old-space-size=256', path.join(import.meta.dirname, 'fixtures', 'letta-big-pull.ts')], { encoding: 'utf8', maxBuffer: 1 << 20, timeout: 300_000 })
  const r = JSON.parse(out.trim().split('\n').at(-1)!)
  assert.equal(r.messages, 100_000) // a user message and one reply per four rows
  assert.equal(r.calls, 50_000)
  assert.equal(r.results, 50_000)
  // Every record went once: the rerun sent only what came after the stop.
  assert.equal(r.sentAfter, r.newAfter)
  assert.ok(r.keysAtStop > 0 && r.newAfter > 0)
})

test('lettaApi: the key goes in Authorization, and an empty key (a server with no password) sends none', async () => {
  const { lettaApi } = await import('../src/letta-export.ts')
  const real = globalThis.fetch
  const seen: (string | null)[] = []
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get('authorization'))
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    await lettaApi('sk-let-test', 'http://localhost:8283').get('/v1/agents/agent-1')
    await lettaApi('', 'http://localhost:8283').get('/v1/agents/agent-1')
  } finally {
    globalThis.fetch = real
  }
  assert.deepEqual(seen, ['Bearer sk-let-test', null])
})
