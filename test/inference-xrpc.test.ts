// ai.languid.model.complete and getCompletion: outside clients run a model on Sail through Languid,
// billed at Sail's list price for the speed plus 5%. Offline: a fake state and a fake Sail.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('parseResponse reads text and usage from a Responses object', async () => {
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

test('ai.languid.model.complete', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-infer-'))
  process.env.LANGUID_HOME = home
  const { createService } = await import('../src/server.ts')
  const { Sail, sailCost } = await import('../src/sail.ts')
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
    if (init.method === 'POST') {
      if (body.background) return new Response(JSON.stringify({ id: 'resp_bg', status: 'queued' }), { status: 202 })
      return new Response(JSON.stringify({ id: 'resp_now', status: 'completed', output_text: 'fast answer', usage }), { status: 200 })
    }
    if (url.endsWith('/responses/resp_bg')) return new Response(JSON.stringify(status === 'completed' ? { id: 'resp_bg', status, output_text: 'slow answer', usage } : { id: 'resp_bg', status }), { status: 200 })
    return new Response('{}', { status: 404 })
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
    sail: new Sail({ SAIL_API_KEY: 'k' }, fake),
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
  const poll = async (id: string) => {
    const r = await fetch(`${url}/xrpc/ai.languid.model.getCompletion?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } })
    return { status: r.status, body: (await r.json()) as any }
  }
  const model = 'zai-org/GLM-5.3-Flash'
  const ok = { agent: 'scout', model, system: 'Be brief.', messages: [{ role: 'user', content: 'hi' }] }

  assert.equal((await call(ok, '')).status, 401)
  const bad = async (body: unknown) => {
    const r = await call(body)
    assert.equal(r.status, 400, JSON.stringify(r.body))
  }
  await bad({ ...ok, model: 'gpt-9' })
  await bad({ ...ok, speed: 'warp' })
  await bad({ ...ok, model: 'Qwen/Qwen3.6-35B-A3B' }) // flex only
  await bad({ ...ok, messages: [] })
  await bad({ ...ok, messages: [{ role: 'system', content: 'x' }] })
  await bad({ ...ok, maxTokens: 0 })
  assert.equal((await call({ ...ok, agent: 'theirs' })).status, 404)
  assert.equal(sent.length, 0)

  // asap: the answer in the call, charged at the asap price plus 5%.
  const fast = await call(ok)
  assert.equal(fast.status, 200, JSON.stringify(fast.body))
  assert.equal(fast.body.text, 'fast answer')
  assert.equal(fast.body.status, 'completed')
  const asapCost = sailCost(model, 'asap', { inputTokens: 2_000_000, cachedTokens: 0, outputTokens: 1_000_000 })
  assert.ok(Math.abs(asapCost - (2 * 0.11 + 0.35)) < 1e-12)
  assert.ok(Math.abs(state.owners[me].spentUsd - asapCost * 1.05) < 1e-12)
  assert.ok(Math.abs(fast.body.chargedUsd - asapCost * 1.05) < 1e-12)
  assert.equal(state.usage[me].recent[0].model, `sail/${model}`)
  assert.equal(state.usage[me].recent[0].agent, 'scout')
  assert.equal(sent[0].url, 'https://api.sailresearch.com/v1/responses')
  assert.equal(sent[0].body.instructions, 'Be brief.')
  assert.equal(sent[0].body.metadata.completion_window, 'asap')
  assert.equal(sent[0].body.background, undefined)

  // flex: queued with an id; billed once, when it finishes.
  const slow = await call({ ...ok, speed: 'flex' })
  assert.equal(slow.status, 200)
  assert.equal(slow.body.status, 'queued')
  assert.equal(sent.at(-1)!.body.background, true)
  assert.equal(sent.at(-1)!.body.metadata.completion_window, 'flex')
  const id = slow.body.id
  assert.ok(id && id !== 'resp_bg', "Sail's id stays on the host")
  assert.equal(state.completions[id].sail, 'resp_bg')
  const before = state.owners[me].spentUsd
  assert.equal((await poll(id)).body.status, 'queued')
  assert.equal(state.owners[me].spentUsd, before)
  status = 'completed'
  const done = await poll(id)
  assert.deepEqual([done.body.status, done.body.text], ['completed', 'slow answer'])
  const flexCost = 2 * 0.05 + 0.18
  assert.ok(Math.abs(state.owners[me].spentUsd - before - flexCost * 1.05) < 1e-12)
  const again = await poll(id)
  assert.equal(again.body.text, 'slow answer')
  assert.ok(Math.abs(state.owners[me].spentUsd - before - flexCost * 1.05) < 1e-12, 'billed once')

  // Someone else's id, or a made-up one.
  state.completions.x = { ...state.completions[id], owner: 'did:plc:someone' }
  assert.equal((await poll('x')).status, 404)
  assert.equal((await poll('nope')).status, 404)

  busy = true
  const b = await call(ok)
  assert.deepEqual([b.status, b.body.error], [503, 'ProviderBusy'])
  busy = false

  state.owners[me].spentUsd = 5
  const broke = await call(ok)
  assert.deepEqual([broke.status, broke.body.error], [402, 'BudgetExhausted'])
})
