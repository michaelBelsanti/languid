// A quiet thread keeps only stubs of its records in the service's memory; talking in it again, reading
// its context and searching it read the bodies back from the PDS. Real Spaces PDS, faux inference.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from '@earendil-works/pi-ai'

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
  const faux = fauxProvider()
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

  // Desktop reads getItems directly, including when all it has is a cold thread.
  faux.setResponses([
    fauxAssistantMessage([fauxText('Looking.'), fauxToolCall('memory', { command: 'view', path: 'ai.languid.file/', call_intention: 'List files' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Reached the 40-step limit' }),
  ])
  const stopped = await client.runToCompletion('Look for notes', { thread, clientMessageId: 'desktop-receipt', pollMs: 50 })
  assert.equal(stopped.status, 'error')
  const immediate = await client.threadItems(thread)
  assert.ok(immediate.items.some((m) => m.kind === 'you' && m.text === 'Look for notes' && m.clientMessageId === 'desktop-receipt'))
  const tail = immediate.items.at(-1)
  assert.ok(tail?.kind === 'reply' && tail.steps === 1 && tail.error === 'Reached the 40-step limit')
  assert.equal(tail.calls[0].what, 'List files')
  assert.ok(tail.calls[0].output)
  faux.setResponses([fauxAssistantMessage('Next answer.')])
  await client.runToCompletion('Next question', { thread, pollMs: 50 })
  await new Promise((r) => setTimeout(r, 120))
  await svc.tickWakeups()
  assert.deepEqual(svc.stubbedThreads(entry.name), [thread])
  const reopened = await client.threadItems(thread)
  assert.deepEqual(reopened.items.slice(0, -2), immediate.items)
  assert.deepEqual(reopened.items.filter((m) => m.kind === 'reply' && m.error), [tail])
  assert.deepEqual(svc.stubbedThreads(entry.name), [])
})

test('a long stubbed thread is read back whole by paging the real PDS', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-stub-long-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `stubl${suffix}.test`)
  const entry = await createAgent(state, `l${suffix}`)
  const faux = fauxProvider()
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
  const thread = await client.createThread('a long chat')
  // 70 turns written straight to the space: more than hydrate reads one by one, so it pages.
  const repo = new SpaceRepo(await agentSession(state, entry), entry.space)
  for (let i = 0; i < 70; i++) {
    const role = i % 2 ? 'assistant' : 'user'
    await repo.create(NSID.message, { thread, role, author: role === 'user' ? state.owner!.did : entry.agent.did, parts: [{ type: 'text', text: `line ${i} of the long chat` }], ...(role === 'assistant' ? { stopReason: 'stop', provider: faux.provider.id, model: faux.getModel().id } : {}), createdAt: new Date(Date.now() - (70 - i) * 1000).toISOString() })
  }
  await client.listThreads()
  await new Promise((r) => setTimeout(r, 120))
  await svc.tickWakeups()
  assert.deepEqual(svc.stubbedThreads(entry.name), [thread])
  const ctx = JSON.stringify(await client.getContext(thread))
  for (const i of [0, 1, 35, 68, 69]) assert.match(ctx, new RegExp(`line ${i} of the long chat`))
  assert.deepEqual(svc.stubbedThreads(entry.name), [])
})

test('a thread in use keeps its history before the latest summary as stubs; turns work, a full read brings it back', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-stub-cut-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `stubc${suffix}.test`)
  const entry = await createAgent(state, `c${suffix}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false, stubIdleMs: 60_000, log: () => undefined })
  const client = new LanguidClient(`http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`, token, entry.name)
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await client.setModel(faux.provider.id, faux.getModel().id)
  const thread = await client.createThread('a long chat')
  const filler = 'and so on. '.repeat(150)
  for (const word of ['amber', 'birch', 'cedar']) {
    faux.setResponses([fauxAssistantMessage([fauxText(`Noted ${word}. ${filler}`)])])
    await client.runToCompletion(`The word is ${word}. ${filler}`, { thread })
  }
  faux.setResponses([fauxAssistantMessage([fauxText('Summary: the words were amber and birch.')])])
  const c = await client.compact(thread, { force: true, contextWindow: 4000 })
  assert.equal(c.compacted, true, JSON.stringify(c))
  // In use, but nobody has read its whole history: the part before the summary goes.
  await svc.tickWakeups()
  assert.deepEqual(svc.stubbedThreads(entry.name), [])
  assert.deepEqual(svc.partlyStubbed(entry.name), [thread])
  let seen = ''
  faux.setResponses([(context) => ((seen = JSON.stringify(context.messages)), fauxAssistantMessage([fauxText('It was cedar last.')]))])
  await client.runToCompletion('Which word came last?', { thread })
  assert.match(seen, /the words were amber and birch/, 'the summary stands in for the history')
  assert.match(seen, /The word is cedar/)
  // A whole read (the trajectory) brings the history back.
  const trajectory = JSON.stringify(await client.exportTrajectory(thread))
  assert.match(trajectory, /The word is amber/)
  assert.deepEqual(svc.partlyStubbed(entry.name), [])
})
