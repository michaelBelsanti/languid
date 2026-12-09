// The house GLM 5.4: `languid/glm-5.4`, served by Modal's per-token Model API as `modal/zai-org/GLM-5.4`
// (src/model-aliases.ts, src/models.ts modalProvider and languidModels).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { test } from 'node:test'
import { getSupportedThinkingLevels, type AssistantMessage } from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { canonicalModelId, houseModelId } from '../src/model-aliases.ts'
import { EXTRA_MODELS, GLM, INKLING, languidModels, mergedModelsPath, modalProvider } from '../src/models.ts'
import { managedPrice, onLanguidKeys } from '../src/owners.ts'

const ENV = { LANGUID_MODAL_GLM_URL: 'http://127.0.0.1:1/v1', MODAL_INFERENCE_API_KEY: 'wk-1.ws-2' }

async function runtime(env: NodeJS.ProcessEnv) {
  const file = mergedModelsPath(EXTRA_MODELS, '/nonexistent/models.json', env)!
  try {
    return languidModels(await ModelRuntime.create({ modelsPath: file }))
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  }
}

test('GLM 5.4 is languid/glm-5.4, found by its Modal id too, and a house model on Languid keys', () => {
  assert.equal(GLM, 'languid/glm-5.4')
  assert.equal(canonicalModelId('modal/zai-org/GLM-5.4'), GLM)
  assert.equal(houseModelId({ provider: 'modal', id: 'zai-org/GLM-5.4' }), GLM)
  assert.equal(houseModelId({ provider: 'languid', id: 'glm-5.4' }), GLM)
  assert.equal(houseModelId({ provider: 'languid', id: 'inkling-2-small' }), INKLING)
  assert.equal(houseModelId({ provider: 'xai', id: 'grok' }), undefined)
  assert.equal(onLanguidKeys({ provider: 'languid', id: 'glm-5.4' }, [INKLING, GLM]), true)
  assert.equal(onLanguidKeys({ provider: 'languid', id: 'glm-5.4' }, [INKLING]), false)
})

test('the modal provider is there only with both the URL and the key, and never holds the key itself', () => {
  assert.equal(modalProvider({}), undefined)
  assert.equal(modalProvider({ LANGUID_MODAL_GLM_URL: 'http://x/v1' }), undefined)
  assert.equal(modalProvider({ MODAL_INFERENCE_API_KEY: 'k' }), undefined)
  const p = modalProvider(ENV)!
  assert.equal(p.name, 'modal')
  assert.equal(p.provider.apiKey, '$MODAL_INFERENCE_API_KEY')
  assert.ok(!JSON.stringify(p).includes('wk-1.ws-2'))
})

test('GLM 5.4 is listed as languid, priced at Modal rate, and always reasons', async () => {
  const models = await runtime(ENV)
  const m = models.getModel('languid' as never, 'glm-5.4')!
  assert.ok(m)
  assert.equal(`${m.provider}/${m.id}`, GLM)
  assert.equal(m.name, 'GLM 5.4')
  assert.deepEqual(m.cost, { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 })
  assert.equal(`${models.getModel('modal' as never, 'zai-org/GLM-5.4')!.provider}`, 'languid')
  // No Off or Minimal: GLM 5.4 can't turn reasoning off.
  assert.deepEqual(getSupportedThinkingLevels(m), ['low', 'medium', 'high'])
  const languid = models.getModels('languid' as never).map((x) => x.id).sort()
  assert.deepEqual(languid, ['glm-5.4', 'inkling-2-small'])
  assert.ok(!models.getModels().some((x) => x.provider === 'modal'))
  // Without the endpoint there's no GLM, and Inkling is unchanged.
  const without = await runtime({})
  assert.equal(without.getModel('languid' as never, 'glm-5.4'), undefined)
  assert.ok(without.getModel('languid' as never, 'inkling-2-small'))
})

test('a call to GLM goes to Modal as zai-org/GLM-5.4 with Z.ai sampling, and cached tokens bill at the cached rate', async () => {
  let body: Record<string, unknown> | undefined
  let auth: string | undefined
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      body = JSON.parse(raw)
      auth = req.headers.authorization
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`)
      chunk({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'zai-org/GLM-5.4', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
      chunk({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'zai-org/GLM-5.4', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000, total_tokens: 1_100_000, prompt_tokens_details: { cached_tokens: 800_000 } } })
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  const saved = process.env.MODAL_INFERENCE_API_KEY
  process.env.MODAL_INFERENCE_API_KEY = 'wk-test.ws-test'
  try {
    const models = await runtime({ ...ENV, LANGUID_MODAL_GLM_URL: url })
    const m = models.getModel('languid' as never, 'glm-5.4')!
    const out = (await models.completeSimple(m, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] } as never, { reasoning: 'high' } as never)) as AssistantMessage
    assert.equal(out.stopReason, 'stop', out.errorMessage ?? '')
    assert.equal(body?.model, 'zai-org/GLM-5.4')
    assert.equal(body?.temperature, 1)
    assert.equal(body?.top_p, 0.95)
    assert.equal(body?.reasoning_effort, undefined)
    assert.equal(auth, 'Bearer wk-test.ws-test')
    assert.equal(`${out.provider}/${out.model}`, GLM)
    // 200k uncached in at $1.40, 800k cached at $0.26, 100k out at $4.40 per million.
    assert.equal(out.usage.input, 200_000)
    assert.equal(out.usage.cacheRead, 800_000)
    const want = 0.2 * 1.4 + 0.8 * 0.26 + 0.1 * 4.4
    assert.ok(Math.abs(out.usage.cost.total - want) < 1e-9, `${out.usage.cost.total} != ${want}`)
    assert.ok(Math.abs(managedPrice(out.usage.cost.total) - want * 1.05) < 1e-9)
  } finally {
    if (saved === undefined) delete process.env.MODAL_INFERENCE_API_KEY
    else process.env.MODAL_INFERENCE_API_KEY = saved
    server.close()
  }
})
