// Every run a restart cuts off in an owner's thread is picked up by the next process on its own, not only chat sends
// with a chat intent (Cameron, 2026-12-12: "this should always restart"): runs a task's result woke, Continue, Retry.
// A run the owner stopped isn't; and a run cut off by MAX_AUTO_RESUMES crashes in a row is left for Continue.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { MAX_AUTO_RESUMES, nextResumes, pickUpDecision, type OpenRun } from '../src/open-runs.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { scaled, waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const note = (over: Partial<OpenRun> = {}): OpenRun => ({
  agent: 'a', thread: 't', caller: { did: 'did:plc:owner', via: 'session' }, approval: 'ask', via: 'web',
  resumes: 0, id: crypto.randomUUID(), startedAt: new Date(Date.now() - 60_000).toISOString(), ...over,
})
const thread = { agentExists: true, busy: false, chatIntent: false, driver: 'chat' as const, parked: false, resumable: true }

test('pick-up decisions: what resumes, what waits, what is dropped', () => {
  assert.equal(nextResumes(undefined), 0)
  assert.equal(nextResumes({ resumes: 0 }), 1, 'a crash counts')
  assert.equal(nextResumes({ resumes: 2, clean: true }), 2, 'a deploy does not')
  assert.deepEqual(pickUpDecision(note(), thread), { do: 'resume', resumes: 1 })
  assert.deepEqual(pickUpDecision(note({ clean: true }), thread), { do: 'resume', resumes: 0 })
  assert.equal(pickUpDecision(note(), { ...thread, chatIntent: true }).do, 'wait', 'recoverChat has it')
  assert.equal(pickUpDecision(note(), { ...thread, busy: true }).do, 'wait')
  assert.equal(pickUpDecision(note(), { ...thread, driver: 'task' }).do, 'drop')
  assert.equal(pickUpDecision(note(), { ...thread, parked: true }).do, 'drop', 'an approval waits for the owner')
  assert.equal(pickUpDecision(note(), { ...thread, resumable: false }).do, 'drop')
  assert.equal(pickUpDecision(note(), { ...thread, agentExists: false }).do, 'drop')
  assert.deepEqual(pickUpDecision(note({ resumes: MAX_AUTO_RESUMES - 1 }), thread), { do: 'resume', resumes: MAX_AUTO_RESUMES })
  const capped = pickUpDecision(note({ resumes: MAX_AUTO_RESUMES }), thread)
  assert.equal(capped.do, 'drop')
  assert.equal(capped.do === 'drop' && capped.capped, true)
  assert.deepEqual(pickUpDecision(note({ resumes: MAX_AUTO_RESUMES, clean: true }), thread), { do: 'resume', resumes: MAX_AUTO_RESUMES }, 'deploys never use up the cap')
})

