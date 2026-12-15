// src/step.ts's pure parts, over random lanes and models: which lane a step takes, and how much output it asks for.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fc from 'fast-check'
import { MAX_OUTPUT_TOKENS, outputCap, pickLane, priceCap, type Lane, type Price } from '../src/step.ts'

const RUNS = Number(process.env.LANGUID_PROPERTY_RUNS) || 200
const money = fc.double({ min: 0, max: 30, noNaN: true })
const price = fc.record({ input: money, cacheRead: money, output: money })
const lane = fc.record({ id: fc.string({ minLength: 1, maxLength: 4 }), price: fc.option(price, { nil: undefined }), background: fc.boolean() })
const model = fc.record({ provider: fc.constant('p'), id: fc.constant('m'), cost: fc.option(fc.record({ input: money, output: money, cacheRead: fc.option(money, { nil: undefined }) }), { nil: undefined }) })
const weight = (p: Price) => p.input * 0.3 + p.cacheRead * 0.6 + p.output * 0.1
const within = (p: Price, cap: Price) => p.input <= cap.input + 1e-9 && p.cacheRead <= cap.cacheRead + 1e-9 && p.output <= cap.output + 1e-9

test('a step takes the cheapest lane within the price cap, never a background lane unless it can wait, and fails only when none serves', () => {
  fc.assert(
    fc.property(fc.array(lane, { maxLength: 6 }), model, fc.double({ min: 0, max: 1, noNaN: true }), fc.constantFrom('now', 'soon', 'whenever'), (specs, m, markup, latency) => {
      const lanes: Lane[] = specs.map((s, i) => ({ id: `${i}:${s.id}`, background: s.background, price: () => s.price, stream: () => ({ result: async () => undefined }) }))
      const cap = priceCap(m, markup)
      const eligible = lanes.filter((l, i) => (!l.background || latency === 'whenever') && specs[i].price && (!cap || within(specs[i].price!, cap)))
      if (!eligible.length) {
        assert.throws(() => pickLane(lanes, m, markup, latency as 'now'), /no lane serves/)
        return
      }
      const got = pickLane(lanes, m, markup, latency as 'now')
      assert.ok(eligible.includes(got), 'an eligible lane')
      if (!cap) assert.equal(got, eligible[0], 'an unpriced model takes the first lane that serves it')
      else assert.ok(eligible.every((l) => weight(l.price(m)!) >= weight(got.price(m)!) - 1e-12), 'the cheapest eligible lane')
    }),
    { numRuns: RUNS },
  )
})

test('a step never asks for more output than the cap, or than half a context window it was mistaken for', () => {
  fc.assert(
    fc.property(fc.option(fc.integer({ min: -10, max: 2_000_000 }), { nil: undefined }), fc.option(fc.integer({ min: 1, max: 2_000_000 }), { nil: undefined }), (maxTokens, contextWindow) => {
      const n = outputCap({ maxTokens, contextWindow })
      assert.ok(n >= 1 && n <= MAX_OUTPUT_TOKENS)
      if (maxTokens && maxTokens > 0 && maxTokens <= 32_768) assert.equal(n, maxTokens, "a model's own small limit is kept")
      if (contextWindow && maxTokens && maxTokens >= contextWindow / 2 && maxTokens > 32_768) assert.equal(n, 32_768, 'a limit that is really the window falls back to the default')
    }),
    { numRuns: RUNS },
  )
})
