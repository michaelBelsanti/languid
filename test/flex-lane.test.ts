// Flexible background steps (src/flex-lane.ts): a Machine run's step goes to Sail at flex and answers later. The run
// ends without a reply, the pointer survives a restart (kept on disk, nothing in memory), and a fresh harness takes
// the answer, runs its tool calls and goes on. Sail failing sends the step to the model's own provider. Chat never
// uses the lane. Real Spaces PDS for the run; Sail is a fake fetch.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, normalizeContext } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { flexLane, flexPrice, responsesBody, type FlexDeps } from '../src/flex-lane.ts'
import { Sail } from '../src/sail.ts'
import { directLane, pickLane, priceCap } from '../src/step.ts'
import { scaled } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

/** Sail's JSON and the state file, read loosely. */
type J = ReturnType<typeof JSON.parse>

const GLM = { provider: 'together', id: 'zai-org/GLM-5.3', api: 'openai-completions', cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 } }

/** Sail's Responses API, in memory: background calls by id, each answered when the test says. */
function fakeSail() {
  const calls = new Map<string, { body: J; key: string; answer?: J }>()
  const posts: { body: J; key: string }[] = []
  let n = 0
  const fetchImpl = (async (url: string, init: J) => {
    const u = new URL(url)
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } })
    if (init.method === 'POST' && u.pathname.endsWith('/responses')) {
      const key = init.headers['idempotency-key']
      const known = [...calls.entries()].find(([, c]) => c.key === key)
      if (known) return json(200, { id: known[0], status: 'queued' })
      const id = `resp_${++n}`
      const body = JSON.parse(init.body)
      calls.set(id, { body, key })
      posts.push({ body, key })
      return json(200, { id, status: 'queued' })
    }
    const id = decodeURIComponent(u.pathname.split('/').pop()!)
    const c = calls.get(id)
    if (!c) return json(404, { error: { message: 'no such response' } })
    return json(200, c.answer ?? { id, status: 'in_progress' })
  }) as unknown as typeof fetch
  return {
    sail: () => new Sail({ SAIL_API_KEY: 'test' }, fetchImpl),
    posts,
    answer(id: string, a: J) {
      calls.get(id)!.answer = { id, ...a }
    },
  }
}

/** The service's state as the lane sees it, kept in a file: a new `disk()` is a restarted process. */
function disk(file: string) {
  const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})
  return {
    peek: read,
    update: (fn: (s: J) => void) => {
      const s = read()
      fn(s)
      fs.writeFileSync(file, JSON.stringify(s))
    },
  }
}

test('the flex lane: Slow steps only, priced under the cap, and only for models Sail runs at flex', () => {
  const direct = directLane({ streamSimple: () => ({ result: async () => ({}) }) }, 0.05)
  const deps: FlexDeps = { agent: 'a', owner: 'did:plc:o', client: () => ({ sail: fakeSail().sail(), ownKey: false }), peek: () => ({}) as J, update: () => undefined, bill: async (_m, m) => m, log: () => undefined }
  const flex = flexLane(deps, direct, 0.05)
  assert.equal(pickLane([direct, flex], GLM, 0.05, 'now').id, 'direct', 'a Fast chat never waits')
  assert.equal(pickLane([direct, flex], GLM, 0.05, 'soon').id, 'direct', 'nor a Fast routine')
  assert.equal(pickLane([direct, flex], GLM, 0.05, 'whenever').id, 'sail-flex', 'a Slow turn waits for spare compute')
  const p = flexPrice(GLM, 0.05)!
  const cap = priceCap(GLM, 0.05)!
  assert.ok(p.input < cap.input && p.output < cap.output && p.cacheRead < cap.cacheRead)
  assert.equal(Math.round(p.input * 1000), 420, 'Sail flex $0.40 plus 5%')
  assert.equal(pickLane([direct, flex], { ...GLM, provider: 'openrouter' }, 0.05, 'whenever').id, 'direct', 'not a model Sail runs')
  assert.equal(pickLane([direct, flexLane({ ...deps, client: () => undefined }, direct, 0.05)], GLM, 0.05, 'whenever').id, 'direct', 'nobody runs it at flex for this owner')
})

