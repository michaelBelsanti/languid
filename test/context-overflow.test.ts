import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listedWindow, modelWindow } from '../src/custom-endpoints.ts'
import { forgetWindows, learnWindow, windowOf } from '../src/model-windows.ts'
import { clipToolContent, isContextOverflow, overflowWindow } from '../src/harness.ts'
import { readableModelError } from '../src/model-errors.ts'

const RAW = '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 79075 tokens > 65536 maximum"}}'

test('a model\'s window: listed, else named by its id, never over the server setting', () => {
  assert.equal(modelWindow({ id: 'tinker://5f15:train:0/sampler_weights/void-neutral-v0-step447', name: '' }, 200_000), 200_000)
  assert.equal(modelWindow({ id: 'tinker://5f15:train:0/sampler_weights/void-neutral-v0-step447', name: '', contextWindow: 65_536 }, 200_000), 65_536)
  assert.equal(modelWindow({ id: 'tinker://x/sampler_weights/big', name: '', contextWindow: 131_072 }, 200_000), 131_072)
  assert.equal(modelWindow({ id: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', name: '' }, 200_000), 65_536)
  assert.equal(modelWindow({ id: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', name: '' }, 32_000), 32_000)
  assert.equal(modelWindow({ id: 'some-model', name: '' }, 200_000), 200_000)
  assert.equal(listedWindow({ id: 'a', max_model_len: 32_768 }), 32_768)
  assert.equal(listedWindow({ id: 'a', context_length: 1_000_000 }), 1_000_000)
  assert.equal(listedWindow({ id: 'tinker://a', base_model: 'thinkingmachines/Inkling-2-Mini:peft:65536:free' }), 65_536)
  assert.equal(listedWindow({ id: 'tinker://b', base_model: 'thinkingmachines/Inkling-2:peft:262144' }), 262_144)
  assert.equal(listedWindow({ id: 'a' }), undefined)
})

test('a refusal teaches the window, which only shrinks', () => {
  forgetWindows()
  const m = { provider: 'custom-1', id: 'x', contextWindow: 200_000 }
  assert.equal(windowOf(m), 200_000)
  learnWindow('custom-1', 'x', 65_536)
  assert.equal(windowOf(m), 65_536)
  learnWindow('custom-1', 'x', 131_072)
  assert.equal(windowOf(m), 65_536)
  assert.equal(windowOf({ provider: 'p', id: 'y' }), 128_000)
  forgetWindows()
})

test('a refusal for length is recognized, with the window it names', () => {
  assert.ok(isContextOverflow(RAW))
  assert.equal(overflowWindow(RAW), 65_536)
  assert.ok(isContextOverflow("This model's maximum context length is 131072 tokens"))
  assert.equal(overflowWindow("This model's maximum context length is 131072 tokens"), 131_072)
  assert.ok(!isContextOverflow('529 overloaded'))
  const shapes: [string, number | undefined][] = [
    ["This model's maximum context length is 32768 tokens. However, you requested 40000 tokens", 32_768],
    ['{"error":{"code":"context_length_exceeded","message":"Input tokens exceed the configured limit of 272000 tokens."}}', 272_000],
    ['The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).', 1_048_576],
    ['Prompt contains 140000 tokens and 0 draft tokens, too large for model with 131072 maximum context length', 131_072],
    ['Input is too long for requested model.', undefined],
    ['the request exceeds the available context size (8192 tokens), try increasing it', 8192],
  ]
  for (const [text, n] of shapes) {
    assert.ok(isContextOverflow(text), text)
    assert.equal(overflowWindow(text), n, text)
  }
})

test('the chat shows the error in words', () => {
  assert.equal(readableModelError(RAW), 'This conversation is too long for the model: 79,075 tokens, and it takes at most 65,536.')
  assert.equal(readableModelError('500 {"error":{"message":"boom"}}'), 'boom')
  assert.equal(readableModelError('fetch failed'), 'fetch failed')
})

test('a tool result is cut to a tenth of the window', () => {
  const [c] = clipToolContent([{ type: 'text', text: 'x'.repeat(100_000) }], 65_536)
  assert.ok(c.text.length < 27_000 && c.text.includes('more characters cut'))
  assert.equal(clipToolContent([{ type: 'text', text: 'short' }], 65_536)[0].text, 'short')
})

test('Tinker lists its checkpoints, with base models, on its OpenAI path', async () => {
  const { listModels } = await import('../src/custom-endpoints.ts')
  const asked: string[] = []
  const f = async (url: string | URL | Request) => {
    asked.push(String(url))
    if (String(url).includes('/oai/api/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'tinker://a/sampler_weights/v1', base_model: 'thinkingmachines/Inkling-2-Mini:peft:65536:free' }, { id: 'tinker://b/sampler_weights/big', base_model: 'thinkingmachines/Inkling-2:peft:1048576' }] }))
    return new Response('{"detail":"Not Found"}', { status: 404 })
  }
  const got = await listModels('https://tinker.example/services/tinker-prod/anthropic/api', 'x-api-key', 'k', f as typeof fetch)
  assert.deepEqual(got?.map((m) => m.contextWindow), [65_536, 1_048_576])
  assert.ok(asked[0].includes('/oai/api/v1/models'))
})
