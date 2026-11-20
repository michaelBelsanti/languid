// Helpers (docs/agents.md): `task` runs the same agent on a child thread and returns its reply once
// it finishes. Helper threads are kept, left out of lists, and deleted from settings only when the
// owner asks. The agent and its records are real, on the dev stack; the model is scripted.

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

/** The text of a model context's messages, for checking what a turn saw. */
const said = (ctx: any) =>
  ctx.messages
    .filter((m: any) => m.role !== 'system')
    .map((m: any) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c: any) => c.text ?? '').join('\n')))
    .join('\n')
/** The tools a context offers: declared on its system messages. */
const toolNames = (ctx: any) => {
  const names = new Set<string>()
  for (const m of ctx.messages) {
    if (m.role !== 'system') continue
    for (const t of m.toolsAdded ?? []) names.add(t.name)
    for (const t of m.toolsRemoved ?? []) names.delete(t.name ?? t)
  }
  return [...names]
}
const lastToolResult = (ctx: any) => {
  const r = [...ctx.messages].reverse().find((m: any) => m.role === 'toolResult')
  return r ? r.content.map((c: any) => c.text ?? '').join('\n') : ''
}

test('helpers run on child threads, as many as asked, and their threads are kept until deleted', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { Harness } = await import('../src/harness.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { NSID } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ag${sfx}.test`)
  const scout = await createAgent(state, `s${sfx}`)
  
  const faux = fauxProvider({ tokensPerSecond: 1000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => {} }
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false } as any)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  for (const e of [scout]) await new LanguidClient(url, token, e.name).setModel(faux.provider.id, faux.getModel().id)


  const client = new LanguidClient(url, token, scout.name)
  async function until(run: string, done: (st: any) => boolean = (st) => st.status !== 'running') {
    for (let i = 0; i < 400; i++) {
      const st = (await client.getRun(run, 0)) as any
      if (done(st)) return st
      await new Promise((r) => setTimeout(r, 50))
    }
    const st = (await client.getRun(run, 0)) as any
    throw new Error(`timed out waiting for the run: ${JSON.stringify(st.events.map((e: any) => [e.type, e.tool ?? '', (e.output ?? e.text ?? '').slice(0, 80)]))}`)
  }
  async function fresh(entry: typeof scout) {
    const h = new Harness(loadState(), loadState().agents[entry.name], await agentSession(loadState(), entry), models)
    await h.load()
    return h
  }
  const results = (st: any) => st.events.filter((e: any) => e.type === 'tool_result')

  // ---- task: a helper on a child thread, with fewer tools, whose reply comes back ----
  let helperTools: string[] = []
  let helperSaw = ''
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('task', { call_intention: 'Look it up', prompt: 'Find the answer to the question.', title: 'Find the answer' })], { stopReason: 'toolUse' }),
    (ctx) => {
      helperTools = toolNames(ctx)
      helperSaw = said(ctx)
      return fauxAssistantMessage([fauxText('The answer is 42.')])
    },
    (ctx) => fauxAssistantMessage([fauxText(lastToolResult(ctx).includes('The answer is 42.') ? 'It is 42.' : 'no reply came back')]),
  ])
  const run1 = await client.run('what is the answer?', {})
  const done1 = await until(run1.run)
  assert.equal(done1.status, 'done', done1.error)
  const [taskResult] = results(done1)
  assert.equal(taskResult.tool, 'task')
  assert.equal(taskResult.isError, false, taskResult.output)
  assert.match(taskResult.output, /The answer is 42\./)
  const child = /Helper thread: ([a-z0-9]+)/.exec(taskResult.output)?.[1]
  assert.ok(child, 'the result names the helper thread')
  assert.ok(done1.events.some((e: any) => e.type === 'text' && e.text === 'It is 42.'), 'the main thread got the reply')
  assert.match(helperSaw, /You are a helper working for your main thread/)
  assert.match(helperSaw, /Find the answer to the question\./)
  for (const name of ['task', 'send_message', 'dismiss', 'discord_channels']) assert.ok(!helperTools.includes(name), `a helper has no ${name}`)
  assert.ok(helperTools.includes('block_append'), 'a helper keeps its other tools: ' + helperTools.join(','))
  const h1 = await fresh(scout)
  const childRec = h1.threads.find((x) => x.rkey === child)!
  assert.deepEqual(childRec.value.parent?.thread, run1.thread)
  assert.ok(childRec.value.parent?.call, 'the parent call is recorded')
  assert.ok(!(await client.listThreads()).some((x: any) => x.rkey === child), 'helper threads are hidden from the thread list')
  const page = await (await fetch(`${url}/agents/${scout.name}?thread=${run1.thread}`, { headers: { authorization: `Bearer ${token}` } })).text().catch(() => '')
  if (page.includes('class="tool')) assert.ok(page.includes(`?thread=${child}`), 'the chat links the helper thread')

  // A helper's thread is kept like any other: no ephemeral flag, only `parent`.
  assert.equal(childRec.value.ephemeral, undefined)

  // ---- no cap: several helpers in one turn all run, and each runs to completion ----
  faux.setResponses([
    fauxAssistantMessage(
      [1, 2, 3, 4, 5, 6].map((i) => fauxToolCall('task', { call_intention: `Job ${i}`, prompt: `Do job ${i}.` })),
      { stopReason: 'toolUse' },
    ),
    ...[1, 2, 3, 4, 5, 6].map(() => (ctx: any) => fauxAssistantMessage([fauxText(`Did ${/Do job (\d)/.exec(said(ctx))?.[1]}.`)])),
    fauxAssistantMessage([fauxText('All done.')]),
  ])
  const run2 = await client.run('do six jobs', {})
  const done2 = await until(run2.run)
  assert.equal(done2.status, 'done', done2.error)
  const six = results(done2)
  assert.equal(six.length, 6)
  for (const r of six) assert.equal(r.isError, false, r.output)
  assert.deepEqual(six.map((r: any) => /Did (\d)\./.exec(r.output)?.[1]).sort(), ['1', '2', '3', '4', '5', '6'])

  // ---- the settings page counts task threads and deletes them, behind a confirm ----
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  {
    const s = loadState()
    s.sessions = { ...(s.sessions ?? {}), [hashToken(ownerWeb)]: { did: state.owner!.did, handle: state.owner!.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } as any }
    saveState(s)
  }
  const cookie = `languid_session=${ownerWeb}`
  const settings = `${url}/agents/${scout.name}/settings`
  const tab = await (await fetch(`${settings}?tab=threads`, { headers: { cookie } })).text()
  assert.match(tab, /You have 7 task threads/)
  const post = (body: Record<string, string>) =>
    fetch(settings, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  assert.match((await post({ action: 'delete-tasks' })).headers.get('location')!, /error=/, 'nothing is deleted without the confirm')
  assert.equal((await fresh(scout)).threads.filter((x) => x.value.parent).length, 7)
  assert.match(decodeURIComponent((await post({ action: 'delete-tasks', confirm: 'yes' })).headers.get('location')!.replace(/\+/g, ' ')), /Deleted 7 task threads/)
  const after = await fresh(scout)
  assert.equal(after.threads.filter((x) => x.value.parent).length, 0)
  assert.equal(after.messages.filter((m) => m.value.thread === child).length, 0, 'their messages go too')
  assert.ok(after.threads.some((x) => x.rkey === run1.thread), 'ordinary threads stay')
  assert.doesNotMatch(await (await fetch(`${settings}?tab=threads`, { headers: { cookie } })).text(), /task thread/, 'the card goes when there are none')
})

