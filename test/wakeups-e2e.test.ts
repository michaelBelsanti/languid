// Scheduled wakeups end to end: the CLI and XRPC create them, the service fires them on time,
// disabled ones stay silent, and two agents are served by one sweep. Real Spaces PDS, faux inference.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai'
import { NSID } from '../src/records.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const run = promisify(execFile)
const cli = new URL('../src/cli.ts', import.meta.url).pathname
const sleepUntil = (t: number) => new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())))

test('wakeups fire on time from the CLI, stay silent when disabled, and serve every agent', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-wakeup-e2e-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Harness } = await import('../src/harness.ts')
  const { reconcileWakeups } = await import('../src/wakeups.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `wakee${suffix}.test`)
  const a = await createAgent(state, `wa${suffix}`)
  const b = await createAgent(state, `wb${suffix}`)
  const faux = fauxProvider({ tokensPerSecond: 10000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const prompts: string[] = []
  const respond = () => {
    faux.setResponses(Array.from({ length: 20 }, () => (context: any) => {
      prompts.push(JSON.stringify(context.messages))
      return fauxAssistantMessage([fauxText('Reviewed.')])
    }))
  }
  respond()
  const token = crypto.randomBytes(16).toString('hex')
  const logs: string[] = []
  const options = { host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false as const, log: (s: string) => logs.push(s) }
  let svc = createService(options)
  let url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  let ca = new LanguidClient(url, token, a.name)
  let cb = new LanguidClient(url, token, b.name)
  t.after(async () => {
    await svc.close()
    for (const did of [a.agent.did, b.agent.did, ...Object.values(state.authorities ?? {}).map((x) => x.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  for (const c of [ca, cb]) await c.setModel(faux.provider.id, faux.getModel().id)
  const languid = async (...args: string[]) =>
    (await run(process.execPath, [cli, ...args], { env: { ...process.env, LANGUID_SERVER: url, LANGUID_SERVER_TOKEN: token } })).stdout
  const responses = async (agent: typeof a) =>
    (await new SpaceRepo(await agentSession(state, agent), agent.space).list<any>(NSID.message)).filter((m) => m.value.wakeup)

  // Created from the CLI shortly ahead: nothing before its time, exactly one step after.
  const soon = new Date(Date.now() + 15000)
  const made = JSON.parse(await languid('wakeups', 'add', a.name, '--at', soon.toISOString(), 'Check', 'the', 'garden.'))
  assert.equal(made.schedule.value.prompt, 'Check the garden.')
  assert.equal(made.schedule.value.startsAt, soon.toISOString())
  assert.equal(made.schedule.value.enabled, true)
  const rkey = made.schedule.rkey
  await svc.tickWakeups()
  assert.ok(Date.now() < soon.getTime(), 'the sweep ran before the scheduled time')
  assert.equal((await ca.listWakeups()).wakeups.length, 0, 'not before its time')
  assert.equal(prompts.length, 0)
  const listed = JSON.parse(await languid('wakeups', 'list', a.name))
  assert.deepEqual(listed.schedules.map((s: any) => s.rkey), [rkey])
  await assert.rejects(languid('wakeups', 'add', a.name, 'no time'), /--at/)

  // One to cancel on the other agent, disabled from the CLI before it is due.
  const cancelled = (await cb.createSchedule({ prompt: 'Should never run.', startsAt: soon.toISOString() })).schedule
  await languid('wakeups', 'disable', b.name, cancelled.rkey)
  assert.equal((await cb.listWakeups()).schedules[0].value.enabled, false)
  // An agent can't reach another agent's schedule by rkey.
  await assert.rejects(cb.setScheduleEnabled(rkey, false), /ScheduleNotFound/)

  await sleepUntil(soon.getTime() + 500)
  await svc.tickWakeups()
  const fired = await ca.listWakeups()
  assert.equal(fired.wakeups.length, 1, logs.join('\n'))
  assert.equal(fired.wakeups[0].value.scheduledFor, soon.toISOString())
  assert.equal(fired.wakeups[0].value.source.uri, made.schedule.uri)
  assert.deepEqual(fired.pending, [])
  assert.equal((await responses(a)).length, 1)
  assert.match(prompts[0], /Check the garden\./)
  assert.equal((await cb.listWakeups()).wakeups.length, 0, 'a disabled schedule never fires')
  await svc.tickWakeups()
  assert.equal(prompts.length, 1, 'a one-off fires once')

  // Disabling and re-enabling a one-off that already ran must not run it again.
  await languid('wakeups', 'disable', a.name, rkey)
  await languid('wakeups', 'enable', a.name, rkey)
  await svc.tickWakeups()
  assert.equal((await ca.listWakeups()).wakeups.length, 1, 'a re-enabled one-off does not repeat')
  assert.equal(prompts.length, 1)

  // A time already past fires on the next sweep; both agents are served by the same sweep.
  const hourAgo = new Date(Date.now() - 3600000).toISOString()
  await ca.createSchedule({ prompt: 'Past A.', startsAt: hourAgo })
  await cb.createSchedule({ prompt: 'Past B.', startsAt: hourAgo })
  await svc.tickWakeups()
  assert.equal((await responses(a)).length, 2)
  assert.equal((await responses(b)).length, 1)
  assert.ok(prompts.some((p) => p.includes('Past A.')) && prompts.some((p) => p.includes('Past B.')))

  // Recurring: after downtime only the latest interval is materialized, then one per new interval.
  const start = Date.now() - 30 * 60000 - 1000
  const every = (await languid('wakeups', 'add', b.name, '--at', new Date(start).toISOString(), '--every', '60', 'Every', 'minute.'))
  const recurring = JSON.parse(every).schedule
  assert.equal(recurring.value.intervalSeconds, 60)
  await svc.tickWakeups()
  const ofRecurring = async () => (await cb.listWakeups()).wakeups.filter((w) => w.value.source.uri === recurring.uri)
  const first = await ofRecurring()
  assert.equal(first.length, 1, 'missed intervals coalesce into one')
  assert.equal(first[0].value.scheduledFor, new Date(start + 30 * 60000).toISOString())
  const h = new Harness(state, b, await agentSession(state, b), models)
  await h.load()
  const later = start + 31 * 60000 + 5000
  assert.equal((await reconcileWakeups(h, later)).length, 1, 'the next interval is new work')
  assert.equal((await reconcileWakeups(h, later + 1000)).length, 1, 'and is materialized once')
  assert.deepEqual((await ofRecurring()).map((w) => w.value.scheduledFor).sort(), [start + 30 * 60000, start + 31 * 60000].map((x) => new Date(x).toISOString()))
  await languid('wakeups', 'disable', b.name, recurring.rkey)
  assert.equal((await reconcileWakeups(h, start + 40 * 60000)).length, 1, 'disabling stops new intervals but keeps written work')

  // Deleting a schedule removes its record; it never fires, and another agent can't delete it.
  const doomed = (await ca.createSchedule({ prompt: 'Deleted before running.', startsAt: hourAgo })).schedule
  await assert.rejects(cb.deleteSchedule(doomed.rkey), /ScheduleNotFound/)
  await assert.rejects(languid('wakeups', 'delete', b.name, doomed.rkey), /ScheduleNotFound|no such schedule/)
  await languid('wakeups', 'delete', a.name, doomed.rkey)
  assert.ok(!(await ca.listWakeups()).schedules.some((s) => s.rkey === doomed.rkey))
  assert.equal(await new SpaceRepo(await agentSession(state, a), a.space).get(NSID.schedule, doomed.rkey), null, 'gone from the PDS')
  await assert.rejects(ca.deleteSchedule(doomed.rkey), /ScheduleNotFound/)
  await svc.tickWakeups()
  assert.ok(!prompts.some((p) => p.includes('Deleted before running.')))

  // A fresh service rebuilds everything from records: the pending interval runs; disabled and deleted ones don't.
  await svc.close()
  svc = createService(options)
  url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  ca = new LanguidClient(url, token, a.name)
  cb = new LanguidClient(url, token, b.name)
  await svc.tickWakeups()
  assert.equal((await cb.listWakeups()).pending.length, 0, logs.join('\n'))
  assert.equal((await responses(b)).length, 3)
  assert.ok(!prompts.some((p) => p.includes('Should never run.')))
  assert.ok(!prompts.some((p) => p.includes('Deleted before running.')))
  assert.equal((await ca.listWakeups()).wakeups.length, 2)

  // The limit is 100 enabled schedules; disabled ones don't count, and enabling one past the limit is refused.
  const future = '2030-01-01T00:00:00Z'
  const enabledNow = (await ca.listWakeups()).schedules.filter((s) => s.value.enabled).length
  for (let i = enabledNow; i < 100; i++) await ca.createSchedule({ prompt: `Filler ${i}.`, startsAt: future })
  await assert.rejects(ca.createSchedule({ prompt: 'One too many.', startsAt: future }), /at most 100 enabled/)
  const spare = (await ca.createSchedule({ prompt: 'Disabled spare.', startsAt: future, enabled: false })).schedule
  assert.ok((await ca.listWakeups()).schedules.length > 100)
  await assert.rejects(ca.setScheduleEnabled(spare.rkey, true), /at most 100 enabled/)
  await ca.setScheduleEnabled(made.schedule.rkey, false)
  await ca.setScheduleEnabled(spare.rkey, true)
  await ca.setScheduleEnabled(spare.rkey, true)
})
