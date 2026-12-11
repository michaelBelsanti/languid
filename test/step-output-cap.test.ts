import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advance, affordableTokens, DEFAULT_OUTPUT_TOKENS, type Lane, MAX_OUTPUT_TOKENS, outputCap } from '../src/step.ts'

test('a step never asks for a whole context window of output', () => {
  // OpenRouter's ~z-ai/glm-latest as pi-ai lists it: its "max output" is most of a 1M window.
  assert.equal(outputCap({ contextWindow: 1_048_576, maxTokens: 943_718 }), DEFAULT_OUTPUT_TOKENS)
  assert.equal(outputCap({ contextWindow: 163_840, maxTokens: 147_456 }), DEFAULT_OUTPUT_TOKENS)
  // A real output limit is kept, up to the ceiling.
  assert.equal(outputCap({ contextWindow: 1_000_000, maxTokens: 128_000 }), 128_000)
  assert.equal(outputCap({ contextWindow: 200_000, maxTokens: 64_000 }), 64_000)
  assert.equal(outputCap({ contextWindow: 32_768, maxTokens: 16_384 }), 16_384)
  assert.equal(outputCap({ contextWindow: 4_000_000, maxTokens: 1_000_000 }), MAX_OUTPUT_TOKENS)
  assert.equal(outputCap({}), DEFAULT_OUTPUT_TOKENS)
})

test('a 402 that says how much is affordable is read; anything else is not', () => {
  const msg = '402: {"message":"This request requires more credits, or fewer max_tokens. You requested up to 933710 tokens, but can only afford 69992. To increase, visit <url> and add more credits","code":402}'
  assert.equal(affordableTokens(msg), 69_992)
  assert.equal(affordableTokens(msg.replace('69992', '200')), undefined, 'too few to be worth it')
  assert.equal(affordableTokens('500: can only afford 5000'), undefined)
  assert.equal(affordableTokens(undefined), undefined)
})

const model = { provider: 'openrouter', id: '~z-ai/glm-latest', contextWindow: 1_048_576, maxTokens: 943_718, cost: { input: 0.07, output: 1.4 } }
const reply = (extra: Record<string, unknown>) => ({ role: 'assistant', content: [{ type: 'text', text: 'hi' }], stopReason: 'stop', ...extra })

function lane(answers: ((maxTokens: number) => unknown)[]): Lane & { asked: number[] } {
  const asked: number[] = []
  return {
    id: 'direct',
    asked,
    price: () => ({ input: 0.07, cacheRead: 0.07, output: 1.4 }),
    stream: (_m, _c, options) => {
      asked.push(options.maxTokens!)
      const answer = answers[asked.length - 1]!(options.maxTokens!)
      return { result: async () => answer }
    },
  }
}

test('a step asks for a capped output, and once more for what the balance covers after a 402', async () => {
  const refused = reply({ stopReason: 'error', errorMessage: '402: {"message":"You requested up to 32768 tokens, but can only afford 20000."}' })
  const l = lane([() => refused, () => reply({})])
  const out = await advance({ thread: 't', latency: 'now', model, context: { messages: [] } }, [l], 0.05)
  assert.deepEqual(l.asked, [DEFAULT_OUTPUT_TOKENS, 20_000])
  assert.equal(out.next, 'done')

  // A second refusal fails the step; there's no third try.
  const l2 = lane([() => refused, () => refused])
  await assert.rejects(advance({ thread: 't', latency: 'now', model, context: { messages: [] } }, [l2], 0.05), /can only afford/)
  assert.equal(l2.asked.length, 2)

  // A caller's own maxTokens is used as given.
  const l3 = lane([() => reply({})])
  await advance({ thread: 't', latency: 'now', model, context: { messages: [] }, maxTokens: 1024 }, [l3], 0.05)
  assert.deepEqual(l3.asked, [1024])
})
