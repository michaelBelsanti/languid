// Compaction: the cut logic on its own, then a real thread on the dev stack whose model has a tiny
// context window, so a few long turns force summaries. A scripted model answers both the agent's
// turns and the summarization requests.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { compactionSettings, findCut, idleCompactionDue, idleSettings, serializeConversation, SUMMARY_SYSTEM_PROMPT, type IdleThread } from '../src/compaction.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const quiet = (over: Partial<IdleThread> = {}): IdleThread => ({
  automated: false,
  running: false,
  parked: false,
  last: { rkey: 'b', role: 'assistant', stopReason: 'stop', createdAt: new Date(Date.parse('2026-11-19T12:00:00Z')).toISOString() },
  contextTokens: 150_000,
  ...over,
})
const at = Date.parse('2026-11-19T12:05:00Z')

test('idle compaction is on for hosted models and off for the owner\'s own keys, unless the config says', () => {
  assert.equal(idleSettings({}, true).enabled, true)
  assert.equal(idleSettings({}, false).enabled, false)
  assert.equal(idleSettings({ compaction: { idle: { enabled: true } } }, false).enabled, true)
  assert.equal(idleSettings({ compaction: { idle: { enabled: false } } }, true).enabled, false)
  const s = idleSettings({}, true)
  assert.equal(s.minutes, 3)
  assert.equal(s.minTokens, 100_000)
  // minTokens stays under the compaction threshold, so a small window still gets idle compaction.
  assert.equal(idleSettings({}, true, 50_000).minTokens, 45_000)
  assert.equal(idleSettings({ compaction: { idle: { minutes: 0 } } }, true).minutes, 1)
})

test('a long thread is due once it has been quiet for the minutes after a finished reply', () => {
  const s = idleSettings({}, true)
  assert.equal(idleCompactionDue(quiet(), s, at), true)
  assert.equal(idleCompactionDue(quiet(), s, at - 3 * 60_000), false, 'not quiet long enough')
  // Counted from when the last request started, when this process saw it: a long reply doesn't push it past the cache.
  assert.equal(idleCompactionDue(quiet({ requestAt: Date.parse('2026-11-19T11:58:00Z') }), s, at - 4 * 60_000), true)
  assert.equal(idleCompactionDue(quiet({ requestAt: Date.parse('2026-11-19T11:59:30Z') }), s, at - 4 * 60_000), false)
  assert.equal(idleCompactionDue(quiet({ contextTokens: 90_000 }), s, at), false, 'too short')
  assert.equal(idleCompactionDue(quiet(), idleSettings({}, false), at), false, 'own keys: off by default')
  assert.equal(idleCompactionDue(quiet(), idleSettings({ compaction: { idle: { enabled: true } } }, false), at), true, 'own keys, turned on')
  assert.equal(idleCompactionDue(quiet({ idleCompaction: false }), s, at), false, 'the thread opted out')
  assert.equal(idleCompactionDue(quiet({ ephemeral: true }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ automated: true }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ running: true }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ parked: true }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ last: { rkey: 'b', role: 'user', createdAt: '2026-11-19T12:00:00Z' } }), s, at), false, 'waiting for an answer')
  assert.equal(idleCompactionDue(quiet({ last: { rkey: 'b', role: 'assistant', stopReason: 'toolUse', createdAt: '2026-11-19T12:00:00Z' } }), s, at), false, 'mid-turn')
  assert.equal(idleCompactionDue(quiet({ last: undefined }), s, at), false)
  // Never twice on the same tail: summarized since the last message, or already tried after it.
  assert.equal(idleCompactionDue(quiet({ summarizedAt: '2026-11-19T12:01:00Z' }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ summarizedAt: '2026-11-19T11:00:00Z' }), s, at), true)
  assert.equal(idleCompactionDue(quiet(), s, at, 'b'), false)
  assert.equal(idleCompactionDue(quiet(), s, at, 'a'), true)
})

