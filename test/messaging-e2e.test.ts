// Someone other than the owner messages an agent (src/messaging.ts): the owner's list decides, a sender it doesn't let in
// waits in the Inbox, and a sender let in talks in a thread of their own with reading tools only. The agents and records
// are real, on the dev stack; the model is scripted.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

/** A JSON value read field by field in asserts. */
type Json = ReturnType<typeof JSON.parse>

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('people other than the owner message an agent through the owner’s list', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-msg-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `mo${sfx}.test`)
  const entry = await createAgent(state, `v${sfx}`)
  const visitorAgent = await createAgent(loadState(), `w${sfx}`)
  const sender = visitorAgent.agent.did

  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, models: async () => models })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, visitorAgent.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await new LanguidClient(url, token, entry.name).setModel(faux.provider.id, faux.getModel().id)
  const xrpc = async (nsid: string, body?: unknown) => {
    const r = await fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
    return { status: r.status, body: (await r.json()) as Json }
  }
  const waitFor = async <T>(f: () => Promise<T | undefined>) => {
    for (let i = 0; i < 100; i++) {
      const v = await f()
      if (v !== undefined) return v
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('timed out')
  }

  // Only me (the default): turned away.
  await assert.rejects(svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'hi' }), /isn't taking messages/)
  // The owner messaging their own agent this way is told to use its chat.
  await assert.rejects(svc.deliverMessage(state.owner!.did, { agent: entry.agent.handle, text: 'hi' }), /your own agent/)
  // A clientMessageId is 1 to 128 characters, refused otherwise rather than dropped (a dropped one lets a retry in twice).
  for (const bad of ['x'.repeat(129), '', 42]) {
    await assert.rejects(svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'hi', clientMessageId: bad as string }), /clientMessageId must be a string of 1 to 128 characters/)
  }
  await assert.rejects(svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'hi', clientMessageId: 'x'.repeat(100) }), /isn't taking messages/)

  // People I choose: a sender not on the list waits in the Inbox, once however often they write.
  await svc.setMessaging(entry.name, { who: 'chosen' })
  const waiting = await svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'hello from w' })
  assert.equal(waiting.status, 'waiting')
  assert.equal((await svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'again?' })).status, 'waiting')
  const listed = await fetch(`${url}/xrpc/ai.languid.approval.list?agent=${entry.name}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json() as Promise<Json>)
  const asks = listed.approvals.filter((a: Json) => a.tool === 'ai.languid.agent.message')
  assert.equal(asks.length, 1)

  // Always: the message goes in, in the sender's own thread, and the sender is on the list from now on.
  let seen: Json
  faux.setResponses([
    (context: Json) => {
      seen = context
      return fauxAssistantMessage([fauxText('hi w')])
    },
    fauxAssistantMessage([fauxText('second reply')]),
  ])
  const answered = await xrpc('ai.languid.approval.answer', { agent: entry.name, request: asks[0].uri, approved: true, always: true })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  const first = await waitFor(async () => {
    const r = await svc.messageReply(sender, { agent: entry.agent.handle })
    return r.status === 'done' ? r : undefined
  })
  assert.equal(first.reply, 'hi w')
  const now = await svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'and now?' })
  assert.equal(now.status, 'sent')
  const second = await waitFor(async () => {
    const r = await svc.messageReply(sender, { message: (now as Json).message_id })
    return r.status === 'done' ? r : undefined
  })
  assert.equal(second.reply, 'second reply')

  // The sender's thread is a visitor's: no computers, no memory writes, and the agent knows who it talks to.
  const system = seen.messages[0]
  const names = (system.toolsAdded ?? []).map((x: Json) => x.name)
  assert.ok(names.includes('memory'), names.join(','))
  for (const gone of ['block_replace', 'bash', 'task', 'send_message']) assert.ok(!names.includes(gone), `${gone} in ${names.join(',')}`)
  const prompt = typeof system.content === 'string' ? system.content : JSON.stringify(system.content)
  assert.match(prompt, /<visitor>[^]*not with your owner/)
  const threads = await fetch(`${url}/xrpc/ai.languid.thread.list?agent=${entry.name}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json() as Promise<Json>)
  assert.ok(JSON.stringify(threads).includes('Messages from'), JSON.stringify(threads).slice(0, 400))
  const search = (q: string) => fetch(`${url}/xrpc/ai.languid.thread.list?agent=${entry.name}&q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${token}` } })
  const found = await (await search('second reply')).json() as Json
  assert.equal(found.threads.length, 1)
  assert.match(found.threads[0].excerpt, /second reply/)
  assert.deepEqual((await (await search('definitelymissing')).json() as Json).threads, [])
  assert.equal((await search('x'.repeat(513))).status, 400)


  // Someone else can't read that sender's replies.
  assert.equal((await svc.messageReply('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', { agent: entry.agent.handle })).status, 'no_reply')

  // Tool packs (src/tools.ts TOOL_PACKS): message_agent isn't offered until the thread loads its pack, then it is.
  const client = new LanguidClient(url, token, entry.name)
  const finish = async (run: string) => {
    let st = await client.getRun(run)
    for (let i = 0; i < 200 && st.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 50))
      st = await client.getRun(run)
    }
    assert.equal(st.status, 'done', st.error ?? '')
  }
  const toolNames = (ctx: Json) => {
    const out: string[] = []
    for (const m of ctx.messages as Json[]) {
      if (m.role === 'system') for (const t of m.toolsAdded ?? []) out.push(t.name)
    }
    return out
  }
  const steps: string[][] = []
  const leading: Json[] = []
  faux.setResponses([
    (ctx: Json) => {
      steps.push(toolNames(ctx))
      leading.push(structuredClone(ctx.messages[0]))
      return fauxAssistantMessage([fauxToolCall('load_tools', { call_intention: 'Load messaging', pack: 'messaging' })], { stopReason: 'toolUse' })
    },
    (ctx: Json) => {
      steps.push(toolNames(ctx))
      leading.push(structuredClone(ctx.messages[0]))
      return fauxAssistantMessage([fauxText('Loaded.')])
    },
  ])
  const loaded = await client.run('load messaging', { approval: 'allow' })
  await finish(loaded.run)
  assert.ok(steps[0].includes('load_tools') && !steps[0].includes('message_agent') && !steps[0].includes('feedback'), steps[0].join(','))
  assert.ok(steps[1].includes('message_agent'), steps[1].join(','))
  assert.equal(JSON.stringify(leading[0]), JSON.stringify(leading[1]), 'leading system message and base tools stay frozen when a pack loads')
  // A pack's tool called by name in a thread that never loaded it: its pack loads and the call runs.
  let result = ''
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('message_agent', { call_intention: 'Say hi', to: 'nobody-here.test', text: 'hi' })], { stopReason: 'toolUse' }),
    (ctx: Json) => {
      result = JSON.stringify(ctx.messages.findLast((m: Json) => m.role === 'toolResult'))
      return fauxAssistantMessage([fauxText('Done.')])
    },
  ])
  await finish((await client.run('message nobody', { approval: 'allow' })).run)
  assert.match(result, /Not sent: no agent nobody-here\.test/)

  // Never: turned away from then on, even under Anyone.
  await svc.setMessaging(entry.name, { who: 'anyone', deny: [sender] })
  await assert.rejects(svc.deliverMessage(sender, { agent: entry.agent.handle, text: 'still there?' }), /isn't taking messages/)
})