test('boot picks up every noted run, not one the owner stopped, and holds the crash cap', { skip: skipWithoutStack(up), timeout: scaled(60_000) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-autoresume-'))
  process.env.LANGUID_HOME = home
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { HostStore, useHostStore } = await import('../src/host-store.ts')
  const { OPEN_RUNS_NS } = await import('../src/open-runs.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const owner = await ensureOwner(loadState(), `ars${sfx}.test`)
  const entry = await createAgent(loadState(), `r${sfx}`, { model: { provider: model.provider, model: model.id } })
  const configured = loadState()
  configured.preferences = { ...configured.preferences, [owner.did]: { autoTitle: false } }
  saveState(configured)
  const token = crypto.randomBytes(16).toString('hex')
  const hs = new HostStore(path.join(home, 'host.sqlite'))
  useHostStore(hs)
  let svc: Awaited<ReturnType<typeof createService>> | undefined
  t.after(async () => {
    await svc?.close().catch(() => undefined)
    useHostStore(undefined)
    hs.close()
    for (const did of [entry.agent.did, ...Object.values(loadState().authorities ?? {}).map((a) => a.did), owner.did]) await deleteAccount(pds, did)
    fs.rmSync(home, { recursive: true, force: true })
  })

  // What the last process left: runs with no chat intent (a task's result woke them, or Continue started them).
  const h = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
  await h.load()
  const from = { did: owner.did, via: 'web' as const }
  const seed = async (text: string) => {
    const th = (await h.newThread(text)).rkey
    await h.persistUser(th, { role: 'user', content: text, timestamp: Date.now() }, from)
    return th
  }
  const midCall = await seed('cut-off-mid-call')
  await h.persistAssistant(midCall, fauxAssistantMessage([fauxToolCall('block_append', { call_intention: 'Take a note', label: 'notes', text: 'x' })], { stopReason: 'toolUse' }))
  const unanswered = await seed('cut-off-before-reply')
  const crashLoop = await seed('crashed-three-times')
  const deployed = await seed('cut-off-by-three-deploys')
  const stoppedByOwner = await seed('stopped-by-owner')
  const past = new Date(Date.now() - 60_000).toISOString()
  const put = (th: string, over: Partial<OpenRun> = {}) =>
    hs.setKv(OPEN_RUNS_NS, `${entry.name}/${th}`, note({ agent: entry.name, thread: th, caller: { did: owner.did, via: 'session' }, approval: 'deny', from, startedAt: past, ...over }))
  put(midCall)
  // Cut off by a deploy while an app followed it as run old-run-id, 3 events in.
  put(unanswered, { clean: true, run: 'old-run-id', seq: 3 })
  put(crashLoop, { resumes: MAX_AUTO_RESUMES })
  put(deployed, { resumes: MAX_AUTO_RESUMES, clean: true })
  // stoppedByOwner: a stopped run drops its note (checked live below), so it has none.

  faux.setResponses(Array.from({ length: 20 }, () => (context: { messages: unknown[] }) => {
    const transcript = JSON.stringify(context.messages)
    if (transcript.includes('hold-this-run')) return new Promise<never>(() => undefined)
    return fauxAssistantMessage(transcript.includes('Interrupted') ? 'picked up after the call' : 'picked up')
  }))
  svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, discord: false, wakeups: false, telemetry: false, limits: false })
  const port = ((await svc.listen()).address() as import('node:net').AddressInfo).port
  const client = new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name)

  const fresh = async () => {
    const x = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
    await x.load()
    return x
  }
  const last = (x: InstanceType<typeof Harness>, th: string) => x.liveMessages(th).at(-1)?.value
  let after!: InstanceType<typeof Harness>
  // A run saves its reply a moment before it drops its note, so wait for both (CI, 2026-12-13: a slow runner
  // checked in between).
  const notesGone = () => [midCall, unanswered, deployed].every((th) => hs.getKv(OPEN_RUNS_NS, `${entry.name}/${th}`) === undefined)
  await waitFor(async () => {
    after = await fresh()
    return last(after, midCall)?.role === 'assistant' && last(after, midCall)?.stopReason !== 'toolUse' && last(after, unanswered)?.role === 'assistant' && last(after, deployed)?.role === 'assistant' && notesGone()
  }, { label: 'every noted run picked up and its note gone', everyMs: 100 })
  assert.deepEqual(last(after, midCall)?.parts[0], { type: 'text', text: 'picked up after the call' }, 'the cut-off call got its Interrupted result and the agent went on')
  assert.match(after.results.find((r) => r.value.thread === midCall)!.value.output, /Interrupted/)
  assert.deepEqual(last(after, unanswered)?.parts[0], { type: 'text', text: 'picked up' })
  assert.deepEqual(last(after, deployed)?.parts[0], { type: 'text', text: 'picked up' }, 'deploys never use up the cap')
  // The app following the cut-off run finds it under the same id, numbered on from where it was, placeholders unsent.
  const picked = await client.getRun('old-run-id', 3)
  assert.equal(picked.thread, unanswered)
  assert.equal(picked.status, 'done')
  assert.ok(picked.next > 3)
  assert.ok(picked.events.length >= 1 && picked.events.every((e: { type: string }) => e.type !== 'resumed'))
  assert.ok((await client.getRun('old-run-id', 0)).events.every((e: { type: string }) => e.type !== 'resumed'))
  assert.equal(after.pending(crashLoop), true, 'past the crash cap: left for Continue')
  assert.equal(after.pending(stoppedByOwner), true, 'no note, nothing picked up')
  assert.equal(hs.getKv(OPEN_RUNS_NS, `${entry.name}/${crashLoop}`), undefined, 'the capped note is dropped')
  for (const th of [midCall, unanswered, deployed]) assert.equal(hs.getKv(OPEN_RUNS_NS, `${entry.name}/${th}`), undefined, 'a finished pick-up drops its note')

  // Live: a run notes itself while it goes, and the owner's Stop drops the note, so nothing resumes it.
  const held = await client.run('hold-this-run', { approval: 'deny' })
  const key = `${entry.name}/${held.thread}`
  await waitFor(() => hs.getKv(OPEN_RUNS_NS, key), { label: 'hs.getKv(OPEN_RUNS_NS, key)', timeoutMs: 30_000 })
  assert.equal(hs.getKv<OpenRun>(OPEN_RUNS_NS, key)?.resumes, 0)
  assert.equal((await client.stopRun(held.run)).stopped, true)
  await waitFor(() => !(hs.getKv(OPEN_RUNS_NS, key)), { label: '!(hs.getKv(OPEN_RUNS_NS, key))', timeoutMs: 30_000 })
  assert.equal(hs.getKv(OPEN_RUNS_NS, key), undefined, 'a run the owner stopped is not picked up')

  // A deploy's stop keeps the note of a run it cuts off, marked clean.
  const cut = await client.run('hold-this-run again', { approval: 'deny' })
  const cutKey = `${entry.name}/${cut.thread}`
  await waitFor(() => hs.getKv(OPEN_RUNS_NS, cutKey), { label: 'hs.getKv(OPEN_RUNS_NS, cutKey)', timeoutMs: 30_000 })
  // The faux model ignores the stop's abort, so the stopped run above still counts as going here.
  assert.ok((await svc.interruptRuns('a test stop', 2000)) >= 1)
  assert.equal(hs.getKv<OpenRun>(OPEN_RUNS_NS, cutKey)?.clean, true)
  assert.equal(hs.getKv<OpenRun>(OPEN_RUNS_NS, cutKey)?.run, cut.run, 'the next process picks it up under the id the app follows')
  assert.equal(typeof hs.getKv<OpenRun>(OPEN_RUNS_NS, cutKey)?.seq, 'number')
})
