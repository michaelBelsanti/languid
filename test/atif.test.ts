// The ATIF exporter (src/atif.ts) and the snapshot helpers (src/trace.ts), on records made up here.
// No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { atifProblems, toAtif, type AtifSource } from '../src/atif.ts'
import { snapshotBytes, SnapshotCache, canonical } from '../src/trace.ts'
import type { BlobRef } from '../src/records.ts'

/** A value at a dotted path inside an export's `extra`, for assertions. */
const pick = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)

const space = 'at://did:plc:owner/space/ai.languid.space.agent/a/did:plc:agent'
const rec = <T>(collection: string, rkey: string, value: T) => ({ uri: `${space}/${collection}/${rkey}`, collection, rkey, cid: `cid-${rkey}`, value })
const blob = (cid: string): BlobRef => ({ $type: 'blob', ref: { $link: cid }, mimeType: 'application/json', size: 1 })
const snap = (cid: string, sha: string) => ({ sha256: sha.padEnd(64, '0'), blob: blob(cid) })
const ctx = (sys: string, tools = 'tools1') => ({ system: snap(sys, sys), tools: snap(tools, tools), permissions: snap('perm1', 'perm1'), env: { date: '2026-11-30T00:00:00.000Z', via: 'web' } })
const usage = { input: 100, output: 20, cacheRead: 50, cacheWrite: 10 }

function source(): AtifSource {
  const t = (n: number) => `2026-11-30T00:00:${String(n).padStart(2, '0')}.000Z`
  return {
    agent: { name: 'scout', did: 'did:plc:agent', version: 'abc123' },
    threads: [rec('ai.languid.conversation.thread', 't1', { title: 'Main', createdAt: t(0) }), rec('ai.languid.conversation.thread', 't2', { title: 'Task', createdAt: t(3), parent: { thread: 't1', call: 'c1', wake: true } })],
    messages: [
      rec('ai.languid.conversation.message', 'm1', { thread: 't1', role: 'user', author: 'did:plc:owner', via: 'web', parts: [{ type: 'text', text: 'Look it up' }], createdAt: t(1) }),
      rec('ai.languid.conversation.message', 'm2', {
        thread: 't1', role: 'assistant', author: 'did:plc:agent', contextEnd: 'm1', provider: 'xai', model: 'grok', stopReason: 'toolUse', usage,
        parts: [{ type: 'thinking', thinking: 'I should use a task.' }, { type: 'text', text: 'On it.' }],
        context: ctx('sysA'), reasoningEffort: 'high', costUsdMicros: 1500, chargedUsdMicros: 1575, requestStartedAt: t(1), latencyMs: 900, createdAt: t(2),
      }),
      rec('ai.languid.conversation.message', 'm3', { thread: 't2', role: 'user', author: 'did:plc:agent', parts: [{ type: 'text', text: 'Find it' }], createdAt: t(3) }),
      rec('ai.languid.conversation.message', 'm4', { thread: 't2', role: 'assistant', author: 'did:plc:agent', contextEnd: 'm3', provider: 'xai', model: 'grok', stopReason: 'stop', usage, parts: [{ type: 'text', text: '42' }], context: ctx('sysB'), createdAt: t(4) }),
      rec('ai.languid.conversation.message', 'm5', { thread: 't1', role: 'user', author: 'did:plc:agent', via: 'task', task: 't2', parts: [{ type: 'text', text: 'Task t2 finished: 42' }], createdAt: t(5) }),
      // The system prompt changed (the date, say): a new system step before this call.
      rec('ai.languid.conversation.message', 'm6', { thread: 't1', role: 'assistant', author: 'did:plc:agent', contextEnd: 'm5', provider: 'xai', model: 'grok', stopReason: 'stop', usage, parts: [{ type: 'text', text: 'It is 42.' }], context: ctx('sysC'), createdAt: t(6) }),
      rec('ai.languid.conversation.message', 'm7', { thread: 't1', role: 'user', author: 'did:plc:owner', parts: [{ type: 'text', text: 'Thanks' }], createdAt: t(8) }),
      rec('ai.languid.conversation.message', 'm8', { thread: 't1', role: 'assistant', author: 'did:plc:agent', contextEnd: 'm7', provider: 'xai', model: 'grok', stopReason: 'aborted', parts: [], createdAt: t(9) }),
    ],
    calls: [rec('ai.languid.tool.call', 'c1', { thread: 't1', message: 'm2', callId: 'call-1', index: 0, tool: 'task', argumentsJson: '{"prompt":"Find it"}', createdAt: t(2) })],
    results: [rec('ai.languid.tool.result', 'r1', { thread: 't1', call: 'c1', callId: 'call-1', tool: 'task', output: 'Task t2 started.', isError: false, decision: { by: 'auto', approved: true, reason: 'covered', auto: { decision: 'approved', reason: 'covered' } }, startedAt: t(2), finishedAt: t(3) })],
    summaries: [rec('ai.languid.conversation.summary', 's1', { thread: 't1', firstKept: 'm5', summary: 'The owner asked; a task found 42.', messageCount: 2, tokensBefore: 9000, trigger: 'threshold', provider: 'xai', model: 'grok', createdAt: t(7) })],
    runs: [rec('ai.languid.run', 'run1', { kind: 'chat', via: 'web', thread: 't1', model: 'xai/grok', status: 'stopped', startedAt: t(8), finishedAt: t(9), durationMs: 1000, modelCalls: 1, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsdMicros: 0, chargedUsdMicros: 0, toolCalls: 0, approvals: { asked: 0, approved: 0, denied: 0, auto: 0 }, createdAt: t(9) })],
    evalCases: [rec('ai.languid.eval.case', 'saved-m6', { origin: { message: { uri: `${space}/ai.languid.conversation.message/m6` }, verdict: 'good', note: 'right answer' } })],
    snapshots: new Map<string, { kind?: string; value?: unknown }>([
      ['sysA', { kind: 'system', value: 'You are scout. Monday.' }],
      ['sysB', { kind: 'system', value: 'You are scout, on a task.' }],
      ['sysC', { kind: 'system', value: 'You are scout. Tuesday.' }],
      ['tools1', { kind: 'tools', value: [{ name: 'task', description: 'Start a task', parameters: { type: 'object', properties: { prompt: { type: 'string' } } } }] }],
      ['perm1', { kind: 'permissions', value: { approval: 'auto', policy: {}, computers: {}, mcp: {} } }],
    ]),
    reconstructedSystem: 'today',
  } as unknown as AtifSource
}

