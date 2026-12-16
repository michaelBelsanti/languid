// Real Spaces PDS, faux inference. No production service or accounts are touched.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai'
import { NSID } from '../src/records.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
test('wakeup XRPC scoping, bounded execution, job opt-in and restart recovery', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-wakeup-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Harness } = await import('../src/harness.ts')
  const { reconcileWakeups } = await import('../src/wakeups.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `wake${suffix}.test`)
  const entry = await createAgent(state, `w${suffix}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const logs: string[] = []
  const options = { host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false as const, log: (s: string) => logs.push(s) }
  let svc = createService(options)
  const urlOf = async () => `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  let client = new LanguidClient(await urlOf(), token, entry.name)
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await client.setModel(faux.provider.id, faux.getModel().id)
  const interactive = await client.createThread('owner conversation')
  assert.equal((await client.listWakeups()).wakeOnJobEnd, false)
  await assert.rejects(client.createSchedule({ prompt: 'x', startsAt: 'tomorrow' }), /InvalidRequest/)
  await assert.rejects(client.createSchedule({ prompt: 'x', startsAt: new Date().toISOString(), intervalSeconds: 0 }), /InvalidRequest/)
  const wrong = new LanguidClient(client.url, token, 'not-mine')
  await assert.rejects(wrong.listWakeups(), /AgentNotFound/)
  const s = (await client.createSchedule({ prompt: 'Review your notes.', startsAt: '2026-01-01T09:00:00Z' })).schedule
  assert.equal(s.value.authorizedBy, state.owner!.did)
  let calls = 0
  faux.setResponses([ (context, options) => {
    calls++
    assert.ok(!(context as any).tools?.length, 'no tools granted')
    assert.equal(options?.maxTokens, 1024)
    const text = JSON.stringify(context)
    assert.match(text, /Routine \(not a message from your principal\)/)
    assert.match(text, /No tools or new permissions are granted/)
    const automated = JSON.stringify((context as any).messages.filter((m: any) => m.role === 'user'))
    assert.ok(!automated.includes('relation=\\"owner\\"'), 'no fabricated owner envelope')
    return fauxAssistantMessage([fauxText('Nothing needs attention.')])
  } ])
  await Promise.all([svc.tickWakeups(), svc.tickWakeups()])
  assert.equal(calls, 1, 'concurrent sweeps share a claim')
  const listing = await client.listWakeups()
  assert.equal(listing.wakeups.length, 1)
  assert.deepEqual(listing.pending, [], 'the response itself removes the item from pending work')
  const w = listing.wakeups[0]
  const repo = new SpaceRepo(await agentSession(state, entry), entry.space)
  const messages = await repo.list<any>(NSID.message)
  const response = messages.find((m) => m.value.wakeup?.uri === w.uri)!
  assert.ok(response, logs.join('\n'))
  assert.equal(response.value.wakeup.cid, w.cid)
  assert.equal(response.value.role, 'assistant')
  assert.equal(response.value.author, entry.agent.did)
  assert.equal(messages.filter((m) => m.value.role === 'user').length, 0)
  assert.equal((await repo.list(NSID.toolCall)).length, 0)
  await svc.tickWakeups()
  assert.equal(calls, 1, 'completed output suppresses another attempt')
  await client.setScheduleEnabled(s.rkey, false)

  // Materialize an event, then replace the entire service before executing it.
  await client.createSchedule({ prompt: 'Survive a restart.', startsAt: '2026-01-02T09:00:00Z' })
  const h = new Harness(state, entry, await agentSession(state, entry), models)
  await h.load()
  assert.equal(h.latestThread()?.rkey, interactive, 'automated threads do not hijack interactive continuation')
  assert.equal((await reconcileWakeups(h)).length, 1)
  await svc.close()
  svc = createService(options)
  client = new LanguidClient(await urlOf(), token, entry.name)
  faux.setResponses([fauxAssistantMessage([fauxText('Resumed from records.')])])
  await svc.tickWakeups()
  assert.equal((await repo.list<any>(NSID.message)).filter((m) => m.value.wakeup).length, 2)

  // Background job reports become events only after explicit opt-in, for jobs that end from then on.
  await repo.create(NSID.toolJob, { thread: interactive, call: 'call', callId: 'tc', computer: 'clipper', command: 'echo ok', logPath: '/tmp/log', status: 'exited', exitCode: 0, startedAt: '2026-01-03T09:00:00Z', finishedAt: '2026-01-03T09:01:00Z', tail: 'ok' }, 'job_aabb')
  await svc.tickWakeups()
  assert.equal((await client.listWakeups()).wakeups.length, 2)
  await client.setJobWakeups(true)
  assert.equal((await client.listWakeups()).wakeOnJobEnd, true)
  await svc.tickWakeups()
  assert.equal((await client.listWakeups()).wakeups.length, 2, 'no backfill of jobs that ended before')
  const ended = new Date(Date.now() + 1000).toISOString()
  await repo.create(NSID.toolJob, { thread: interactive, call: 'call2', callId: 'tc2', computer: 'clipper', command: 'echo ok', logPath: '/tmp/log', status: 'exited', exitCode: 0, startedAt: ended, finishedAt: ended, tail: 'ok' }, 'job_ccdd')
  await new Promise((r) => setTimeout(r, 1100))
  faux.setResponses([fauxAssistantMessage([fauxText('Job succeeded.')])])
  await svc.tickWakeups()
  const job = (await client.listWakeups()).wakeups.find((w) => w.value.subject?.uri.endsWith('/job_ccdd'))!
  assert.equal(job.value.kind, 'machine')
  assert.equal(job.value.sourceThread, interactive)
  assert.notEqual(job.value.thread, interactive)
  const ctx = await client.getContext(job.value.thread)
  assert.match(JSON.stringify(ctx), /Routine \(not a message from your principal\)/)
  assert.match(JSON.stringify(ctx), /untrusted/)
  assert.match(JSON.stringify(ctx), /Job succeeded/)
  await svc.tickWakeups()
  assert.equal((await client.listWakeups()).wakeups.length, 3)

  // A Machine run that fails leaves its wakeup open; the next sweeps hold off instead of starting it
  // again every tick (2026-11-28: a Machine on a provider out of credit ran every 30 seconds for a day).
  const failedAt = new Date(Date.now() + 1000).toISOString()
  await repo.create(NSID.toolJob, { thread: interactive, call: 'call3', callId: 'tc3', computer: 'clipper', command: 'echo ok', logPath: '/tmp/log', status: 'exited', exitCode: 0, startedAt: failedAt, finishedAt: failedAt, tail: 'ok' }, 'job_eeff')
  await new Promise((r) => setTimeout(r, 1100))
  let failing = 0
  faux.setResponses([() => { failing++; throw new Error('403 out of credits') }, () => { failing++; throw new Error('403 out of credits') }])
  await svc.tickWakeups()
  assert.equal(failing, 1, logs.join('\n'))
  assert.equal((await client.listWakeups()).pending.length, 1, 'the failed run leaves its wakeup open')
  await svc.tickWakeups()
  await svc.tickWakeups()
  assert.equal(failing, 1, 'a failed Machine run is not started again on the next tick')
  assert.equal(logs.filter((l) => l.includes('403 out of credits') && l.startsWith('error report')).length <= 1, true)

  // The hold outlives a restart (src/wakeup-backoff.ts). Turned off, its waiting run isn't started again;
  // turned back on by its owner, the hold is over and it is.
  const waitingOn = (await client.listWakeups()).pending[0]
  const source = (await client.listWakeups()).wakeups.find((x) => x.uri === waitingOn.uri)!.value.source.uri
  const machineKey = source.slice(source.lastIndexOf('/') + 1)
  await client.updateMachine(machineKey, { enabled: false })
  await svc.close()
  svc = createService(options)
  client = new LanguidClient(await urlOf(), token, entry.name)
  await svc.tickWakeups()
  assert.equal(failing, 1, 'an off Machine starts none of its waiting runs')
  const { hostStore } = await import('../src/host-store.ts')
  const { WAKEUP_BACKOFF_NS } = await import('../src/wakeup-backoff.ts')
  assert.equal(hostStore()?.getKv<{ failures: number }>(WAKEUP_BACKOFF_NS, entry.name)?.failures, 1, 'the failure hold outlives the restart')
  await client.updateMachine(machineKey, { enabled: true })
  await svc.tickWakeups()
  assert.equal(failing, 2, 'turned back on, its waiting run goes again')
})
