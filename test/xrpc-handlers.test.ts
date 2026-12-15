// XRPC handler inputs over real HTTP (src/server.ts dispatch): memory file methods that change files are POST with a
// JSON body and the read ones parse their string parameters; the old schedule methods act on schedule routines only;
// a routine record the service didn't write can't be deleted; and `__job` never comes from a request. Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { boolParam, intParam, whereParam, withoutInternalKeys } from '../src/xrpc-params.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

// biome-ignore lint/suspicious/noExplicitAny: XRPC replies of several shapes
type Json = Record<string, any>

test('query parameters arrive as strings and are parsed, or refused', () => {
  assert.equal(intParam('7', 'limit', 1, 50), 7)
  assert.equal(intParam(7, 'limit', 1, 50), 7)
  assert.equal(intParam(undefined, 'limit', 1, 50), undefined)
  assert.equal(intParam('', 'limit', 1, 50), undefined)
  for (const bad of ['0', '51', '2.5', 'ten', '1e2']) assert.throws(() => intParam(bad, 'limit', 1, 50), /limit must be a whole number from 1 to 50/)
  assert.equal(boolParam('true', 'ignoreCase'), true)
  assert.equal(boolParam('false', 'ignoreCase'), false)
  assert.equal(boolParam(undefined, 'ignoreCase'), false)
  assert.throws(() => boolParam('yes', 'ignoreCase'), /true or false/)
  assert.deepEqual(whereParam('{"status":"open"}'), { status: 'open' })
  assert.deepEqual(whereParam({ n: { gt: 1 } }), { n: { gt: 1 } })
  for (const bad of ['{nope', '[1]', '"x"', '3']) assert.throws(() => whereParam(bad), /where must be a JSON object/)
  const input = JSON.parse('{"agent":"a","__job":"x","__proto__":{"y":1}}')
  assert.deepEqual(Object.keys(withoutInternalKeys(input)), ['agent'])
})

