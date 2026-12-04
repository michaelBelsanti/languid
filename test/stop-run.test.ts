// ai.languid.agent.stopRun: a client (languid acp) stops a service-side run the way the web chat's Stop does.
// Against the dev stack, with a scripted model slow enough to stop mid-answer.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('stopRun stops a running run, and an ended one stays as it was', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-stop-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `stop${sfx}.test`)
  const entry = await createAgent(state, `st${sfx}`)
  const token = crypto.randomBytes(16).toString('hex')
  const faux = fauxProvider({ tokensPerSecond: 5 })
  const models = createModels()
  models.setProvider(faux.provider)
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  faux.setResponses([fauxAssistantMessage([fauxText('word '.repeat(400))])])
  const started = await client.run('write a lot')
  assert.equal((await client.getRun(started.run)).status, 'running')

  await assert.rejects(client.stopRun('no-such-run'), /RunNotFound/)
  assert.deepEqual(await client.stopRun(started.run), { stopped: true })
  let st = await client.getRun(started.run)
  for (let i = 0; i < 100 && st.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 50))
    st = await client.getRun(started.run)
  }
  assert.notEqual(st.status, 'running')
  assert.equal(st.stopped, true)
  // Stopping an ended run changes nothing.
  assert.deepEqual(await client.stopRun(started.run), { stopped: false })
})
