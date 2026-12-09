// ai.languid.model.complete and getCompletion: outside clients run a model through Languid, billed
// at the provider's list price plus 5%. asap runs on Together; balanced and flex on Sail Research,
// polled with getCompletion. Offline: a fake state, pi's faux provider standing in for Together,
// and a fake Sail fetch.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import { calculateCost, createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import { ownerUsage } from '../src/usage.ts'

// Answers match the published lexicons, chargedUsdMicros included.
const lex = new Lexicons(['ai.languid.model.complete', 'ai.languid.model.getCompletion'].map((n) => JSON.parse(fs.readFileSync(new URL(`../lexicons/${n}.json`, import.meta.url), 'utf8'))))

test('ai.languid.model.complete', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-infer-'))
  process.env.LANGUID_HOME = home
  const { createService } = await import('../src/server.ts')
  const me = 'did:plc:owner'
  const state: any = {
    owner: { did: me, handle: 'owner.test' },
    agents: {
      scout: { name: 'scout', owner: me, agent: { did: 'did:plc:scout', handle: 'scout.test' } },
      theirs: { name: 'theirs', owner: 'did:plc:someone', agent: { did: 'did:plc:theirs', handle: 'theirs.test' } },
    },
    runners: {},
    owners: { [me]: { handle: 'owner.test', createdAt: '', budgetUsd: 5, spentUsd: 0 } },
  }
  const id = 'deepseek-ai/Test-Flash'
  const faux = fauxProvider({
    provider: 'together',
    models: [
      { id, cost: { input: 0.2, output: 0.8, cacheRead: 0, cacheWrite: 0 } },
      { id: 'free/Model', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    ],
  })
  const models = createModels()
  models.setProvider(faux.provider)
  // The faux provider reports token counts with zero cost; price them from the catalog the way pi's
  // Together provider fills usage.cost, at a fixed count so the charge is easy to check.
  const priced = new Proxy(models, {
    get(target, prop) {
      if (prop !== 'streamSimple') return Reflect.get(target, prop, target)
      return (model: any, ctx: any, opts: any) => {
        seen.push(ctx)
        const s = target.streamSimple(model, ctx, opts)
        return {
          result: async () => {
            const m = await s.result()
            const usage = { ...m.usage, input: 2_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0, totalTokens: 3_000_000 }
            return { ...m, usage: { ...usage, cost: calculateCost(model, usage) } }
          },
        }
      }
    },
  })
  const seen: any[] = []
  const token = 'tok'
  const svc = createService({
    host: '127.0.0.1',
    port: 0,
    token,
    state: () => state,
    discord: false,
    wakeups: false,
    telemetry: false,
    models: async () => priced as any,
  })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const call = async (body: unknown, auth = token) => {
    const r = await fetch(`${url}/xrpc/ai.languid.model.complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: (await r.json()) as any }
  }
  const ok = { agent: 'scout', model: id, system: 'Be brief.', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'name a snail' }] }

  // Needs a bearer token.
  assert.equal((await call(ok, '')).status, 401)
  assert.equal((await call(ok, 'wrong')).status, 401)

  // Bad requests.
  const bad = async (body: unknown) => {
    const r = await call(body)
    assert.equal(r.status, 400, JSON.stringify(r.body))
    assert.equal(r.body.error, 'InvalidRequest')
  }
  await bad({ ...ok, agent: undefined })
  await bad({ ...ok, model: undefined })
  await bad({ ...ok, model: 'deepseek-ai/Nope' })
  await bad({ ...ok, model: 'free/Model' }) // no price
  await bad({ ...ok, messages: [] })
  await bad({ ...ok, messages: [{ role: 'system', content: 'x' }] })
  await bad({ ...ok, messages: [{ role: 'user', content: 5 }] })
  await bad({ ...ok, system: 5 })
  await bad({ ...ok, maxTokens: 0 })

  // Another owner's agent is not found.
  const theirs = await call({ ...ok, agent: 'theirs' })
  assert.deepEqual([theirs.status, theirs.body.error], [404, 'AgentNotFound'])

  // Success: the answer, a charge of cost plus 5%, and a usage entry under the agent.
  faux.setResponses([
    (ctx, _opts, _s, model) => {
      seen.push(ctx)
      return fauxAssistantMessage('Gary.')
    },
  ])
  const r = await call({ ...ok, model: `together/${id}`, maxTokens: 100 })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.text, 'Gary.')
  assert.equal(r.body.model, `together/${id}`)
  assert.equal(r.body.stopReason, 'stop')
  assert.equal(r.body.speed, 'asap')
  assert.deepEqual(r.body.usage, { inputTokens: 2_000_000, cachedTokens: 0, outputTokens: 1_000_000 })
  const cost = 2 * 0.2 + 1 * 0.8
  assert.ok(Math.abs(r.body.chargedUsd - cost * 1.05) < 1e-12)
  assert.equal(r.body.chargedUsdMicros, Math.round(r.body.chargedUsd * 1_000_000))
  lex.assertValidXrpcOutput('ai.languid.model.complete', r.body)
  assert.ok(Math.abs(state.owners[me].spentUsd - cost * 1.05) < 1e-12)
  assert.ok(Math.abs(state.owners[me].providerCostUsd - cost) < 1e-12)
  const recent = ownerUsage(state, me)!.recent[0]
  assert.equal(recent.agent, 'scout')
  assert.equal(recent.model, `together/${id}`)
  assert.ok(Math.abs(recent.cost - cost) < 1e-12)
  assert.equal(recent.input, 2_000_000)
  // The prompt went through as given, earlier answers as assistant turns.
  assert.equal(seen[0].systemPrompt, 'Be brief.')
  assert.deepEqual(seen[0].messages.map((m: any) => m.role), ['user', 'assistant', 'user'])
  assert.equal(seen[0].messages[1].content[0].text, 'hello')

  // A model error is a 502 that doesn't leak the provider's message.
  faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'secret upstream detail' })])
  const failed = await call(ok)
  assert.deepEqual([failed.status, failed.body.error], [502, 'InferenceFailed'])
  assert.ok(!JSON.stringify(failed.body).includes('secret'))

  // Out of credit.
  state.owners[me].spentUsd = 5
  const broke = await call(ok)
  assert.deepEqual([broke.status, broke.body.error], [402, 'BudgetExhausted'])
})

test('parseResponse reads text and usage from a Sail Responses object', async () => {
  const { parseResponse, sailCost } = await import('../src/sail.ts')
  const r = parseResponse({
    id: 'resp_1',
    status: 'completed',
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'hi ' }, { type: 'output_text', text: 'there' }] }],
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 100 },
  })
  assert.deepEqual(r, { status: 'completed', text: 'hi there', usage: { inputTokens: 1000, cachedTokens: 400, outputTokens: 100 } })
  // GLM-5.3 Flash at flex: $0.05 in, $0.01 cached, $0.18 out per million.
  assert.ok(Math.abs(sailCost('zai-org/GLM-5.3-Flash', 'flex', r.usage!) - (600 * 0.05 + 400 * 0.01 + 100 * 0.18) / 1e6) < 1e-15)
})

test('ai.languid.model.complete at balanced and flex runs on Sail', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-infer-sail-'))
  process.env.LANGUID_HOME = home
  const { createService } = await import('../src/server.ts')
  const { Sail } = await import('../src/sail.ts')
  const me = 'did:plc:owner'
  const state: any = {
    owner: { did: me, handle: 'owner.test' },
    agents: {
      scout: { name: 'scout', owner: me, agent: { did: 'did:plc:scout', handle: 'scout.test' } },
      theirs: { name: 'theirs', owner: 'did:plc:someone', agent: { did: 'did:plc:theirs', handle: 'theirs.test' } },
    },
    runners: {},
    owners: { [me]: { handle: 'owner.test', createdAt: '', budgetUsd: 5, spentUsd: 0 } },
  }
  const usage = { input_tokens: 2_000_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1_000_000 }
  const sent: { url: string; body: any; headers: any }[] = []
  let status = 'queued'
  let busy = false
  const fake = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    sent.push({ url, body, headers: init.headers })
    if (busy) return new Response(JSON.stringify({ error: { message: 'model_capacity_unavailable' } }), { status: 503 })
    if (init.method === 'POST') return new Response(JSON.stringify({ id: 'resp_bg', status: 'queued' }), { status: 202 })
    if (url.endsWith('/responses/resp_bg')) return new Response(JSON.stringify(status === 'completed' ? { id: 'resp_bg', status, output_text: 'slow answer', usage } : { id: 'resp_bg', status }), { status: 200 })
    return new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  const env: NodeJS.ProcessEnv = { SAIL_API_KEY: 'k' }
  const token = 'tok'
  const svc = createService({ host: '127.0.0.1', port: 0, token, state: () => state, discord: false, wakeups: false, telemetry: false, sail: new Sail(env, fake) })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const call = async (body: unknown, auth = token) => {
    const r = await fetch(`${url}/xrpc/ai.languid.model.complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: (await r.json()) as any }
  }
  const poll = async (id: string) => {
    const r = await fetch(`${url}/xrpc/ai.languid.model.getCompletion?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } })
    return { status: r.status, body: (await r.json()) as any }
  }
  const model = 'zai-org/GLM-5.3-Flash'
  const ok = { agent: 'scout', model, speed: 'flex', system: 'Be brief.', messages: [{ role: 'user', content: 'hi' }] }

  assert.equal((await call(ok, '')).status, 401)
  const bad = async (body: unknown) => {
    const r = await call(body)
    assert.equal(r.status, 400, JSON.stringify(r.body))
  }
  await bad({ ...ok, model: 'gpt-9' })
  await bad({ ...ok, speed: 'warp' })
  await bad({ ...ok, speed: 'balanced', model: 'Qwen/Qwen3.6-35B-A3B' }) // flex only
  await bad({ ...ok, messages: [] })
  await bad({ ...ok, maxTokens: 0 })
  assert.equal((await call({ ...ok, agent: 'theirs' })).status, 404)
  assert.equal(sent.length, 0)

  // flex: queued with an id; billed once, when it finishes.
  const slow = await call(ok)
  assert.equal(slow.status, 200, JSON.stringify(slow.body))
  assert.deepEqual([slow.body.status, slow.body.speed, slow.body.model], ['queued', 'flex', `sail/${model}`])
  assert.equal(sent.at(-1)!.url, 'https://api.sailresearch.com/v1/responses')
  assert.equal(sent.at(-1)!.body.instructions, 'Be brief.')
  assert.equal(sent.at(-1)!.body.background, true)
  assert.equal(sent.at(-1)!.body.metadata.completion_window, 'flex')
  const id = slow.body.id
  assert.ok(id && id !== 'resp_bg', "Sail's id stays on the host")
  assert.equal(state.completions[id].sail, 'resp_bg')
  assert.equal((await poll(id)).body.status, 'queued')
  assert.equal(state.owners[me].spentUsd, 0)
  status = 'completed'
  const done = await poll(id)
  assert.deepEqual([done.body.status, done.body.text], ['completed', 'slow answer'])
  const flexCost = 2 * 0.05 + 0.18
  assert.ok(Math.abs(done.body.chargedUsd - flexCost * 1.05) < 1e-12)
  assert.equal(done.body.chargedUsdMicros, Math.round(done.body.chargedUsd * 1_000_000))
  lex.assertValidXrpcOutput('ai.languid.model.getCompletion', done.body)
  assert.ok(Math.abs(state.owners[me].spentUsd - flexCost * 1.05) < 1e-12)
  assert.equal(ownerUsage(state, me)!.recent[0].model, `sail/${model}`)
  assert.equal(ownerUsage(state, me)!.recent[0].agent, 'scout')
  const again = await poll(id)
  assert.equal(again.body.text, 'slow answer')
  assert.ok(Math.abs(state.owners[me].spentUsd - flexCost * 1.05) < 1e-12, 'billed once')

  // balanced goes to Sail too.
  status = 'queued'
  const mid = await call({ ...ok, speed: 'balanced' })
  assert.equal(mid.body.status, 'queued')
  assert.equal(sent.at(-1)!.body.metadata.completion_window, 'balanced')

  // Someone else's id, or a made-up one.
  state.completions.x = { ...state.completions[id], owner: 'did:plc:someone' }
  assert.equal((await poll('x')).status, 404)
  assert.equal((await poll('nope')).status, 404)

  busy = true
  const b = await call(ok)
  assert.deepEqual([b.status, b.body.error], [503, 'ProviderBusy'])
  busy = false

  env.SAIL_API_KEY = ''
  const off = await call(ok)
  assert.deepEqual([off.status, off.body.error], [501, 'NotConfigured'])
  env.SAIL_API_KEY = 'k'

  state.owners[me].spentUsd = 5
  const broke = await call(ok)
  assert.deepEqual([broke.status, broke.body.error], [402, 'BudgetExhausted'])
})

test('deferred Sail jobs reserve credit, cap pending queue, survive TTL while unsettled, and reconcile in the background', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-infer-sail-reconcile-'))
  process.env.LANGUID_HOME = home
  const { createService } = await import('../src/server.ts')
  const { COMPLETION_TTL_MS, MAX_PENDING_COMPLETIONS, pruneCompletions, Sail } = await import('../src/sail.ts')
  const me = 'did:plc:owner'
  const state: any = {
    owner: { did: me, handle: 'owner.test' },
    agents: { scout: { name: 'scout', owner: me, agent: { did: 'did:plc:scout', handle: 'scout.test' } } },
    runners: {},
    owners: { [me]: { handle: 'owner.test', createdAt: '', budgetUsd: 0.01, spentUsd: 0 } },
  }
  let nextId = 1
  const statuses = new Map<string, { status: string; usage?: any; http?: number }>()
  const fake = (async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const id = `resp_${nextId++}`
      statuses.set(id, { status: 'queued' })
      return new Response(JSON.stringify({ id, status: 'queued' }), { status: 202 })
    }
    const id = url.slice(url.lastIndexOf('/') + 1)
    const entry = statuses.get(id)
    if (!entry || entry.http === 404) return new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404 })
    return new Response(JSON.stringify({ id, status: entry.status, output_text: 'done', ...(entry.usage ? { usage: entry.usage } : {}) }), { status: 200 })
  }) as unknown as typeof fetch
  const token = 'tok'
  const svc = createService({
    host: '127.0.0.1',
    port: 0,
    token,
    state: () => state,
    discord: false,
    wakeups: false,
    telemetry: false,
    sailReconcileMs: false,
    sail: new Sail({ SAIL_API_KEY: 'k' }, fake),
  })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const submit = async (extra: Record<string, unknown> = {}) => {
    const r = await fetch(`${url}/xrpc/ai.languid.model.complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ agent: 'scout', model: 'zai-org/GLM-5.3-Flash', speed: 'flex', messages: [{ role: 'user', content: 'hi' }], ...extra }),
    })
    return { status: r.status, body: (await r.json()) as any }
  }

  // With $0.01 budget, jobs reserving more than remaining credit are refused even while spentUsd is 0.
  const first = await submit({ maxTokens: 30_000 }) // reserves ~0.0057
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const second = await submit({ maxTokens: 30_000 }) // would push reserved over $0.01
  assert.deepEqual([second.status, second.body.error], [402, 'BudgetExhausted'])
  assert.equal(state.owners[me].spentUsd, 0)

  // Unsettled jobs survive pruneCompletions past COMPLETION_TTL_MS; settled ones are pruned.
  const future = Date.parse(state.completions[first.body.id].at) + COMPLETION_TTL_MS + 60_000
  pruneCompletions(state, future)
  assert.ok(state.completions[first.body.id], 'unsettled job kept past TTL')

  // Background reconciliation settles completed Sail jobs without client polling and frees reservation.
  statuses.set(state.completions[first.body.id].sail, {
    status: 'completed',
    usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 500 },
  })
  await svc.reconcileCompletions()
  assert.equal(state.completions[first.body.id].billed, true)
  assert.equal(state.completions[first.body.id].settled, 'billed')
  assert.equal(state.completions[first.body.id].reservedUsd, undefined)
  assert.ok(state.owners[me].spentUsd > 0)
  pruneCompletions(state, future)
  assert.equal(state.completions[first.body.id], undefined, 'settled job pruned past TTL')

  // Pending job cap stops unbounded queuing regardless of budget, and 404 expiry settles cleanly.
  state.owners[me].budgetUsd = 100
  const queuedIds: string[] = []
  for (let i = 0; i < MAX_PENDING_COMPLETIONS; i++) {
    const r = await submit({ maxTokens: 100 })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    queuedIds.push(r.body.id)
  }
  const capped = await submit({ maxTokens: 100 })
  assert.deepEqual([capped.status, capped.body.error], [429, 'RateLimitExceeded'])

  // Mark one queued job expired (404 at Sail) and verify reconciliation marks it expired and drops the cap count.
  statuses.set(state.completions[queuedIds[0]].sail, { status: 'queued', http: 404 })
  await svc.reconcileCompletions()
  assert.equal(state.completions[queuedIds[0]].settled, 'expired')
  assert.equal(state.completions[queuedIds[0]].billed, true)
  const afterExpire = await submit({ maxTokens: 100 })
  assert.equal(afterExpire.status, 200, JSON.stringify(afterExpire.body))
})
