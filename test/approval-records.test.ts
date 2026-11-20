// Approvals are records: a run that asks writes an ai.languid.approval.request, the owner's answer is an
// ai.languid.tool.approval, and both are answered over XRPC (approval.list, approval.answer) as well as
// in the chat. A question outlives a restart: the new process picks it up, and the answer runs the
// call and lets the agent go on. The agent, its records and a runner are real, on the dev stack; the
// model is scripted.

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

test('approvals are records, answered over XRPC, and outlive a restart', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-approvals-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { connect, register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { Harness } = await import('../src/harness.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { NSID } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ap${sfx}.test`)
  const entry = await createAgent(state, `a${sfx}`)
  // Bob is signed in to the service, but the agent isn't his.
  const bobToken = 'lgs_' + crypto.randomBytes(32).toString('base64url').slice(0, 43)
  const withBob = loadState()
  withBob.sessions = { ...(withBob.sessions ?? {}), [hashToken(bobToken)]: { did: 'did:plc:bobbobbobbobbobbobbobbob', handle: 'bob.test', expiresAt: new Date(Date.now() + 3600_000).toISOString() } as any }
  // The owner signed in on the web, for the Inbox.
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  withBob.sessions[hashToken(ownerWeb)] = { did: state.owner!.did, handle: state.owner!.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } as any
  saveState(withBob)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-approvals-dir-'))

  const faux = fauxProvider({ tokensPerSecond: 500 })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => {} }
  const serve = (approvalTimeoutMs?: number) => createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false, ...(approvalTimeoutMs ? { approvalTimeoutMs } : {}) } as any)
  let svc = serve()
  await svc.listen()
  const stopRunner = new AbortController()
  t.after(async () => {
    stopRunner.abort()
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  const bob = new LanguidClient(url, bobToken, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const invite = await client.inviteComputer([entry.name], 5)
  const joined = await register(url, invite.code, 'box')
  void connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, log: () => {} })
  const online = async () => {
    for (let i = 0; i < 200; i++) {
      // Right after a restart, a connection kept from the old process may be refused once.
      const seen = await client.listComputers().catch(() => [])
      if (seen.find((m) => m.name === 'box')?.online) return
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  await online()

  async function until(run: string, done: (st: any) => boolean) {
    for (let i = 0; i < 300; i++) {
      const st = (await client.getRun(run, 0)) as any
      if (done(st)) return st
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('timed out waiting for the run')
  }
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e.status as number)
  /** The agent's records as a fresh process sees them. */
  async function fresh() {
    const h = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
    await h.load()
    return h
  }
  const touch = (file: string, intention = 'Make a file') =>
    fauxAssistantMessage([fauxText('On it.'), fauxToolCall('bash', { call_intention: intention, command: `touch ${file}` })], { stopReason: 'toolUse' })

  // ---- a run that asks writes a request; the answer over XRPC is a record, and the call runs ----
  const first = path.join(dir, 'first')
  faux.setResponses([touch(first), fauxAssistantMessage([fauxText('Made it.')])])
  assert.equal(await status(client.run('make it', { computer: 'box', approval: 'nope' as any })), 400)
  const started = await client.run('make it', { computer: 'box', approval: 'ask' })
  const asked = (await until(started.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  assert.match(asked.request, new RegExp(`^at://.+/${NSID.approvalRequest}/[a-z0-9]+$`), 'the event names its request')
  const [open] = await client.listApprovals()
  assert.equal(open.uri, asked.request)
  assert.equal(open.thread, started.thread)
  assert.equal(open.tool, 'bash')
  assert.equal(open.computer, 'box')
  assert.equal(open.intention, 'Make a file')
  assert.deepEqual(open.always, { command: 'touch' })
  assert.equal(open.run, started.run)
  assert.ok(Date.parse(open.expiresAt) > Date.now())
  assert.match(open.call.uri, new RegExp(`/${NSID.toolCall}/`))
  assert.deepEqual(await client.listApprovals('some-other-thread'), [])
  // Someone else's agent: not found, and nothing answered.
  assert.equal(await status(bob.listApprovals()), 404)
  assert.equal(await status(bob.answerApproval(asked.request, true)), 404)
  assert.equal(fs.existsSync(first), false, 'nothing runs before the owner answers')

  assert.equal(await status(client.answerApproval(asked.request, false, { always: true })), 400, 'always means allow')
  assert.deepEqual(await client.answerApproval(asked.request, true, { via: 'test-app' }), {})
  const done = await until(started.run, (st) => st.status !== 'running')
  assert.equal(done.status, 'done')
  assert.ok(fs.existsSync(first), 'the approved call ran on the computer')
  assert.deepEqual(done.events.find((e: any) => e.type === 'decision'), { seq: done.events.find((e: any) => e.type === 'decision').seq, type: 'decision', id: asked.id, approved: true })
  // Answered once: a second answer is refused, and it's no longer open.
  const again = await client.answerApproval(asked.request, true).catch((e) => e)
  assert.equal(again.status, 409)
  assert.equal(again.error, 'NotWaiting')
  assert.deepEqual(await client.listApprovals(), [])
  assert.equal(await status(client.answerApproval(asked.request.replace(/[a-z0-9]+$/, 'nosuchkey'), true)), 409)
  const h1 = await fresh()
  const req1 = h1.approvalRequest(asked.request.split('/').pop())!
  assert.equal(req1.value.tool, 'bash')
  assert.equal(req1.value.thread, started.thread)
  const answer1 = h1.approvalOf(req1.rkey)!
  assert.equal(answer1.uri, asked.request.replace(NSID.approvalRequest, NSID.toolApproval), 'the answer sits under the request\'s key')
  assert.deepEqual({ ...answer1.value, $type: undefined, createdAt: '' }, { $type: undefined, request: { uri: req1.uri, cid: req1.cid }, call: req1.value.call, approved: true, by: state.owner!.did, via: 'test-app', createdAt: '' })

  // A denial is a record too, and the agent hears the owner said no.
  const denied = path.join(dir, 'denied')
  faux.setResponses([touch(denied), fauxAssistantMessage([fauxText('OK, not then.')])])
  const second = await client.run('make another', { computer: 'box', approval: 'ask' })
  const asked2 = (await until(second.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  // The Inbox lists it, linked to its thread, and its Deny answers it.
  const cookie = `languid_session=${ownerWeb}`
  const inbox = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(inbox, /<h1>Inbox<\/h1>/)
  assert.ok(inbox.includes(`/agents/${entry.agent.handle}?thread=${second.thread}`), 'it links to the thread')
  assert.ok(inbox.includes(asked2.request), 'it names the request')
  assert.match(inbox, /href="\/inbox" aria-current="page">[\s\S]*?class="state count"[^>]*>[\s\S]*?1<\/span>/, 'the sidebar counts it')
  assert.equal((await fetch(`${url}/inbox`, { redirect: 'manual' })).status, 303, 'signed out: to the front page')
  const form = (body: Record<string, string>, origin = url) =>
    fetch(`${url}/inbox`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  assert.equal((await form({ agent: entry.name, request: asked2.request, action: 'deny' }, 'https://elsewhere.invalid')).status, 403)
  const deny = await form({ agent: entry.name, request: asked2.request, action: 'deny' })
  assert.equal(deny.status, 303)
  assert.match(deny.headers.get('location')!, /^\/inbox\?done=Denied/)
  const twice = await form({ agent: entry.name, request: asked2.request, action: 'deny' })
  assert.match(twice.headers.get('location')!, /error=/, 'a second answer is refused')
  const done2 = await until(second.run, (st) => st.status !== 'running')
  assert.match(done2.events.find((e: any) => e.type === 'tool_result').output, /denied/)
  assert.equal(fs.existsSync(denied), false)
  assert.equal((await fresh()).approvalOf(asked2.request.split('/').pop())!.value.approved, false)
  assert.equal((await fresh()).approvalOf(asked2.request.split('/').pop())!.value.via, 'web')
  assert.match(await (await fetch(`${url}/inbox`, { headers: { cookie } })).text(), /Nothing waits on you\./)

  // ---- a script's record write the policy asks about: "allow" runs it, "deny" says no one was asked ----
  const script = (rkey: string) =>
    fauxAssistantMessage([fauxToolCall('xrpc', { call_intention: 'Save a note', code: `return await tools.com_atproto_repo_putRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: '${rkey}', record: { text: 'hi' } })` })], { stopReason: 'toolUse' })
  faux.setResponses([script('allowed'), fauxAssistantMessage([fauxText('Saved.')])])
  const allowed = await client.run('save a note', { approval: 'allow' })
  const allowedDone = await until(allowed.run, (st) => st.status !== 'running')
  const allowedResult = allowedDone.events.find((e: any) => e.type === 'tool_result')
  assert.equal(allowedResult.isError, false, allowedResult.output)
  assert.ok(!allowedDone.events.some((e: any) => e.type === 'approval'), 'not asked')
  faux.setResponses([script('denied'), fauxAssistantMessage([fauxText('Not saved.')])])
  const refused = await client.run('save another', { approveWrites: false })
  const refusedResult = (await until(refused.run, (st) => st.status !== 'running')).events.find((e: any) => e.type === 'tool_result')
  assert.equal(refusedResult.isError, true)
  assert.match(refusedResult.output, /no one was asked: this run was started with changes denied/)
  assert.doesNotMatch(refusedResult.output, /owner denied/)

  // ---- a restart while it waits: the question is picked up, and the answer lets the agent go on ----
  const parked = path.join(dir, 'parked')
  faux.setResponses([touch(parked, 'Make a file across a restart')])
  const third = await client.run('make one more', { computer: 'box', approval: 'ask' })
  const asked3 = (await until(third.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  await svc.close()
  // The new process waits only a moment for answers to questions it asks itself.
  svc = serve(1500)
  await svc.listen()
  await online()
  const [after] = await client.listApprovals(third.thread)
  assert.equal(after?.uri, asked3.request, 'the question is still open after the restart')
  assert.notEqual(after.run, third.run, 'a new run waits with it')
  const resumed = (await client.getRun(after.run!, 0)) as any
  assert.equal(resumed.status, 'running')
  assert.deepEqual(resumed.events.map((e: any) => e.type), ['tool_call', 'approval'])
  faux.setResponses([fauxAssistantMessage([fauxText('Made it after all.')])])
  await client.answerApproval(after.uri, true, { via: 'test-app' })
  const done3 = await until(after.run!, (st) => st.status !== 'running')
  assert.equal(done3.status, 'done', done3.error)
  assert.ok(fs.existsSync(parked), 'the call that waited across the restart ran')
  assert.ok(done3.events.some((e: any) => e.type === 'text' && e.text === 'Made it after all.'), 'and the agent went on')
  const h3 = await fresh()
  assert.equal(h3.interruptedCalls(third.thread).length, 0)
  assert.equal(h3.approvalOf(asked3.request.split('/').pop())!.value.approved, true)

  // ---- no answer in time: the call is denied, and a late answer is refused ----
  const late = path.join(dir, 'late')
  faux.setResponses([touch(late), fauxAssistantMessage([fauxText('No answer, so no file.')])])
  const fourth = await client.run('one last file', { computer: 'box', approval: 'ask' })
  const asked4 = (await until(fourth.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  const done4 = await until(fourth.run, (st) => st.status !== 'running')
  assert.deepEqual(done4.events.filter((e: any) => e.type === 'decision').map((e: any) => [e.approved, e.reason]), [[false, 'no answer in time']])
  assert.match(done4.events.find((e: any) => e.type === 'tool_result').output, /no answer in time/)
  const lateAnswer = await client.answerApproval(asked4.request, true).catch((e) => e)
  assert.equal(lateAnswer.status, 409)
  assert.equal(fs.existsSync(late), false)
  assert.equal((await fresh()).approvalOf(asked4.request.split('/').pop()), undefined, 'no answer was recorded')
})

test('the approval lexicons are valid, and describe what the service writes', async () => {
  const { Lexicons } = await import('@atproto/lexicon')
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'lexicons', f), 'utf8'))
  const lex = new Lexicons(['ai.languid.approval.request', 'ai.languid.tool.approval', 'ai.languid.approval.list', 'ai.languid.approval.answer'].map((id) => read(`${id}.json`)))
  const ref = { uri: 'at://did:plc:owner/space/ai.languid.space.agent/af19710/did:plc:agent/ai.languid.tool.call/3n2mfyvlmvk4d', cid: 'bafyreibhsjwgnyx6j3fbctolocdhpk7glj6u74g5ud2djwht2lczzfrogq' }
  const at = new Date().toISOString()
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, tool: 'bash', arguments: '{"command":"ls"}', intention: 'List', computer: 'box', always: { command: 'ls' }, expiresAt: at, createdAt: at })
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, n: 1, method: 'com.atproto.repo.createRecord', tool: 'com.atproto.repo.createRecord', arguments: '{}', expiresAt: at, createdAt: at })
  lex.assertValidRecord('ai.languid.tool.approval', { $type: 'ai.languid.tool.approval', request: ref, call: ref, approved: false, by: 'did:plc:owner', via: 'discord', createdAt: at })
  assert.throws(() => lex.assertValidRecord('ai.languid.tool.approval', { $type: 'ai.languid.tool.approval', request: ref, call: ref, by: 'did:plc:owner', via: 'web', createdAt: at }))
})