test('a Slow step never turns Fast: it waits with no deadline, goes to Sail again when Sail fails, cancels or loses it, then fails uncharged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-flex-'))
  try {
    const s = fakeSail()
    const store = disk(path.join(dir, 'state.json'))
    let clock = Date.parse('2026-12-11T00:00:00Z')
    let directCalls = 0
    let billed = 0
    const direct = directLane({ streamSimple: () => ({ result: async () => (directCalls++, { role: 'assistant', content: [{ type: 'text', text: 'direct' }], stopReason: 'stop', usage: {} }) }) }, 0.05)
    const lane = flexLane({ agent: 'a', owner: 'did:plc:o', client: () => ({ sail: s.sail(), ownKey: false }), ...store, bill: async (_m, m) => (billed++, m), log: () => undefined, now: () => clock }, direct, 0.05)
    const context = { messages: [{ role: 'system', content: 'Be brief.', timestamp: 0 }, { role: 'user', content: 'hi', timestamp: 0 }] }
    const step = (thread: string) => lane.stream(GLM, context, { maxTokens: 64 }, { thread, latency: 'whenever' }).result()

    // Queued at Sail for a day: still waiting, never sent anywhere else.
    assert.equal((await step('t1')).stopReason, 'deferred')
    clock += 24 * 3600_000
    assert.equal((await step('t1')).stopReason, 'deferred')
    assert.equal(s.posts.length, 1)

    // Failed, cancelled, lost: each sends it to Sail again, under a new key.
    s.answer('resp_1', { status: 'failed', error: { message: 'boom' } })
    assert.equal((await step('t1')).stopReason, 'deferred')
    assert.equal(s.posts.length, 2)
    assert.notEqual(s.posts[1].key, s.posts[0].key, 'a new idempotency key for each try')
    s.answer('resp_2', { status: 'cancelled' })
    assert.equal((await step('t1')).stopReason, 'deferred')
    assert.equal(s.posts.length, 3)
    // The third try fails too: the reply fails, nothing is charged, and the step is gone.
    s.answer('resp_3', { status: 'failed' })
    const failed = await step('t1')
    assert.equal(failed.stopReason, 'error')
    assert.match(failed.errorMessage!, /slow reply didn't run: Sail failed it 3 times/)
    assert.doesNotMatch(failed.errorMessage!, /try again/i, 'not taken for a passing failure')
    assert.equal(s.posts.length, 3)
    assert.deepEqual(store.peek().flexSteps, {})
    assert.equal(billed, 0)

    // Sail refuses the request: a failed reply, not a Fast one.
    const refusing = flexLane({ agent: 'a', owner: 'did:plc:o', client: () => ({ sail: { submit: async () => Promise.reject(new Error('503')), fetch: async () => ({}) }, ownKey: false }), ...store, bill: async (_m, m) => m, log: () => undefined }, direct, 0.05)
    const refused = await refusing.stream(GLM, context, {}, { thread: 't3', latency: 'whenever' }).result()
    assert.equal(refused.stopReason, 'error')
    assert.equal(directCalls, 0, "the model's own provider is never asked")

    // The body carries the transcript and tools as Responses input.
    const body = responsesBody(GLM as never, 'zai-org/GLM-5.3', normalizeContext({ systemPrompt: 'Be brief.', tools: [{ name: 'memory', description: 'Memory', parameters: { type: 'object', properties: {} } as never }], messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }), 64)
    assert.equal((body.tools as J[])[0].name, 'memory')
    assert.match(JSON.stringify(body.input), /Be brief/)
    assert.match(JSON.stringify(body.input), /hi/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a Machine run on the flex lane survives a restart between submit and answer, and goes on through its tool calls', { skip: skipWithoutStack(up), timeout: scaled(60_000) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-flex-run-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { NSID } = await import('../src/records.ts')
  const { DEFAULT_POLICY } = await import('../src/policy.ts')
  const { MAX_STEPS, machinePolicy, permissionsFrom } = await import('../src/machines.ts')
  // The shipped path: a `sail` model on the owner's own Sail key.
  const faux = fauxProvider({ provider: 'sail', models: [{ id: GLM.id, cost: { input: 0.98, output: 3.08, cacheRead: 0.18, cacheWrite: 0 } }] })
  const model = faux.getModel()
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `fl${sfx}.test`)
  const entry = await createAgent(state, `f${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const s = fakeSail()
  const file = path.join(process.env.LANGUID_HOME!, 'flex-state.json')
  const billed: number[] = []
  /** A harness as the service makes one: a fresh process each time (new models, new Sail client, state read from disk). */
  const boot = async () => {
    const models = createModels()
    models.setProvider(faux.provider)
    const h = new Harness(state, entry, await agentSession(state, entry), models)
    const direct = directLane(models, 0.05)
    h.lanes = [direct, flexLane({ agent: entry.name, owner: 'did:plc:owner', client: () => ({ sail: s.sail(), ownKey: true }), ...disk(file), bill: async (_m, m, _o, ownKey) => (billed.push(ownKey ? m.usage.cost.total : -1), m), log: () => undefined }, direct, 0.05)]
    await h.load()
    return h
  }
  let h = await boot()
  // Slow (src/speed.ts): the agent's routines wait for spare compute.
  await h.setDefaultSpeed('slow')
  const thread = (await h.newThread('nightly')).rkey
  const machineUri = `at://${entry.agent.did}/${NSID.machine}/m${sfx}`
  await h.repo.put(NSID.wakeup, `w${sfx}`, { $type: NSID.wakeup, source: { uri: machineUri, cid: 'bafyreid27zk7lbis4zw5fz4podbvbs4fc5ivwji3dmrwa6zggnj4bnd57u' }, kind: 'machine', scheduledFor: '2026-12-11T00:00:00.000Z', prompt: 'Keep notes.', thread, createdAt: '2026-12-11T00:00:00.000Z' })
  const wakeup = (await h.repo.get(NSID.wakeup, `w${sfx}`))!
  h.remember([wakeup])
  const policy = machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true }) })
  const run = () => h.turn(thread).run({}, { machine: { wakeup, policy, maxSteps: MAX_STEPS } })
  const replies = () => h.liveMessages(thread).filter((m) => m.value.role === 'assistant')
  faux.setResponses([fauxAssistantMessage([fauxText('the model’s own provider was asked')])])

  // Submitted: the run ends with no reply, and the pointer is on disk.
  assert.equal(await run(), true)
  assert.equal(replies().length, 0, 'nothing is written while Sail works')
  assert.equal(s.posts.length, 1)
  assert.ok(s.posts[0].body.tools.some((x: J) => x.name === 'memory'), "the step's tools go with it")
  assert.equal(s.posts[0].body.max_output_tokens, 4096)
  const waiting = Object.values(disk(file).peek().flexSteps ?? {}) as J[]
  assert.equal(waiting.length, 1)
  assert.equal(waiting[0].thread, thread)
  assert.equal(waiting[0].reservedUsd, 0, 'no Languid credit is held on the owner’s own key')
  assert.equal(waiting[0].ownKey, true)

  // Asked again before Sail is done (a restart, a sweep): still waiting, nothing submitted twice.
  h = await boot()
  assert.equal(await run(), true)
  assert.equal(replies().length, 0)
  assert.equal(s.posts.length, 1)

  // Restart, then Sail answers with a tool call: the new process takes it, runs the call, and the next step goes to Sail.
  s.answer('resp_1', {
    status: 'completed',
    output: [{ type: 'function_call', call_id: 'call_a', name: 'memory', arguments: JSON.stringify({ call_intention: 'Read my notes', command: 'view', path: '/' }) }],
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 100 },
  })
  h = await boot()
  assert.equal(await run(), true)
  assert.equal(replies().length, 1, 'the answer is written as the step’s reply')
  assert.equal(replies()[0].value.stopReason, 'toolUse')
  const result = h.results.find((r) => r.value.thread === thread)
  assert.ok(result, 'its tool call ran and has a result')
  assert.equal(s.posts.length, 2, 'the next step went to Sail')
  assert.match(JSON.stringify(s.posts[1].body.input), /function_call_output/, 'with the tool result')
  assert.equal(billed.length, 1)
  assert.ok(Math.abs(billed[0] - (1000 * 0.4 + 100 * 1.8) / 1e6) < 1e-12, 'priced at Sail flex')
  assert.equal(replies()[0].value.costUsdMicros, 580)

  // The second answer finishes the run: the reply that calls nothing names the wakeup.
  s.answer('resp_2', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Noted, flexibly.' }] }], usage: { input_tokens: 1200, output_tokens: 10 } })
  h = await boot()
  assert.equal(await run(), true)
  const last = replies().at(-1)!
  assert.match(JSON.stringify(last.value.parts), /Noted, flexibly/)
  assert.equal(last.value.wakeup?.uri, wakeup.uri)
  assert.deepEqual(disk(file).peek().flexSteps, {}, 'nothing left waiting')
  assert.equal(faux.getPendingResponseCount(), 1, 'the model’s own provider was never asked')
})

