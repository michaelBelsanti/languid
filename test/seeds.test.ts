// The seeds `just see` uses (test/seeds/) make what they say, on the dev stack with the scripted model.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { scaled } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the approval seed leaves an owner, an agent on the scripted model, a thread with a tool call, and an open approval', { skip: skipWithoutStack(up), timeout: scaled(90_000) }, async (t) => {
  const home = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-seeds-'))
  const { FAUX_FIXTURE, seed, seedAccounts } = await import('./seeds/index.ts')
  const { fauxModels, readFixture } = await import('../src/faux-models.ts')
  const { createService } = await import('../src/server.ts')
  const { deleteAccount } = await import('../src/manager.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const accounts = await seedAccounts()
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const models = fauxModels(readFixture(FAUX_FIXTURE))
  const svc = createService({ host: '127.0.0.1', port, url, token, models: async () => models, discord: false, telegram: false, wakeups: false, limits: false, telemetry: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    await Promise.all([accounts.agent.did, accounts.owner.did].map((did) => deleteAccount(pds, did).catch((e: unknown) => t.diagnostic(`couldn't delete ${did}: ${e}`))))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    if (home === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = home
  })

  const seeded = await seed('approval', url, token, accounts)
  assert.ok(seeded.thread)
  assert.ok(seeded.approval)
  const client = new LanguidClient(url, token, seeded.agent.name)
  assert.equal((await client.describe()).model.id, 'faux-1')
  const items = JSON.stringify(await client.threadItems(seeded.thread))
  assert.match(items, /"what":"Check what I remember","call":"persona","where":"Memory","status":"done"/)
  assert.match(items, /launch checklist/)
  const [open] = await client.listApprovals(seeded.thread)
  assert.equal(open.uri, seeded.approval)
})
