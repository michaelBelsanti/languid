// A model call that fails in passing (overloaded, rate limited) is tried again after a wait, and the
// person sees only the answer; one that fails for good, or keeps failing, still ends the turn.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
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
  assert.match(said, /connection to the model dropped/)
  assert.match(runFailureText('UND_ERR_SOCKET error'), /^A connection the run needed dropped/)
  assert.match(runFailureText('model error: 503 Service Unavailable'), /stayed busy/)
  assert.equal(runFailureText('model error: invalid api key'), 'model error: invalid api key')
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
})
