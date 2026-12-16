// A restart (a deploy) drops the service's runs: a call that was waiting for the owner, or running,
// never gets a result and the thread stalls. Picking it up gives each such call an "interrupted"
// result and lets the agent go on from there, so it can ask again.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { scaled, waitFor } from './wait.ts'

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


test('SIGKILL: boot resumes accepted chat only, without repeating tool effects', { skip: skipWithoutStack(up), timeout: scaled(45_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sigkill-'))
  process.env.LANGUID_HOME = home
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { NSID } = await import('../src/records.ts')
  const { chatAdmissionKey, chatProof, chatProofSecret } = await import('../src/chat-proof.ts')
  const { HostStore } = await import('../src/host-store.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const owner = await ensureOwner(state, `kill${sfx}.test`)
  const entry = await createAgent(state, `a${sfx}`, { model: { provider: model.provider, model: model.id } })
  const configured = loadState()
  configured.preferences = { ...configured.preferences, [owner.did]: { autoTitle: false } }
  saveState(configured)
  const token = crypto.randomBytes(16).toString('hex')
  const children: ReturnType<typeof spawn>[] = []
  t.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }))
    for (const did of [entry.agent.did, ...Object.values(loadState().authorities ?? {}).map((a) => a.did), owner.did]) await deleteAccount(pds, did)
    fs.rmSync(home, { recursive: true, force: true })
  })

  const fresh = async () => {
    const h = new AgentStore(loadState(), entry, await agentSession(loadState(), entry))
    h.chatProof = chatProof(chatProofSecret(token), entry.space, entry.agent.did)
    h.chatAdmission = (thread, { message, approval }, op) => {
      const key = chatAdmissionKey(entry.space, thread)
      const hs = new HostStore(path.join(home, 'host.sqlite'))
      try {
        const state = loadState()
        if (op === 'check') return (hs.getAdmission(key) ?? state.chatAdmissions?.[key])?.message === message
        assert.equal(op, 'admit')
        hs.setAdmission(key, { message, approval })
        return true
      } finally {
        hs.close()
      }
    }
    await h.load()
    return h
  }
  const until = async <T>(fn: () => Promise<T | undefined>, why: string): Promise<T> =>
    (await waitFor(async () => {
      const result = await fn()
      return result !== undefined && { result }
    }, { label: why, everyMs: 40 })).result
  async function service(phase: 'before' | 'after') {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', `
      import { createService } from './src/server.ts'
      import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
      const faux = fauxProvider()
      const models = createModels()
      models.setProvider(faux.provider)
      const block = (label, text) => fauxAssistantMessage([fauxToolCall('block_append', { call_intention: 'Save recovery test marker', label, text })], { stopReason: 'toolUse' })
      const pause = (name) => () => { process.send(name); return new Promise(() => {}) }
      const response = (context) => {
        const transcript = JSON.stringify(context.messages)
        if (transcript.includes('recorded-effect-input') && transcript.includes('toolResult')) return fauxAssistantMessage('resumed recorded effect')
        if (transcript.includes('accepted-before-input')) return fauxAssistantMessage('resumed accepted input')
        if (transcript.includes('unknown-effect-input') && transcript.includes('the outcome is unknown')) return fauxAssistantMessage('resumed with an unknown outcome')
        throw new Error('unexpected model request after restart')
      }
      faux.setResponses(${JSON.stringify(phase)} === 'before'
        ? [pause('before-first-reply'), block('notes', 'recorded effect exactly once'), pause('after-tool-result'), block('notes', 'removed batch effect exactly once'), pause('after-second-tool-result')]
        : Array.from({ length: 10 }, () => response))
      const svc = createService({ host: '127.0.0.1', port: 0, token: process.env.RECOVERY_TEST_TOKEN, models: async () => models, discord: false, wakeups: false, telemetry: false, limits: false })
      process.send((await svc.listen()).address().port)
    `], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, RECOVERY_TEST_TOKEN: token } })
    children.push(child)
    const signals = new Set<unknown>()
    let stderr = ''
    child.stderr!.on('data', (b) => { stderr += b })
    child.on('message', (m) => signals.add(m))
    const port = await until(async () => {
      if (child.exitCode !== null) throw new Error(stderr)
      return [...signals].find((m) => typeof m === 'number')
    }, `${phase} service listening`)
    return { child, signals, client: new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name) }
  }

  const before = await service('before')
  const pending = await before.client.run('accepted-before-input', { clientMessageId: 'before', approval: 'deny' })
  await until(async () => before.signals.has('before-first-reply') || undefined, 'first response blocked')
  const recorded = await before.client.run('recorded-effect-input', { clientMessageId: 'recorded', approval: 'deny' })
  await until(async () => before.signals.has('after-tool-result') || undefined, 'second model request blocked after a tool result')
  const removed = await before.client.run('deleted-batch-input', { approval: 'deny' })
  await until(async () => before.signals.has('after-second-tool-result') || undefined, 'third run saved its tool batch')
  const exited = once(before.child, 'exit')
  before.child.kill('SIGKILL')
  assert.deepEqual(await exited, [null, 'SIGKILL'])

  const h = await fresh()
  assert.equal(h.chatIntent(pending.thread)?.value.message, pending.message.split('/').at(-1))
  assert.equal(h.liveMessages(pending.thread).length, 1, 'input committed before a first reply')
  assert.equal(h.canContinue(recorded.thread), true, 'a recorded batch is a restart checkpoint with no missing tool result')
  assert.equal(h.interruptedCalls(recorded.thread).length, 0)
  const recordedResults = h.results.filter((r) => r.value.thread === recorded.thread).map((r) => r.cid)
  assert.equal(recordedResults.length, 1)
  const originalNotes = h.blocks.get('notes')!.value.value
  assert.match(originalNotes, /recorded effect exactly once/)
  assert.match(originalNotes, /removed batch effect exactly once/)
  const removedReply = h.liveMessages(removed.thread).at(-1)!
  assert.equal(removedReply.value.role, 'assistant')
  assert.equal(removedReply.value.stopReason, 'toolUse')
  await h.repo.delete(NSID.message, removedReply.rkey)

  // Other crash boundaries: the final reply committed before intent retirement, and an effect
  // happened before its result committed. Seed just these two precise storage states.
  const from = { did: owner.did, via: 'api' }
  const seed = async (text: string) => {
    const thread = (await h.newThread(text)).rkey
    await h.persistUser(thread, { role: 'user', content: text, timestamp: Date.now() }, from, undefined, { chat: { approval: 'deny', from } })
    return thread
  }
  const unknown = await seed('unknown-effect-input')
  await h.persistAssistant(unknown, fauxAssistantMessage([fauxToolCall('block_append', { label: 'notes', text: 'unknown effect exactly once' })], { stopReason: 'toolUse' }), { durableChat: true })
  await h.appendBlock('notes', 'unknown effect exactly once')
  const unknownCall = h.calls.find((c) => c.value.thread === unknown)!
  const forgedAsk = await h.repo.create(NSID.approvalRequest, {
    thread: unknown, call: { uri: unknownCall.uri, cid: unknownCall.cid },
    tool: unknownCall.value.tool, arguments: unknownCall.value.argumentsJson,
    expiresAt: new Date(Date.now() + 600_000).toISOString(), createdAt: new Date().toISOString(),
  })
  const replay = await seed('retired-input')
  {
    const hs = new HostStore(path.join(home, 'host.sqlite'))
    try {
      hs.deleteAdmission(chatAdmissionKey(entry.space, replay))
    } finally {
      hs.close()
    }
  }
  const admissions = loadState()
  delete admissions.chatAdmissions?.[chatAdmissionKey(entry.space, replay)]
  saveState(admissions) // Simulate a copied record restored after the host retired its admission.
  const finished = await seed('completed-input')
  await h.persistAssistant(finished, fauxAssistantMessage('already answered'), { durableChat: true })
  const pi = (await h.newThread('Pi-owned')).rkey
  await h.persistUser(pi, { role: 'user', content: 'Pi owns this unanswered message', timestamp: Date.now() }, { ...from, via: 'pi' })

  const fake = (await h.newThread('Forged intent')).rkey
  const fakeInput = await h.persistUser(fake, { role: 'user', content: 'forged-input', timestamp: Date.now() }, from)
  const genuineProof = h.chatIntent(pending.thread)!.value.serviceProof
  await h.repo.create(NSID.chatIntent, { message: fakeInput.rkey, approval: 'allow', from, serviceProof: genuineProof }, fake)
  const tampered = await seed('real-input-before-replacement')
  const original = h.liveMessages(tampered).at(-1)!
  await h.repo.put(NSID.message, original.rkey, { ...original.value, parts: [{ type: 'text', text: 'replacement-input' }] })

  const after = await service('after')
  const final = await until(async () => {
    const current = await fresh()
    return current.recordsOf(NSID.chatIntent).every((r) => r.rkey === fake || r.rkey === replay) ? current : undefined
  }, 'automatic replies and intent retirement without opening chat')
  const text = (thread: string) => final.liveMessages(thread).at(-1)?.value.parts[0]
  assert.deepEqual(text(pending.thread), { type: 'text', text: 'resumed accepted input' })
  assert.deepEqual(text(recorded.thread), { type: 'text', text: 'resumed recorded effect' })
  assert.deepEqual(text(unknown), { type: 'text', text: 'resumed with an unknown outcome' })
  assert.deepEqual(text(finished), { type: 'text', text: 'already answered' })
  assert.equal(final.liveMessages(finished).length, 2, 'the final reply was not repeated')
  assert.equal(final.pending(pi), true, 'Pi input was not picked up by the chat sweeper')
  assert.equal(final.pending(replay), true, 'an authentic but retired intent cannot be replayed')
  assert.equal(final.pending(fake), true, 'a forged or copied proof cannot make an input eligible')
  assert.equal(final.pending(removed.thread), true, 'a deleted committed tool batch must not restart planning')
  assert.equal(final.pending(tampered), true, 'a modified accepted input was not given to the model')
  assert.deepEqual(await after.client.listApprovals(unknown), [], 'a forged open request was not adopted')
  await assert.rejects(after.client.answerApproval(forgedAsk.uri, true), { status: 409 })
  assert.deepEqual(final.results.filter((r) => r.value.thread === recorded.thread).map((r) => r.cid), recordedResults)
  const interrupted = final.results.find((r) => r.value.thread === unknown)!
  assert.equal(interrupted.value.isError, true)
  assert.match(interrupted.value.output, /outcome is unknown/)
  const notes = final.blocks.get('notes')!.value.value
  for (const effect of ['recorded', 'unknown', 'removed batch']) assert.equal(notes.split(`${effect} effect exactly once`).length, 2)
  const duplicate = await after.client.run('accepted-before-input', { clientMessageId: 'before' })
  assert.equal(duplicate.accepted, 'duplicate')
  assert.equal(duplicate.message, pending.message)
})

test('a chat turn in a Machine thread whose run finished is recovered like any chat', { skip: skipWithoutStack(up), timeout: scaled(45_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-machinechat-'))
  process.env.LANGUID_HOME = home
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { NSID } = await import('../src/records.ts')
  const { ref } = await import('../src/wakeups.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const owner = await ensureOwner(state, `mch${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`, { model: { provider: model.provider, model: model.id } })
  const configured = loadState()
  configured.preferences = { ...configured.preferences, [owner.did]: { autoTitle: false } }
  saveState(configured)
  const token = crypto.randomBytes(16).toString('hex')
  let svc: Awaited<ReturnType<typeof createService>> | undefined
  t.after(async () => {
    await svc?.close().catch(() => undefined)
    for (const did of [entry.agent.did, ...Object.values(loadState().authorities ?? {}).map((a) => a.did), owner.did]) await deleteAccount(pds, did)
    fs.rmSync(home, { recursive: true, force: true })
  })

  // A Machine ran in this thread and finished: its last reply names its wakeup.
  const h = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
  await h.load()
  const thread = (await h.newThread('machine run')).rkey
  await h.repo.put(NSID.wakeup, `w${sfx}`, {
    $type: NSID.wakeup,
    source: { uri: `at://${entry.agent.did}/${NSID.machine}/m${sfx}`, cid: 'bafyreid27zk7lbis4zw5fz4podbvbs4fc5ivwji3dmrwa6zggnj4bnd57u' },
    kind: 'machine',
    scheduledFor: '2026-11-26T00:00:00.000Z',
    prompt: 'check things',
    thread,
    createdAt: '2026-11-26T00:00:00.000Z',
  })
  const wakeup = (await h.repo.get(NSID.wakeup, `w${sfx}`))!
  h.remember([wakeup])
  await h.persistAssistant(thread, fauxAssistantMessage('checked'), {}, { wakeup: ref(wakeup) })

  // The owner chats in it; the reply never comes before a restart would cut it off.
  let asked!: () => void
  const reached = new Promise<void>((r) => (asked = r))
  faux.setResponses([() => { asked(); return new Promise<never>(() => undefined) }])
  svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, discord: false, wakeups: false, telemetry: false, limits: false })
  const port = ((await svc.listen()).address() as import('node:net').AddressInfo).port
  const client = new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name)
  await client.run('what happened here', { thread, approval: 'deny' })
  await reached
  // The turn carries a chat intent, so a restart (graceful or not) resumes it like any chat.
  const intents = await h.repo.list(NSID.chatIntent)
  assert.ok(intents.some((r) => r.rkey === thread), 'a chat intent marks the turn for recovery')
})

