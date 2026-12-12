// Colibri rooms are turned on one at a time (Cameron, 2026-12-12): the owner sets them over XRPC (the CLI's
// languid colibri), and an agent asks with colibri_send action "request", which is always one question to the owner,
// even in an "allow all" run, and changes nothing unless they approve. Real agent on the dev stack; Colibri and the
// model are stand-ins.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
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

const COMMUNITY = 'did:plc:ringringringringringring'
const GENERAL = `at://${COMMUNITY}/space/social.colibri.beta.channel.text/general1`
const NEWS = `at://${COMMUNITY}/space/social.colibri.beta.channel.text/news1`

test('Colibri rooms: the owner sets them in words; an agent asks, and only the owner’s yes changes one', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-colibri-rooms-'))
  process.env.LANGUID_COLIBRI_LISTEN = '0'
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cr${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`)
  // In a Colibri Space already, so the Colibri tools are offered.
  const marked = loadState()
  marked.agents[entry.name].colibri = true
  saveState(marked)

  // An agent in no Space, whose settings never reach Colibri.
  const other = await createAgent(loadState(), `o${sfx}`)
  const colibriAsked: string[] = []
  const colibriCall = async (who: { did: string }, nsid: string) => {
    colibriAsked.push(who.did)
    if (nsid === 'social.colibri.beta.actor.listCommunities') return { communities: [{ did: COMMUNITY, name: 'The Ring' }] }
    if (nsid === 'social.colibri.beta.community.listChannels')
      return { channels: [{ space: GENERAL, type: 'social.colibri.beta.channel.text', name: 'general' }, { space: NEWS, type: 'social.colibri.beta.channel.text', name: 'news' }] }
    throw new Error(`unexpected ${nsid}`)
  }
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, models: async () => models, discord: false, telegram: false, wakeups: false, colibriCall } as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    delete process.env.LANGUID_COLIBRI_LISTEN
    await Promise.all([entry.agent.did, other.agent.did, state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => undefined)))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const levels = async () => Object.fromEntries((await client.getColibriSettings()).spaces[0].channels.map((c) => [c.name, c.level ?? 'new']))

  // ---- an agent in no Space: no Colibri call, nothing to set ----
  const outsider = new LanguidClient(url, token, other.name)
  assert.deepEqual((await outsider.getColibriSettings()).spaces, [])
  await assert.rejects(outsider.setColibriSetting({ target: 'general', value: 'all' }), /Not in a Colibri Space/)
  assert.ok(!colibriAsked.includes(other.agent.did), 'Colibri is never asked about an agent in no Space')

  // ---- every room starts Off; the owner sets one in words ----
  const first = await client.getColibriSettings()
  assert.equal(first.spaces.length, 1)
  assert.equal(first.spaces[0].default, 'off')
  assert.deepEqual(await levels(), { general: 'new', news: 'new' })
  assert.deepEqual(await client.setColibriSetting({ target: '#general', value: 'mentions' }), { changed: '#general in The Ring: Mentions', same: false })
  assert.deepEqual(await client.setColibriSetting({ space: 'the ring', target: 'general', value: 'mentions' }), { changed: '#general in The Ring: Mentions', same: true })
  assert.deepEqual(await client.setColibriSetting({ target: 'typing', value: 'off' }), { changed: 'Typing in The Ring: Off', same: false })
  await assert.rejects(client.setColibriSetting({ target: 'random', value: 'all' }), /No channel "random" in The Ring: #general, #news/)
  await assert.rejects(client.setColibriSetting({ target: 'general', value: 'loud' }), /off, mentions or all/)
  assert.deepEqual(await levels(), { general: 'mentions', news: 'new' })

  // ---- an agent asks, in an "allow all" run: the owner is still asked; a no changes nothing ----
  const ask = (value: string) =>
    fauxAssistantMessage([fauxToolCall('colibri_send', { call_intention: 'Ask to hear all of #news', action: 'request', channel: 'news', value, reason: 'People ask me questions there.' })], { stopReason: 'toolUse' })
  type RunState = { status: string; events: { type: string; tool?: string; request?: string }[] }
  async function until(run: string, done: (st: RunState) => boolean) {
    for (let i = 0; i < 300; i++) {
      const st = (await client.getRun(run, 0)) as unknown as RunState
      if (done(st)) return st
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('timed out waiting for the run')
  }
  let seen = ''
  faux.setResponses([ask('all'), (context) => ((seen = JSON.stringify(context)), fauxAssistantMessage([fauxText('Asked.')]))])
  const one = await client.run('can you join #news?', { approval: 'allow' })
  const asked = (await until(one.run, (st) => st.events.some((e) => e.type === 'approval'))).events.find((e) => e.type === 'approval')!
  assert.equal(asked.tool, 'ai.languid.colibri.requestSetting')
  const [open] = await client.listApprovals()
  assert.equal(open.tool, 'ai.languid.colibri.requestSetting')
  assert.match(open.intention ?? '', /#news in The Ring: All/)
  assert.deepEqual(await levels(), { general: 'mentions', news: 'new' }, 'nothing changes while the owner decides')
  await client.answerApproval(asked.request!, false)
  await until(one.run, (st) => st.status !== 'running')
  assert.match(seen, /Not changed/)
  assert.deepEqual(await levels(), { general: 'mentions', news: 'new' })

  // ---- the owner's yes saves it ----
  faux.setResponses([ask('all'), (context) => ((seen = JSON.stringify(context)), fauxAssistantMessage([fauxText('Done.')]))])
  const two = await client.run('ask again', { approval: 'allow' })
  const asked2 = (await until(two.run, (st) => st.events.some((e) => e.type === 'approval'))).events.find((e) => e.type === 'approval')!
  await client.answerApproval(asked2.request!, true)
  await until(two.run, (st) => st.status !== 'running')
  assert.match(seen, /Your owner approved\. #news in The Ring: All/)
  assert.deepEqual(await levels(), { general: 'mentions', news: 'all' })

  // ---- asking for what is so already asks nobody ----
  faux.setResponses([ask('all'), (context) => ((seen = JSON.stringify(context)), fauxAssistantMessage([fauxText('Fine.')]))])
  const three = await client.run('once more', { approval: 'ask' })
  const done = await until(three.run, (st) => st.status !== 'running')
  assert.ok(!done.events.some((e) => e.type === 'approval'))
  assert.match(seen, /Already so: #news in The Ring: All\. Nothing was asked\./)
})
