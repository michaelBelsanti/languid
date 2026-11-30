// The conversation and tool lexicons (lexicons/ai.languid.conversation.*, ai.languid.tool.*) accept
// records in the shapes src/store.ts writes, typed with src/records.ts so the two can't drift far.
// No dev stack needed.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { jsonToLex, Lexicons } from '@atproto/lexicon'
import type { Message, Summary, Thread, ToolCall, ToolJob, ToolResult } from '../src/records.ts'

const root = path.resolve(import.meta.dirname, '..')
const lexicons = () => new Lexicons(fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8'))))
const valid = (lex: Lexicons, nsid: string, value: object) => lex.assertValidRecord(nsid, jsonToLex({ $type: nsid, ...value }))

const t = '2026-11-30T00:00:00.000Z'
const cid = 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m'
const blobCid = 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy'
const blob = (mimeType: string) => ({ $type: 'blob' as const, ref: { $link: blobCid }, mimeType, size: 120 })
const spaceRef = { uri: 'at://did:plc:owner/space/ai.languid.space.agent/sam/did:plc:agent/ai.languid.run.wakeup/abc', cid }

test('thread, message and summary records validate', () => {
  const lex = lexicons()
  const thread: Thread = { title: 'Plans', createdAt: t, autoTitled: true, model: { provider: 'anthropic', id: 'claude-x', reasoning: 'high' }, parent: { thread: '3lb2c', call: '3lb2d', wake: true }, awaiting: { since: t, need: 'a yes' }, idleCompaction: false }
  valid(lex, 'ai.languid.conversation.thread', thread)
  const user: Message = {
    thread: '3lb2c',
    role: 'user',
    author: 'did:plc:owner',
    via: 'discord',
    clientMessageId: 'abc-1',
    parts: [
      { type: 'text', text: 'hi' },
      { type: 'image', mimeType: 'image/png', size: 120, image: blob('image/png') },
      { type: 'image', mimeType: 'image/jpeg', size: 9, sha256: 'ab'.repeat(32) },
    ],
    createdAt: t,
  }
  valid(lex, 'ai.languid.conversation.message', user)
  const snap = { sha256: 'cd'.repeat(32), blob: blob('application/json') }
  const reply: Message = {
    serviceProof: 'proof',
    thread: '3lb2c',
    role: 'assistant',
    author: 'did:plc:agent',
    wakeup: spaceRef,
    parts: [
      { type: 'thinking', thinking: '', signature: 'sig', redacted: true },
      { type: 'text', text: 'hello' },
    ],
    contextEnd: '3lb2c',
    blocks: [{ label: 'persona', cid }],
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-x',
    stopReason: 'toolUse',
    usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 5 },
    context: { system: snap, tools: snap, permissions: snap, env: { date: t, harness: 'abc123', via: 'web', machine: spaceRef, approval: 'ask' } },
    reasoningEffort: 'high',
    costUsdMicros: 1234,
    chargedUsdMicros: 1500,
    requestStartedAt: t,
    latencyMs: 900,
    createdAt: t,
  }
  valid(lex, 'ai.languid.conversation.message', reply)
  assert.throws(() => valid(lex, 'ai.languid.conversation.message', { ...reply, role: 'system' }), /role/)
  assert.throws(() => valid(lex, 'ai.languid.conversation.message', { ...reply, latencyMs: 1.5 }), /latencyMs/)
  const summary: Summary = { thread: '3lb2c', firstKept: '3lb2e', summary: 'so far', messageCount: 12, tokensBefore: 90000, trigger: 'idle', provider: 'anthropic', model: 'claude-x', usage: reply.usage, createdAt: t }
  valid(lex, 'ai.languid.conversation.summary', summary)
})

test('tool call, result and job records validate, old field names too', () => {
  const lex = lexicons()
  const call: ToolCall = { serviceProof: 'p', thread: '3lb2c', message: '3lb2d', callId: 'toolu_1', index: 0, tool: 'bash', argumentsJson: '{"command":"ls"}', placement: { mode: 'preferred', computers: ['3lb2f'] }, assignedComputer: '3lb2f', cwd: '/home/me', createdAt: t }
  valid(lex, 'ai.languid.tool.call', call)
  // Before Nov 15: assignedMachine and placement.machines.
  const { assignedComputer: _, placement: __, ...rest } = call
  valid(lex, 'ai.languid.tool.call', { ...rest, assignedMachine: '3lb2f', placement: { mode: 'pinned', machines: ['3lb2f'] } })
  const result: ToolResult = {
    thread: '3lb2c',
    call: '3lb2g',
    callId: 'toolu_1',
    tool: 'xrpc',
    computer: '3lb2f',
    output: 'ok',
    content: [{ type: 'text', text: 'ok' }, { type: 'image', mimeType: 'image/png', size: 120, image: blob('image/png') }],
    isError: false,
    nestedCalls: [{ method: 'com.atproto.repo.listRecords', argumentsJson: '{}', status: 'ok', durationMs: 12 }],
    decision: { by: 'owner', approved: true, auto: { decision: 'inbox', reason: 'not covered' } },
    startedAt: t,
    finishedAt: t,
  }
  valid(lex, 'ai.languid.tool.result', result)
  const job: ToolJob = { thread: '3lb2c', call: '3lb2g', callId: 'toolu_1', computer: '3lb2f', command: 'npm test', logPath: '/tmp/j/output.log', status: 'exited', exitCode: -1, tail: 'done', startedAt: t, finishedAt: t }
  valid(lex, 'ai.languid.tool.job', job)
})