test('file methods, schedule methods, forged routines and __job over HTTP', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-xrpc-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const state = loadState()
  const sfx = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `xrpc${sfx}.test`)
  const entry = await createAgent(state, `x${sfx}`)
  // Training is for listed accounts only: list this owner, so the training methods answer it.
  process.env.LANGUID_TRAINING_HANDLES = state.owner!.handle
  state.owners = { ...state.owners, [state.owner!.did]: { handle: state.owner!.handle, createdAt: new Date().toISOString() } }
  saveState(state)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false, log: (_line: string) => undefined })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    delete process.env.LANGUID_TRAINING_HANDLES
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const post = async (nsid: string, body: Json) => {
    const res = await fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: auth, body: JSON.stringify({ agent: entry.name, ...body }) })
    return { status: res.status, body: (await res.json()) as Json }
  }
  const get = async (nsid: string, params: Record<string, string>) => {
    const res = await fetch(`${url}/xrpc/${nsid}?${new URLSearchParams({ agent: entry.name, ...params })}`, { headers: auth })
    return { status: res.status, body: (await res.json()) as Json }
  }
  await new LanguidClient(url, token, entry.name).setModel(faux.provider.id, faux.getModel().id)

  // Changing a file is a POST with a JSON body; GET isn't served for it.
  assert.equal((await get('ai.languid.file.write', { path: 'notes.md', text: 'x' })).body.error, 'MethodNotImplemented')
  for (const [i, status] of [['open', 1], ['open', 2], ['done', 3]] as const) {
    const w = await post('ai.languid.file.write', { path: `tasks/t${status}.md`, text: `---\nstatus: ${i}\nn: ${status}\n---\nalpha task ${status}\nsecond line` })
    assert.equal(w.status, 200, JSON.stringify(w.body))
  }
  // insertLine is a number in the body, so inserting works.
  const lines = (await get('ai.languid.file.read', { path: 'tasks/t1.md' })).body.text.split('\n').length
  const ins = await post('ai.languid.file.edit', { path: 'tasks/t1.md', insertLine: lines, text: 'last' })
  assert.equal(ins.status, 200, JSON.stringify(ins.body))
  assert.match((await get('ai.languid.file.read', { path: 'tasks/t1.md' })).body.text, /second line\nlast$/)
  assert.equal((await post('ai.languid.file.edit', { path: 'tasks/t1.md', insertLine: 'one', text: 'x' })).body.error, 'InvalidRequest')
  assert.equal((await post('ai.languid.file.move', { from: 'tasks/t3.md', to: 'done/t3.md' })).body.moved, 1)

  // Read methods turn their string parameters into numbers, booleans and a where object.
  const grep = await get('ai.languid.file.grep', { pattern: 'ALPHA', ignoreCase: 'true', limit: '1' })
  assert.equal(grep.body.matches.length, 1, JSON.stringify(grep.body))
  assert.equal((await get('ai.languid.file.grep', { pattern: 'ALPHA', limit: '0' })).body.error, 'InvalidRequest')
  const all = await get('ai.languid.file.query', { path: 'tasks' })
  assert.equal(all.body.files.length, 2, JSON.stringify(all.body))
  const open = await get('ai.languid.file.query', { path: 'tasks', where: JSON.stringify({ n: { gt: 1 } }), limit: '1' })
  assert.deepEqual(open.body.files.map((f: Json) => f.path), ['ai.languid.file/tasks/t2.md'], JSON.stringify(open.body))
  assert.equal((await get('ai.languid.file.query', { path: 'tasks', where: '{status' })).body.error, 'InvalidRequest')
  assert.equal((await get('ai.languid.file.query', { path: 'tasks', where: '[1]' })).body.error, 'InvalidRequest')
  const del = await post('ai.languid.file.delete', { path: 'tasks/t2.md' })
  assert.equal(del.body.deleted, 1)
  const revs = (await get('ai.languid.file.listRevisions', { path: 'tasks/t2.md' })).body.revisions
  assert.ok(revs.length >= 1)
  assert.equal((await post('ai.languid.file.restoreRevision', { rkey: revs[0].rkey })).status, 200)

  // The old schedule methods act on schedule routines only.
  const routine = await post('ai.languid.routines.create', { name: 'On job end', goal: 'Check the job.', trigger: { type: 'jobEnd' }, dailyRuns: 1, enabled: true })
  assert.equal(routine.status, 200, JSON.stringify(routine.body))
  const rkey = routine.body.machine.rkey
  const off = await post('ai.languid.run.setScheduleEnabled', { rkey, enabled: false })
  assert.equal(off.status, 400)
  assert.match(off.body.message, /not a schedule/)
  assert.equal((await post('ai.languid.run.deleteSchedule', { rkey })).status, 400)
  const schedule = await post('ai.languid.run.createSchedule', { prompt: 'Review.', startsAt: '2026-01-01T09:00:00Z' })
  assert.equal((await post('ai.languid.run.setScheduleEnabled', { rkey: schedule.body.schedule.rkey, enabled: false })).status, 200)
  assert.equal((await post('ai.languid.run.deleteSchedule', { rkey: schedule.body.schedule.rkey })).status, 200)
  assert.equal((await post('ai.languid.routines.delete', { rkey })).status, 200)

  // A routine record written without the service's proof is no routine: delete refuses it, as update does.
  const repo = new SpaceRepo(await agentSession(state, entry), entry.space)
  await repo.put(NSID.machine, 'forged', { $type: NSID.machine, name: 'forged', goal: 'g', trigger: { type: 'jobEnd' }, dailyRuns: 1, enabled: true, authorizedBy: state.owner!.did, createdAt: new Date().toISOString() })
  assert.equal((await post('ai.languid.routines.update', { rkey: 'forged', enabled: false })).body.error, 'MachineNotFound')
  assert.equal((await post('ai.languid.routines.delete', { rkey: 'forged' })).body.error, 'MachineNotFound')
  assert.ok(await repo.get(NSID.machine, 'forged'), 'the forged record is left alone')

  // __job is the service's own: sent from outside, it's dropped, so the work becomes a job rather than running inline.
  const checks = await post('ai.languid.train.validateChecks', { __job: 'mine' })
  assert.equal(checks.status, 200, JSON.stringify(checks.body))
  assert.equal(typeof checks.body.job, 'string')
  assert.notEqual(checks.body.job, 'mine')
  await waitFor(async () => {
    const j = (await get('ai.languid.train.getJob', { job: checks.body.job })).body
    return j.status !== 'running' && j.status !== 'queued'
  }, { label: 'the check job to end', everyMs: 100 })
  assert.ok(!fs.existsSync(path.join(process.env.LANGUID_HOME!, 'train-cursors', 'mine.json')))
})
