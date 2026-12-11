// Transcript imports (src/import/, src/import-run.ts, src/import-cli.ts): each source's adapter on a synthetic
// transcript, deterministic record keys, the CLI's file reading, and on the dev stack a whole import: written into
// the agent's private space by the service's job, rerun without duplicates, nothing run.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { parseTranscript } from '../src/import/index.ts'
import type { ImportedSession, ImportedTurn, TranscriptSource } from '../src/import/types.ts'
import { sessionWrites } from '../src/import/write.ts'
import { jsonListItems, zipEntries, zipStream } from '../src/import-files.ts'
import { localTranscripts, uploadTranscripts, type LocalTranscript } from '../src/import-cli.ts'
import { NSID } from '../src/records.ts'
import { toolsFromCalls } from '../src/train-dataset.ts'
import { skipWithoutStack } from './stack.ts'

const T = (s: number) => new Date(Date.UTC(2026, 0, 2, 3, 4, s)).toISOString()
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
const parse = (source: TranscriptSource, files: Record<string, string>, name = 'x') => parseTranscript(source, { name, files: Object.entries(files).map(([n, text]) => ({ name: n, text })) })
const replies = (s: ImportedSession) => s.turns.filter((t): t is Extract<ImportedTurn, { role: 'assistant' }> => t.role === 'assistant')

// ---- fixtures: small, made up ---------------------------------------------------------------

const chatgpt = [
  {
    id: 'conv-1',
    title: 'Plotting',
    create_time: 1767323000,
    update_time: 1767323100,
    default_model_slug: 'model-a',
    current_node: 'n6',
    mapping: {
      root: { id: 'root', message: null, parent: null, children: ['n0'] },
      n0: { id: 'n0', parent: 'root', children: ['n1'], message: { id: 'n0', author: { role: 'user' }, content: { content_type: 'user_editable_context', user_profile: 'Likes plots.', user_instructions: 'Be brief.' }, metadata: { is_visually_hidden_from_conversation: true } } },
      n1: { id: 'n1', parent: 'n0', children: ['n2', 'old'], message: { id: 'n1', author: { role: 'user' }, create_time: 1767323001, content: { content_type: 'text', parts: ['Plot y = x^2'] } } },
      old: { id: 'old', parent: 'n1', children: [], message: { id: 'old', author: { role: 'assistant' }, create_time: 1767323002, recipient: 'all', content: { content_type: 'text', parts: ['A discarded branch.'] } } },
      n2: { id: 'n2', parent: 'n1', children: ['n3'], message: { id: 'n2', author: { role: 'assistant' }, create_time: 1767323003, recipient: 'all', metadata: { model_slug: 'model-a' }, content: { content_type: 'thoughts', thoughts: [{ summary: 'Plan', content: 'Use matplotlib.' }] } } },
      n3: { id: 'n3', parent: 'n2', children: ['n4'], message: { id: 'n3', author: { role: 'assistant' }, create_time: 1767323004, recipient: 'python', metadata: { model_slug: 'model-a' }, content: { content_type: 'code', text: 'plot(x, x**2)' } } },
      n4: { id: 'n4', parent: 'n3', children: ['n5'], message: { id: 'n4', author: { role: 'tool', name: 'python' }, create_time: 1767323005, content: { content_type: 'execution_output', text: '<figure>' } } },
      n5: { id: 'n5', parent: 'n4', children: ['n6'], message: { id: 'n5', author: { role: 'assistant' }, create_time: 1767323006, recipient: 'all', content: { content_type: 'reasoning_recap', content: 'Thought for 2s' } } },
      n6: { id: 'n6', parent: 'n5', children: [], message: { id: 'n6', author: { role: 'assistant' }, create_time: 1767323007, recipient: 'all', metadata: { model_slug: 'model-a' }, content: { content_type: 'text', parts: ['Here is the parabola.'] } } },
    },
  },
]