test('a task call links its helper thread', async () => {
  const { helperThread } = await import('../src/web.ts')
  assert.equal(helperThread('task', 'The answer is 42.\n\nHelper thread: 3mabc123'), '3mabc123')
  assert.equal(helperThread('task', 'The helper didn\'t start: no credit'), undefined)
  assert.equal(helperThread('bash', 'Helper thread: 3mabc123'), undefined, 'only task results')
})

test('with one run slot, helpers wait in line and the main run gets its slot back', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-queue-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `aq${sfx}.test`)
  const scout = await createAgent(state, `q${sfx}`)
  const faux = fauxProvider({ tokensPerSecond: 1000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => {} }
  // One run at a time for the owner: a main run that kept its slot while it waits would never see its helpers start.
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false, limits: { modelStreams: 1 } } as any)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, scout.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  faux.setResponses([
    fauxAssistantMessage([1, 2, 3].map((i) => fauxToolCall('task', { call_intention: `Job ${i}`, prompt: `Do job ${i}.` })), { stopReason: 'toolUse' }),
    ...[1, 2, 3].map(() => (ctx: any) => fauxAssistantMessage([fauxText(`Did ${/Do job (\d)/.exec(said(ctx))?.[1]}.`)])),
    fauxAssistantMessage([fauxText('All done.')]),
  ])
  const run = await client.run('do three jobs', {})
  let st: any
  for (let i = 0; i < 400; i++) {
    st = await client.getRun(run.run, 0)
    if (st.status !== 'running') break
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.equal(st.status, 'done', st.error ?? 'the run never finished')
  const got = st.events.filter((e: any) => e.type === 'tool_result')
  assert.equal(got.length, 3)
  for (const r of got) assert.equal(r.isError, false, r.output)
  assert.deepEqual(got.map((r: any) => /Did (\d)\./.exec(r.output)?.[1]).sort(), ['1', '2', '3'])
  assert.ok(st.events.some((e: any) => e.type === 'text' && e.text === 'All done.'), 'the main run went on after its helpers')
  // Everything was given back: a new run starts.
  faux.setResponses([fauxAssistantMessage([fauxText('Hi.')])])
  const next = await client.run('hello', {})
  assert.ok(next.run)
})
