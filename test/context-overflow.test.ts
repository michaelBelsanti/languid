import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowOf } from '../src/custom-endpoints.ts'
import { clipToolContent, isContextOverflow, overflowWindow } from '../src/harness.ts'
import { readableModelError } from '../src/model-errors.ts'

const RAW = '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 79075 tokens > 65536 maximum"}}'

test('a Tinker model knows its own window, under the server setting', () => {
  assert.equal(windowOf('tinker://5f15:train:0/sampler_weights/void-neutral-v0-step447', 200_000), 65_536)
  assert.equal(windowOf('thinkingmachines/Inkling-2-Mini:peft:65536:free', 200_000), 65_536)
  assert.equal(windowOf('thinkingmachines/Inkling-2-Mini:peft:65536:free', 32_000), 32_000)
  assert.equal(windowOf('some-model', 200_000), 200_000)
})

test('a refusal for length is recognized, with the window it names', () => {
  assert.ok(isContextOverflow(RAW))
  assert.equal(overflowWindow(RAW), 65_536)
  assert.ok(isContextOverflow("This model's maximum context length is 131072 tokens"))
  assert.equal(overflowWindow("This model's maximum context length is 131072 tokens"), 131_072)
  assert.ok(!isContextOverflow('529 overloaded'))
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
