// A model call that fails in passing (overloaded, rate limited) is tried again after a wait, and the
// person sees only the answer; one that fails for good, or keeps failing, still ends the turn.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { isConnectionError, isTransientModelError, runFailureText } from '../src/harness.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('which model errors are worth trying again', () => {
  for (const m of ['Codex error: Our servers are currently overloaded', '429 Too Many Requests', 'rate limit exceeded', '503 Service Unavailable', 'fetch failed', 'Request timed out'])
    assert.ok(isTransientModelError(m), m)
  for (const m of ['invalid api key', 'context length exceeded', 'model not found', undefined]) assert.ok(!isTransientModelError(m), String(m))
})

test('a dropped connection is tried again, and a failure that outlasts the tries reads plainly', () => {
  // 2026-12-10: a Codex reply over a WebSocket ended in "UND_ERR_SOCKET error", which no pattern matched, so the turn failed at once.
  for (const m of ['UND_ERR_SOCKET error', 'model error: terminated: other side closed (UND_ERR_SOCKET)', 'WebSocket closed 1006', 'WebSocket error', 'read EPIPE', 'Connection error.']) {
    assert.ok(isConnectionError(m), m)
    assert.ok(isTransientModelError(m), m)
  }
  for (const m of ['invalid api key', 'Codex error: Our servers are currently overloaded']) assert.ok(!isConnectionError(m), m)
  const said = runFailureText('model error: UND_ERR_SOCKET error')
  assert.doesNotMatch(said, /UND_ERR/)
  assert.equal(said, 'Connection dropped')
  assert.equal(runFailureText('UND_ERR_SOCKET error'), 'Connection dropped')
  assert.equal(runFailureText('model error: 503 Service Unavailable'), 'Model provider unavailable')
  assert.equal(runFailureText('model error: invalid api key'), 'Model sign-in failed')
})

test('an overloaded model is tried again, and the thread gets the answer', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-retry-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `rty${sfx}.test`)
  const entry = await createAgent(state, `r${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const overloaded = fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Codex error: Our servers are currently overloaded' })
  faux.setResponses([overloaded, overloaded, fauxAssistantMessage([fauxText('here I am')])])

  const h = new Harness(state, entry, await agentSession(state, entry), models)
  await h.load()
  const thread = (await h.newThread('retry')).rkey
  const retries: number[] = []
  h.turn(thread).retryWaits = [10, 10, 10]
  h.turn(thread).hooks = { onRetry: (attempt) => retries.push(attempt) }
  await h.prompt(thread, 'are you there?')
  assert.deepEqual(retries, [1, 2])
  const live = h.liveMessages(thread)
  assert.equal(live.at(-1)?.value.role, 'assistant')
  assert.equal((live.at(-1)?.value.parts[0] as any).text, 'here I am')

  // Out of tries: the turn fails, and the message stays unanswered.
  faux.setResponses([overloaded, overloaded])
  h.turn(thread).retryWaits = [10]
  await assert.rejects(h.prompt(thread, 'again?'), /overloaded/)
  assert.equal(h.liveMessages(thread).at(-1)?.value.role, 'user')

  const read = () => fauxAssistantMessage([fauxToolCall('memory', { call_intention: 'List memory files', command: 'view', path: 'ai.languid.file/' })], { stopReason: 'toolUse' })
  const dropped = fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'UND_ERR_SOCKET error' })
  await t.test('a dropped connection after a tool retries the model with the saved result', async (t) => {
    const th = (await h.newThread('post-tool retry')).rkey
    h.turn(th).retryWaits = [0]
    const executed = t.mock.method(h, 'executeTool')
    faux.setResponses([read(), dropped, ({ messages }) => {
      const results = messages.filter((m) => m.role === 'toolResult')
      assert.equal(results.length, 1)
      assert.ok(!results[0].isError)
      return fauxAssistantMessage('Recovered')
    }])
    await h.prompt(th, 'list files')
    assert.equal(h.liveMessages(th).at(-1)?.value.stopReason, 'stop')
    assert.equal(faux.getPendingResponseCount(), 0)
    assert.equal(executed.mock.callCount(), 1)
  })

  await t.test('exhausting retries after a tool reports the error and leaves a resumable thread', async () => {
    const th = (await h.newThread('retry limit')).rkey
    h.turn(th).retryWaits = [0]
    faux.setResponses([read(), dropped, dropped])
    await assert.rejects(h.prompt(th, 'list files'), /UND_ERR_SOCKET/)
    assert.equal(faux.getPendingResponseCount(), 0)
    assert.ok(h.canContinue(th))
  })

  await t.test('overflow recovery also resumes after a tool', async () => {
    const th = (await h.newThread('post-tool overflow')).rkey
    faux.setResponses([fauxAssistantMessage('Earlier answer')])
    await h.prompt(th, 'earlier request')
    h.config.compaction = { ...h.config.compaction, keepRecentTokens: 1 }
    faux.setResponses([read(), fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'prompt is too long' }), fauxAssistantMessage('Summary'), fauxAssistantMessage('Answer after summary')])
    await h.prompt(th, 'list files')
    assert.equal(h.latestSummary(th)?.value.trigger, 'overflow')
    assert.equal(h.liveMessages(th).at(-1)?.value.stopReason, 'stop')
    assert.equal(faux.getPendingResponseCount(), 0)
  })
})