const claudeMain = jsonl([
  { type: 'summary', summary: 'Fix the tests', leafUuid: 'u9' },
  { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'sess-1', version: '9.9.9', cwd: '/work/demo', timestamp: T(1), message: { role: 'user', content: 'Run the tests' } },
  { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: 'sess-1', timestamp: T(2), message: { id: 'msg-1', model: 'model-b', role: 'assistant', content: [{ type: 'thinking', thinking: 'Run them first.', signature: 's' }] } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: 'sess-1', timestamp: T(2), message: { id: 'msg-1', model: 'model-b', role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'npm test' } }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }, stop_reason: 'tool_use' } },
  { type: 'user', uuid: 'u2', parentUuid: 'a2', sessionId: 'sess-1', timestamp: T(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: '1 failing', is_error: true }] } },
  { type: 'assistant', uuid: 'a3', parentUuid: 'u2', sessionId: 'sess-1', timestamp: T(4), message: { id: 'msg-2', model: 'model-b', role: 'assistant', content: [{ type: 'tool_use', id: 'tu-2', name: 'Task', input: { prompt: 'look' } }] } },
  { type: 'user', uuid: 'u3', parentUuid: 'a3', sessionId: 'sess-1', timestamp: T(8), toolUseResult: { agentId: 'sub1', status: 'completed' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-2', content: [{ type: 'text', text: 'found it' }] }] } },
  { type: 'user', uuid: 'm1', parentUuid: 'u3', sessionId: 'sess-1', timestamp: T(8), isMeta: true, message: { role: 'user', content: 'caveat' } },
  { type: 'assistant', uuid: 'a4', parentUuid: 'm1', sessionId: 'sess-1', timestamp: T(9), message: { id: 'msg-3', model: 'model-b', role: 'assistant', content: [{ type: 'text', text: 'Fixed.' }], stop_reason: 'end_turn' } },
  // A rewound branch: not on the path up from the last line.
  { type: 'user', uuid: 'x1', parentUuid: 'u1', sessionId: 'sess-1', timestamp: T(3), message: { role: 'user', content: 'abandoned' } },
  { type: 'user', uuid: 'u9', parentUuid: 'a4', sessionId: 'sess-1', timestamp: T(10), message: { role: 'user', content: 'Thanks' } },
])
const claudeSub = jsonl([
  { type: 'user', uuid: 's1', parentUuid: null, isSidechain: true, agentId: 'sub1', sessionId: 'sess-1', timestamp: T(5), message: { role: 'user', content: 'look' } },
  { type: 'assistant', uuid: 's2', parentUuid: 's1', isSidechain: true, agentId: 'sub1', sessionId: 'sess-1', timestamp: T(6), message: { id: 'msg-s', model: 'model-c', role: 'assistant', content: [{ type: 'text', text: 'found it' }] } },
])

const codex = jsonl([
  { timestamp: T(0), type: 'session_meta', payload: { id: 'codex-1', cli_version: '1.2.3', cwd: '/work/demo', timestamp: T(0), base_instructions: { text: 'You are a coding agent.' } } },
  { timestamp: T(0), type: 'turn_context', payload: { model: 'model-d' } },
  { timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
  { timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'List files' }] } },
  { timestamp: T(2), type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'ls it' }], encrypted_content: 'zzz' } },
  { timestamp: T(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}', call_id: 'c1' } },
  { timestamp: T(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: '{"output":"a.txt\\n","metadata":{"exit_code":0}}' } },
  { timestamp: T(3), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 50, cached_input_tokens: 20, output_tokens: 7 } } } },
  { timestamp: T(4), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch', call_id: 'c2' } },
  { timestamp: T(5), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c2', output: 'Done' } },
  { timestamp: T(6), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'One file: a.txt' }] } },
])

