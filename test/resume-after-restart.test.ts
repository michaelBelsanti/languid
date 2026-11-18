// A restart (a deploy) drops the service's runs: a call that was waiting for the owner, or running,
// never gets a result and the thread stalls. Picking it up gives each such call an "interrupted"
// result and lets the agent go on from there, so it can ask again.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a thread cut off mid-call is picked up after a restart', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-resume-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `rsm${sfx}.test`)
  const entry = await createAgent(state, `m${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // Before the restart: the agent's reply asks for a call, and the process dies before its result.
  const before = new Harness(state, entry, await agentSession(state, entry), models)
  await before.load()
  const thread = (await before.newThread('restart')).rkey
  await before.persistUser(thread, { role: 'user', content: 'note something', timestamp: Date.now() })
  await before.persistAssistant(
    thread,
    fauxAssistantMessage([fauxToolCall('block_append', { call_intention: 'Take a note', label: 'notes', text: 'x' })], { stopReason: 'toolUse' }) as any,
  )
  assert.equal(before.pending(thread), false, 'nothing answers a cut-off thread on its own')

  // After: a fresh process sees the call that never finished, and nothing else is stuck.
  const after = new Harness(state, entry, await agentSession(state, entry), models)
  await after.load()
  assert.equal(after.interruptedCalls(thread).length, 1)
  assert.equal(after.interruptedCalls(thread, Date.parse('2000-01-01')).length, 0, 'a call made after `before` is still running somewhere')
  assert.equal(after.canContinue(thread), false)

  assert.equal(await after.closeInterrupted(thread), 1)
  assert.equal(after.interruptedCalls(thread).length, 0)
  assert.equal(after.canContinue(thread), true)
  const closed = after.results.find((r) => r.value.thread === thread)
  assert.match(closed!.value.output, /Interrupted/)
  assert.equal(closed!.value.isError, true)

  // Without resume a run has nothing to answer; with it, the agent goes on and replies.
  faux.setResponses([fauxAssistantMessage([fauxText('picked up')])])
  assert.equal(await after.turn(thread).run(), true)
  assert.equal(after.liveMessages(thread).at(-1)?.value.role, 'assistant')
  assert.equal(after.liveMessages(thread).at(-1)?.value.stopReason, 'toolUse', 'a plain run did not call the model')
  assert.equal(await after.turn(thread).run({}, { resume: true }), true)
  const last = after.liveMessages(thread).at(-1)!
  assert.equal((last.value.parts[0] as any).text, 'picked up')
  assert.equal(after.canContinue(thread), false)
})