test('parked calls given as a function are looked for only once the cheap checks pass', () => {
  const s = idleSettings({}, true)
  let asked = 0
  const parked = (v: boolean) => () => (asked++, v)
  assert.equal(idleCompactionDue(quiet({ parked: parked(false) }), s, at - 3 * 60_000), false, 'not quiet long enough')
  assert.equal(idleCompactionDue(quiet({ parked: parked(false), last: { rkey: 'b', role: 'assistant', stopReason: 'toolUse', createdAt: '2026-11-19T12:00:00Z' } }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ parked: parked(false) }), s, at, 'b'), false, 'tried already')
  assert.equal(asked, 0)
  assert.equal(idleCompactionDue(quiet({ parked: parked(true) }), s, at), false)
  assert.equal(idleCompactionDue(quiet({ parked: parked(false) }), s, at), true)
  assert.equal(asked, 2)
})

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

  const faux = fauxProvider({ models: [{ id: 'tiny', contextWindow: 100_000 }, { id: 'wide', contextWindow: 400_000 }] })
  const model = faux.getModel('tiny')!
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
    const lastUser = context.messages.at(-1)
    const lastText = typeof lastUser?.content === 'string' ? lastUser.content : ''
    if (systemText === SUMMARY_SYSTEM_PROMPT || lastText.startsWith('<compaction_request>')) {
      const user = context.messages.find((m: any) => m.role === 'user')
      // The transcript way sends one prompt; the cache-friendly way sends the thread itself, then the request.
      const prompt = systemText === SUMMARY_SYSTEM_PROMPT ? (typeof user.content === 'string' ? user.content : user.content.map((c: any) => c.text).join('')) : JSON.stringify(context.messages.slice(1))
      summaryPrompts.push(prompt)
      return fauxAssistantMessage([fauxText(`SUMMARY ${summaryPrompts.length}: the user sent numbered essays.`)])
    }
    // Told in the system prompt, or in a context update after it.
    if (/<memory_pressure>/.test(JSON.stringify(context.messages))) pressureSeen = true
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
  assert.match(summaryPrompts[1], /SUMMARY 1/, 'the second summary builds on the first')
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

  // A thread on its own model compacts at that model's threshold, not the agent's.
  const other = (await fresh.newThread('wide')).rkey
  await fresh.setThreadModel(other, { provider: model.provider, id: 'wide' })
  assert.equal(fresh.compactionSettings(undefined, other)!.contextWindow, 400_000)
  assert.equal(fresh.compactionSettings(undefined, thread)!.contextWindow, model.contextWindow)
})

test('the summary request repeats the turn\'s own request, then asks for the summary', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-compact-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')

  const faux = fauxProvider({ models: [{ id: 'roomy', contextWindow: 200_000 }] })
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cmq${sfx}.test`)
  const entry = await createAgent(state, `q${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const requests: any[] = []
  let n = 0
  faux.setResponses(
    Array.from({ length: 10 }, () => (context: any) => {
      requests.push(structuredClone(context))
      const last = context.messages.at(-1)
      if (typeof last?.content === 'string' && last.content.startsWith('<compaction_request>')) return fauxAssistantMessage([fauxText('IN-CONTEXT SUMMARY')])
      return fauxAssistantMessage([fauxText(`reply ${++n}`)])
    }),
  )
  const session = await agentSession(state, entry)
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = (await h.newThread('quiet')).rkey
  await h.prompt(thread, 'first question')
  await h.prompt(thread, 'second question')
  const turn = requests.at(-1)

  const events: any[] = []
  h.onCompacted = (e) => events.push(e)
  const r = await h.compact(thread, { force: true, trigger: 'idle' })
  assert.equal(r.compacted, true)
  assert.equal(r.via, 'context')
  // The service logs each one to ops: counts and the path taken, never the summary.
  assert.equal(events.length, 1)
  assert.equal(events[0].trigger, 'idle')
  assert.equal(events[0].via, 'context')
  assert.equal(events[0].thread, thread)
  assert.equal(typeof events[0].usage.cacheRead, 'number')
  assert.ok(!('summary' in events[0]))
  const ask = requests.at(-1)
  // Everything the last turn sent comes first, unchanged (the provider's cached prefix): system prompt, tools, messages.
  assert.deepEqual(ask.messages.slice(0, turn.messages.length), turn.messages)
  // Then that turn's reply, and the request for the summary, which points at the first message kept.
  assert.equal(ask.messages.length, turn.messages.length + 2)
  assert.equal(ask.messages.at(-2).role, 'assistant')
  assert.match(ask.messages.at(-1).content, /^<compaction_request>/)
  assert.match(ask.messages.at(-1).content, /<first_kept>\n[\s\S]*second question/)
  const rec = h.latestSummary(thread)!.value
  assert.equal(rec.trigger, 'idle')
  assert.equal(rec.summary, 'IN-CONTEXT SUMMARY')

  // A model that answers with a tool call instead: the transcript way takes over.
  await h.prompt(thread, 'third question')
  await h.prompt(thread, 'fourth question')
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall('block_read', { label: 'persona' })], { stopReason: 'toolUse' }),
    () => fauxAssistantMessage([fauxText('TRANSCRIPT SUMMARY')]),
  ])
  const fallback = await h.compact(thread, { force: true, trigger: 'idle' })
  assert.equal(fallback.via, 'transcript')
  assert.equal(events.at(-1).via, 'transcript')
  assert.equal(h.latestSummary(thread)!.value.summary, 'TRANSCRIPT SUMMARY')
})