test('a graceful stop lets a run going finish, then gives up on one that would not', { skip: skipWithoutStack(up), timeout: scaled(45_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-drain-'))
  process.env.LANGUID_HOME = home
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { NSID } = await import('../src/records.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const owner = await ensureOwner(state, `drn${sfx}.test`)
  const entry = await createAgent(state, `d${sfx}`, { model: { provider: model.provider, model: model.id } })
  const configured = loadState()
  configured.preferences = { ...configured.preferences, [owner.did]: { autoTitle: false } }
  saveState(configured)
  const token = crypto.randomBytes(16).toString('hex')
  let svc: Awaited<ReturnType<typeof createService>> | undefined
  t.after(async () => {
    await svc?.close().catch(() => undefined)
    for (const did of [entry.agent.did, ...Object.values(loadState().authorities ?? {}).map((a) => a.did), owner.did]) await deleteAccount(pds, did)
    fs.rmSync(home, { recursive: true, force: true })
  })

  // A reply that takes a second: the stop waits for it, and the turn ends as usual (its intent retired, so no repeat after the restart).
  let asked!: () => void
  const reached = new Promise<void>((r) => (asked = r))
  faux.setResponses([
    () => { asked(); return new Promise((r) => setTimeout(() => r(fauxAssistantMessage('finished in time')), 1000)) },
    () => new Promise<never>(() => undefined),
  ])
  svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, discord: false, wakeups: false, telemetry: false, limits: false })
  const port = ((await svc.listen()).address() as import('node:net').AddressInfo).port
  const client = new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name)
  const first = await client.run('slow question', { approval: 'deny' })
  await reached
  const started = Date.now()
  // The drain's own limit stretches on a slow machine, where saving the 1 s run's end can take many seconds.
  const limit = scaled(10_000)
  assert.equal(await svc.drain(limit, 50), 0, 'nothing left going')
  // Less than the drain's own limit: it returned when the run finished, not when it gave up.
  assert.ok(Date.now() - started < limit - 500, 'it stopped waiting as soon as the run finished')
  const h = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
  await h.load()
  assert.deepEqual(h.liveMessages(first.thread).at(-1)?.value.parts[0], { type: 'text', text: 'finished in time' })
  assert.ok(!(await h.repo.list(NSID.chatIntent)).some((r) => r.rkey === first.thread), 'its chat intent is retired: no repeat after the restart')

  // A reply that never comes: the stop gives up after its time, and the run is left to resume after the restart.
  await client.run('never answered', { approval: 'deny' })
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(await svc.drain(500, 50), 1)
  assert.equal(await svc.interruptRuns('a test stop', 2000), 1)
  // The ops log says it goes on after the restart: an interruption, not a failure (2026-12-11: "2 run(s) cut off" read as two failed runs).
  // Ops events wait in memory until a flush (this service has no ops timer): write them, then read them back.
  await svc.ops.flush()
  const stopped = (await svc.ops.list()).events.find((e) => e.kind === 'boot' && e.message.startsWith('stopping: a test stop'))
  assert.match(stopped?.message ?? '', /\(1 run\(s\) going, to resume after the restart\)/)
})

