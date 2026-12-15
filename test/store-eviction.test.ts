// LRU eviction of idle agent stores: least-recently-used idle stores drop past maxLoadedStores or
// storeIdleMs, busy or admitted agents stay loaded, and subsequent calls reload transparently.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('evictIdleStores drops LRU idle stores, respects pins/admissions, and reloads on demand', { skip: skipWithoutStack(up) }, async (t) => {
  const beforeHome = process.env.LANGUID_HOME
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-evict-'))
  process.env.LANGUID_HOME = home
  const { loadState } = await import('../src/state.ts')
  const { createAgent, deleteAccount, ensureOwner } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { hostStore } = await import('../src/host-store.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `evict${sfx}.test`)
  const a1 = await createAgent(state, `ea1${sfx}`)
  const a2 = await createAgent(state, `ea2${sfx}`)
  const a3 = await createAgent(state, `ea3${sfx}`)

  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')

  const svc = createService({
    host: '127.0.0.1',
    port,
    token,
    url,
    models: async () => models,
    wakeups: false,
    approvalPollMs: false,
    sailReconcileMs: false,
    maxLoadedStores: 2,
    storeIdleMs: 600_000, // far past how long loading three stores can take on a busy CI runner
  })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [a1.agent.did, a2.agent.did, a3.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(home, { recursive: true, force: true })
    if (beforeHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = beforeHome
  })

  const c1 = new LanguidClient(url, token, a1.name)
  const c2 = new LanguidClient(url, token, a2.name)
  const c3 = new LanguidClient(url, token, a3.name)
  await c1.listThreads()
  await new Promise((r) => setTimeout(r, 15))
  await c2.listThreads()
  await new Promise((r) => setTimeout(r, 15))
  await c3.listThreads()
  assert.equal(svc.loadedAgents().length, 3)

  // Over maxLoadedStores (2): oldest idle (a1) is evicted.
  const firstEvicted = svc.evictIdleStores(Date.now() + 100)
  assert.deepEqual(firstEvicted, [a1.name])
  assert.deepEqual(svc.loadedAgents().sort(), [a2.name, a3.name].sort())

  // Pin a2 with an active chat admission; idle sweep after storeIdleMs skips a2 and evicts a3.
  const admKey = `${a2.space}/t1`
  hostStore()!.setAdmission(admKey, { message: 'm1', approval: 'deny' })
  const secondEvicted = svc.evictIdleStores(Date.now() + 1_200_000)
  assert.deepEqual(secondEvicted, [a3.name])
  assert.deepEqual(svc.loadedAgents(), [a2.name])

  // Dropping the admission allows a2 to be evicted cleanly.
  hostStore()!.deleteAdmission(admKey)
  assert.deepEqual(svc.evictIdleStores(Date.now() + 1_200_000), [a2.name])
  assert.deepEqual(svc.loadedAgents(), [])

  // Evicted store reloads transparently on next access.
  await c1.listThreads()
  assert.deepEqual(svc.loadedAgents(), [a1.name])

  // A background poll's session doesn't load the agent's records (2026-12-15: polls kept every store in memory).
  const polled = await svc.pollSession(a2.name)
  assert.equal(polled.did, a2.agent.did)
  assert.equal(await svc.pollSession(a2.name), polled, 'the session is kept between polls')
  assert.deepEqual(svc.loadedAgents(), [a1.name])
  // A loaded agent's poll uses its store's session.
  await c2.listThreads()
  assert.notEqual(await svc.pollSession(a2.name), polled)
  await assert.rejects(svc.pollSession('no-such-agent'), /no agent named/)

  // The wakeup sweep visiting a loaded agent with nothing due isn't use: it is still evicted once idle.
  await svc.tickWakeups() // the first visit records each space's sweep, so the next finds nothing due
  await svc.tickWakeups()
  assert.ok(svc.loadedAgents().includes(a2.name))
  await new Promise((r) => setTimeout(r, 20))
  const beforeTick = Date.now()
  await svc.tickWakeups()
  assert.equal(svc.sweepDue(a2.name), false)
  // Idle for the whole limit as of just before that tick: evicted unless the tick counted as use.
  const ev = svc.evictIdleStores(beforeTick + 600_000 - 1)
  assert.ok(ev.includes(a2.name), 'a sweep of an agent with nothing due kept it in memory (the sweep or its idle-summary check counted as use)')
})