const piSession = jsonl([
  { type: 'session', version: 3, id: 'pi-1', timestamp: T(0), cwd: '/work/demo' },
  { type: 'message', id: 'e1', parentId: null, timestamp: T(1), message: { role: 'user', content: [{ type: 'text', text: 'Read the file' }], timestamp: Date.parse(T(1)) } },
  { type: 'message', id: 'e2', parentId: 'e1', timestamp: T(2), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'read it' }, { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.txt' } }], provider: 'prov', model: 'model-e', usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, stopReason: 'toolUse', timestamp: Date.parse(T(2)) } },
  { type: 'message', id: 'e3', parentId: 'e2', timestamp: T(3), message: { role: 'toolResult', toolCallId: 't1', toolName: 'read', content: [{ type: 'text', text: 'hello' }], isError: false, timestamp: Date.parse(T(3)) } },
  { type: 'message', id: 'dead', parentId: 'e1', timestamp: T(3), message: { role: 'assistant', content: [{ type: 'text', text: 'a branch left behind' }], timestamp: Date.parse(T(3)) } },
  { type: 'compaction', id: 'e4', parentId: 'e3', timestamp: T(4), summary: 'Read a.txt.' },
  { type: 'message', id: 'e5', parentId: 'e4', timestamp: T(5), message: { role: 'assistant', content: [{ type: 'text', text: 'It says hello.' }], provider: 'prov', model: 'model-e', stopReason: 'stop', timestamp: Date.parse(T(5)) } },
])

const opencode = {
  info: { id: 'ses_1', title: 'Rename', version: '0.9.0', directory: '/work/demo', time: { created: Date.parse(T(0)), updated: Date.parse(T(9)) } },
  messages: [
    { info: { id: 'msg_1', role: 'user', time: { created: Date.parse(T(1)) } }, parts: [{ type: 'text', text: 'Rename foo to bar' }] },
    {
      info: { id: 'msg_2', role: 'assistant', modelID: 'model-f', providerID: 'prov', time: { created: Date.parse(T(2)) } },
      parts: [
        { type: 'step-start' },
        { type: 'reasoning', text: 'grep first' },
        { type: 'tool', callID: 'call_1', tool: 'grep', state: { status: 'completed', input: { pattern: 'foo' }, output: 'x.ts:1', time: { end: Date.parse(T(3)) } } },
        { type: 'step-finish', tokens: { input: 5, output: 3, reasoning: 1, cache: { read: 2, write: 0 } }, reason: 'tool-calls' },
        { type: 'step-start' },
        { type: 'text', text: 'Renamed.' },
        { type: 'step-finish', tokens: { input: 6, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, reason: 'stop' },
      ],
    },
  ],
}

const lettaLocal = {
  'messages.jsonl': jsonl([
    { id: 'm1', role: 'user', content: [{ type: 'text', text: 'Hi' }], timestamp: Date.parse(T(1)) },
    { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Hello.' }], api: 'x', provider: 'prov', model: 'model-g', stopReason: 'stop', timestamp: Date.parse(T(2)) },
  ]),
  'conversation.json': JSON.stringify({ id: 'conv-local-1', agent_id: 'agent-local-1', summary: 'Greeting', created_at: T(0) }),
  'system-prompt.json': JSON.stringify({ content: 'You are a stateful agent.' }),
}

const lettaRows = jsonl([
  { id: 'r1', message_type: 'user_message', date: T(1), content: 'Hey' },
  { id: 'r2', message_type: 'reasoning_message', date: T(2), step_id: 'st1', reasoning: 'answer' },
  { id: 'r2', message_type: 'tool_call_message', date: T(2), step_id: 'st1', tool_call: { tool_call_id: 'tc1', name: 'send_message', arguments: '{"message":"Hello there."}' } },
  { id: 'r3', message_type: 'tool_return_message', date: T(3), tool_call_id: 'tc1', status: 'success', tool_return: 'Sent' },
])

const atif = {
  schema_version: 'ATIF-v1.8',
  session_id: 'traj-1',
  agent: { name: 'some-agent', version: '2.0' },
  steps: [
    { step_id: 1, source: 'system', message: 'Be helpful.' },
    { step_id: 2, source: 'user', message: 'Search', timestamp: T(1) },
    { step_id: 3, source: 'agent', message: '', model_name: 'prov/model-h', timestamp: T(2), tool_calls: [{ tool_call_id: 'k1', function_name: 'task', arguments: { q: 'x' } }], observation: { results: [{ source_call_id: 'k1', content: 'done', subagent_trajectory_ref: [{ trajectory_id: 'traj-sub' }] }] } },
    { step_id: 4, source: 'agent', message: 'Found it.', timestamp: T(3), is_copied_context: false },
  ],
  subagent_trajectories: [{ schema_version: 'ATIF-v1.8', session_id: 'traj-sub', agent: { name: 'sub', version: '1' }, steps: [{ step_id: 1, source: 'user', message: 'x' }, { step_id: 2, source: 'agent', message: 'y' }] }],
}

// ---- adapters -------------------------------------------------------------------------------

test('chatgpt: the current branch, custom instructions as the prompt, a code call and its output, reasoning kept', () => {
  const { sessions, skipped } = parse('chatgpt', { 'conversation.json': JSON.stringify(chatgpt) })
  assert.equal(sessions.length, 1)
  const s = sessions[0]
  assert.equal(s.id, 'conv-1')
  assert.equal(s.title, 'Plotting')
  assert.equal(s.system, 'Likes plots.\n\nBe brief.')
  assert.deepEqual(s.turns.map((t) => t.role), ['user', 'assistant', 'assistant'])
  const [call, answer] = replies(s)
  assert.deepEqual(call.thinking, ['Plan\nUse matplotlib.'])
  assert.deepEqual(call.calls.map((c) => [c.name, JSON.parse(c.args).input, c.result?.output]), [['python', 'plot(x, x**2)', '<figure>']])
  assert.equal(answer.text, 'Here is the parabola.')
  assert.ok(!JSON.stringify(s).includes('discarded branch'))
  assert.equal(skipped['reasoning caption'], 1)
})

test('claude-code: one reply per API message, results linked, the rewound branch left out, the subagent linked to its call', () => {
  const { sessions } = parse('claude-code', { 'sess-1.jsonl': claudeMain, 'subagents/agent-sub1.jsonl': claudeSub })
  const [main, sub] = sessions
  assert.equal(main.id, 'sess-1')
  assert.equal(main.title, 'Fix the tests')
  assert.equal(main.sourceVersion, '9.9.9')
  assert.equal(main.cwd, '/work/demo')
  assert.deepEqual(main.turns.map((t) => t.role), ['user', 'assistant', 'assistant', 'assistant', 'user'])
  const [first] = replies(main)
  assert.deepEqual(first.thinking, ['Run them first.'])
  assert.deepEqual(first.calls[0].result, { output: '1 failing', isError: true, at: T(3) })
  assert.deepEqual(first.usage, { input: 10, output: 5, cacheRead: 100, cacheWrite: 0 })
  assert.equal(first.model, 'model-b')
  assert.ok(!JSON.stringify(main).includes('abandoned') && !JSON.stringify(main).includes('caveat'))
  assert.equal(sub.id, 'sess-1/sub1')
  assert.deepEqual(sub.parent, { session: 'sess-1', callId: 'tu-2' })
})

test('codex: base instructions as the prompt, harness context left out, calls and outputs, usage', () => {
  const { sessions, skipped } = parse('codex', { 'rollout.jsonl': codex })
  const s = sessions[0]
  assert.equal(s.id, 'codex-1')
  assert.equal(s.system, 'You are a coding agent.')
  assert.equal(s.sourceVersion, '1.2.3')
  assert.equal(skipped['harness context'], 1)
  const r = replies(s)
  assert.deepEqual(r.map((x) => x.calls.map((c) => c.name)), [['shell'], ['apply_patch'], []])
  assert.deepEqual(r[0].calls[0].result, { output: 'a.txt\n', isError: false, at: T(3) })
  assert.deepEqual(r[0].thinking, ['ls it'])
  assert.deepEqual(r[0].usage, { input: 30, output: 7, cacheRead: 20, cacheWrite: 0 })
  assert.equal(r[2].text, 'One file: a.txt')
})

test('pi: the branch shown last, a compaction as a summary, pi-ai messages one to one', () => {
  const { sessions } = parse('pi', { 's.jsonl': piSession })
  const s = sessions[0]
  assert.equal(s.id, 'pi-1')
  assert.deepEqual(s.turns.map((t) => t.role), ['user', 'assistant', 'summary', 'assistant'])
  const [r] = replies(s)
  assert.equal(r.provider, 'prov')
  assert.deepEqual(r.calls[0].result?.output, 'hello')
  assert.ok(!JSON.stringify(s).includes('left behind'))
})

test('opencode: each step is a model call, the tool part holds call and result', () => {
  const { sessions } = parse('opencode', { 'session.json': JSON.stringify(opencode) })
  const s = sessions[0]
  const r = replies(s)
  assert.equal(r.length, 2)
  assert.deepEqual(r[0].calls[0], { id: 'call_1', name: 'grep', args: '{"pattern":"foo"}', result: { output: 'x.ts:1', isError: false, at: T(3) } })
  assert.deepEqual(r[0].usage, { input: 5, output: 4, cacheRead: 2, cacheWrite: 0 })
  assert.equal(r[1].text, 'Renamed.')
})

test('strip before upload: only what the adapter never reads goes, and the same history comes out', async () => {
  const { STRIP_RULES, checkRules, stripText } = await import('../src/import/strip.ts')
  const rules = checkRules(JSON.parse(JSON.stringify(STRIP_RULES['claude-code'])))!
  const img = 'A'.repeat(50_000)
  const lines = claudeMain.trim().split('\n').map((l) => JSON.parse(l))
  // Log lines, an attachment on the chain, a pasted image and the tool's own copy of a result, as Claude Code writes them.
  const extra = [
    { type: 'api-request-blob', blob: 'x'.repeat(20_000) },
    { type: 'api-request', requestId: 'r', body: 'y'.repeat(5_000) },
    { type: 'queue-operation', operation: 'enqueue', content: 'z' },
    { type: 'attachment', uuid: 'att-1', parentUuid: lines[0].uuid, sessionId: lines[0].sessionId, attachment: { content: 'w'.repeat(30_000) } },
  ]
  const withImage = lines.map((l) => (l.type === 'user' && Array.isArray(l.message?.content) && l.message.content.some((p: { type?: string }) => p.type === 'tool_result')
    ? { ...l, toolUseResult: { stdout: 'v'.repeat(40_000), agentId: 'keep-me' }, message: { ...l.message, content: [...l.message.content, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img } }] } }
    : l))
  const text = [...extra.slice(0, 3), ...withImage, extra[3]].map((l) => JSON.stringify(l)).join('\n') + '\n'
  const stripped = stripText('sess-1.jsonl', text, rules)
  assert.ok(stripped.length < text.length / 3, `${stripped.length} of ${text.length}`)
  assert.ok(!stripped.includes('api-request') && !stripped.includes(img) && !stripped.includes('vvvv') && !stripped.includes('wwww'))
  assert.match(stripped, /"agentId":"keep-me"/)
  assert.match(stripped, /"uuid":"att-1"/, 'a line on the chain keeps its link')
  const a = parse('claude-code', { 'sess-1.jsonl': text })
  const b = parse('claude-code', { 'sess-1.jsonl': stripped })
  assert.deepEqual(b, a)
  // Other files and other sources go whole; a line that isn't JSON goes as it is.
  assert.equal(stripText('notes.txt', text, rules), text)
  assert.equal(stripText('a.jsonl', 'not json\n', rules), 'not json\n')
  assert.equal(checkRules({ files: 'x' }), undefined)
})

test('opencode 2.x: session_v2 and session_message rows, parts inline or in session_part, markers left out', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oc2-'))
  const file = path.join(dir, 'opencode.db')
  const db = new DatabaseSync(file)
  db.exec(`create table session_v2 (id text primary key, project_id text, parent_id text, slug text, directory text, title text, version text, time_created integer, time_updated integer);
    create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
    create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text);`)
  const ms = (sec: number) => Date.parse(T(sec))
  db.prepare('insert into session_v2 values (?,?,?,?,?,?,?,?,?)').run('ses_2', 'p', null, 'slug', '/work/demo', 'Rename foo', '2.0.1', ms(0), ms(9))
  const msg = db.prepare('insert into session_message values (?,?,?,?,?,?,?)')
  const at = (sec: number, data: object) => JSON.stringify({ time: { created: ms(sec) }, ...data })
  msg.run('m1', 'ses_2', 'system', 1, ms(0), ms(0), at(0, { text: 'Today is a day.', description: 'date' }))
  msg.run('m2', 'ses_2', 'user', 2, ms(1), ms(1), at(1, { text: 'Rename foo to bar', files: [], agents: [] }))
  msg.run('m3', 'ses_2', 'assistant', 3, ms(2), ms(3), at(2, {
    model: { id: 'model-x', providerID: 'prov' },
    content: [
      { type: 'reasoning', text: 'Find it first.' },
      { type: 'tool', id: 'call_a', name: 'shell', state: { status: 'completed', input: { command: 'grep -r foo' }, content: [{ type: 'text', text: 'x.ts:1' }] }, time: { completed: ms(3) } },
      { type: 'tool', id: 'call_b', name: 'shell', state: { status: 'error', input: { command: 'false' }, error: { type: 'tool.execution', message: 'exit 1' } } },
    ],
    finish: 'tool-calls',
    tokens: { input: 5, output: 4, reasoning: 1, cache: { read: 2, write: 0 } },
  }))
  msg.run('m4', 'ses_2', 'model-switched', 4, ms(4), ms(4), at(4, { model: { id: 'model-y' } }))
  // Parts kept apart: the row has no content.
  msg.run('m5', 'ses_2', 'assistant', 5, ms(5), ms(5), at(5, { model: { id: 'model-y', providerID: 'prov' }, finish: 'stop' }))
  db.prepare('insert into session_part values (?,?,?,?,?,?,?,?)').run('m5', 'ses_2', 0, 'text', null, ms(5), ms(5), JSON.stringify({ text: 'Renamed.' }))
  msg.run('m6', 'ses_2', 'synthetic', 6, ms(6), ms(6), at(6, { text: 'continue' }))
  msg.run('m7', 'ses_2', 'idle', 7, ms(7), ms(7), at(7, { outcome: 'succeeded' }))
  db.close()
  const got: LocalTranscript[] = []
  for await (const t of localTranscripts('opencode', file, {})) got.push(t)
  fs.rmSync(dir, { recursive: true, force: true })
  assert.equal(got.length, 1)
  const files = Object.fromEntries(await Promise.all(got[0].files.map(async (f) => [f.name, typeof f.read === 'function' ? await f.read() : ''])))
  const { sessions, skipped } = parse('opencode', files as Record<string, string>)
  const s = sessions[0]
  assert.equal(s.id, 'ses_2')
  assert.equal(s.title, 'Rename foo')
  assert.equal(s.cwd, '/work/demo')
  assert.deepEqual(s.turns.map((t) => t.role), ['user', 'assistant', 'assistant'])
  const r = replies(s)
  assert.deepEqual(r[0].thinking, ['Find it first.'])
  assert.deepEqual(r[0].calls.map((c) => [c.name, c.result?.output, c.result?.isError]), [['shell', 'x.ts:1', false], ['shell', 'exit 1', true]])
  assert.deepEqual(r[0].usage, { input: 5, output: 5, cacheRead: 2, cacheWrite: 0 })
  assert.equal(r[1].text, 'Renamed.')
  assert.deepEqual(skipped, { 'system message': 1, 'synthetic message': 1 })
})

