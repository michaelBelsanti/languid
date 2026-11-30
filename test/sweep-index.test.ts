// The wakeup sweep leaves an agent out of memory until the work index says it may have something to
// start (src/work-index.ts sweepDue). Real Spaces PDS, faux inference.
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

test('a restarted service loads an idle agent only when the index says it may have work', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sweep-'))
  const { loadState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { WorkIndex } = await import('../src/work-index.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `sweep${suffix}.test`)
  const entry = await createAgent(state, `s${suffix}`)
  const faux = fauxProvider({ tokensPerSecond: 10000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const options = { host: '127.0.0.1', port: 0, token: crypto.randomBytes(16).toString('hex'), models: async () => models, wakeups: false as const, log: () => undefined }
  let svc = createService(options)
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  // Never swept: no verdict in the index, so the first sweep loads it, and records when it's next needed.
  await svc.tickWakeups()
  assert.deepEqual(svc.loadedAgents(), [entry.name])
  // Restarts until one finds nothing written since the index last read the space (loading can sync a note into it).
  let quiet = false
  for (let i = 0; i < 3 && !quiet; i++) {
    await svc.close()
    svc = createService(options)
    await svc.tickWakeups()
    quiet = svc.loadedAgents().length === 0
  }
  assert.equal(quiet, true, 'an agent with nothing due stays out of memory after a restart')
  await svc.tickWakeups()
  assert.deepEqual(svc.loadedAgents(), [], 'and on later sweeps')
  // Its next time comes (a Machine's occurrence): the sweep loads it.
  const index = new WorkIndex(path.join(process.env.LANGUID_HOME!, 'work-index.sqlite'))
  index.setSweep(entry.space, { at: Date.now() - 1, always: false })
  index.close()
  await svc.tickWakeups()
  assert.deepEqual(svc.loadedAgents(), [entry.name])
})
