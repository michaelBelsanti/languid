// Tasks (docs/agents.md): `task` starts the same agent on a child thread and returns at once; when
// the task ends, its result wakes the thread that started it, even across a restart. Task threads
// are kept, left out of lists, and deleted from settings only when the owner asks. The agent and its
// records are real, on the dev stack; the model is scripted.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { type AssistantMessage, type ToolResultMessage, createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { isContextUpdate } from '../src/prompt-context.ts'
import { hostStore } from '../src/host-store.ts'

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
/** The system prompt a context was sent with. */
const system = (ctx: any) => {
  const m = ctx.messages.find((x: any) => x.role === 'system')
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '')
}
/** A context's last message, past any context update after it. */
const lastMessage = (ctx: { messages: { role: string; content?: unknown }[] }) => ctx.messages.findLast((m) => !isContextUpdate(m)) as any
/** The text of a context's last message. */
const lastText = (ctx: any) => {
  const m = lastMessage(ctx)
  return typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c: any) => c.text ?? '').join('\n')
}
const lastToolResult = (ctx: any) => {
  const r = [...ctx.messages].reverse().find((m: any) => m.role === 'toolResult')
  return r ? r.content.map((c: any) => c.text ?? '').join('\n') : ''
}

const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => {} }

/** Poll until `check` gives something truthy. */
// By time, not a count of tries: CI's runner is slower than a workstation (2026-12-15).
async function eventually<T>(what: string, check: () => Promise<T | undefined | false>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const v = await check()
    if (v) return v
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timed out waiting for ${what}`)
}

test('tasks return at once, run on child threads, wake their thread with the result, and are kept until deleted', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { Harness } = await import('../src/harness.ts')
  const { hashToken } = await import('../src/hub.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ag${sfx}.test`)
  const scout = await createAgent(state, `s${sfx}`)

  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false } as any)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, scout.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  async function until(run: string) {
    return eventually('the run', async () => {
      const st = (await client.getRun(run, 0)) as any
      return st.status !== 'running' && st
    })
  }
  async function fresh() {
    const h = new Harness(loadState(), loadState().agents[scout.name], await agentSession(loadState(), scout), models)
    await h.load()
    return h
  }
  const results = (st: any) => st.events.filter((e: any) => e.type === 'tool_result')
  const replies = (h: Awaited<ReturnType<typeof fresh>>, thread: string) =>
    h.messages.filter((m) => m.value.thread === thread && m.value.role === 'assistant').map((m) => m.value.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(''))

  // The scripted agent: a task does its job; the thread that started it says it started, then
  // answers the result when it comes back.
  let taskTools: string[] = []
  let taskSaw = ''
  const brain = (ctx: any) => {
    const all = said(ctx)
    if (all.includes('You are working on a task')) {
      taskTools = toolNames(ctx)
      taskSaw = all
      const job = /Do job (\d)/.exec(all)?.[1]
      return fauxAssistantMessage([fauxText(job ? `Did ${job}.` : 'The answer is 42.')])
    }
    const last = lastText(ctx)
    if (lastMessage(ctx)?.role === 'toolResult') return fauxAssistantMessage([fauxText(/Task [a-z0-9]+ started/.test(last) ? 'Started.' : 'no task started')])
    if (/Task [a-z0-9]+ \("[^"]*"\) finished/.test(last)) return fauxAssistantMessage([fauxText(/The answer is 42/.test(last) ? 'It is 42.' : `Noted ${/Did (\d)/.exec(last)?.[1]}.`)])
    if (all.includes('do six jobs')) return fauxAssistantMessage([1, 2, 3, 4, 5, 6].map((i) => fauxToolCall('task', { call_intention: `Job ${i}`, prompt: `Do job ${i}.` })), { stopReason: 'toolUse' })
    return fauxAssistantMessage([fauxToolCall('task', { call_intention: 'Look it up', prompt: 'Find the answer to the question.', title: 'Find the answer' })], { stopReason: 'toolUse' })
  }
  faux.setResponses(Array(200).fill(brain))

  // ---- task returns at once; the result wakes the thread, which answers it ----
  const { WakeWatcher } = await import('../src/pi-wake.ts')
  const run1 = await client.run('what is the answer?', {})
  // pi, idle in that thread, shows the woken run's answer on its own (no message typed).
  const piShown: string[] = []
  const watcher = new WakeWatcher({
    thread: () => run1.thread,
    activity: (th) => client.threadActivity(th),
    getRun: (run, since) => client.getRun(run, since),
    idle: () => true,
    show: (text) => piShown.push(text),
    // Not faster: the owner's rate limit (600 a minute) would refuse it.
    fastMs: 250,
    slowMs: 250,
    runPollMs: 250,
  })
  watcher.start()
  t.after(() => watcher.stop())
  const done1 = await until(run1.run)
  assert.equal(done1.status, 'done', done1.error)
  const [taskResult] = results(done1)
  assert.equal(taskResult.tool, 'task')
  assert.equal(taskResult.isError, false, taskResult.output)
  assert.match(taskResult.output, /Task [a-z0-9]+ started\. .*wakes this thread/s)
  const child = /Task thread: ([a-z0-9]+)/.exec(taskResult.output)?.[1]
  assert.ok(child, 'the result names the task thread')
  assert.ok(done1.events.some((e: any) => e.type === 'text' && e.text === 'Started.'), 'the starting run went on without waiting')
  const h1 = await eventually('the wakeup', async () => {
    const h = await fresh()
    return replies(h, run1.thread).includes('It is 42.') && h
  })
  const woke = h1.messages.filter((m) => m.value.thread === run1.thread && m.value.task === child)
  assert.equal(woke.length, 1, 'the result is delivered once')
  assert.equal(woke[0].value.via, 'task')
  assert.equal(woke[0].value.author, scout.agent.did)
  const pendingTasks = () => Object.keys(hostStore()?.allKv('tasks') ?? {}).length || (loadState().tasks?.length ?? 0)
  assert.equal(pendingTasks(), 0, 'nothing is left to deliver')
  // The result wakes the thread with a run of its own, or joins the starting run if that is still going
  // (here, the run stands in for what the owner typed; pi's own turns aren't service-side runs).
  await eventually("pi's idle watcher showing the answer", async () => piShown.at(-1) === 'It is 42.')
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(piShown.filter((x) => x === 'It is 42.').length, 1, `pi shows the woken answer once: ${JSON.stringify(piShown)}`)
  watcher.stop()
  const activity = await client.threadActivity(run1.thread)
  assert.equal(activity.pending, 0)
  assert.equal(activity.run, '')
  assert.ok(activity.last, 'the latest run is named')
  await assert.rejects(client.threadActivity('nope'), /no such thread/)
  assert.match(taskSaw, /You are working on a task for your thread/)
  assert.match(taskSaw, /Find the answer to the question\./)
  for (const name of ['task', 'send_message', 'dismiss', 'discord_channels']) assert.ok(!taskTools.includes(name), `a task has no ${name}`)
  assert.ok(taskTools.includes('memory'), 'a task keeps its other tools: ' + taskTools.join(','))
  const childRec = h1.threads.find((x) => x.rkey === child)!
  assert.equal(childRec.value.parent?.thread, run1.thread)
  assert.equal(childRec.value.parent?.wake, true)
  assert.ok(childRec.value.parent?.call, 'the parent call is recorded')
  assert.equal(childRec.value.title, 'Find the answer')
  assert.equal(childRec.value.ephemeral, undefined, 'kept like any thread')
  assert.ok(!(await client.listThreads()).some((x: any) => x.rkey === child), 'task threads are hidden from the thread list')

  // ---- no cap: six tasks in one turn all run, and each result wakes the thread ----
  const run2 = await client.run('do six jobs', {})
  const done2 = await until(run2.run)
  assert.equal(done2.status, 'done', done2.error)
  const six = results(done2)
  assert.equal(six.length, 6)
  for (const r of six) assert.equal(r.isError, false, r.output)
  const h2 = await eventually('six results', async () => {
    const h = await fresh()
    return h.messages.filter((m) => m.value.thread === run2.thread && m.value.task).length === 6 && !Object.keys(hostStore()?.allKv('tasks') ?? {}).length && !loadState().tasks && h
  })
  const delivered = h2.messages.filter((m) => m.value.thread === run2.thread && m.value.task).map((m) => /Did (\d)\./.exec(m.value.parts.map((p: any) => p.text ?? '').join(''))?.[1])
  assert.deepEqual(delivered.sort(), ['1', '2', '3', '4', '5', '6'])

  // ---- the thread exports as an ATIF trajectory: what each call saw, and the task embedded ----
  {
    const { atifProblems } = await import('../src/atif.ts')
    const traj = await client.exportTrajectory(run1.thread)
    const ex = (x: { extra?: Record<string, unknown> } | undefined, k: string) => x?.extra?.[k]
    assert.deepEqual(atifProblems(traj), [], 'a valid trajectory')
    assert.equal(traj.schema_version, 'ATIF-v1.8')
    assert.equal(traj.steps[0].source, 'system', 'the system prompt the first call saw comes first')
    assert.ok(!ex(traj.steps[0], 'reconstructed'), 'from the snapshot, not rebuilt')
    assert.ok(traj.agent.tool_definitions?.some((d) => d.type === 'function' && d.function.name === 'task'), 'the tools offered, in OpenAI shape')
    const agentSteps = traj.steps.filter((x) => x.source === 'agent')
    assert.ok(agentSteps.every((x) => /^[0-9a-f]{64}$/.test(String(ex(x, 'system_sha256'))) && ex(x, 'tools_sha256') && ex(x, 'permissions_sha256')), 'every call names its snapshots')
    const call = agentSteps.find((x) => x.tool_calls?.length)!
    const res = call.observation!.results[0]
    assert.equal(res.source_call_id, call.tool_calls![0].tool_call_id)
    assert.deepEqual(res.subagent_trajectory_ref, [{ trajectory_id: child, session_id: child }])
    assert.ok(traj.subagent_trajectories?.some((x) => x.trajectory_id === child && x.steps.some((y) => y.source === 'agent' && y.message === 'The answer is 42.')), 'the task is embedded')
    assert.ok(traj.steps.some((x) => x.source === 'user' && ex(x, 'task_result') === child), 'its result wakes the thread')
    assert.ok((agentSteps[0].metrics?.prompt_tokens ?? -1) >= 0)
    assert.ok((ex(agentSteps[0], 'env') as { date?: string }).date, 'env is kept')
    // The same prompt and tools are stored once: the replies share blobs.
    const h = await fresh()
    const ctx = h.messages.filter((m) => m.value.thread === run1.thread && m.value.role === 'assistant').map((m) => m.value.context!)
    assert.equal(new Set(ctx.map((c) => c.tools!.blob.ref.$link)).size, new Set(ctx.map((c) => c.tools!.sha256)).size, 'one blob per distinct tool list')
    await assert.rejects(client.exportTrajectory('nope'), /no such thread/)
    // Owner eval endpoints: a missing case is not found, not a server error; cases go in and run.
    await assert.rejects(client.examineCase({ case: 'nope', by: 'owner' }), (e: Error & { status?: number }) => e.status === 404 && /no case nope/.test(e.message))
    await assert.rejects(client.runCases({ cases: ['nope'] }), (e: Error & { status?: number }) => e.status === 404)
    const ok = { name: 'Says hi', steps: [{ turns: ['hi'], checks: [{ id: 'short', grader: { $type: 'ai.languid.eval.defs#scriptCheck', code: 'return true' } }] }], createdAt: new Date().toISOString() }
    assert.equal((await client.putCases([{ rkey: 'api-hi', value: ok }])).written, 1)
    await assert.rejects(client.putCases([{ rkey: 'bad', value: { name: 'no steps' } }]), /steps/)
    await assert.rejects(client.resultTrajectory('at://nope'), /eval result URI/)
    // Instructions: set, append (a line already there is skipped), undo back one change at a time.
    const original = (await client.instructions()).instructions
    const set = await client.instructions({ set: 'You are a test agent.' })
    assert.ok(set.version)
    const appended = await client.instructions({ append: 'Ask at most one question per reply.\nYou are a test agent.' })
    assert.equal(appended.instructions, 'You are a test agent.\n\nAsk at most one question per reply.')
    assert.equal((await client.instructions({ append: 'Ask at most one question per reply.' })).version, undefined)
    assert.equal((await client.instructions({ undo: true })).instructions, 'You are a test agent.')
    assert.equal((await client.instructions({ undo: true })).instructions, original)
    assert.equal((await client.instructions()).instructions, original)
    await assert.rejects(client.instructions({ set: '   ' }), /can't be empty/)
    await assert.rejects(client.fix({ cases: ['nope'] }).then(async (r) => {
      const got = await eventually('the fix', async () => {
        const f = await client.getFix(r.fix)
        return !f.running && f
      })
      throw new Error(got.error ?? 'no error')
    }), /no held-out test cases for nope/)
  }

  // ---- the settings page counts task threads and deletes them, behind a confirm ----
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  {
    const s = loadState()
    s.sessions = { ...(s.sessions ?? {}), [hashToken(ownerWeb)]: { did: state.owner!.did, handle: state.owner!.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } as any }
    saveState(s)
  }
  const cookie = `languid_session=${ownerWeb}`
  // The chat shows the result as a task line, linked to its thread.
  const chat = await (await fetch(`${url}/agents/${scout.agent.handle}?thread=${run1.thread}`, { headers: { cookie } })).text()
  assert.match(chat, /Task finished: Find the answer/)
  assert.ok(chat.includes(`?thread=${child}`), 'the chat links the task thread')
  const settings = `${url}/agents/${scout.agent.handle}/settings`
  const tab = await (await fetch(`${settings}?tab=threads`, { headers: { cookie } })).text()
  assert.match(tab, /Delete 7 task threads/)
  const post = (body: Record<string, string>) =>
    fetch(settings, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  assert.match((await post({ action: 'delete-tasks' })).headers.get('location')!, /error=/, 'nothing is deleted without the confirm')
  assert.equal((await fresh()).threads.filter((x) => x.value.parent).length, 7)
  assert.match(decodeURIComponent((await post({ action: 'delete-tasks', confirm: 'yes' })).headers.get('location')!.replace(/\+/g, ' ')), /Deleted 7 task threads/)
  const after = await fresh()
  assert.equal(after.threads.filter((x) => x.value.parent).length, 0)
  assert.equal(after.messages.filter((m) => m.value.thread === child).length, 0, 'their messages go too')
  assert.ok(after.threads.some((x) => x.rkey === run1.thread), 'ordinary threads stay')
  assert.doesNotMatch(await (await fetch(`${settings}?tab=threads`, { headers: { cookie } })).text(), /task thread/, 'the card goes when there are none')
})

test("a task's result waits for a client's turn in its thread to end, and never cuts in", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ct${sfx}.test`)
  const scout = await createAgent(state, `c${sfx}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, scout.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  // The task answers at once; the woken thread says it got the result, once the test lets it (below).
  let releaseWoken!: () => void
  const wokenMayAnswer = new Promise<void>((r) => { releaseWoken = r })
  faux.setResponses(Array(20).fill(async (ctx: Parameters<typeof said>[0]) => {
    if (said(ctx).includes('You are working on a task')) return fauxAssistantMessage([fauxText('The answer is 42.')])
    if (/finished/.test(lastText(ctx))) await wokenMayAnswer
    return fauxAssistantMessage([fauxText(/finished/.test(lastText(ctx)) ? 'Got it: 42.' : 'hm')])
  }))
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const reply = (content: AssistantMessage['content'], stopReason: 'toolUse' | 'stop'): AssistantMessage => ({ role: 'assistant', content, api: 'faux', provider: 'faux', model: 'faux', usage, stopReason, timestamp: Date.now() })

  // pi's turn, recorded by pi itself: the user's message, then a reply that starts a task.
  const result = (toolCallId: string, toolName: string, text: string): ToolResultMessage => ({ role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }], isError: false, timestamp: Date.now() })
  const thread = await client.createThread('pi session')
  const asked = { role: 'user' as const, content: 'look it up', timestamp: Date.now() }
  await client.recordMessage(thread, asked)
  const args = { call_intention: 'Look it up', prompt: 'Find the answer.' }
  const first = reply([{ type: 'toolCall', id: 'c1', name: 'task', arguments: args }], 'toolUse')
  const recorded = await client.recordMessage(thread, first)
  // A record sent again (a retry after a restart cut its answer off) is recorded once, with the same answer.
  await client.recordMessage(thread, asked)
  assert.deepEqual(await client.recordMessage(thread, first), recorded)
  const started = await client.executeTool('c1', 'task', args, true)
  assert.equal(started.isError, false, started.output)
  await client.recordMessage(thread, result('c1', 'task', started.output))
  // The task ends while pi's turn goes on: no service-side run may start in pi's thread.
  const child = /Task thread: ([a-z0-9]+)/.exec(started.output)![1]
  await eventually('the task to answer', async () => (await client.getContext(child)).some((m) => m.role === 'assistant'))
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal((await client.threadActivity(thread)).pending, 1, 'the result waits')
  assert.equal((await client.threadActivity(thread)).run, '', "no run cuts into pi's turn")
  // pi goes on writing (another tool round), and nothing is refused.
  await client.recordMessage(thread, reply([{ type: 'toolCall', id: 'c2', name: 'read', arguments: { path: 'x' } }], 'toolUse'))
  await client.recordMessage(thread, result('c2', 'read', 'x'))
  await client.recordMessage(thread, result('c2', 'read', 'x'))
  assert.equal((await client.threadActivity(thread)).run, '')
  const items = await client.getContext(thread)
  assert.equal(items.filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('look it up')).length, 1, 'the user message once')
  assert.equal(items.filter((m) => m.role === 'toolResult').length, 2, 'each tool result once')
  assert.equal(items.filter((m) => m.role === 'assistant').length, 2, 'each reply once')
  // pi's turn ends: now the result wakes the thread.
  const last = reply([{ type: 'text', text: 'Started a task.' }], 'stop')
  const lastRecorded = await client.recordMessage(thread, last)
  const woke = await eventually('the woken run', async () => {
    const a = await client.threadActivity(thread)
    return a.run ? a : undefined
  })
  // A retry of that last reply (its answer lost) while the run it started goes on: recorded once, the same answer, no ThreadBusy.
  assert.deepEqual(await client.recordMessage(thread, last), lastRecorded)
  assert.equal((await client.getContext(thread)).filter((m) => m.role === 'assistant' && JSON.stringify(m.content).includes('Started a task.')).length, 1, 'the last reply once')
  // Something new from the client during the run is still refused.
  await assert.rejects(client.recordMessage(thread, reply([{ type: 'text', text: 'Something new.' }], 'stop')), /ThreadBusy/)
  releaseWoken()
  const run = await eventually('the woken run to end', async () => {
    const st = await client.getRun(woke.run, 0)
    return st.status !== 'running' && st
  })
  assert.equal(run.status, 'done', run.error ?? '')
  assert.ok(run.events.some((e) => e.type === 'text' && e.text === 'Got it: 42.'), 'the result is answered after the turn')
  assert.equal(Object.keys(hostStore()?.allKv('tasks') ?? {}).length, 0, 'delivered')
  assert.equal(loadState().tasks, undefined, 'delivered')
})

