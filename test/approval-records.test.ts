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
import { scaled, waitFor } from './wait.ts'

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
  const { createAgent, ensureOwner, deleteAccount, agentSession, installationAuthority } = await import('../src/manager.ts')
  const { parseSpaceUri } = await import('../src/space-uri.ts')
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

  const faux = fauxProvider()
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
    await Promise.all([entry.agent.did, state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => {})))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  const bob = new LanguidClient(url, bobToken, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const invite = await client.inviteComputer([entry.name], 5)
  const joined = await register(url, invite.code, 'box')
  void connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, reconnectMs: 25, log: () => {} })
  // Right after a restart, a connection kept from the old process may be refused once.
  const online = () => waitFor(async () => (await client.listComputers()).find((m) => m.name === 'box')?.online, { label: 'the computer box online' })
  await online()

  const until = (run: string, done: (st: any) => boolean) =>
    waitFor(async () => {
      const st = (await client.getRun(run, 0)) as any
      return done(st) && st
    }, { label: `run ${run}`, timeoutMs: 60_000 })
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e.status as number)
  /** The agent's records as a fresh process sees them. */
  async function fresh() {
    const h = new Harness(loadState(), entry, await agentSession(loadState(), entry), models)
    // Answers are the owner's records, in their repo of the space: read as them, as the service does.
    const owner = await installationAuthority(loadState())
    h.approverActor = async () => owner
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
  assert.match(asked.request, new RegExp(`^at:space/.+/${NSID.approvalRequest}/[a-z0-9]+$`), 'the event names its request')
  const [open] = await client.listApprovals()
  assert.equal(open.uri, asked.request)
  assert.equal(open.thread, started.thread)
  assert.equal(open.tool, 'bash')
  assert.equal(open.computer, 'box')
  assert.equal(open.intention, 'Make a file')
  assert.deepEqual(open.always, { command: 'touch' })
  assert.equal(open.allowedBefore, undefined, 'never allowed before: no count')
  assert.equal(open.auto, undefined, 'asked by an Ask first run, not Auto')
  assert.equal(open.run, started.run)
  assert.equal(open.expiresAt, '9999-12-31T23:59:59.000Z', 'it waits in the Inbox until answered: no timeout')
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
  // The Inbox's Done: the answered request, in the same words, with its answer.
  const doneList = await fetch(`${url}/xrpc/ai.languid.approval.listAnswered?agent=${entry.name}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()) as { answered: { uri: string; answer: string; question: string }[] }
  assert.equal(doneList.answered[0]?.uri, asked.request)
  assert.equal(doneList.answered[0]?.answer, 'Allowed')
  assert.match(doneList.answered[0]?.question ?? '', / would like to /)
  assert.equal(await status(client.answerApproval(asked.request.replace(/[a-z0-9]+$/, 'nosuchkey'), true)), 409)
  const h1 = await fresh()
  const req1 = h1.approvalRequest(asked.request.split('/').pop())!
  assert.equal(req1.value.tool, 'bash')
  assert.equal(req1.value.thread, started.thread)
  const answer1 = h1.approvalOf(req1.rkey)!
  // The answer sits under the request's key, in the owner's own repo of the space, written as them.
  assert.equal(answer1.uri.split('/').pop(), req1.rkey)
  assert.equal(parseSpaceUri(answer1.uri)?.authorDid, state.owner!.did)
  assert.equal(parseSpaceUri(answer1.uri)?.collection, NSID.toolApproval)
  const { serviceProof, ...ownerAnswer } = answer1.value
  // Who wrote it is what makes it count; Languid also signs its own, so an app's record can be told apart (2026-12-11).
  assert.ok(serviceProof, "Languid's own answer carries its proof")
  assert.equal(h1.answeredOutside(answer1), false)
  assert.deepEqual({ ...ownerAnswer, $type: undefined, createdAt: '' }, { $type: undefined, request: { uri: req1.uri, cid: req1.cid }, call: req1.value.call, approved: true, by: state.owner!.did, via: 'test-app', createdAt: '' })

  // A denial is a record too, and the agent hears the owner said no.
  const denied = path.join(dir, 'denied')
  faux.setResponses([touch(denied), fauxAssistantMessage([fauxText('OK, not then.')])])
  const second = await client.run('make another', { computer: 'box', approval: 'ask' })
  const asked2 = (await until(second.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  // The owner said yes to touch on box once before: the request and its event count it (src/always-suggest.ts).
  assert.equal(asked2.allowedBefore, 1)
  assert.equal((await client.listApprovals())[0].allowedBefore, 1)
  // The Inbox lists it, linked to its thread, and its Deny answers it.
  const cookie = `languid_session=${ownerWeb}`
  const inbox = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(inbox, /<h1(?: class="dup")?>Inbox<\/h1>/)
  assert.ok(inbox.includes(`/agents/${entry.agent.handle}?thread=${second.thread}`), 'it links to the thread')
  assert.ok(inbox.includes(asked2.request), 'it names the request')
  assert.match(inbox, /href="\/inbox"[^>]*aria-current="page">[\s\S]*?class="state count"[^>]*>[\s\S]*?1<\/span>/, "the sidebar's Inbox row counts it")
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
  assert.equal(parseSpaceUri((await fresh()).approvalOf(asked2.request.split('/').pop())!.uri)?.authorDid, state.owner!.did, 'the Inbox writes the answer as the owner')
  // Who decided is kept on each call's result (src/trace.ts), for trajectory exports.
  {
    const h = await fresh()
    const decision = (thread: string) => h.results.find((r) => r.value.thread === thread)?.value.decision
    assert.deepEqual(decision(started.thread), { by: 'owner', approved: true })
    assert.equal(decision(second.thread)?.by, 'owner')
    assert.equal(decision(second.thread)?.approved, false)
  }
  const emptyInbox = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(emptyInbox, /<h1(?: class="dup")?>Inbox<\/h1>/)
  assert.doesNotMatch(emptyInbox, /Nothing waits on you|<ul class="inbox">/)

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

  // Neither field: the agent's own Permissions setting decides (here Ask first), not a client (Cameron, 2026-12-10).
  await client.setApproval('ask')
  faux.setResponses([script('saved-mode'), fauxAssistantMessage([fauxText('Asked.')])])
  const bySetting = await client.run('save one more')
  const askedBySetting = (await until(bySetting.run, (st) => st.events.some((e: { type: string }) => e.type === 'approval'))).events.find((e: { type: string }) => e.type === 'approval')
  assert.ok(askedBySetting, 'it asks, as the saved setting says')
  await client.stopRun(bySetting.run)
  await until(bySetting.run, (st) => st.status !== 'running')

  await t.test('Pi asks per recorded method invocation and headless tool execution still fails closed', async () => {
    client.via = 'pi'
    const thread = await client.createThread('Pi approval')
    const other = await client.createThread('Headless tool')
    const collection = 'com.example.piapproval'
    const method = 'com.atproto.repo.putRecord'
    const write = (key: string) => `tools.com_atproto_repo_putRecord({ repo: '${entry.agent.did}', collection: '${collection}', rkey: '${key}', record: { text: '${key}' } })`
    const record = async (th: string, code: string) => {
      const args = { call_intention: 'Write test records', code }
      const message = fauxAssistantMessage([fauxToolCall('xrpc', args)], { stopReason: 'toolUse' })
      const [call] = (await client.recordMessage(th, message)).calls!
      return { ...call, args, ref: call.ref! }
    }
    const agent = await agentSession(loadState(), entry)
    const get = (rkey: string) => agent.call<{ value: { text: string } }>('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection, rkey } })
    const absent = (rkey: string) => assert.rejects(get(rkey), /RecordNotFound/)
    const script = await record(thread, `await ${write('allowed')}; return await ${write('denied')}`)
    await assert.rejects(client.streamTool(script.callId, { ...script.ref, cid: 'wrong' }, async () => true), /record a method tool call/)
    assert.equal(await status(bob.streamTool(script.callId, script.ref, async () => true)), 404)
    assert.equal(await status(new LanguidClient(url, 'not-a-session', entry.name).streamTool(script.callId, script.ref, async () => true)), 401)

    const seen: string[] = []
    const result = await client.streamTool(script.callId, script.ref, async (q) => {
      const n = seen.push(q.request)
      const [open] = await client.listApprovals(thread)
      assert.equal(open.uri, q.request)
      assert.equal(open.method, method)
      assert.equal(open.n, n)
      assert.equal(open.run, undefined)
      assert.deepEqual(open.call, script.ref)
      assert.equal(q.arguments, open.arguments)
      assert.equal(await status(client.answerApproval(q.request, true, { always: true })), 400)
      assert.equal(await status(bob.answerApproval(q.request, true)), 404)
      if (n === 1) {
        const args = JSON.parse(q.arguments)
        assert.equal(args.repo, entry.agent.did)
        assert.equal(args.rkey, 'allowed')
        assert.deepEqual(args.record, { text: 'allowed' })
        await absent('allowed')
        // Even approved:true (like an older client or --languid-yes) isn't a method approval.
        // Recording another call while this stream is waiting also exercises lock isolation.
        const headless = await record(other, `return await ${write('headless')}`)
        const legacy = await client.executeTool(headless.callId, 'xrpc', headless.args, true)
        assert.match(legacy.output, /needs owner approval, which is not available in this session/)
        assert.equal(legacy.isError, true)
        assert.deepEqual(await client.listApprovals(other), [])
        await absent('headless')
        return true
      }
      assert.equal(JSON.parse(q.arguments).rkey, 'denied')
      assert.equal((await get('allowed')).value.text, 'allowed')
      await absent('denied')
      return false
    }, AbortSignal.timeout(scaled(10_000)))
    assert.equal(seen.length, 2)
    assert.equal(new Set(seen).size, 2)
    assert.equal(result.isError, true)
    assert.match(result.output, /the owner denied it/)
    await absent('denied')
    assert.deepEqual(await client.listApprovals(thread), [])
    assert.equal(await status(client.answerApproval(seen[0], true)), 409)
    const copy = await fresh()
    for (const [i, uri] of seen.entries()) {
      const rkey = uri.split('/').at(-1)!
      const request = copy.approvalRequest(rkey)!
      const answer = copy.approvalOf(rkey)!
      assert.deepEqual(answer.value.request, { uri, cid: request.cid })
      assert.deepEqual(answer.value.call, script.ref)
      assert.equal(answer.value.approved, i === 0)
      assert.equal(answer.value.by, state.owner!.did)
      assert.equal(answer.value.via, 'pi')
    }

    const inboxCall = await record(thread, `return await ${write('from-inbox')}`)
    const inboxResult = await client.streamTool(inboxCall.callId, inboxCall.ref, async (q) => {
      const html = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
      assert.ok(html.includes(q.request))
      assert.ok(html.includes('from-inbox'))
      await absent('from-inbox')
      const answer = await form({ agent: entry.name, request: q.request, action: 'allow' })
      assert.equal(answer.status, 303)
      assert.match(answer.headers.get('location')!, /^\/inbox\?done=Allowed/)
      return undefined
    }, AbortSignal.timeout(scaled(10_000)))
    assert.equal(inboxResult.isError, false)
    assert.equal((await get('from-inbox')).value.text, 'from-inbox')

    const interrupted = await record(thread, `return await ${write('aborted')}`)
    const stop = new AbortController()
    let cancelledRequest = ''
    await assert.rejects(client.streamTool(interrupted.callId, interrupted.ref, async (q) => {
      cancelledRequest = q.request
      stop.abort()
      return true
    }, AbortSignal.any([stop.signal, AbortSignal.timeout(scaled(10_000))])), { name: 'AbortError' })
    assert.ok(cancelledRequest)
    await waitFor(async () => !(await client.listApprovals(thread)).length, { label: 'no open approvals', everyMs: 10 })
    assert.deepEqual(await client.listApprovals(thread), [])
    assert.equal(await status(client.answerApproval(cancelledRequest, true)), 409)
    await absent('aborted')
    client.via = 'api'
  })

  // ---- any app can answer: a record written as the owner into their repo wakes the run ----
  {
    const askedIn = (st: { events: { type: string; request?: string }[] }) => st.events.find((e) => e.type === 'approval') as { request: string } | undefined
    const { SpaceRepo } = await import('../src/atproto/space.ts')
    const owner = await installationAuthority(loadState())
    const outside = path.join(dir, 'outside')
    faux.setResponses([touch(outside, 'Make a file someone else approves'), fauxAssistantMessage([fauxText('Made it.')])])
    const fourth = await client.run('make another', { computer: 'box', approval: 'ask' })
    const ask4 = askedIn(await until(fourth.run, (st) => !!askedIn(st)))
    const req4 = (await fresh()).approvalRequest(ask4!.request.split('/').pop()!)!
    // Straight to the PDS, as the owner's own app would: no Languid method involved.
    // It asks for Always allow too, which a record written outside Languid can't save (Cameron, 2026-12-11).
    await new SpaceRepo(owner, entry.space).put(NSID.toolApproval, req4.rkey, { request: { uri: req4.uri, cid: req4.cid }, call: req4.value.call, approved: true, always: true, by: owner.did, via: 'my-app', createdAt: new Date().toISOString() })
    const done4 = await until(fourth.run, (st) => st.status !== 'running')
    assert.equal(done4.status, 'done', done4.error)
    assert.ok(fs.existsSync(outside), 'the call the outside record approved ran')
    const decided = done4.events.find((e: { type: string }) => e.type === 'decision') as { approved: boolean; reason?: string }
    assert.equal(decided.approved, true)
    assert.match(decided.reason ?? '', /^answered outside Languid \(the app says it's my-app\)$/, 'the chat says who answered, as the app reported it')
    // No rule was saved: the same command asks again.
    const again = path.join(dir, 'outside-again')
    faux.setResponses([touch(again, 'Make one more file'), fauxAssistantMessage([fauxText('Asked.')])])
    const sixth = await client.run('make one more', { computer: 'box', approval: 'ask' })
    assert.ok(askedIn(await until(sixth.run, (st) => !!askedIn(st) || st.status !== 'running')), 'an outside always saved no rule')
    await client.stopRun(sixth.run)

    // ai.languid.space.putRecord publishes the same record for a client that holds only a Languid key.
    const viaPut = path.join(dir, 'via-put')
    faux.setResponses([touch(viaPut, 'Make a file approved by putRecord'), fauxAssistantMessage([fauxText('Made it.')])])
    const fifth = await client.run('and another', { computer: 'box', approval: 'ask' })
    const ask5 = askedIn(await until(fifth.run, (st) => !!askedIn(st)))
    const put = (body: unknown, key = token) => fetch(`${url}/xrpc/ai.languid.space.putRecord`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const rkey5 = ask5!.request.split('/').pop()
    assert.equal((await put({ agent: entry.name, collection: NSID.block, rkey: rkey5, record: {} })).status, 400, 'only the owner\'s collections')
    assert.equal((await put({ agent: entry.name, collection: NSID.toolApproval, rkey: rkey5, record: { request: { uri: ask4!.request }, approved: true } })).status, 409, 'it must name its request')
    assert.equal((await put({ agent: entry.name, collection: NSID.toolApproval, rkey: rkey5, record: { request: { uri: ask5!.request }, approved: true } }, bobToken)).status, 404, "not someone else's agent")
    const ok = await put({ agent: entry.name, collection: NSID.toolApproval, rkey: rkey5, record: { request: { uri: ask5!.request }, approved: true, via: 'put-test' } })
    assert.equal(ok.status, 200)
    assert.equal(parseSpaceUri((await ok.json()).uri)?.authorDid, state.owner!.did)
    const done5 = await until(fifth.run, (st) => st.status !== 'running')
    assert.equal(done5.status, 'done', done5.error)
    assert.ok(fs.existsSync(viaPut))
    assert.equal((await put({ agent: entry.name, collection: NSID.toolApproval, rkey: rkey5, record: { request: { uri: ask5!.request }, approved: false } })).status, 409, 'answered once')
  }

  // ---- a script waiting on the owner across a restart: the question stays, and the answer runs its call ----
  {
    const agentRepo = await agentSession(loadState(), entry)
    faux.setResponses([script('across-restart')])
    const waiting = await client.run('save a note later', { approval: 'ask' })
    type Ev = { type: string; id?: string; request?: string; output?: string; isError?: boolean; text?: string }
    const askedS = ((await until(waiting.run, (st) => st.events.some((e: Ev) => e.type === 'approval'))).events as Ev[]).find((e) => e.type === 'approval')!
    assert.match(askedS.id!, /\.1$/, "the script's first ask")
    await svc.close()
    svc = serve()
    await svc.listen()
    await online()
    let open: Awaited<ReturnType<typeof client.listApprovals>>[number] | undefined
    await waitFor(async () => {
      ;[open] = await client.listApprovals(waiting.thread)
      return open?.run
    }, { label: "the script's question with a run waiting on it", everyMs: 15 })
    assert.ok(open?.run, "the script's question is still open after the restart, with a run waiting on it")
    assert.equal(open.uri, askedS.request)
    assert.equal(open.method, 'com.atproto.repo.putRecord')
    await assert.rejects(agentRepo.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: 'com.example.note', rkey: 'across-restart' } }), /RecordNotFound/)
    faux.setResponses([fauxAssistantMessage([fauxText('Saved after all.')])])
    await client.answerApproval(open.uri, true, { via: 'test-app' })
    const doneS = await until(open.run!, (st) => st.status !== 'running')
    assert.equal(doneS.status, 'done', doneS.error)
    const resultS = (doneS.events as Ev[]).find((e) => e.type === 'tool_result')!
    assert.equal(resultS.isError, false, resultS.output ?? '')
    assert.match(resultS.output!, /com\.atproto\.repo\.putRecord: your principal allowed it, and it ran/)
    assert.ok((doneS.events as Ev[]).some((e) => e.type === 'text' && e.text === 'Saved after all.'), 'and the agent went on')
    const saved = await agentRepo.call<{ value: { text: string } }>('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: 'com.example.note', rkey: 'across-restart' } })
    assert.equal(saved.value.text, 'hi', 'the call the owner allowed ran')
    assert.equal((await fresh()).interruptedCalls(waiting.thread).length, 0)
  }

  // ---- a restart while it waits: the question is picked up, and the answer lets the agent go on ----
  const parked = path.join(dir, 'parked')
  faux.setResponses([touch(parked, 'Make a file across a restart')])
  const third = await client.run('make one more', { computer: 'box', approval: 'ask' })
  const asked3 = (await until(third.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  await svc.close()
  // The new process waits only a moment for answers to questions it asks itself.
  svc = serve(800)
  await svc.listen()
  await online()
  // The new process picks the question up as it loads the agent (the owner's answers are read first).
  let after: Awaited<ReturnType<typeof client.listApprovals>>[number] | undefined
  await waitFor(async () => {
    ;[after] = await client.listApprovals(third.thread)
    return after?.run
  }, { label: 'the question with a new run waiting on it', everyMs: 15 })
  assert.ok(after, 'the question is still open after the restart')
  assert.equal(after.uri, asked3.request)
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
  const lex = new Lexicons(['ai.languid.approval.request', 'ai.languid.tool.approval', 'ai.languid.approval.list', 'ai.languid.approval.answer', 'ai.languid.space.putRecord'].map((id) => read(`${id}.json`)))
  const ref = { uri: 'at://did:plc:owner/space/ai.languid.space.agent/af19710/did:plc:agent/ai.languid.tool.call/3n2mfyvlmvk4d', cid: 'bafyreibhsjwgnyx6j3fbctolocdhpk7glj6u74g5ud2djwht2lczzfrogq' }
  const at = new Date().toISOString()
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, tool: 'bash', arguments: '{"command":"ls"}', intention: 'List', computer: 'box', always: { command: 'ls' }, expiresAt: at, createdAt: at })
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, tool: 'bash', arguments: '{"command":"npm i x"}', computer: 'box', always: { command: 'npm i' }, auto: { reason: 'hard_rule', rule: 'install' }, allowedBefore: 4, expiresAt: at, createdAt: at })
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, tool: 'edit', arguments: '{}', computer: 'box', always: {}, auto: { reason: 'classifier', reversible: 'yes', covered: 'unclear' }, expiresAt: at, createdAt: at })
  assert.throws(() => lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, tool: 'bash', arguments: '{}', allowedBefore: 0, expiresAt: at, createdAt: at }))
  lex.assertValidRecord('ai.languid.approval.request', { $type: 'ai.languid.approval.request', thread: '3n2mfyvlmvk4c', call: ref, n: 1, method: 'com.atproto.repo.createRecord', tool: 'com.atproto.repo.createRecord', arguments: '{}', expiresAt: at, createdAt: at })
  lex.assertValidRecord('ai.languid.tool.approval', { $type: 'ai.languid.tool.approval', request: ref, call: ref, approved: false, by: 'did:plc:owner', via: 'discord', createdAt: at })
  assert.throws(() => lex.assertValidRecord('ai.languid.tool.approval', { $type: 'ai.languid.tool.approval', request: ref, call: ref, by: 'did:plc:owner', via: 'web', createdAt: at }))
})
