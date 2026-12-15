// Auto-titling through the service: a new thread's first message gets a name from the title model
// (a scripted stand-in for Inkling 2 Small here) before the run reports it's done. Against the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { ownerUsage } from '../src/usage.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a new thread is titled from its first message before its run ends, and only then', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-title-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { TITLE_MODEL } = await import('../src/auto-title.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ti${sfx}.test`)
  const entry = await createAgent(state, `t${sfx}`)

  // The agent answers at once; the title model is slower, so the run must wait for it.
  const faux = fauxProvider()
  const slash = TITLE_MODEL.indexOf('/')
  const titler = fauxProvider({ provider: TITLE_MODEL.slice(0, slash), api: 'faux-title', models: [{ id: TITLE_MODEL.slice(slash + 1) }], tokensPerSecond: 4 })
  const models = createModels()
  models.setProvider(faux.provider)
  models.setProvider(titler.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const finish = async (run: string) => {
    const st = await waitFor(async () => {
      const s = await client.getRun(run)
      return s.status !== 'running' && s
    }, { label: `run ${run} to finish` })
    assert.equal(st.status, 'done', st.error ?? '')
  }
  const thread = async (rkey: string) => (await client.listThreads()).find((x) => x.rkey === rkey)!

  // A first message: titled by the time the run is done.
  faux.setResponses([fauxAssistantMessage([fauxText('Sure.')])])
  titler.setResponses([fauxAssistantMessage([fauxText('"Weekend hike planning."')])])
  const first = await client.run('help me plan a hike this weekend')
  await finish(first.run)
  assert.deepEqual(await thread(first.thread).then((x) => ({ title: x.title, named: x.named })), { title: 'Weekend hike planning', named: true })
  assert.equal(titler.state.callCount, 1)
  // Usage says why each request happened: the title, and the chat.
  const why = ownerUsage(loadState(), state.owner!.did)?.sources ?? {}
  const today = Object.values(why).at(-1) ?? {}
  assert.ok(today.title?.calls, `a title source: ${JSON.stringify(why)}`)
  assert.ok(today.chat?.calls, 'a chat source')

  // A second message in that thread: no new title.
  faux.setResponses([fauxAssistantMessage([fauxText('Ok.')])])
  await finish((await client.run('and bring snacks', { thread: first.thread })).run)
  assert.equal(titler.state.callCount, 1)

  // A thread renamed by hand before its first run's title arrives keeps the hand-given name.
  faux.setResponses([fauxAssistantMessage([fauxText('Hello.')])])
  titler.setResponses([fauxAssistantMessage([fauxText('A much later automatic title')])])
  const second = await client.run('hello there')
  await client.renameThread(second.thread, 'Mine')
  await finish(second.run)
  assert.deepEqual(await thread(second.thread).then((x) => ({ title: x.title, named: x.named })), { title: 'Mine', named: true })

  // Turned off for the owner: new threads aren't titled.
  const s = loadState()
  ;((s.preferences ??= {})[s.owner!.did] ??= {}).autoTitle = false
  saveState(s)
  faux.setResponses([fauxAssistantMessage([fauxText('Hi.')])])
  const third = await client.run('another thing')
  await finish(third.run)
  assert.equal((await thread(third.thread)).named, false)
  assert.equal(titler.state.callCount, 2)
})
