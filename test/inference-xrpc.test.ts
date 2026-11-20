// ai.languid.model.complete: outside clients run a model on Together through Languid, billed at
// Together's list price plus 5%. Offline: a fake state and pi's faux provider standing in for Together.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { calculateCost, createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'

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
  assert.deepEqual(r.body.usage, { inputTokens: 2_000_000, cachedTokens: 0, outputTokens: 1_000_000 })
  const cost = 2 * 0.2 + 1 * 0.8
  assert.ok(Math.abs(r.body.chargedUsd - cost * 1.05) < 1e-12)
  assert.ok(Math.abs(state.owners[me].spentUsd - cost * 1.05) < 1e-12)
  assert.ok(Math.abs(state.owners[me].providerCostUsd - cost) < 1e-12)
  const recent = state.usage[me].recent[0]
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