test("Sail on the owner's own key: its models in pi, flexible at Sail's flex price, nothing held against credit", async () => {
  const { sailProviderEntry } = await import('../src/sail-models.ts')
  const { SailConnections } = await import('../src/sail.ts')
  const entry = sailProviderEntry() as J
  assert.equal(entry.api, 'openai-responses')
  const glm = entry.models.find((m: J) => m.id === 'zai-org/GLM-5.3')
  assert.equal(glm.thinkingLevelMap.off, null, 'GLM 5.3 always reasons: off is never sent as none')
  assert.equal(glm.thinkingLevelMap.low, 'low')
  const sailGlm = { provider: 'sail', id: 'zai-org/GLM-5.3', cost: glm.cost }
  const s = fakeSail()
  let posted = 0
  const deps: FlexDeps = {
    agent: 'a',
    owner: 'did:plc:o',
    client: () => ({ sail: s.sail(), ownKey: true }),
    // An owner with no credit at all: their own key still runs.
    peek: () => ({ owners: { 'did:plc:o': { budgetUsd: 0, spentUsd: 0 } }, flexSteps: {} }) as J,
    update: () => void posted++,
    bill: async (_m, m) => m,
    log: () => undefined,
  }
  const direct = directLane({ streamSimple: () => ({ result: async () => ({ stopReason: 'stop', content: [] }) }) }, 0.05)
  const lane = flexLane(deps, direct, 0)
  assert.equal(pickLane([direct, lane], sailGlm, 0.05, 'whenever').id, 'sail-flex')
  const r = await lane.stream(sailGlm, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, {}, { thread: 't', latency: 'soon' }).result()
  assert.equal(r.stopReason, 'deferred')
  assert.equal(s.posts[0].body.model, 'zai-org/GLM-5.3')
  assert.equal(posted, 1)
  // Keys are checked with Sail before they're kept.
  const keys = new SailConnections({ check: async () => 'ok' })
  assert.equal(keys.provider, 'sail')
})

