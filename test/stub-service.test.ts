// A quiet thread keeps only stubs of its records in the service's memory; talking in it again, reading
// its context and searching it read the bodies back from the PDS. Real Spaces PDS, faux inference.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a stubbed thread is read back from the PDS for a turn, its context and search', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-stub-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `stub${suffix}.test`)
  const entry = await createAgent(state, `b${suffix}`)
  const faux = fauxProvider({ tokensPerSecond: 10000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false, stubIdleMs: 50, log: () => undefined })
  const client = new LanguidClient(`http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`, token, entry.name)
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await client.setModel(faux.provider.id, faux.getModel().id)
  const thread = await client.createThread('a chat')
  faux.setResponses([fauxAssistantMessage([fauxText('Noted: the code word is periwinkle.')])])
  await client.runToCompletion('Remember the code word periwinkle.', { thread })
  // Quiet past stubIdleMs: the next sweep keeps only stubs of it.
  await new Promise((r) => setTimeout(r, 120))
  await svc.tickWakeups()
  assert.deepEqual(svc.stubbedThreads(entry.name), [thread])
  // Its context, read back whole.
  const ctx = JSON.stringify(await client.getContext(thread))
  assert.match(ctx, /code word periwinkle/)
  assert.match(ctx, /Noted: the code word is periwinkle/)
  // Quiet again, then a turn: the model sees the earlier messages.
  await new Promise((r) => setTimeout(r, 120))
  await svc.tickWakeups()
  assert.deepEqual(svc.stubbedThreads(entry.name), [thread])
  let seen = ''
  faux.setResponses([(context) => ((seen = JSON.stringify(context.messages)), fauxAssistantMessage([fauxText('It was periwinkle.')]))])
  await client.runToCompletion('What was the code word?', { thread })
  assert.match(seen, /Remember the code word periwinkle/, 'the stubbed messages were read back for the turn')
  assert.match(seen, /Noted: the code word is periwinkle/)
})