test("a message sent during a client's turn is queued, never refused: it goes into the turn's next model call, or starts a run when the turn ends", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cq${sfx}.test`)
  const scout = await createAgent(state, `q${sfx}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, scout.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const seen: string[] = []
  faux.setResponses(Array(20).fill(async (ctx: Parameters<typeof said>[0]) => {
    // A context can end in a tools or context update: the last user message is what it answers.
    const asked = JSON.stringify(ctx.messages.findLast((m: { role: string }) => m.role === 'user' && !isContextUpdate(m))?.content ?? '')
    seen.push(asked)
    return fauxAssistantMessage([fauxText(`Answered: ${/also check the docs|and the changelog/.exec(asked)?.[0] ?? 'something'}`)])
  }))
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const reply = (content: AssistantMessage['content'], stopReason: 'toolUse' | 'stop'): AssistantMessage => ({ role: 'assistant', content, api: 'faux', provider: 'faux', model: 'faux', usage, stopReason, timestamp: Date.now() })
  const result = (toolCallId: string, toolName: string, text: string): ToolResultMessage => ({ role: 'toolResult', toolCallId, toolName, content: [{ type: 'text', text }], isError: false, timestamp: Date.now() })

  // pi's turn, recorded by pi itself.
  const thread = await client.createThread('pi session')
  await client.recordMessage(thread, { role: 'user', content: 'look around', timestamp: Date.now() })
  await client.recordMessage(thread, reply([{ type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'x' } }], 'toolUse'))
  // The desktop app sends meanwhile: queued, not refused, and the same message again is the same one.
  const sent = await client.run('also check the docs', { thread, clientMessageId: 'desk-1' })
  assert.equal(sent.accepted, 'queued')
  assert.equal(sent.run, '', 'no run cuts into the turn')
  assert.ok(sent.queued)
  const again = await client.run('also check the docs', { thread, clientMessageId: 'desk-1' })
  assert.equal(again.accepted, 'duplicate')
  assert.equal(again.queued, sent.queued)
  // Every app shows it in the thread already, under its sender's key.
  const shown = (await client.threadItems(thread)).items.filter((i) => i.kind === 'you' && i.text === 'also check the docs')
  assert.equal(shown.length, 1)
  assert.equal((shown[0] as { clientMessageId?: string }).clientMessageId, 'desk-1')
  // pi's next model call sees it, and pi's own writes go on.
  await client.recordMessage(thread, result('r1', 'read', 'x'))
  const answer = await client.streamModel(faux.getModel(), thread).result()
  assert.match(seen.at(-1)!, /also check the docs/, 'the turn answers it')
  const delivered = (await client.getContext(thread)).filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('also check the docs'))
  assert.equal(delivered.length, 1, 'written once')
  await client.recordMessage(thread, answer)
  assert.equal((await client.threadActivity(thread)).run, '', 'that reply ended the turn; nothing was left to answer')

  // A message sent after the turn's last model call: the turn ends, then a run answers it.
  await client.recordMessage(thread, { role: 'user', content: 'one more round', timestamp: Date.now() })
  const late = await client.run('and the changelog', { thread, clientMessageId: 'desk-2' })
  assert.equal(late.accepted, 'queued')
  await client.recordMessage(thread, reply([{ type: 'text', text: 'Done with the round.' }], 'stop'))
  await eventually('a run answers the queued message', async () => seen.some((x) => x.includes('and the changelog')))
  await eventually('the run to write its reply', async () =>
    (await client.getContext(thread)).some((m) => m.role === 'assistant' && JSON.stringify(m.content).includes('Answered: and the changelog')))
  assert.equal(Object.keys(hostStore()?.allKv('queuedMessages') ?? {}).length, 0, 'nothing left queued')
})