test('a thread becomes a valid ATIF trajectory: system steps, tool linkage, metrics, outcomes', () => {
  const t = toAtif(source(), 't1')
  assert.deepEqual(atifProblems(t), [])
  assert.equal(t.schema_version, 'ATIF-v1.8')
  assert.equal(t.session_id, 't1')
  assert.deepEqual(t.agent.tool_definitions, [{ type: 'function', function: { name: 'task', description: 'Start a task', parameters: { type: 'object', properties: { prompt: { type: 'string' } } } } }])
  assert.equal(t.agent.model_name, 'xai/grok')
  const [sys, user, reply] = t.steps
  assert.deepEqual([sys.source, sys.message, sys.step_id], ['system', 'You are scout. Monday.', 1])
  assert.equal(user.source, 'user')
  assert.equal(reply.source, 'agent')
  assert.equal(reply.reasoning_content, 'I should use a task.')
  assert.equal(reply.reasoning_effort, 'high')
  assert.deepEqual(reply.tool_calls?.[0].arguments, { prompt: 'Find it' })
  assert.equal(reply.observation?.results[0].source_call_id, reply.tool_calls?.[0].tool_call_id)
  assert.deepEqual(pick(reply.tool_calls?.[0].extra, 'decision.by'), 'auto')
  assert.deepEqual(reply.metrics, { prompt_tokens: 160, completion_tokens: 20, cached_tokens: 50, cost_usd: 0.0015, extra: { cache_creation_input_tokens: 10, charged_usd: 0.001575 } })
  assert.equal(reply.llm_call_count, 1)
  assert.equal(pick(reply.extra, 'latency_ms'), 900)
  // The changed prompt is a new system step right before the call that saw it.
  const i = t.steps.findIndex((s) => s.message === 'It is 42.')
  assert.deepEqual([t.steps[i - 1].source, t.steps[i - 1].message], ['system', 'You are scout. Tuesday.'])
  assert.equal(t.steps.filter((s) => s.source === 'system' && !pick(s.extra, 'context_management')).length, 2)
  // Outcomes: saved as a standard; stopped, with its run.
  assert.equal(pick(t.steps[i].extra, 'outcome.saved_as_eval.0.verdict'), 'good')
  const stopped = t.steps.at(-1)!
  assert.equal(pick(stopped.extra, 'outcome.stopped'), true)
  assert.equal(pick(stopped.extra, 'run.status'), 'stopped')
  assert.equal(t.final_metrics?.total_prompt_tokens, 320, "this thread's calls; the task's are in its own")
  assert.equal(t.final_metrics?.total_steps, t.steps.length)
  assert.ok(pick(t.extra, 'permission_snapshots'))
})