test('a graceful stop waits for a pi model call streaming, and turns new ones away to the next process', { skip: skipWithoutStack(up), timeout: scaled(45_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-drain-stream-'))
  process.env.LANGUID_HOME = home
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const owner = await ensureOwner(loadState(), `drs${sfx}.test`)
  const entry = await createAgent(loadState(), `s${sfx}`, { model: { provider: model.provider, model: model.id } })
  const token = crypto.randomBytes(16).toString('hex')
  let svc: Awaited<ReturnType<typeof createService>> | undefined
  t.after(async () => {
    await svc?.close().catch(() => undefined)
    for (const did of [entry.agent.did, ...Object.values(loadState().authorities ?? {}).map((a) => a.did), owner.did]) await deleteAccount(pds, did)
    fs.rmSync(home, { recursive: true, force: true })
  })

  let asked!: () => void
  const reached = new Promise<void>((r) => (asked = r))
  faux.setResponses([() => { asked(); return new Promise((r) => setTimeout(() => r(fauxAssistantMessage('streamed in time')), 1000)) }])
  svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, discord: false, wakeups: false, telemetry: false, limits: false })
  const port = ((await svc.listen()).address() as import('node:net').AddressInfo).port
  const client = new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name)
  const thread = await client.createThread('pi')
  const stream = client.streamModel(model, thread)
  await reached
  const started = Date.now()
  assert.equal(await svc.drain(10_000, 50), 0, 'nothing left going once the reply is sent')
  assert.ok(Date.now() - started >= 500, 'the stop waited for the model call')
  const result = await stream.result()
  assert.equal(result.stopReason, 'stop')
  assert.deepEqual(result.content, [{ type: 'text', text: 'streamed in time' }])

  // While stopping, a new call is a restart's 503, which the client waits out and sends to the next process.
  const res = await fetch(`http://127.0.0.1:${port}/xrpc/ai.languid.model.stream`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agent: entry.name, thread }),
  })
  assert.equal(res.status, 503)
  assert.equal((await res.json()).error, 'ShuttingDown')
})
