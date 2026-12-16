// The languid service, driven through LanguidClient the way pi-languid drives it:
// record turns, fetch compiled context, execute tools. Against the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, PI_ATTRIBUTION, type AssistantMessage } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { ownerUsage } from '../src/usage.ts'
import { scaled, waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const assistant = (content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason'] = 'toolUse'): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'faux',
  provider: 'faux',
  model: 'faux-1',
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason,
  timestamp: Date.now(),
})

test('service records turns, compiles context, and runs tools', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-svc-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { connect, register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `svc${sfx}.test`)
  const entry = await createAgent(state, `s${sfx}`)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-svc-ls-'))
  fs.writeFileSync(path.join(dir, 'one.txt'), '1')

  const token = crypto.randomBytes(16).toString('hex')
  // Scripted model for service-side runs; slow enough to observe a run while it's active.
  const faux = fauxProvider({ tokensPerSecond: 500 })
  const fauxModels = createModels()
  fauxModels.setProvider(faux.provider)
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => fauxModels })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  const stopRunner = new AbortController()
  t.after(async () => {
    stopRunner.abort()
    await svc.close()
    await Promise.all([entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did].map((did) => deleteAccount(pds, did)))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // Auth is required.
  await assert.rejects(new LanguidClient(url, 'wrong', entry.name).describe(), /401|AuthRequired/)
  await assert.rejects(new LanguidClient(url, token, 'nope').describe(), /AgentNotFound/)

  const client = new LanguidClient(url, token, entry.name)

  // Unauthenticated endpoints refuse big bodies before buffering them, declared or streamed.
  const big = JSON.stringify({ code: 'x'.repeat(64 * 1024) })
  const declared = await fetch(`${url}/xrpc/ai.languid.computer.register`, { method: 'POST', body: big })
  assert.equal(declared.status, 413)
  const chunked = await fetch(`${url}/xrpc/ai.languid.computer.register`, {
    method: 'POST',
    body: new Blob([big]).stream(),
    duplex: 'half',
  } as any)
  assert.equal(chunked.status, 413)

  // ---- computers: invite -> register -> the runner polls the service for jobs ----
  const invite = await client.inviteComputer([entry.name], 5)
  await assert.rejects(register(url, 'not-a-code', 'box'), /InvalidInvite/)
  const joined = await register(url, invite.code, 'box')
  assert.deepEqual(joined.agents, [entry.name])
  await assert.rejects(register(url, invite.code, 'again'), /InvalidInvite/, 'an invite works once')
  assert.equal(loadState().runners.box.tokenHash.length, 64, 'the service keeps only a hash of the token')
  assert.ok(!JSON.stringify(loadState()).includes(joined.token))
  const runnerDone = connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, log: () => {} })
  // Runner endpoints refuse other tokens, including the owner's.
  for (const bad of ['nope', token]) {
    const r = await fetch(`${url}/xrpc/ai.languid.runner.poll`, { method: 'POST', headers: { authorization: `Bearer ${bad}` }, body: '{}' })
    assert.equal(r.status, 401)
  }
  await waitFor(async () => (await client.listComputers()).find((m) => m.name === 'box')?.online, { label: 'the computer box online', timeoutMs: 30_000 })
  assert.deepEqual((await client.listComputers()).map((m) => [m.name, m.online]), [['box', true]])
  const info = await client.describe()
  assert.deepEqual(info.computers, ['box'])
  assert.deepEqual(info.usage, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 })
  const thread = await client.createThread('svc')

  // A user turn, then an assistant turn with a read-only computer call, a write call, and two block edits.
  await client.recordMessage(thread, { role: 'user', content: 'look around', timestamp: Date.now() })
  const xrpcCode = `return await tools.ai_languid_memory_appendBlock({ label: 'notes', text: 'third' })`
  const marker = path.join(dir, 'made-by-shell')
  const rec = await client.recordMessage(
    thread,
    assistant([
      { type: 'text', text: 'Looking.' },
      { type: 'toolCall', id: 'c1', name: 'ls', arguments: { call_intention: 'Test the tool', path: dir } },
      { type: 'toolCall', id: 'c2', name: 'bash', arguments: { call_intention: 'Test the tool', command: `touch ${marker}` } },
      { type: 'toolCall', id: 'c3', name: 'block_append', arguments: { call_intention: 'Test the tool', label: 'notes', text: 'first' } },
      { type: 'toolCall', id: 'c4', name: 'block_append', arguments: { call_intention: 'Test the tool', label: 'notes', text: 'second' } },
      { type: 'toolCall', id: 'c5', name: 'xrpc', arguments: { call_intention: 'Test the tool', code: xrpcCode } },
      { type: 'toolCall', id: 'c6', name: 'bash', arguments: { command: `touch ${marker}` } },
    ]),
  )
  assert.deepEqual((await client.describe()).usage, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const byId = Object.fromEntries((rec.calls ?? []).map((c) => [c.callId, c]))
  assert.equal(byId.c1.computer, 'box')
  assert.equal(byId.c1.needsApproval, false)
  assert.equal(byId.c2.needsApproval, true)
  assert.equal(byId.c3.computer, undefined)
  assert.equal(byId.c5.needsApproval, false)
  // A call without a call_intention comes back blocked, so a client doesn't ask the owner about it.
  assert.match(byId.c6.blocked ?? '', /bash requires call_intention/)
  assert.equal(byId.c1.blocked, undefined)

  // Threads are listed most recently active first, with the first user message as a preview.
  const listed = await client.listThreads()
  assert.deepEqual([listed[0].rkey, listed[0].messages, listed[0].preview], [thread, 2, 'look around'])
  assert.deepEqual(listed.map((t) => t.updatedAt), listed.map((t) => t.updatedAt).sort().reverse())
  // Until it's named, a thread is known by its first message.
  assert.deepEqual([listed[0].name, listed[0].named], ['look around', false])

  // Renaming keeps the thread's rkey and messages and shows the name instead of the preview.
  const renamed = await client.renameThread(thread, '  looking   around  ')
  assert.deepEqual(renamed, { thread, title: 'looking around' })
  const afterRename = (await client.listThreads()).find((t) => t.rkey === thread)!
  assert.deepEqual([afterRename.name, afterRename.named, afterRename.messages, afterRename.preview], ['looking around', true, 2, 'look around'])
  await assert.rejects(client.renameThread(thread, '   '), /title is required/)
  await assert.rejects(client.renameThread('nope', 'x'), /unknown thread/)
  await assert.rejects(client.renameThread(thread, 'x'.repeat(201)), /at most 200/)

  // Unapproved writes are refused by the service, whatever the client does.
  const denied = await client.executeTool('c2', 'bash', { call_intention: 'Test the tool', command: `touch ${marker}` })
  assert.equal(denied.isError, true)
  assert.equal(fs.existsSync(marker), false)
  // And one without an intention is refused even when approved.
  const unlabeled = await client.executeTool('c6', 'bash', { command: `touch ${marker}` }, true)
  assert.equal(unlabeled.isError, true)
  assert.match(unlabeled.output, /requires call_intention/)
  assert.equal(fs.existsSync(marker), false)

  // Concurrent block edits are serialized, including one from an xrpc script: no append is lost.
  const [ls, a, b, x] = await Promise.all([
    client.executeTool('c1', 'ls', { call_intention: 'Test the tool', path: dir }),
    client.executeTool('c3', 'block_append', { call_intention: 'Test the tool', label: 'notes', text: 'first' }),
    client.executeTool('c4', 'block_append', { call_intention: 'Test the tool', label: 'notes', text: 'second' }),
    client.executeTool('c5', 'xrpc', { call_intention: 'Test the tool', code: xrpcCode }),
  ])
  assert.equal(ls.isError, false)
  assert.match(ls.output, /one\.txt/)
  assert.equal(a.isError || b.isError || x.isError, false, x.output)
  const notes = (await client.describe()).blocks.find((bl) => bl.label === 'notes')!.value
  assert.deepEqual(notes.split('\n').sort(), ['first', 'second', 'third'])

  // A call that was never recorded is refused.
  await assert.rejects(client.executeTool('nope', 'ls', { call_intention: 'Test the tool', path: dir }), /was not recorded/)

  for (const [id, r] of [['c1', ls], ['c2', denied], ['c3', a], ['c4', b], ['c5', x], ['c6', unlabeled]] as const) {
    await client.recordMessage(thread, {
      role: 'toolResult', toolCallId: id, toolName: byId[id].tool, content: [{ type: 'text', text: r.output }], isError: r.isError, timestamp: Date.now(),
    })
  }
  await client.recordMessage(thread, assistant([{ type: 'text', text: 'Done.' }], 'stop'))

  // The compiled context: system message with blocks and tools, then the thread from records.
  const ctx = await client.getContext(thread)
  assert.deepEqual(ctx.map((m) => m.role), ['system', 'user', 'assistant', 'toolResult', 'toolResult', 'toolResult', 'toolResult', 'toolResult', 'toolResult', 'assistant'])
  const system = ctx[0] as any
  assert.match(String(system.content), /<computers>[\s\S]*box/)
  for (const name of ['ls', 'read', 'xrpc']) assert.ok(system.toolsAdded.some((t: any) => t.name === name))
  for (const name of ['send_message', 'dismiss', 'discord_channels']) {
    assert.ok(!system.toolsAdded.some((t: any) => t.name === name), `${name} is not offered without a bot`)
  }
  const toolCallIds = (ctx[2] as AssistantMessage).content.filter((x) => x.type === 'toolCall').map((x: any) => x.id)
  assert.deepEqual(toolCallIds, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
  // The service recorded which methods the script called, not the client.
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const results = await new SpaceRepo(await agentSession(state, entry), entry.space).list<any>(NSID.toolResult)
  const script = results.find((r) => r.value.callId === 'c5')!
  assert.deepEqual(script.value.nestedCalls.map((c: any) => [c.method, c.status]), [['ai.languid.memory.appendBlock', 'ok']])

  // ---- --computer: a session picks the computer its tools run on ----
  const onBox = await client.getContext(thread, { computer: 'box', cwd: dir })
  assert.match(String((onBox[0] as any).content), new RegExp(`<computer>[\\s\\S]*working on box, in ${dir}`))
  assert.doesNotMatch(String((ctx[0] as any).content), /<computer>\nYou are working on/, 'no session computer (skills still name theirs)')
  await assert.rejects(client.getContext(thread, { computer: 'nope' }), /UnknownComputer/)
  // The session's cwd applies to calls on its computer: relative paths resolve there.
  const pinned = await client.recordMessage(
    thread,
    assistant([
      { type: 'toolCall', id: 'k1', name: 'ls', arguments: { call_intention: 'Test the tool' } },
      { type: 'toolCall', id: 'k2', name: 'read', arguments: { call_intention: 'Test the tool', path: 'one.txt' } },
      { type: 'toolCall', id: 'k3', name: 'edit', arguments: { call_intention: 'Test the tool', path: 'two.txt', edits: [{ oldText: 'old', newText: 'new' }] } },
    ]),
    { computer: 'box', cwd: dir },
  )
  assert.equal(pinned.calls![0].computer, 'box')
  const [here, one] = await Promise.all([client.executeTool('k1', 'ls', { call_intention: 'Test the tool' }), client.executeTool('k2', 'read', { call_intention: 'Test the tool', path: 'one.txt' })])
  assert.match(here.output, /one\.txt/)
  assert.equal(one.isError, false, one.output)
  // pi's own result details (here the edit's diff) come back for pi's renderers.
  fs.writeFileSync(path.join(dir, 'two.txt'), 'old\n')
  const edited = await client.executeTool('k3', 'edit', { call_intention: 'Test the tool', path: 'two.txt', edits: [{ oldText: 'old', newText: 'new' }] }, true)
  assert.equal(edited.isError, false, edited.output)
  assert.equal(fs.readFileSync(path.join(dir, 'two.txt'), 'utf8'), 'new\n')
  assert.match(String((edited.details as any)?.diff), /new/)
  for (const [id, tool] of [['k1', 'ls'], ['k2', 'read'], ['k3', 'edit']]) {
    await client.recordMessage(thread, { role: 'toolResult', toolCallId: id, toolName: tool, content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: Date.now() })
  }
  await client.recordMessage(thread, assistant([{ type: 'text', text: 'ok' }], 'stop'))
  await assert.rejects(client.run('x', { computer: 'nope' }), /UnknownComputer/)

  // ---- L6: message.record enforces image limits and agent.setModel validates model allowlist ----
  const tinyPng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')
  await assert.rejects(
    client.recordMessage(thread, {
      role: 'user',
      content: [{ type: 'image', data: tinyPng, mimeType: 'image/svg+xml' }],
      timestamp: Date.now(),
    } as any),
    /PNG, JPEG, GIF or WebP/,
  )
  await assert.rejects(
    client.recordMessage(thread, {
      role: 'user',
      content: Array.from({ length: 5 }, () => ({ type: 'image', data: tinyPng, mimeType: 'image/png' })),
      timestamp: Date.now(),
    } as any),
    /at most 4 images/,
  )
  await assert.rejects(
    client.recordMessage(thread, {
      role: 'user',
      content: [{ type: 'image', data: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'), mimeType: 'image/png' }],
      timestamp: Date.now(),
    } as any),
    /at most 5 MB/,
  )
  await assert.rejects(client.setModel('evil', 'not-available'), /can't call/)
  await assert.rejects(client.setModel('bad provider!', 'x'), /invalid provider or model/)

  // ---- service-side runs (ai.languid.agent.run) ----
  await client.setModel(faux.provider.id, faux.getModel().id)
  const marker2 = path.join(dir, 'made-by-run')
  faux.setResponses([
    fauxAssistantMessage([fauxText('Checking.'), fauxToolCall('ls', { call_intention: 'Test the tool', path: dir }), fauxToolCall('bash', { call_intention: 'Test the tool', command: `touch ${marker2}` })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('There is one file.')]),
  ])
  const started = await client.run('what is in the dir?', { continue: true, approveWrites: false })
  assert.equal(started.thread, thread, 'continue picks the latest thread')
  // While it runs, pi can't write into its thread (the run is its one writer).
  await assert.rejects(client.recordMessage(thread, { role: 'user', content: 'hi', timestamp: Date.now() }), /ThreadBusy/)
  let st = await waitFor(async () => {
    const s = await client.getRun(started.run)
    return s.status !== 'running' && s
  }, { label: 'the run to finish' })
  assert.equal(st.status, 'done', st.error ?? '')
  assert.deepEqual(st.events.map((e) => e.type), ['text', 'tool_call', 'tool_call', 'tool_result', 'tool_result', 'text'])
  const shellResult = st.events.find((e) => e.type === 'tool_result' && e.tool === 'bash') as any
  assert.equal(shellResult.isError, true, 'writes are denied with approveWrites: false')
  assert.equal(fs.existsSync(marker2), false)
  // Apps read the thread as items: the two tool calls fold into a count on the reply after them (src/app-view.ts).
  const items = (await client.threadItems(thread)).items
  assert.deepEqual(items.slice(-2).map((i) => (i.kind === 'reply' ? [i.kind, i.text, i.steps] : [i.kind])), [['reply', 'Checking.', 0], ['reply', 'There is one file.', 2]])
  assert.equal((items.at(-1) as { stepsLabel?: string }).stepsLabel, '2 steps · 1 failed', 'the fold line as the web says it')
  // Apps archive a thread and list it under Archived; Mark as good says what choosing it again does.
  const xrpc = async (nsid: string, body: Record<string, unknown>) => {
    const r = await fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ agent: client.agent, ...body }) })
    assert.equal(r.status, 200, await r.clone().text())
    return (await r.json()) as Record<string, unknown>
  }
  const inList = async (archived: boolean) => {
    const r = await fetch(`${url}/xrpc/ai.languid.thread.list?agent=${client.agent}${archived ? '&archived=true' : ''}`, { headers: { authorization: `Bearer ${token}` } })
    return ((await r.json()) as { threads: { rkey: string }[] }).threads.map((t) => t.rkey)
  }
  assert.match(String((await xrpc('ai.languid.thread.archive', { thread, archived: true })).done), /^Archived “/)
  assert.ok((await inList(true)).includes(thread) && !(await inList(false)).includes(thread), 'under Archived only')
  await xrpc('ai.languid.thread.archive', { thread, archived: false })
  assert.ok((await inList(false)).includes(thread), 'back in the list')
  const last = items.at(-1)
  assert.ok(last?.kind === 'reply' && last.calls.map((c) => [c.what, c.status].join(' ')).join(', ') === 'Test the tool done, Test the tool failed', 'each step in words, with how it went')
  assert.deepEqual(st.events.flatMap((e) => e.type === 'tool_call' ? [e.step] : []),
    last.calls.map(({ what, call, where }) => ({ what, call, where, status: 'running' })), 'live and saved steps use the same labels')
  // Home for apps: a greeting, three ideas, the agent and its state; threads carry no state once their runs are done.
  const picker = await client.modelPicker()
  assert.equal(picker.current.id, faux.getModel().id, 'the agent is on the model the test set')
  assert.ok(picker.groups.some((g) => g.models.some((m) => m.id === faux.getModel().id)), 'and it is offered')
  const home = await client.home('UTC')
  assert.match(home.greeting, /^(Morning|Afternoon|Evening), /)
  assert.equal(home.ideas.length, 3)
  assert.ok(home.agents.some((a) => a.state === 'done' || a.state === 'idle'))
  assert.equal((await client.listThreads()).find((t) => t.rkey === thread)?.state, undefined)
  const later = await client.getRun(started.run, 3)
  assert.equal(later.events[0].seq, 3, 'since skips seen events')
  // The run's turns are in the records: same thread, after the earlier turns.
  const after = await client.getContext(thread)
  assert.deepEqual(after.slice(-5).map((m) => m.role), ['user', 'assistant', 'toolResult', 'toolResult', 'assistant'])
  // And the agent is free again.
  faux.setResponses([fauxAssistantMessage([fauxText('ok')])])
  const done = await client.runToCompletion('ping', { pollMs: 50 })
  assert.equal(done.status, 'done')
  assert.notEqual(done.thread, thread, 'a run without thread/continue gets a new thread')

  // ---- each run leaves an ai.languid.run record in the agent's space, read with listRuns ----
  // On a busy runner the polls can pass the per-owner rate limit: a 429 is "not yet", not a failure.
  const listRuns = (o?: Parameters<typeof client.listRuns>[0]) =>
    client.listRuns(o).catch((e: unknown) => {
      if ((e as { status?: number }).status === 429) return undefined
      throw e
    })
  const runList = await waitFor(async () => {
    const l = await listRuns()
    return !!l && l.runs.some((r) => r.value.thread === done.thread) && l
  }, { label: "the run's record" })
  const ran = runList.runs.find((r) => r.value.thread === done.thread)
  assert.ok(ran, 'the run has a record')
  assert.equal(ran.value.kind, 'chat')
  assert.equal(ran.value.status, 'done')
  assert.ok(ran.value.durationMs >= 0 && ran.value.finishedAt >= ran.value.startedAt)
  assert.ok(runList.runs.some((r) => r.value.thread === thread && r.value.toolCalls === 2), 'a run counts its tool calls')
  assert.ok(runList.runs.every((r, i, all) => i === 0 || all[i - 1].rkey > r.rkey), 'newest first')
  const first = await waitFor(() => listRuns({ limit: 1 }), { label: 'the first page of runs' })
  assert.equal(first.runs.length, 1)
  assert.ok(first.cursor, 'more than one run: a cursor for the next page')
  const next = await waitFor(() => listRuns({ limit: 1, cursor: first.cursor }), { label: 'the next page of runs' })
  assert.notEqual(next.runs[0]?.rkey, first.runs[0].rkey)

  // ---- a turn the client ran itself (pi) leaves one run record too, written when its last reply is recorded ----
  client.via = 'pi'
  const piThread = await client.createThread('pi turn')
  const piRuns = async () => (await waitFor(() => listRuns({ limit: 100 }), { label: 'the runs' })).runs.filter((r) => r.value.thread === piThread)
  await client.recordMessage(piThread, { role: 'user', content: 'note it', timestamp: Date.now() })
  await client.recordMessage(piThread, assistant([{ type: 'text', text: 'Noting.' }, { type: 'toolCall', id: 'pi1', name: 'block_append', arguments: { call_intention: 'Test the tool', label: 'notes', text: 'pi' } }]))
  await client.recordMessage(piThread, { role: 'toolResult', toolCallId: 'pi1', toolName: 'block_append', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: Date.now() })
  assert.deepEqual(await piRuns(), [], 'a reply that asks for tools: the turn goes on')
  // A failed try ends the turn for now; the client's retry that answers rewrites the same record.
  await client.recordMessage(piThread, { ...assistant([], 'error'), errorMessage: 'overloaded' })
  let piRun = await piRuns()
  assert.deepEqual(piRun.map((r) => [r.value.status, r.value.via, r.value.error]), [['error', 'pi', 'overloaded']])
  const finalReply = assistant([{ type: 'text', text: 'Noted.' }], 'stop')
  await client.recordMessage(piThread, finalReply)
  // Sent again (its answer lost to a restart): recorded once, and still one run.
  await client.recordMessage(piThread, finalReply)
  piRun = await piRuns()
  assert.equal(piRun.length, 1, 'one record for the turn')
  assert.equal(piRun[0].value.kind, 'chat')
  assert.equal(piRun[0].value.status, 'done')
  assert.equal(piRun[0].value.modelCalls, 3)
  assert.equal(piRun[0].value.toolCalls, 1)
  assert.equal(piRun[0].value.inputTokens, 3)
  assert.equal((await client.getContext(piThread)).filter((m) => m.role === 'assistant' && JSON.stringify(m.content).includes('Noted.')).length, 1, 'the reply sent again is recorded once')
  // Stopped by its owner (pi's Esc): a run that says so.
  await client.recordMessage(piThread, { role: 'user', content: 'again', timestamp: Date.now() })
  await client.recordMessage(piThread, assistant([{ type: 'text', text: 'Partial' }], 'aborted'))
  piRun = await piRuns()
  assert.deepEqual(piRun.map((r) => r.value.status).sort(), ['done', 'stopped'])
  client.via = 'api'

  // ---- threads run at the same time; a running thread answers messages sent into it ----
  let requested!: () => void
  const slowAsked = new Promise<void>((r) => (requested = r))
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let followUp = ''
  faux.setResponses([
    async () => {
      requested()
      await gate
      return fauxAssistantMessage([fauxText('slow answer')])
    },
    fauxAssistantMessage([fauxText('fast answer')]),
    (context) => {
      followUp = JSON.stringify(context.messages)
      return fauxAssistantMessage([fauxText('both answered')])
    },
  ])
  const slow = await client.run('take your time')
  assert.equal(slow.accepted, 'started')
  await slowAsked
  // Another thread of the same agent runs to the end while the first is still waiting on its model.
  const fast = await client.runToCompletion('be quick', { pollMs: 50 })
  assert.equal(fast.status, 'done', fast.error ?? '')
  assert.deepEqual((await client.getRun(fast.run)).events.map((e) => (e as any).text), ['fast answer'])
  assert.equal((await client.getRun(slow.run)).status, 'running')
  // A message into the busy thread joins its run instead of being refused.
  const late = await client.run('and one more thing', { thread: slow.thread })
  assert.equal(late.accepted, 'queued')
  assert.equal(late.run, slow.run)
  release()
  let slowDone = await waitFor(async () => {
    const s = await client.getRun(slow.run)
    return s.status !== 'running' && s
  }, { label: 'the run to finish' })
  assert.equal(slowDone.status, 'done', slowDone.error ?? '')
  // The first answer was written without the late message, so the run went round again for it.
  assert.deepEqual(slowDone.events.map((e) => (e as any).text), ['slow answer', 'both answered'])
  assert.match(followUp, /and one more thing/)
  // In the transcript, the late message comes after the answer that never saw it.
  const slowThread = (await client.getContext(slow.thread)).slice(1)
  assert.deepEqual(slowThread.map((m) => m.role), ['user', 'assistant', 'user', 'assistant'])
  assert.match(String((slowThread[2] as any).content), /and one more thing/)

  // ---- a client's key for a message: sending it again doesn't start another turn ----
  faux.setResponses([fauxAssistantMessage([fauxText('once')])])
  const keyed = await client.runToCompletion('just once', { thread: done.thread, clientMessageId: 'msg-1', pollMs: 50 })
  assert.equal(keyed.status, 'done', keyed.error ?? '')
  const again = await client.run('just once', { thread: done.thread, clientMessageId: 'msg-1' })
  assert.equal(again.accepted, 'duplicate')
  assert.equal(again.run, '', 'no run: it was already answered')
  await assert.rejects(client.run('something else', { thread: done.thread, clientMessageId: 'msg-1' }), /ClientMessageConflict/)
  assert.equal((await client.getContext(done.thread)).filter((m) => m.role === 'user' && String(m.content).includes('just once')).length, 1)

  // ---- the PDS refusing writes (429): a send answers at once, naming the PDS; a resend of a saved message still dedupes ----
  const { notePdsLimit } = await import('../src/atproto/space.ts')
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  notePdsLimit(entry.agent.did, Object.assign(new XrpcError('com.atproto.space.applyWrites', 429, 'RateLimitExceeded'), { retryAfterMs: 600_000, host: 'pds.example' }))
  const askedAt = Date.now()
  await assert.rejects(client.run('while limited', { thread: done.thread }), /PdsRateLimited.*\(pds\.example\) is limiting writes\. Try again in 10 minutes\./)
  assert.ok(Date.now() - askedAt < scaled(5000), 'answered at once')
  assert.equal((await client.run('just once', { thread: done.thread, clientMessageId: 'msg-1' })).accepted, 'duplicate')
  notePdsLimit(entry.agent.did)

  // ---- model calls through the service (ai.languid.model.stream), as pi makes them ----
  const offered = await client.listModels()
  assert.ok(offered.some((m) => m.provider === faux.provider.id && m.id === faux.getModel().id), 'the service offers models it can call')
  const reply = 'streamed through the service, one token at a time'
  const identity = { userAgent: 'detailed' as const, version: '1.5.2', attribution: PI_ATTRIBUTION }
  faux.setResponses([(_context, options) => {
    assert.deepEqual(options?.identity, identity, 'Pi identity reaches the model provider through the service')
    return fauxAssistantMessage([fauxText(reply)])
  }])
  const label = { ...faux.getModel(), provider: 'languid', id: `${faux.provider.id}/${faux.getModel().id}` } as any
  const streamed = client.streamModel(label, done.thread, { identity })
  let lastPartial = ''
  let deltas = 0
  for await (const e of streamed) {
    if (e.type === 'text_delta') {
      deltas++
      lastPartial = (e.partial.content[e.contentIndex] as any).text
    }
  }
  const final = await streamed.result()
  assert.equal(final.stopReason, 'stop', final.errorMessage ?? '')
  assert.equal((final.content[0] as any).text, reply)
  assert.ok(deltas > 1, 'streams deltas')
  assert.equal(lastPartial, reply, 'partials are rebuilt from deltas')
  assert.equal(final.provider, faux.provider.id, 'the service picks the model from the config record')
  faux.setResponses([(_context, options) => {
    assert.equal(options?.identity?.attribution, null, 'Pi can disable attribution')
    return fauxAssistantMessage('ok')
  }])
  const unattributed = await client.streamModel(label, done.thread, { identity: { attribution: null } }).result()
  assert.equal(unattributed.stopReason, 'stop', unattributed.errorMessage ?? '')
  const bad = await client.streamModel(label, 'no-such-thread').result()
  assert.equal(bad.stopReason, 'error')
  assert.match(bad.errorMessage ?? '', /unknown thread/)

  // ---- compaction through the service: nothing to do on a short thread ----
  assert.deepEqual(await client.compact(done.thread, { force: false }), { compacted: false, reason: 'below the threshold' })
  await assert.rejects(client.compact('no-such-thread'), /unknown thread/)

  // Pi's context_with_system reload replaces its local tool output with server records.
  // Exercise the complete read -> execute -> message_end -> getContext path, then cold-load.
  const imageThread = await client.createThread('Pi image reload')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const imagePath = path.join(dir, 'clipboard.png')
  fs.writeFileSync(imagePath, Buffer.from(png, 'base64'))
  await client.recordMessage(imageThread, { role: 'user', content: 'inspect the clipboard image', timestamp: Date.now() })
  assert.deepEqual(await client.threadMark(imageThread), { thread: imageThread, marked: false, label: 'Mark as good' })
  await assert.rejects(client.threadMark(imageThread, { good: true, message: 'missing' }), /no completed reply/)
  const imageArgs = { call_intention: 'Read the clipboard image', path: imagePath }
  await client.recordMessage(imageThread, assistant([{ type: 'toolCall', id: 'pi-image', name: 'read', arguments: imageArgs }]), { computer: 'box' })
  const imageResult = await client.executeTool('pi-image', 'read', imageArgs)
  assert.equal(imageResult.isError, false, imageResult.output)
  assert.ok(imageResult.content?.some((p: any) => p.type === 'image' && p.data === png))
  await client.recordMessage(imageThread, { role: 'toolResult', toolCallId: 'pi-image', toolName: 'read', content: imageResult.content as any, isError: false, timestamp: Date.now() })
  const imageContext = await client.getContext(imageThread)
  assert.deepEqual(imageContext.find((m) => m.role === 'toolResult')!.content, imageResult.content, 'Pi reload retains real image blocks')
  faux.setResponses([(context) => {
    assert.deepEqual(context.messages.find((m) => m.role === 'toolResult')!.content, imageResult.content, 'Pi model.stream uses image blocks, not [image] placeholders')
    return fauxAssistantMessage('I can see the image')
  }])
  const imageReply = await client.streamModel(label, imageThread).result()
  assert.equal(imageReply.stopReason, 'stop', imageReply.errorMessage ?? '')
  // The reply pi records keeps what the service sent the model: the prompt and the exact tools offered.
  await client.recordMessage(imageThread, imageReply, { computer: 'box' })
  const clientTraj = await client.exportTrajectory(imageThread)
  const streamedStep = clientTraj.steps.filter((x) => x.source === 'agent').at(-1)!
  assert.equal(streamedStep.message, 'I can see the image')
  assert.ok(streamedStep.extra?.tools_sha256 && streamedStep.extra?.system_sha256, 'a client-run reply records its context snapshots')
  assert.ok(clientTraj.agent.tool_definitions?.some((d) => d.function.name === 'read'), 'the tools the call was offered, computer tools included')
  assert.equal(clientTraj.steps[0].source, 'system')
  assert.notEqual(clientTraj.steps[0].extra?.reconstructed, true, 'the system prompt sent, not one reconstructed')
  // A good thread ends at a particular reply, even when the thread grows.
  const firstKey = (await client.threadMark(imageThread)).message!
  assert.equal(firstKey, String(streamedStep.extra?.record).split('/').at(-1))
  assert.ok(firstKey)
  assert.equal(clientTraj.extra?.trace_mark, undefined)
  await assert.rejects(client.threadMark(imageThread, { good: true, message: 'wrong' }), /thread changed/i)
  const savedMark = await client.threadMark(imageThread, { good: true, message: firstKey, note: 'nice sk-123456789abcdef' })
  assert.deepEqual(savedMark, { thread: imageThread, marked: true, through: firstKey, message: firstKey, label: 'Remove good mark' })
  // A reply the service didn't make (no held call with its timestamp) gets no context.
  await client.recordMessage(imageThread, { role: 'user', content: 'and again', timestamp: Date.now() })
  await client.recordMessage(imageThread, assistant([{ type: 'text', text: 'made elsewhere' }], 'stop'))
  const extended = await client.exportTrajectory(imageThread)
  const unheld = extended.steps.filter((x) => x.source === 'agent').at(-1)!
  const mark = extended.extra?.trace_mark as { kind: string; through: { uri: string; cid: string }; through_step_id: number; note: string }
  assert.equal(mark.kind, 'good')
  assert.equal(mark.note, 'nice [key]')
  assert.equal(mark.through.uri, streamedStep.extra?.record)
  assert.ok(mark.through.cid)
  assert.equal(mark.through_step_id, streamedStep.step_id)
  assert.ok(unheld.step_id > mark.through_step_id)
  const nextKey = (await client.threadMark(imageThread)).message!
  assert.notEqual(firstKey, nextKey)
  await assert.rejects(client.threadMark(imageThread, { good: true, message: firstKey }), /thread changed/i)
  assert.equal((await client.threadMark(imageThread, { good: true, message: nextKey })).through, nextKey)
  await assert.rejects(client.threadMark(imageThread, { good: false, through: firstKey }), /thread changed/i)
  assert.equal((await client.threadMark(imageThread, { good: false, through: nextKey })).marked, false)
  assert.equal((await client.exportTrajectory(imageThread)).extra?.trace_mark, undefined)
  await assert.rejects(new LanguidClient(url, 'wrong', entry.name).threadMark(imageThread), /401|AuthRequired/)
  assert.equal(unheld.extra?.tools_sha256, undefined)
  await assert.rejects(new LanguidClient(url, 'wrong', entry.name).getContext(imageThread), /401|AuthRequired/)
  const { AgentStore } = await import('../src/store.ts')
  const imageSession = await agentSession(state, entry)
  const coldImages = new AgentStore(state, entry, imageSession)
  await coldImages.load()
  await coldImages.loadImages(imageThread)
  assert.deepEqual(coldImages.compileMessages(imageThread).find((m) => m.role === 'toolResult')!.content, imageResult.content, 'restart hydrates private image bytes')
  const imageRecord = coldImages.results.find((r) => r.value.callId === 'pi-image')!
  const imagePart = imageRecord.value.content!.find((p) => p.type === 'image')!
  assert.ok(imagePart.type === 'image' && imagePart.image)
  assert.ok(!JSON.stringify(imageRecord).includes(png), 'only private blob references are recorded')
  const blobParams = new URLSearchParams({ space: entry.space, repo: entry.agent.did, cid: imagePart.image.ref.$link })
  assert.equal((await fetch(`${pds}/xrpc/com.atproto.space.getBlob?${blobParams}`)).status, 401, 'private blob requires authentication')
  const outsider = await createAgent(state, `i${sfx}`)
  t.after(() => deleteAccount(pds, outsider.agent.did))
  await assert.rejects((await agentSession(state, outsider)).download('com.atproto.space.getBlob', Object.fromEntries(blobParams)), /AccessDenied|Forbidden|RepoNotFound|not.*member|permission|403/i, 'another agent cannot fetch the image')
  for (const did of [entry.agent.did, state.owner!.did]) {
    assert.equal((await fetch(`${pds}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${imagePart.image.ref.$link}`)).status, 400, 'tool images never enter public sync')
  }

  // cameron.stream sends images to agent.run (not message.record or the built-in web route).
  // The public procedure must forward them into validation and durable storage.
  const runWithImages = async (images: unknown, prompt = '') => fetch(`${url}/xrpc/ai.languid.agent.run`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agent: entry.name, prompt, images, via: 'cameron.stream' }),
  })
  for (const images of [
    [{ data: png, mimeType: 'image/svg+xml' }],
    Array.from({ length: 5 }, () => ({ data: png, mimeType: 'image/png' })),
  ]) assert.equal((await runWithImages(images, 'invalid attachment')).status, 400)
  for (const prompt of ['', 'sent with an image']) {
    faux.setResponses([(context) => {
      const user = context.messages.find((m) => m.role === 'user')!
      assert.ok(Array.isArray(user.content) && user.content.some((p) => p.type === 'image' && p.data === png), 'the model sees the sent image')
      return fauxAssistantMessage('Image received')
    }])
    const sent = await runWithImages([{ data: png, mimeType: 'image/png' }], prompt)
    assert.equal(sent.status, 200, await sent.clone().text())
    const run = await sent.json() as { run: string; thread: string }
    let status = await waitFor(async () => {
      const s = await client.getRun(run.run)
      return s.status !== 'running' && s
    }, { label: 'the run to finish' })
    assert.equal(status.status, 'done', status.error ?? '')
    // A completely new service has no optimistic state or warm image cache.
    const coldSvc = createService({ host: '127.0.0.1', port: 0, token, models: async () => fauxModels })
    try {
      const port = ((await coldSvc.listen()).address() as any).port
      const fresh = new LanguidClient(`http://127.0.0.1:${port}`, token, entry.name)
      const history = await fresh.getContext(run.thread)
      const user = history.find((m) => m.role === 'user')!
      assert.ok(Array.isArray(user.content) && user.content.some((p) => p.type === 'image' && p.data === png), 'fresh history hydrates the private blob after restart')
    } finally { await coldSvc.close() }
  }

  // ---- permissions mode: saved on the agent; pi sends it when recording, and the service applies it ----
  assert.equal((await client.describe()).approval, 'auto', 'never chosen, with credit: Auto')
  await assert.rejects(client.setApproval('deny' as 'ask'), /approval must be/)
  assert.deepEqual(await client.setApproval('auto'), { approval: 'auto' })
  assert.equal((await client.describe()).approval, 'auto')
  const modes = await client.createThread('modes')
  await client.recordMessage(modes, { role: 'user', content: 'tidy up', timestamp: Date.now() })
  const allowAll = await client.recordMessage(modes, assistant([
    { type: 'toolCall', id: 'm1', name: 'bash', arguments: { call_intention: 'Test the tool', command: 'true' } },
  ]), {}, 'allow')
  assert.deepEqual([allowAll.calls?.[0].needsApproval, allowAll.calls?.[0].auto], [false, { approved: true, reason: 'allowed' }])
  // Auto's hard rules ask, without the classifier: deleting is always the owner's call.
  const hard = await client.recordMessage(modes, assistant([
    { type: 'toolCall', id: 'm2', name: 'bash', arguments: { call_intention: 'Test the tool', command: 'rm -rf /tmp/nothing-here' } },
  ]), {}, 'auto')
  assert.equal(hard.calls?.[0].needsApproval, true)
  assert.equal(hard.calls?.[0].auto?.approved, false)
  // Without a mode (older clients) calls ask as before, whatever is saved.
  const plain = await client.recordMessage(modes, assistant([
    { type: 'toolCall', id: 'm3', name: 'bash', arguments: { call_intention: 'Test the tool', command: 'true' } },
  ]))
  assert.deepEqual([plain.calls?.[0].needsApproval, plain.calls?.[0].auto], [true, undefined])
  await client.setApproval('ask')

  // ---- reasoning: pi reads the agent's level from describe and saves its thinking level back ----
  assert.equal((await client.describe()).model.reasoning, 'medium')
  await client.setReasoning('high')
  assert.equal((await client.describe()).model.reasoning, 'high')
  await assert.rejects(client.setReasoning('loud'), /reasoning is one of/)

  // ---- removing a computer revokes its runner ----
  assert.deepEqual(await client.removeComputer('box'), { removedFrom: 1, hadRunner: true })
  await assert.rejects(runnerDone, /no longer accepts this runner/)
  assert.deepEqual((await client.describe()).computers, [])

  // ---- every request the service metered says why: chats, tools and pi's model calls alike ----
  const { untaggedUsage } = await import('../src/usage.ts')
  assert.equal(untaggedUsage(), 0, 'a metered model call had no reason (src/usage.ts withSource / withRunTally)')
  const reasons = Object.assign({}, ...Object.values(ownerUsage(loadState(), state.owner!.did)?.sources ?? {}))
  assert.ok(reasons.pi?.calls, `pi's model calls count as pi: ${Object.keys(reasons)}`)
  assert.equal(reasons.other, undefined)
})