test('compaction: a summary step marks the boundary, then copies of what it kept', () => {
  const t = toAtif(source(), 't1')
  const at = t.steps.findIndex((s) => pick(s.extra, 'context_management'))
  assert.ok(at > 0)
  assert.deepEqual(pick(t.steps[at].extra, 'context_management'), { type: 'compaction', boundary: 'replace', trigger: 'threshold', first_kept: 'm5', message_count: 2, tokens_before: 9000, model: 'xai/grok' })
  const copies = t.steps.filter((s) => s.is_copied_context)
  assert.deepEqual(copies.map((s) => s.message), ['Task t2 finished: 42', 'It is 42.'])
  assert.ok(copies.every((s) => s.metrics === undefined && s.llm_call_count === undefined), 'copies carry no metrics')
  assert.equal(t.steps.indexOf(copies[0]), at + 1)
  assert.equal(t.final_metrics?.extra?.llm_calls, 3, 'copies are not counted')
})

test('an owner mark ends at the original completed reply, never a copy or a different version', async () => {
  const { attachMark, latestReply } = await import('../src/thread-mark.ts')
  const src = source()
  const t = toAtif(src, 't1')
  const reply = latestReply(src.messages, 't1')!
  assert.equal(reply.rkey, 'm6')
  const uri = reply.uri.replace('at://did:plc:owner/space/', 'at:space/did:plc:owner/')
  const mark = { ref: 't1', kind: 'good' as const, at: reply.value.createdAt, through: { uri, cid: reply.cid } }
  attachMark(t, src.messages, { ...mark, through: { uri, cid: 'changed' } })
  assert.equal(t.extra?.trace_mark, undefined)
  attachMark(t, src.messages, mark)
  const original = t.steps.find((s) => !s.is_copied_context && s.extra?.record === reply.uri)!
  assert.equal(pick(t.extra, 'trace_mark.through_step_id'), original.step_id)
  assert.deepEqual(atifProblems(t), [])
  assert.equal(toAtif(src, 't1').extra?.trace_mark, undefined)
})

test('task threads are embedded and linked from the call that started them', () => {
  const t = toAtif(source(), 't1')
  assert.equal(t.subagent_trajectories?.length, 1)
  const sub = t.subagent_trajectories![0]
  assert.equal(sub.trajectory_id, 't2')
  assert.equal(sub.steps[0].message, 'You are scout, on a task.')
  const reply = t.steps.find((s) => s.tool_calls?.length)!
  assert.deepEqual(reply.observation?.results[0].subagent_trajectory_ref, [{ trajectory_id: 't2', session_id: 't2' }])
  // Exporting the task alone works too.
  assert.deepEqual(atifProblems(toAtif(source(), 't2')), [])
})

test('older messages without snapshots get today\'s prompt, marked reconstructed; copied seeds are marked', () => {
  const src = source()
  for (const m of src.messages) Reflect.deleteProperty(m.value, 'context')
  src.copied = new Set(['m1'])
  const t = toAtif(src, 't1')
  assert.deepEqual(atifProblems(t), [])
  assert.deepEqual([t.steps[0].source, t.steps[0].message, pick(t.steps[0].extra, 'reconstructed')], ['system', 'today', true])
  assert.equal(t.steps.filter((s) => s.source === 'system' && !pick(s.extra, 'context_management')).length, 1)
  assert.equal(t.steps[1].is_copied_context, true)
  assert.equal(t.agent.tool_definitions, undefined)
})

test('atifProblems catches what a validator would refuse', () => {
  const t = toAtif(source(), 't1')
  t.steps[1].step_id = 7
  Object.assign(t.steps[0], { model_name: 'x' })
  t.steps[2].observation!.results[0].source_call_id = 'nope'
  const p = atifProblems(t)
  assert.ok(p.some((x) => /step_id 7/.test(x)))
  assert.ok(p.some((x) => /model_name is for agent steps/.test(x)))
  assert.ok(p.some((x) => /unknown call nope/.test(x)))
})

test('snapshots hash canonical JSON, so key order does not matter, and the cache keeps the newest', () => {
  const a = snapshotBytes('tools', [{ name: 'x', parameters: { b: 1, a: 2 } }])
  const b = snapshotBytes('tools', [{ parameters: { a: 2, b: 1 }, name: 'x' }])
  assert.equal(a.sha256, b.sha256)
  assert.match(a.sha256, /^[0-9a-f]{64}$/)
  assert.notEqual(snapshotBytes('system', 'x').sha256, snapshotBytes('tools', 'x').sha256)
  assert.equal(canonical({ b: 1, a: { d: 1, c: 2 } }), '{"a":{"c":2,"d":1},"b":1}')
  const c = new SnapshotCache(2)
  c.set('1', blob('a'))
  c.set('2', blob('b'))
  c.get('1')
  c.set('3', blob('c'))
  assert.ok(c.get('1') && c.get('3') && !c.get('2'))
})