test("a saved Sail key lists Sail's models on the owner's own runtime, which has no models.json", async (t) => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
  const { SailConnections } = await import('../src/sail.ts')
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sail-key-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  })
  // As chatgpt.ts makes an owner's runtime: built-in providers only.
  const owner = () => ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, authPath: path.join(dir, 'auth.json') })
  const keys = new SailConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  const first = await owner()
  assert.equal((await first.getAvailable('sail')).length, 0)
  await keys.save('alice', 'sk_' + 'a'.repeat(20), first)
  const listed = await first.getAvailable('sail')
  assert.ok(listed.some((m) => m.id === 'zai-org/GLM-5.3'), 'listed once the key is saved')
  assert.equal(listed[0].api, 'openai-responses')
  // After a restart: the stored key applied to a new runtime lists them too.
  const again = await owner()
  await keys.apply('alice', again)
  assert.equal((await again.getAvailable('sail')).length, listed.length)
  // Nobody else's runtime gets them.
  const other = await owner()
  await keys.apply('bob', other)
  assert.equal((await other.getAvailable('sail')).length, 0)
})

test('a Slow chat turn waits at Sail, writes nothing, and a restarted harness answers the same message', { skip: skipWithoutStack(up), timeout: scaled(60_000) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-slow-chat-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider({ provider: 'sail', models: [{ id: GLM.id, cost: { input: 0.98, output: 3.08, cacheRead: 0.18, cacheWrite: 0 } }] })
  const model = faux.getModel()
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `sc${sfx}.test`)
  const entry = await createAgent(state, `s${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const s = fakeSail()
  const file = path.join(process.env.LANGUID_HOME!, 'flex-state.json')
  const boot = async () => {
    const models = createModels()
    models.setProvider(faux.provider)
    const h = new Harness(state, entry, await agentSession(state, entry), models)
    const direct = directLane(models, 0.05)
    h.lanes = [direct, flexLane({ agent: entry.name, owner: 'did:plc:owner', client: () => ({ sail: s.sail(), ownKey: true }), ...disk(file), bill: async (_m, m) => m, log: () => undefined }, direct, 0.05)]
    await h.load()
    return h
  }
  let h = await boot()
  const thread = (await h.newThread('slow chat')).rkey
  // Picked in the chat: this thread's model, on Slow.
  await h.setThreadModel(thread, { provider: model.provider, id: model.id, speed: 'slow' })
  assert.equal(h.speed(thread), 'slow')
  assert.equal(h.defaultSpeed(), 'fast', 'the thread picks its own speed; the agent stays Fast')
  faux.setResponses([fauxAssistantMessage([fauxText('the model’s own provider was asked')])])
  const replies = () => h.liveMessages(thread).filter((m) => m.value.role === 'assistant')

  await h.prompt(thread, 'Summarize the week.')
  assert.equal(h.turn(thread).deferred, true)
  assert.equal(replies().length, 0, 'nothing is written while Sail works')
  assert.equal(h.pending(thread), true, 'the message is still unanswered')
  assert.equal(s.posts.length, 1)
  assert.match(JSON.stringify(s.posts[0].body.input), /Summarize the week/)

  // A restart, then Sail answers: the same message is answered, once.
  s.answer('resp_1', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'A quiet week.' }] }], usage: { input_tokens: 500, output_tokens: 5 } })
  h = await boot()
  assert.equal(await h.turn(thread).run(), true)
  assert.equal(h.turn(thread).deferred, false)
  assert.equal(replies().length, 1)
  assert.match(JSON.stringify(replies()[0].value.parts), /A quiet week/)
  assert.equal(h.pending(thread), false)
  assert.equal(s.posts.length, 1, 'never submitted twice')
  assert.equal(faux.getPendingResponseCount(), 1, 'the model’s own provider was never asked')

  // Fast again: the next message runs now, on the model's own provider.
  await h.setThreadModel(thread, { provider: model.provider, id: model.id, speed: 'fast' })
  await h.prompt(thread, 'And now?')
  assert.match(JSON.stringify(replies().at(-1)!.value.parts), /own provider was asked/)
})

test('the picker: a Speed row with what to expect, Slow narrowing the list to models that run slow at their slow price', async () => {
  const { modelPickerHtml } = await import('../src/web.ts')
  const { SPEEDS_SHOWN, latencyOf } = await import('../src/speed.ts')
  const models = [
    { provider: 'languid', id: 'inkling-2-small', name: 'Inkling 2 Small', cost: { input: 0.315, output: 1.05 } },
    { provider: 'sail', id: 'zai-org/GLM-5.3', name: 'GLM 5.3', cost: { input: 0.98, output: 3.08 }, slow: { input: 0.42, output: 1.89 }, slowOnly: true },
  ]
  const fast = modelPickerHtml({ models, model: 'languid/inkling-2-small', houseModels: ['languid/inkling-2-small', 'sail/zai-org/GLM-5.3'], speed: 'fast' }, '/agents/a')
  assert.match(fast.menu, /class="menu-speed"/)
  assert.match(fast.menu, /data-speed="fast"[^>]*>Fast<\/button>/)
  assert.match(fast.menu, /data-speed="slow"[^>]*>Slow<\/button>/)
  assert.match(fast.menu, /<span class="lab"><span>Speed<\/span><span class="speed-expect">Starts now<\/span><\/span><span class="k-seg sm speeds"/)
  assert.match(fast.menu, new RegExp(`title="${SPEEDS_SHOWN.slow.expect}"`))
  assert.match(fast.menu, /data-slow="\$0\.42 \/ \$1\.89" data-fast="\$0\.98 \/ \$3\.08" data-slow-only/)
  assert.match(fast.pill, /class="pill-note speed-note" hidden>Slow</)
  const slow = modelPickerHtml({ models, model: 'sail/zai-org/GLM-5.3', houseModels: ['sail/zai-org/GLM-5.3'], speed: 'slow' }, '/agents/a')
  assert.match(slow.pill, /GLM 5\.3<\/span>.*class="pill-note speed-note">Slow</s)
  assert.match(slow.menu, /hidden data-speed="slow">/)
  assert.match(slow.menu, /<span class="speed-expect">Starts within an hour<\/span>/)
  // No model that runs slow: no Speed row.
  const none = modelPickerHtml({ models: [models[0]], model: 'languid/inkling-2-small', houseModels: [], speed: 'fast' }, '/agents/a')
  assert.doesNotMatch(none.menu, /menu-speed/)
  assert.deepEqual([latencyOf('slow', true), latencyOf('fast', true), latencyOf('fast', false)], ['whenever', 'now', 'soon'])
})

test('Slow stays on models that can run slow: a model that can’t takes the saved speed to Fast', { skip: skipWithoutStack(up), timeout: scaled(60_000) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-slow-only-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const faux = fauxProvider({ provider: 'sail', models: [{ id: GLM.id, cost: { input: 0.98, output: 3.08, cacheRead: 0.18, cacheWrite: 0 } }, { id: 'other', cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] })
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `so${sfx}.test`)
  const entry = await createAgent(state, `o${sfx}`, { model: { provider: 'sail', model: GLM.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const models = createModels()
  models.setProvider(faux.provider)
  const h = new Harness(state, entry, await agentSession(state, entry), models)
  h.canRunSlow = (m) => m.id === GLM.id
  await h.load()
  await h.setDefaultSpeed('slow')
  assert.equal(h.defaultSpeed(), 'slow')
  await h.setModel('sail', 'other')
  assert.equal(h.defaultSpeed(), 'fast', 'the agent moved to a model that can’t run slow: Fast, said so')
  await h.setDefaultSpeed('slow')
  assert.equal(h.defaultSpeed(), 'fast', 'and Slow can’t be set on it')
  const thread = (await h.newThread('t')).rkey
  await h.setThreadModel(thread, { provider: 'sail', id: 'other', speed: 'slow' })
  assert.equal(h.speed(thread), 'fast')
  await h.setThreadModel(thread, { provider: 'sail', id: GLM.id, speed: 'slow' })
  assert.equal(h.speed(thread), 'slow')
})
