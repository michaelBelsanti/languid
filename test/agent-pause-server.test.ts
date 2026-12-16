// ai.languid.agent.pause, resume and delete on the service (src/agent-pause.ts): pause turns off the agent's routines
// that are on and keeps the list across a restart; the owner's own change while paused stands; resume turns on only
// pause's; delete needs confirm and removes the agent; another owner's agent is refused per agent.
// Real Spaces PDS, faux inference. No production service or accounts are touched.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('agents pause, resume and delete through the service', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agent-pause-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { agentPauseOf } = await import('../src/agent-pause.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `pz${suffix}.test`)
  const entry = await createAgent(state, `pa${suffix}`)
  const doomed = await createAgent(state, `pd${suffix}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const options = { host: '127.0.0.1', port: 0, token, models: async () => models, wakeups: false as const, log: () => undefined } as unknown as Parameters<typeof createService>[0]
  let svc = createService(options)
  let url = ''
  const listen = async () => {
    url = `http://127.0.0.1:${((await svc.listen()).address() as import('node:net').AddressInfo).port}`
  }
  await listen()
  t.after(async () => {
    await svc.close()
    await Promise.all([entry.agent.did, doomed.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => undefined)))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = () => new LanguidClient(url, token, entry.name)
  await client().setModel(faux.provider.id, faux.getModel().id)
  const every = { type: 'schedule' as const, startsAt: new Date(Date.now() + 3600_000).toISOString(), intervalSeconds: 3600 }
  const on1 = (await client().createMachine({ name: 'Morning', goal: 'Morning notes.', trigger: every })).machine.rkey
  const on2 = (await client().createMachine({ name: 'Evening', goal: 'Evening notes.', trigger: every })).machine.rkey
  const off = (await client().createMachine({ name: 'Weekly', goal: 'Weekly notes.', trigger: every })).machine.rkey
  await client().updateMachine(off, { enabled: false })
  const enabled = async () => Object.fromEntries((await client().listMachines()).machines.map((m) => [m.rkey, m.value.enabled]))

  // Pause: the two that were on go off; another owner's (or no) agent fails on its own line.
  const paused = await client().manyAgents('pause', [entry.name, 'nobody'])
  assert.deepEqual(paused.results[0], { agent: entry.name, ok: true, already: false, routines: 2 })
  assert.equal(paused.results[1]!.ok, false)
  assert.deepEqual(await enabled(), { [on1]: false, [on2]: false, [off]: false })
  assert.deepEqual([...agentPauseOf(loadState(), entry.name)!.routines].sort(), [on1, on2].sort())

  // A restart keeps the pause; the owner turning on2 on and off again takes it off the list.
  await svc.close()
  svc = createService(options)
  await listen()
  await client().updateMachine(on2, { enabled: true })
  await client().updateMachine(on2, { enabled: false })
  assert.deepEqual(agentPauseOf(loadState(), entry.name)!.routines, [on1])

  const resumed = await client().manyAgents('resume', [entry.name])
  assert.deepEqual(resumed.results[0], { agent: entry.name, ok: true, wasPaused: true, routines: 1 })
  assert.deepEqual(await enabled(), { [on1]: true, [on2]: false, [off]: false })
  assert.equal(agentPauseOf(loadState(), entry.name), undefined)

  // Delete needs confirm; then the agent is gone from the service.
  await assert.rejects(new LanguidClient(url, token, '').manyAgents('pause', []), /agents is a list/)
  const del = await new LanguidClient(url, token, '').manyAgents('delete', [doomed.name])
  assert.equal(del.results[0]!.ok, true, JSON.stringify(del))
  assert.ok(Date.parse((del.results[0] as { purgeAfter: string }).purgeAfter) > Date.now())
  assert.equal(loadState().agents[doomed.name], undefined)
  assert.ok(loadState().deletedAgents?.[doomed.name])
})