test('a task call links its thread', async () => {
  const { taskThread } = await import('../src/web.ts')
  assert.equal(taskThread('task', 'Task 3mabc123 started.\n\nTask thread: 3mabc123'), '3mabc123')
  assert.equal(taskThread('task', 'The answer is 42.\n\nHelper thread: 3mabc123'), '3mabc123', 'results from before v210')
  assert.equal(taskThread('task', "The task didn't start: no credit"), undefined)
  assert.equal(taskThread('bash', 'Task thread: 3mabc123'), undefined, 'only task results')
})

test('with one run slot, tasks wait in line, show in <running>, and every result comes back', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-queue-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { Harness } = await import('../src/harness.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `aq${sfx}.test`)
  const scout = await createAgent(state, `q${sfx}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  // One run at a time for the owner: tasks and their wakeups take turns.
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false, limits: { modelStreams: 1 } } as any)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, scout.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  let running = ''
  let firstSystem = ''
  let held = false
  const brain = (ctx: any) => {
    const all = said(ctx)
    const job = /Do job (\d)/.exec(all)?.[1]
    if (all.includes('You are working on a task')) {
      // The first task's prompt lists its sisters, still in line.
      running ||= /<running>[\s\S]*?<\/running>/.exec(system(ctx))?.[0] ?? ''
      return fauxAssistantMessage([fauxText(`Did ${job}.`)])
    }
    if (lastMessage(ctx)?.role === 'toolResult') {
      // The run keeps the system prompt its first step had, so the provider's cached prefix holds.
      held = system(ctx) === firstSystem
      return fauxAssistantMessage([fauxText('Started three.')])
    }
    if (/Task [a-z0-9]+ \("[^"]*"\) finished/.test(lastText(ctx))) return fauxAssistantMessage([fauxText('Noted.')])
    firstSystem = system(ctx)
    return fauxAssistantMessage([1, 2, 3].map((i) => fauxToolCall('task', { call_intention: `Job ${i}`, prompt: `Do job ${i}.` })), { stopReason: 'toolUse' })
  }
  faux.setResponses(Array(100).fill(brain))

  const run = await client.run('do three jobs', {})
  const st: any = await eventually('the run', async () => {
    const s = (await client.getRun(run.run, 0)) as any
    return s.status !== 'running' && s
  })
  assert.equal(st.status, 'done', st.error)
  const got = st.events.filter((e: any) => e.type === 'tool_result')
  assert.equal(got.length, 3)
  for (const r of got) assert.equal(r.isError, false, r.output)
  assert.ok(held, 'the run kept its first system prompt')
  // Tasks still going are listed with the minute they started, not a time that counts up.
  const lines = running.split('\n').filter((l) => l.startsWith('- task '))
  assert.ok(lines.length >= 1, running)
  for (const l of lines) assert.match(l, /^- task [a-z0-9]+ "Do job \d\.", started in thread [a-z0-9]+ \[[^,\]]+, started at \d{4}-\d\d-\d\d \d\d:\d\d UTC\]$/, running)
  const h = await eventually('three results', async () => {
    const h = new Harness(loadState(), loadState().agents[scout.name], await agentSession(loadState(), scout), models)
    await h.load()
    return h.messages.filter((m) => m.value.thread === run.thread && m.value.task).length === 3 && !Object.keys(hostStore()?.allKv('tasks') ?? {}).length && !loadState().tasks && h
  })
  assert.ok(h.messages.some((m) => m.value.thread === run.thread && m.value.role === 'assistant' && m.value.parts.some((p: any) => p.text === 'Noted.')), 'the thread answered the results')
  // Everything was given back: a new run starts.
  faux.setResponses([fauxAssistantMessage([fauxText('Hi.')])])
  const next = await eventually('a new run', async () => client.run('hello', {}).catch(() => undefined))
  assert.ok(next.run)
})

test('a task the last process left behind is finished and delivered after a restart', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agents-restart-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { Harness } = await import('../src/harness.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ar${sfx}.test`)
  const scout = await createAgent(state, `r${sfx}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  t.after(async () => {
    for (const did of [scout.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const fresh = async () => {
    const h = new Harness(loadState(), loadState().agents[scout.name], await agentSession(loadState(), scout), models)
    await h.load()
    return h
  }

  // What a process that stopped right after `task` returned leaves: a thread with the job in it, and
  // the task in state.tasks.
  const h0 = await fresh()
  await h0.setModel(faux.provider.id, faux.getModel().id)
  const parent = await h0.newThread('main')
  await h0.persistUser(parent.rkey, { role: 'user', content: 'find it', timestamp: Date.now() }, { did: state.owner!.did, via: 'web' })
  const child = await h0.newThread('Find it', { named: true, parent: { thread: parent.rkey, call: 'call1', wake: true } })
  await h0.persistUser(child.rkey, { role: 'user', content: 'You are working on a task for your thread "main".\n\nFind it.', timestamp: Date.now() }, { did: scout.agent.did, via: 'agent' })
  const s = loadState()
  s.tasks = [{ agent: scout.name, owner: state.owner!.did, thread: child.rkey, parent: parent.rkey, approval: 'deny', via: 'web', startedAt: child.value.createdAt }]
  saveState(s)

  faux.setResponses(
    Array(10).fill((ctx: any) => fauxAssistantMessage([fauxText(said(ctx).includes('You are working on a task') ? 'Found it.' : /Found it\./.test(lastText(ctx)) ? 'Great, found.' : '?')])),
  )
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false } as any)
  await svc.listen()
  t.after(() => svc.close())

  const h = await eventually('the delivery', async () => {
    const h = await fresh()
    return h.messages.some((m) => m.value.thread === parent.rkey && m.value.role === 'assistant' && m.value.parts.some((p: any) => p.text === 'Great, found.')) && h
  })
  assert.equal(h.messages.filter((m) => m.value.task === child.rkey).length, 1)
  assert.equal(Object.keys(hostStore()?.allKv('tasks') ?? {}).length, 0)
  assert.equal(loadState().tasks, undefined)
})
