// test/letta-import.test.ts runs this in a Node with a small heap: 200,000 synthetic Letta messages (~400 MB) pulled
// into a stand-in for importRecords, stopped by a dropped connection part way, then run again. Prints a JSON summary.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ImportWrite } from '../../src/letta-import.ts'

const AGENT = 'agent-0000'
const silent = { step: () => undefined, line: () => undefined, done: () => undefined }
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

const { pullLetta } = await import('../../src/letta-export.ts')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-letta-big-'))
const N = 200_000
const filler = 'x'.repeat(2000)
const t0 = Date.parse('2025-01-01T00:00:00Z')
// Synthetic: a user message, then a step with a tool call, then its return, then the reply; ~2 KB each.
const row = (i: number) => {
  const date = new Date(t0 + i * 1000).toISOString()
  const k = i % 4
  if (k === 0) return { id: `message-${i}`, message_type: 'user_message', date, content: `question ${i} ${filler}` }
  if (k === 1) return { id: `message-${i}`, message_type: 'tool_call_message', date, step_id: `step-${i}`, tool_call: { tool_call_id: `tc-${i}`, name: 'search', arguments: '{}' } }
  if (k === 2) return { id: `message-${i}`, message_type: 'tool_return_message', date, tool_call_id: `tc-${i - 1}`, status: 'success', tool_return: filler }
  return { id: `message-${i}`, message_type: 'assistant_message', date, step_id: `step-${i - 2}`, content: `answer ${filler}` }
}
let failAt = 120_000
const api = {
  async get<T>(p: string, q: Record<string, unknown> = {}): Promise<T> {
    if (p.endsWith('/messages')) {
      const start = q.after ? Number(String(q.after).slice('message-'.length)) : 0
      if (failAt && start >= failAt) throw new Error('connection dropped')
      return Array.from({ length: Math.max(0, Math.min(Number(q.limit), N - start)) }, (_, j) => row(start + j)) as T
    }
    if (p.startsWith('/v1/conversations') || p.includes('/archival-memory') || p.includes('/core-memory')) return [] as T
    if (p.endsWith('/context')) return { num_recall_memory: N } as T
    return { id: AGENT, name: 'big', memory: { blocks: [] } } as T
  },
}
const target = memoryTarget()
await assert.rejects(pullLetta(api, AGENT.replace('0000', '0b0b'), target, silent, { agentName: 'big', dir }), /connection dropped/)
const keysAtStop = target.keys.size
const callsAtStop = target.calls.length
failAt = 0
const r = await pullLetta(api, AGENT.replace('0000', '0b0b'), target, silent, { agentName: 'big', dir })
const sentAfter = target.calls.slice(callsAtStop).reduce((a, b) => a + b, 0)
fs.rmSync(dir, { recursive: true, force: true })
console.log(JSON.stringify({ messages: r.stats.messages, calls: r.stats.calls, results: r.stats.results, keysAtStop, sentAfter, newAfter: target.keys.size - keysAtStop }))
