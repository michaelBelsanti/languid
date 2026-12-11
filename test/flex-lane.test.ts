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
import { FLEX_GIVE_UP_MS, Sail } from '../src/sail.ts'
import { directLane, pickLane, priceCap, SERVED_BY } from '../src/step.ts'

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

test('the flex lane: background only, priced under the cap, and only for models Sail runs at flex', () => {
  const direct = directLane({ streamSimple: () => ({ result: async () => ({}) }) }, 0.05)
  const deps: FlexDeps = { agent: 'a', owner: 'did:plc:o', on: () => true, client: () => ({ sail: fakeSail().sail(), ownKey: false }), peek: () => ({}) as J, update: () => undefined, bill: async (_m, m) => m, log: () => undefined }
  const flex = flexLane(deps, direct, 0.05)
  assert.equal(pickLane([direct, flex], GLM, 0.05, 'now').id, 'direct', 'chat never waits')
  assert.equal(pickLane([direct, flex], GLM, 0.05, 'soon').id, 'sail-flex')
  const p = flexPrice(GLM, 0.05)!
  const cap = priceCap(GLM, 0.05)!
  assert.ok(p.input < cap.input && p.output < cap.output && p.cacheRead < cap.cacheRead)
  assert.equal(Math.round(p.input * 1000), 420, 'Sail flex $0.40 plus 5%')
  assert.equal(pickLane([direct, flex], { ...GLM, provider: 'openrouter' }, 0.05, 'soon').id, 'direct', 'not a Together model')
  assert.equal(pickLane([direct, flexLane({ ...deps, on: () => false }, direct, 0.05)], GLM, 0.05, 'soon').id, 'direct', 'the agent is set to Now')
  assert.equal(pickLane([direct, flexLane({ ...deps, client: () => undefined }, direct, 0.05)], GLM, 0.05, 'soon').id, 'direct', 'nobody runs it at flex for this owner')
})

test('a step Sail fails, loses or keeps past the limit runs on the model’s own provider', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-flex-'))
  try {
    const s = fakeSail()
    const store = disk(path.join(dir, 'state.json'))
    let clock = Date.parse('2026-12-11T00:00:00Z')
    let directCalls = 0
    const direct = directLane({ streamSimple: () => ({ result: async () => (directCalls++, { role: 'assistant', content: [{ type: 'text', text: 'direct' }], stopReason: 'stop', usage: {} }) }) }, 0.05)
    const lane = flexLane({ agent: 'a', owner: 'did:plc:o', on: () => true, client: () => ({ sail: s.sail(), ownKey: false }), ...store, bill: async (_m, m) => m, log: () => undefined, now: () => clock }, direct, 0.05)
    const context = { messages: [{ role: 'system', content: 'Be brief.', timestamp: 0 }, { role: 'user', content: 'hi', timestamp: 0 }] }
    const step = (thread: string) => lane.stream(GLM, context, { maxTokens: 64 }, { thread, latency: 'soon' }).result()

    // Failed at Sail.
    assert.equal((await step('t1')).stopReason, 'deferred')
    s.answer('resp_1', { status: 'failed', error: { message: 'boom' } })
    const failed = await step('t1')
    assert.equal(failed[SERVED_BY], 'direct')
    assert.equal(directCalls, 1)
    assert.deepEqual(store.peek().flexSteps, {}, 'the credit it held is released')

    // Still queued after an hour and a half.
    assert.equal((await step('t2')).stopReason, 'deferred')
    clock += FLEX_GIVE_UP_MS - 1000
    assert.equal((await step('t2')).stopReason, 'deferred', 'still within the limit')
    clock += 2000
    assert.equal((await step('t2'))[SERVED_BY], 'direct')
    assert.equal(directCalls, 2)

    // Sail refuses the request.
    const refusing = flexLane({ agent: 'a', owner: 'did:plc:o', on: () => true, client: () => ({ sail: { submit: async () => Promise.reject(new Error('503')), fetch: async () => ({}) }, ownKey: false }), ...store, bill: async (_m, m) => m, log: () => undefined }, direct, 0.05)
    assert.equal((await refusing.stream(GLM, context, {}, { thread: 't3', latency: 'soon' }).result())[SERVED_BY], 'direct')

    // The body carries the transcript and tools as Responses input.
    const body = responsesBody(GLM as never, 'zai-org/GLM-5.3', normalizeContext({ systemPrompt: 'Be brief.', tools: [{ name: 'memory', description: 'Memory', parameters: { type: 'object', properties: {} } as never }], messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }), 64)
    assert.equal((body.tools as J[])[0].name, 'memory')
    assert.match(JSON.stringify(body.input), /Be brief/)
    assert.match(JSON.stringify(body.input), /hi/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a Machine run on the flex lane survives a restart between submit and answer, and goes on through its tool calls', { skip: skipWithoutStack(up), timeout: 60_000 }, async (t) => {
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
    h.lanes = [direct, flexLane({ agent: entry.name, owner: 'did:plc:owner', on: () => true, client: () => ({ sail: s.sail(), ownKey: true }), ...disk(file), bill: async (_m, m, _o, ownKey) => (billed.push(ownKey ? m.usage.cost.total : -1), m), log: () => undefined }, direct, 0.05)]
    await h.load()
    return h
  }
  let h = await boot()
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
    on: () => true,
    client: () => ({ sail: s.sail(), ownKey: true }),
    // An owner with no credit at all: their own key still runs.
    peek: () => ({ owners: { 'did:plc:o': { budgetUsd: 0, spentUsd: 0 } }, flexSteps: {} }) as J,
    update: () => void posted++,
    bill: async (_m, m) => m,
    log: () => undefined,
  }
  const direct = directLane({ streamSimple: () => ({ result: async () => ({ stopReason: 'stop', content: [] }) }) }, 0.05)
  const lane = flexLane(deps, direct, 0)
  assert.equal(pickLane([direct, lane], sailGlm, 0.05, 'soon').id, 'sail-flex')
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