test('letta and letta-code: a local conversation with its prompt, and Letta rows with send_message shown as text', () => {
  const local = parse('letta-code', lettaLocal).sessions[0]
  assert.equal(local.id, 'conv-local-1')
  assert.equal(local.system, 'You are a stateful agent.')
  assert.equal(local.title, 'Greeting')
  const rows = parse('letta', { 'rows.jsonl': lettaRows }, 'messages.jsonl#0').sessions[0]
  const [r] = replies(rows)
  assert.equal(r.text, 'Hello there.')
  assert.equal(r.calls[0].result?.output, 'Sent')
})

test('atif: steps to turns, the prompt kept, a subagent trajectory linked to its call', () => {
  const { sessions } = parse('atif', { 't.json': JSON.stringify(atif) })
  const [root, sub] = sessions
  assert.equal(root.system, 'Be helpful.')
  assert.equal(replies(root)[0].provider, 'prov')
  assert.equal(replies(root)[0].calls[0].child, 'traj-sub')
  assert.deepEqual(sub.parent, { session: 'traj-1', callId: 'k1' })
})

test('a file that is not the source\'s format is refused with its name', () => {
  assert.throws(() => parse('codex', { 'notes.jsonl': '{"hello":1}\n' }), /notes\.jsonl: not a Codex session/)
  assert.throws(() => parse('chatgpt', { 'x.json': '{}' }), /no ChatGPT conversations/)
})

