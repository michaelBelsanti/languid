// Compaction: the cut logic on its own, then a real thread on the dev stack whose model has a tiny
// context window, so a few long turns force summaries. A scripted model answers both the agent's
// turns and the summarization requests.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { compactionSettings, findCut, serializeConversation, SUMMARY_SYSTEM_PROMPT } from '../src/compaction.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a client on a smaller local model shrinks the window; it never grows it', () => {
  const model = { contextWindow: 200_000 } as any
  const own = compactionSettings({} as any, model)
  assert.equal(own.contextWindow, 200_000)
  const local = compactionSettings({} as any, model, 32_768)
  assert.equal(local.contextWindow, 32_768)
  assert.ok(local.threshold < 32_768 && local.keepRecent < local.threshold && local.pressure < local.threshold)
  assert.deepEqual(compactionSettings({} as any, model, 1_000_000), own)
  assert.deepEqual(compactionSettings({} as any, model, 0), own)
})

test('findCut keeps recent turns whole', () => {
  const roles = ['user', 'assistant', 'user', 'assistant', 'assistant', 'user', 'assistant'] as const
  // Each message 100 tokens; keep 250 -> walks back to index 4, then forward to the next user message (5).
  assert.equal(findCut([100, 100, 100, 100, 100, 100, 100], [...roles], 250), 5)
  // Everything fits: nothing to summarize, unless forced (keep only the latest turn).
  assert.equal(findCut([10, 10, 10], ['user', 'assistant', 'user'], 1000), 0)
  assert.equal(findCut([10, 10, 10], ['user', 'assistant', 'user'], 1000, true), 2)
  assert.equal(findCut([10, 10], ['user', 'assistant'], 1000, true), 0, 'a single turn has nothing older to summarize')
  // One huge turn: cut inside it, at an assistant message.
  assert.equal(findCut([10, 500, 500, 500], ['user', 'assistant', 'assistant', 'assistant'], 600), 2)
})

test('serializeConversation drops thinking and truncates tool output', () => {
  const text = serializeConversation([
    { role: 'user', content: 'hi', timestamp: 0 },
    {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'SECRET' }, { type: 'text', text: 'looking' }, { type: 'toolCall', id: 'a', name: 'ls', arguments: { path: '/' } }],
    } as any,
    { role: 'toolResult', toolCallId: 'a', toolName: 'ls', content: [{ type: 'text', text: 'x'.repeat(5000) }], isError: false, timestamp: 0 },
  ])
  assert.doesNotMatch(text, /SECRET/)
  assert.match(text, /\[Assistant tool calls\]: ls\(\{"path":"\/"\}\)/)
  assert.match(text, /3000 chars truncated/)
})

test('long threads are compacted into summary records', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-compact-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { NSID } = await import('../src/records.ts')

  const faux = fauxProvider({ models: [{ id: 'tiny', contextWindow: 100_000 }] })
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cmp${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // The scripted model: summaries for summarization requests, short replies otherwise.
  const summaryPrompts: string[] = []
  let pressureSeen = false
  let turn = 0
  const respond = (context: any) => {
    const system = context.messages.find((m: any) => m.role === 'system')
    const systemText = typeof system?.content === 'string' ? system.content : JSON.stringify(system?.content)
    if (systemText === SUMMARY_SYSTEM_PROMPT) {
      const user = context.messages.find((m: any) => m.role === 'user')
      const prompt = typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text).join('')
      summaryPrompts.push(prompt)
      return fauxAssistantMessage([fauxText(`SUMMARY ${summaryPrompts.length}: the user sent numbered essays.`)])
    }
    if (/<memory_pressure>/.test(systemText)) pressureSeen = true
    return fauxAssistantMessage([fauxText(`noted ${++turn}`)])
  }
  faux.setResponses(Array.from({ length: 60 }, () => respond))

  const session = await agentSession(state, entry)
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = (await h.newThread('long')).rkey

  // Size the window from the empty thread: compaction kicks in about 4000 tokens of messages later.
  const base = h.contextTokens(thread)
  model.contextWindow = Math.ceil((base + 4000) / 0.75) // reserve is a quarter of a small window
  const essay = (n: number) => `essay ${n}: ` + 'words '.repeat(400) // ~600 tokens each

  for (let i = 1; i <= 12; i++) await h.prompt(thread, essay(i))

  // Summaries were written, and each later one built on the previous.
  assert.ok(h.summaries.length >= 2, `expected at least two compactions, got ${h.summaries.length}`)
  assert.match(summaryPrompts[1], /<previous-summary>\nSUMMARY 1/)
  assert.ok(pressureSeen, 'the agent was warned before compaction')

  // From the PDS: the compiled thread starts with the latest summary and keeps recent turns verbatim.
  const fresh = new Harness(state, entry, session, models)
  await fresh.load()
  const latest = fresh.latestSummary(thread)!.value
  assert.equal(latest.thread, thread)
  assert.equal(latest.provider, model.provider)
  const compiled = fresh.compileMessages(thread)
  assert.equal(compiled[0].role, 'user')
  assert.match(String(compiled[0].content), new RegExp(`<summary>\\nThe ${latest.messageCount} earliest messages`))
  assert.match(String(compiled[0].content), /SUMMARY \d+/)
  assert.equal(compiled[1].role, 'user', 'kept messages start at a user turn')
  assert.match(String(compiled.at(-2)!.content), /essay 12/)
  assert.doesNotMatch(JSON.stringify(compiled), /essay 1:/, 'the oldest turns are summarized away')
  // Nothing was deleted.
  const all = fresh.messages.filter((m) => m.value.thread === thread)
  assert.equal(all.length, 24)
  // Compaction runs before each request, so the next request fits.
  await fresh.compactIfNeeded(thread)
  assert.ok(fresh.contextTokens(thread) <= fresh.compactionSettings()!.threshold)
  assert.equal(fresh.summaries.length, (await fresh.repo.list(NSID.summary)).length)

  // A manual compact keeps only the latest turn.
  const before = fresh.summaries.length
  const manual = await fresh.compact(thread, { force: true, instructions: 'the essay numbers' })
  assert.equal(manual.compacted, true)
  assert.equal(fresh.summaries.length, before + 1)
  assert.equal(fresh.latestSummary(thread)!.value.trigger, 'manual')
  assert.match(summaryPrompts.at(-1)!, /Also focus on: the essay numbers/)
  const after = fresh.compileMessages(thread)
  assert.deepEqual(after.map((m) => m.role), ['user', 'user', 'assistant'])
  assert.match(String(after[1].content), /essay 12/)
  // And again: nothing older than the latest turn is left.
  assert.equal((await fresh.compact(thread, { force: true })).compacted, false)
})
