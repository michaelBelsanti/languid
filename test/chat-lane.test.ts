// A chat turn steps the way Machine runs do: each model call goes through a lane (src/step.ts),
// streams its deltas to the run's hooks, and the reply's tool calls run and get their results.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { directLane, type Lane } from '../src/step.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test("a chat turn's model calls go through a lane, and its tool calls run", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-chat-lane-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider({ tokensPerSecond: 100000 })
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cln${sfx}.test`)
  const entry = await createAgent(state, `cl${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  faux.setResponses([
    fauxAssistantMessage([fauxText('Reading.'), fauxToolCall('block_read', { call_intention: 'Check memory', label: 'nope-one' }), fauxToolCall('block_read', { call_intention: 'Check memory', label: 'nope-two' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('All done here')]),
  ])

  const h = new Harness(state, entry, await agentSession(state, entry), models)
  await h.load()
  const calls: string[] = []
  const direct = directLane(h.models, 0.05)
  const lane: Lane = { id: 'test', price: direct.price, stream: (m, c, o) => (calls.push(m.id), direct.stream(m, c, o)) }
  h.lanes = [lane]
  const thread = (await h.newThread('lane')).rkey
  let text = ''
  h.turn(thread).hooks = { onTextDelta: (d) => (text += d) }
  await h.prompt(thread, 'what do you remember?')

  assert.equal(calls.length, 2, 'both model calls went through the lane')
  assert.match(text, /Reading\..*All done here|Reading\.All done here/s, 'deltas reached the hooks')
  const live = h.liveMessages(thread)
  assert.deepEqual(live.map((m) => m.value.role), ['user', 'assistant', 'assistant'])
  const reply = live[1]
  const callRecs = h.calls.filter((c) => c.value.message === reply.rkey).sort((a, b) => a.value.index - b.value.index)
  assert.equal(callRecs.length, 2)
  const results = callRecs.map((c) => h.results.find((r) => r.value.call === c.rkey))
  assert.ok(results.every(Boolean), 'each call has its result')
  assert.ok(live[2].value.contextEnd, 'the reply records the context it answered')
})

test('a call that keeps failing the same way is warned once, then stops the run', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-chat-loop-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider({ tokensPerSecond: 100000 })
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `clo${sfx}.test`)
  const entry = await createAgent(state, `co${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  // block_read without its label, four times: the fourth is never asked for.
  const bad = (n: number) => fauxAssistantMessage([fauxToolCall('block_read', { call_intention: `Check memory ${n}` })], { stopReason: 'toolUse' })
  faux.setResponses([bad(1), bad(2), bad(3), bad(4), fauxAssistantMessage([fauxText('never')])])

  const h = new Harness(state, entry, await agentSession(state, entry), models)
  await h.load()
  let steps = 0
  const direct = directLane(h.models, 0.05)
  h.lanes = [{ id: 'test', price: direct.price, stream: (m, c, o) => (steps++, direct.stream(m, c, o)) }]
  const failed: any[] = []
  const loops: any[] = []
  h.onToolFailed = (e) => failed.push(e)
  h.onToolLoop = (e) => loops.push(e)
  const thread = (await h.newThread('loop')).rkey
  await assert.rejects(h.prompt(thread, 'what do you remember?'), /Stopped this turn: block_read failed 3 times in a row/)

  assert.equal(steps, 3, 'the model was not asked again after the third failure')
  assert.deepEqual(failed.map((f) => [f.tool, f.kind, f.repeat, f.fields]), [1, 2, 3].map((n) => ['block_read', 'invalid', n, ['label']]))
  assert.equal(loops.length, 1)
  assert.equal(loops[0].tool, 'block_read')
  const texts = h.results.map((r: any) => JSON.stringify(r.value))
  assert.equal(texts.length, 3)
  assert.match(texts[0], /`label` is required here/)
  assert.match(texts[1], /failed 2 times in a row/)
})
