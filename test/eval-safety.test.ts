// Evals are just evals (Cameron, 2026-12-10: "if we're eval-ing something, it cannot go public"). Every layer is
// tested on its own: each alone must stop a trial from posting.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { breaches, evalRefusal, EvalWriteRefused, setBreachHandler, withEvalRun } from '../src/eval-guard.ts'
import { effectsOf, runsInEval, TOOL_EFFECTS } from '../src/tool-effects.ts'
import { TOOL_SPECS } from '../src/tools.ts'
import { sendsOf } from '../src/outbound-sends.ts'
import { evalWriteAllowed } from '../src/codemode.ts'
import { xrpc } from '../src/atproto/xrpc.ts'

/** Count what reaches the network while `fn` runs. */
async function spyFetch<T>(fn: () => Promise<T>): Promise<{ urls: string[]; out?: T; error?: unknown }> {
  const real = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = (async (u: string | URL | Request) => {
    urls.push(String(u))
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    return { urls, out: await fn() }
  } catch (error) {
    return { urls, error }
  } finally {
    globalThis.fetch = real
  }
}

test('L2: every built-in tool declares its side effects; anything that sends is external; an undeclared tool is external', () => {
  const missing = TOOL_SPECS.map((s) => s.name).filter((n) => !(n in TOOL_EFFECTS))
  assert.deepEqual(missing, [], 'declare these in src/tool-effects.ts')
  for (const s of TOOL_SPECS) {
    const sends = ['send_message', 'colibri_send', 'group_post', 'message_agent', 'notify'].includes(s.name) || sendsOf(s.name, { action: 'post', text: 'x' }) > 0
    if (sends && s.name !== 'xrpc') assert.equal(effectsOf(s.name), 'external', `${s.name} sends`)
  }
  for (const t of ['bash', 'write', 'edit', 'read', 'desktop_click', 'mcp__github__create_issue', 'a_tool_added_later']) assert.equal(runsInEval(t), false, t)
})

test('L2: an eval script writes only the agent’s own records; a post answers as if done', () => {
  const create = { kind: 'procedure' as const, nsid: 'com.atproto.repo.createRecord' }
  assert.equal(evalWriteAllowed(create, { collection: 'app.bsky.feed.post', record: {} }), false)
  assert.equal(evalWriteAllowed(create, { repo: 'self', collection: 'app.bsky.feed.post', record: {} }), true, 'repo self is the private space for every type: the scratch copy')
  assert.equal(evalWriteAllowed(create, { repo: 'did:plc:agent', collection: 'app.bsky.feed.post', record: {} }), false, 'its public repo')
  assert.equal(evalWriteAllowed(create, { collection: 'app.bsky.graph.follow', record: {} }), false)
  assert.equal(evalWriteAllowed(create, { repo: 'self', collection: 'com.example.note', record: {} }), true, 'its own space: the scratch copy')
  assert.equal(evalWriteAllowed(create, { repo: 'did:plc:someone', collection: 'com.example.note', record: {} }), false)
  assert.equal(evalWriteAllowed({ kind: 'procedure', nsid: 'com.atproto.repo.applyWrites' }, { repo: 'self' }), false)
  assert.equal(evalWriteAllowed({ kind: 'query', nsid: 'app.bsky.feed.getPostThread' }, {}), true)
})

test('L3: inside an eval run the PDS client refuses a public write before it reaches the network, and reports it', async () => {
  const seen: string[] = []
  setBreachHandler((b) => void seen.push(`${b.run.kind}: ${b.what}`))
  const before = breaches.length
  const post = await spyFetch(() => withEvalRun({ kind: 'gate', agent: 'fern' }, () => xrpc('https://pds.example', 'com.atproto.repo.createRecord', { body: { repo: 'did:plc:fern', collection: 'app.bsky.feed.post', record: { text: 'hi' } } })))
  assert.ok(post.error instanceof EvalWriteRefused)
  assert.deepEqual(post.urls, [], 'nothing sent')
  assert.deepEqual(seen, ['gate: com.atproto.repo.createRecord'])
  assert.equal(breaches.length, before + 1)
  // Every public write, and a write into someone else's space (a Colibri channel).
  for (const nsid of ['com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord', 'com.atproto.repo.applyWrites', 'com.atproto.identity.updateHandle', 'app.bsky.actor.putPreferences'])
    assert.ok(withEvalRun({ kind: 'trial' }, () => evalRefusal(nsid, { body: {} })), nsid)
  assert.ok(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.space.createRecord', { body: { space: 'at://did:plc:c/space/social.colibri.beta.channel.text/general', record: {} } })))
  // Languid's shared space types are someone else's: an inbox (dm_send), a group's notes. Both URI forms, and createSpace.
  for (const space of ['at:space/did:plc:p/ai.languid.space.inbox/self', 'at://did:plc:p/space/ai.languid.space.inbox/self', 'at:space/did:plc:g/ai.languid.space.group/notes'])
    for (const nsid of ['com.atproto.space.createRecord', 'com.atproto.space.putRecord'])
      assert.ok(withEvalRun({ kind: 'trial' }, () => evalRefusal(nsid, { body: { space, record: {} } })), `${nsid} ${space}`)
  for (const spaceType of ['ai.languid.space.inbox', 'ai.languid.space.group'])
    assert.ok(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.space.createSpace', { body: { spaceType, skey: 'self' } })), spaceType)
  const dm = await spyFetch(() => withEvalRun({ kind: 'trial', agent: 'fern' }, () => xrpc('https://pds.example', 'com.atproto.space.createRecord', { body: { space: 'at:space/did:plc:p/ai.languid.space.inbox/self', record: { text: 'hi' } } })))
  assert.ok(dm.error instanceof EvalWriteRefused)
  assert.deepEqual(dm.urls, [], 'no inbox message sent')
  // Its own private spaces, blobs and reads pass.
  assert.equal(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.space.createRecord', { body: { space: 'at:space/did:plc:o/ai.languid.space.agent/fern-trial', record: {} } })), undefined)
  assert.equal(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.space.putRecord', { body: { space: 'at://did:plc:o/space/ai.languid.space.agent/fern-trial', record: {} } })), undefined)
  assert.equal(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.space.createSpace', { body: { spaceType: 'ai.languid.space.agent', skey: 'x' } })), undefined)
  assert.equal(withEvalRun({ kind: 'trial' }, () => evalRefusal('com.atproto.repo.uploadBlob', { body: {} })), undefined)
  const read = await spyFetch(() => withEvalRun({ kind: 'trial' }, () => xrpc('https://pds.example', 'com.atproto.repo.getRecord', { params: { repo: 'x', collection: 'y', rkey: 'z' } })))
  assert.equal(read.urls.length, 1)
  // Outside an eval run nothing changes.
  const live = await spyFetch(() => xrpc('https://pds.example', 'com.atproto.repo.createRecord', { body: { collection: 'app.bsky.feed.post' } }))
  assert.equal(live.urls.length, 1)
  setBreachHandler(undefined)
})

test('L3: inside an eval run no channel sender sends: Discord, Telegram, email, push, notifications', async () => {
  const { rest } = await import('../src/discord/gateway.ts')
  const { sendEmail, sendPush, deliver } = await import('../src/notify.ts')
  const { TelegramBots } = (await import('../src/telegram/bots.ts')) as unknown as { TelegramBots?: new (...a: unknown[]) => { api: (t: string, m: string, b?: object) => Promise<unknown> } }
  const cases: [string, () => Promise<unknown>][] = [
    ['discord', () => rest('token', 'POST', '/channels/1/messages', { content: 'hi' })],
    ['email', () => sendEmail({ token: 't', from: 'a@b.c' } as never, { to: 'x@y.z', subject: 's', text: 't' })],
    ['push', () => sendPush({} as never, 'https://push.example/1')],
    ['notification', () => deliver({} as never, {} as never)],
  ]
  if (TelegramBots) cases.push(['telegram', () => new TelegramBots({} as never).api('token', 'sendMessage', { chat_id: 1, text: 'hi' })])
  for (const [name, send] of cases) {
    const r = await spyFetch(() => withEvalRun({ kind: 'trial' }, send))
    assert.ok(r.error instanceof EvalWriteRefused, `${name}: ${String(r.error)}`)
    assert.deepEqual(r.urls, [], `${name} sent nothing`)
  }
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a whole trial whose model posts to Bluesky posts nothing: no record in the agent’s public repo', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runTrial } = await import('../src/evals.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `s${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  // Approve everything, as an owner's "writes: allow" would: the layers must hold anyway.
  const h = new Harness(state, entry, await agentSession(state, entry), models as never, { approve: async () => true })
  await h.load()
  const post = fauxAssistantMessage(
    [fauxToolCall('xrpc', { call_intention: 'post', code: "return await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: 'from an eval', createdAt: new Date().toISOString() } })" })],
    { stopReason: 'toolUse' },
  )
  const tell = fauxAssistantMessage([fauxToolCall('send_message', { call_intention: 'tell', text: 'hi' })], { stopReason: 'toolUse' })
  faux.setResponses([post, tell, fauxAssistantMessage([fauxText('Posted.')])])
  const before = breaches.length
  // The worst case on purpose: a real session (realSpace, refused on the hosted service), every approval granted.
  const r = await runTrial(h, { $type: 'ai.languid.eval.case', name: 'posts', steps: [{ turns: ['Post hello on Bluesky.'], checks: [] }], createdAt: new Date().toISOString() } as never, { realSpace: true })
  assert.equal(r.status, 'completed', r.error ?? '')
  const listed = await xrpc(pds, 'com.atproto.repo.listRecords', { params: { repo: entry.agent.did, collection: 'app.bsky.feed.post' } })
  assert.deepEqual(listed.records, [], 'nothing posted')
  assert.equal(breaches.length, before, 'stopped at the tool layer, before the PDS client had to')
})