// ---- records --------------------------------------------------------------------------------

test('records: the same keys on every run, provenance on each, every call with a result, imported marked', () => {
  const s = parse('claude-code', { 'sess-1.jsonl': claudeMain }).sessions[0]
  const ctx = { source: 'claude-code' as const, owner: 'did:plc:owner', agent: 'did:plc:agent', job: 'job1', importedAt: T(30) }
  const a = sessionWrites(s, ctx)
  const b = sessionWrites(s, { ...ctx, job: 'job2' })
  assert.deepEqual(a.writes.map((w) => `${w.collection}/${w.rkey}`), b.writes.map((w) => `${w.collection}/${w.rkey}`))
  assert.equal(new Set(a.writes.map((w) => w.rkey)).size, a.writes.length)
  const thread = a.writes[0]
  assert.equal(thread.collection, NSID.thread)
  assert.deepEqual({ ...(thread.value.imported as object), importedAt: undefined }, { source: 'claude-code', session: 'sess-1', job: 'job1', importer: 'languid-import/1', importedAt: undefined, sourceVersion: '9.9.9', model: 'model-b', startedAt: T(1), endedAt: T(10), cwd: '/work/demo' })
  for (const w of a.writes) assert.ok(w.value.imported, `${w.collection} has imported`)
  const users = a.writes.filter((w) => w.collection === NSID.message && w.value.role === 'user')
  assert.ok(users.every((w) => w.value.author === 'did:plc:owner' && w.value.via === 'import'))
  const calls = a.writes.filter((w) => w.collection === NSID.toolCall)
  const results = a.writes.filter((w) => w.collection === NSID.toolResult)
  assert.equal(calls.length, results.length)
  assert.ok(results.every((r) => calls.some((c) => c.rkey === r.value.call)))
  // Keys sort as the session went: thread, then its records in order.
  const keys = a.writes.map((w) => w.rkey)
  assert.deepEqual([...keys].sort(), keys)
  // A session that grew keeps its earlier keys.
  const grown = { ...s, turns: [...s.turns, { role: 'user' as const, text: 'more', at: T(20) }] }
  const c = sessionWrites(grown, ctx)
  assert.deepEqual(c.writes.slice(0, a.writes.length).map((w) => w.rkey), keys)
})

test('training data: imported history without tool schemas gets them from its calls', () => {
  const tools = toolsFromCalls({ schema_version: 'ATIF-v1.8', agent: { name: 'a', version: '1' }, steps: [{ step_id: 1, source: 'agent', message: '', tool_calls: [{ tool_call_id: 'a', function_name: 'Bash', arguments: { command: 'ls' } }, { tool_call_id: 'b', function_name: 'Bash', arguments: { timeout: 5 } }] }] })
  assert.deepEqual(tools, [{ type: 'function', function: { name: 'Bash', description: '', parameters: { type: 'object', properties: { command: {}, timeout: {} } } } }])
})

// ---- the CLI's reading ----------------------------------------------------------------------

/** A stored (uncompressed) and a deflated entry, as a zip file. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [i, [name, text]] of Object.entries(files).entries()) {
    const raw = Buffer.from(text)
    const data = i % 2 ? zlib.deflateRawSync(raw) : raw
    const n = Buffer.from(name)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0)
    h.writeUInt16LE(i % 2 ? 8 : 0, 8)
    h.writeUInt32LE(data.length, 18)
    h.writeUInt32LE(raw.length, 22)
    h.writeUInt16LE(n.length, 26)
    locals.push(h, n, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(i % 2 ? 8 : 0, 10)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

test('CLI reading: a ChatGPT zip split into conversations without reading it whole; JSON lists in any chunking', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const convs = [chatgpt[0], { ...chatgpt[0], id: 'conv-2', title: 'tricky ],{"' }]
  const file = path.join(dir, 'export.zip')
  fs.writeFileSync(file, zip({ 'chat.html': '<html>', 'conversations.json': JSON.stringify(convs) }))
  const entries = zipEntries(file)
  assert.deepEqual(entries.map((e) => e.name), ['chat.html', 'conversations.json'])
  let text = ''
  for await (const c of zipStream(file, entries[1])) text += c
  assert.equal(text, JSON.stringify(convs))
  const got: LocalTranscript[] = []
  for await (const x of localTranscripts('chatgpt', file, {})) got.push(x)
  assert.deepEqual(got.map((g) => g.name), ['conversations.json#1', 'conversations.json#2'])
  const src = JSON.stringify(convs, null, 2)
  for (const size of [1, 7, 4096]) {
    const chunks = async function* () {
      for (let i = 0; i < src.length; i += size) yield src.slice(i, i + size)
    }
    const items: unknown[] = []
    for await (const x of jsonListItems(chunks())) items.push(JSON.parse(x))
    assert.deepEqual(items, convs)
  }
})

test('CLI upload: big files in pieces, calls under the size limit, chunk numbers in order, done on the last', async () => {
  const calls: Record<string, unknown>[] = []
  const client = { importTranscripts: async (b: Record<string, unknown>) => (calls.push(b), { job: 'j1', status: 'uploading', chunks: calls.length }), getImport: async () => { throw new Error('unused') } }
  const big = 'x'.repeat(9 * 1024 * 1024)
  const list = async function* (): AsyncGenerator<LocalTranscript> {
    yield { name: 'a', files: [{ name: 'a.jsonl', read: () => big }] }
    yield { name: 'b', files: [{ name: 'b.jsonl', read: () => 'small' }] }
  }
  const r = await uploadTranscripts(client, 'codex', list())
  assert.equal(r.transcripts, 2)
  assert.equal(calls[0].source, 'codex')
  assert.ok(calls.every((c) => Buffer.byteLength(JSON.stringify(c)) < 16 * 1024 * 1024))
  // The first call makes the job (and learns whether the service streams); the parts follow, numbered in order.
  assert.equal(calls[0].items, undefined)
  const parts = calls.filter((c) => c.items)
  assert.deepEqual(parts.map((c) => c.chunk), parts.map((_, i) => i))
  assert.equal(calls.at(-1)!.done, true)
  const items = parts.flatMap((c) => c.items as { transcript: string; text: string }[])
  assert.equal(items.filter((i) => i.transcript === 'a').map((i) => i.text).join(''), big)
})

// ---- the service ----------------------------------------------------------------------------

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('service: an import is a job that writes private history, a rerun writes nothing new, and nothing runs', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-svc-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { waitForImport } = await import('../src/import-cli.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ti${sfx}.test`)
  const entry = await createAgent(state, `t${sfx}`)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, discord: false } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, entry.name)

  // An upload call over the cap is refused with 413 before it is read whole, and nothing is kept: by its stated
  // length, and counted as it streams in when it states none.
  process.env.LANGUID_IMPORT_REQUEST_MB = String(64 / 1024)
  try {
    const endpoint = `${url}/xrpc/ai.languid.agent.importTranscripts`
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    const body = JSON.stringify({ agent: entry.name, source: 'codex', items: [{ transcript: 't', file: 'f', text: 'x'.repeat(200 * 1024) }], chunk: 0 })
    const stated = await fetch(endpoint, { method: 'POST', headers, body })
    assert.equal(stated.status, 413)
    assert.equal(((await stated.json()) as { message: string }).message, 'That import is too big: the limit is 0.1 MB a request.')
    const enc = new TextEncoder().encode(body)
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < enc.length; i += 16 * 1024) c.enqueue(enc.slice(i, i + 16 * 1024))
        c.close()
      },
    })
    const streamed = await fetch(endpoint, { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit)
    assert.equal(streamed.status, 413)
    assert.match(((await streamed.json()) as { message: string }).message, /That import is too big/)
    assert.equal(fs.existsSync(path.join(process.env.LANGUID_HOME!, 'import-jobs')) ? fs.readdirSync(path.join(process.env.LANGUID_HOME!, 'import-jobs')).length : 0, 0, 'nothing staged')
  } finally {
    delete process.env.LANGUID_IMPORT_REQUEST_MB
  }

  const mine = await client.createThread('mine')
  const before = (await client.listThreads()).length
  const list = async function* (): AsyncGenerator<LocalTranscript> {
    yield { name: 'demo/sess-1.jsonl', files: [{ name: 'sess-1.jsonl', read: () => claudeMain }, { name: 'subagents/agent-sub1.jsonl', read: () => claudeSub }] }
    yield { name: 'broken.jsonl', files: [{ name: 'broken.jsonl', read: () => '{"nope":1}\n' }] }
  }
  const quiet = () => undefined
  // A dry run counts and writes nothing.
  const dry = await waitForImport(client, (await uploadTranscripts(client, 'claude-code', list(), { dryRun: true })).job, quiet)
  assert.equal(dry.status, 'done')
  assert.equal(dry.counts.sessions, 2)
  assert.equal((await client.listThreads()).length, before)

  const first = await waitForImport(client, (await uploadTranscripts(client, 'claude-code', list())).job, quiet)
  assert.equal(first.status, 'done')
  assert.equal(first.counts.sessions, 2)
  assert.equal(first.errors.length, 1)
  assert.match(first.errors[0].error, /not a Claude Code session/)
  assert.ok(first.counts.written > 10)
  const threads = await client.listThreads()
  // The subagent's thread is a task thread: listed under its parent, not on its own.
  assert.equal(threads.length, before + 1)
  const imported = threads.find((x) => x.rkey !== mine && x.title === 'Fix the tests')!
  assert.ok(imported, 'the imported thread is listed with its title')
  assert.equal(imported.imported, 'claude-code', 'and says where it came from')
  assert.equal(threads.find((x) => x.rkey === mine)?.imported, undefined)
  const traj = await client.exportTrajectory(imported.rkey)
  assert.equal((traj.extra as { imported?: { source?: string } }).imported?.source, 'claude-code')
  assert.ok(traj.steps.some((s) => s.source === 'agent' && s.tool_calls?.some((c) => c.function_name === 'Bash')))
  assert.ok(!traj.steps.some((s) => s.source === 'system'), 'no prompt of Languid\'s is made up for imported history')
  assert.equal(traj.subagent_trajectories?.length, 1)
  assert.match(JSON.stringify(traj), /found it/)
  // Private: the records are in the agent's space, not its public repo.
  assert.match(String((traj.extra as { thread?: { record?: string } }).thread?.record), /space/)

  // Again: the same keys, nothing new written but the thread's provenance.
  const again = await waitForImport(client, (await uploadTranscripts(client, 'claude-code', list())).job, quiet)
  assert.equal(again.status, 'done')
  assert.equal((await client.listThreads()).length, before + 1)
  assert.ok(again.counts.unchanged >= first.counts.written - 2, `${again.counts.unchanged} unchanged of ${first.counts.written}`)

  // Nothing ran: the thread ends where the transcript did, with no reply of Languid's after it.
  const again2 = await client.exportTrajectory(imported.rkey)
  assert.equal(again2.steps.at(-1)?.message, 'Thanks')
})

test('threads page: imported threads carry their tool, and a filter picks one tool', async () => {
  const { threadsPage } = await import('../src/threads-page.ts')
  const p = threadsPage({ agent: 'demo', q: '', archived: false, source: 'claude-code', sources: [{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }], threads: [{ rkey: 'r1', name: 'Fix the tests', updatedAt: T(1), source: 'Claude Code' }] })
  const html = String((p as { body?: unknown }).body ?? JSON.stringify(p))
  assert.match(html, /<span class="k-tag">Claude Code<\/span>/)
  assert.match(html, /aria-label="From"/)
  assert.match(html, /href="[^"]*source=codex"[^>]*>Codex</)
  assert.match(html, /source=claude-code"[^>]*aria-current="true">Claude Code</)
  assert.match(html, /name="source" value="claude-code"/)
})

test('a dry run reads on this computer with the service\'s adapters and uploads nothing', async (t) => {
  const http = await import('node:http')
  const { spawn } = await import('node:child_process')
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x')
    seen.push(url.pathname)
    const json = (body: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/xrpc/_health') return json({ version: 'test' })
    if (url.pathname === '/xrpc/ai.languid.session.get') return json({ agents: ['scout'], agentHandles: { scout: 'scout.test' } })
    if (url.pathname === '/xrpc/ai.languid.agent.checkImport') return json({ conversations: 1, imported: 0, partial: 0, new: 1 })
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-dry-'))
  const dir = path.join(home, 'sessions')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'rollout-1.jsonl'), codex)
  t.after(() => {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const port = (server.address() as net.AddressInfo).port
  const cli = path.resolve(import.meta.dirname, '../src/cli.ts')
  // Run apart (the stub answers from this process meanwhile).
  const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', cli, 'import', 'codex', dir, 'scout.test', '--dry-run'], { env: { ...process.env, LANGUID_HOME: home, LANGUID_SERVER: `http://127.0.0.1:${port}`, LANGUID_SERVER_TOKEN: 'tok' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /scout\.test would get 1 conversation: 4 messages, 2 tool calls \(1 file, \d+ KB to send of \d+ KB on disk\)/)
  assert.match(r.stdout, /1 conversation: 1 new/)
  assert.ok(!seen.some((p) => p.includes('importTranscripts') || p.includes('getImport')), seen.join(' '))
})

test('a big import goes as several jobs, each written before the next is sent', async () => {
  const { importInJobs } = await import('../src/import-cli.ts')
  const log: string[] = []
  let jobs = 0
  const done = new Set<string>()
  const client = {
    importTranscripts: async (b: Record<string, unknown>) => {
      const job = typeof b.job === 'string' ? b.job : `j${++jobs}`
      // A new job only once the one before it is written.
      if (!b.job && jobs > 1) assert.ok(done.has(`j${jobs - 1}`), 'the next job waits for the last')
      for (const i of (b.items as { transcript: string }[] | undefined) ?? []) log.push(`${job}:${i.transcript}`)
      return { job, status: b.done ? 'queued' : 'uploading', chunks: 0 }
    },
    getImport: async (job: string) => {
      done.add(job)
      return { id: job, status: 'done', source: 'codex', agent: 'a', chunks: 1, bytes: 1, counts: { sessions: 1, written: 2 }, skipped: {}, errors: [] }
    },
  }
  const list = async function* (): AsyncGenerator<LocalTranscript> {
    for (const name of ['a', 'b', 'c', 'd', 'e']) yield { name, files: [{ name: `${name}.jsonl`, read: () => 'x'.repeat(400) }] }
  }
  const r = await importInJobs(client, 'codex', list(), { maxBytes: 1000 })
  assert.equal(r.transcripts, 5)
  assert.equal(r.jobs.length, 3)
  assert.deepEqual([...new Set(log.map((l) => l.split(':')[1]))], ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(log.map((l) => l.split(':')[0]), ['j1', 'j1', 'j2', 'j2', 'j3'])
})
