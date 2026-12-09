// Using a checkpoint for its agent (src/train-promote.ts): the holdout gate decides, the agent switches only on a pass.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTinkerServer, promote, promotes, type PromoteDeps } from '../src/train-promote.ts'
import { promotionLine } from '../src/training-page.ts'
import type { Promotion } from '../src/training.ts'

const results = (passed: number, failed: number) => [...Array(passed).fill({ value: { passed: true } }), ...Array(failed).fill({ value: { passed: false } })]

function deps(candidate: [number, number], current: [number, number], o: Partial<PromoteDeps> = {}) {
  const recorded: Promotion[] = []
  const switched: string[] = []
  const gated: string[] = []
  const d: PromoteDeps = {
    provider: async () => 'custom-abc',
    currentModel: async () => 'together/inkling',
    gate: async (model) => {
      gated.push(model)
      const [p, f] = model.startsWith('custom-abc/') ? candidate : current
      return { uri: `at://run/${gated.length}`, status: 'completed', results: results(p, f) }
    },
    setModel: async (provider, model) => void switched.push(`${provider}/${model}`),
    record: async (p) => void recorded.push(p),
    now: () => '2026-12-09T00:00:00.000Z',
    ...o,
  }
  return { d, recorded, switched, gated }
}

const sampler = 'tinker://a:train:0/sampler_weights/void-v1-step50'

test('a checkpoint that does at least as well is used; the gate runs both models', async () => {
  const { d, recorded, switched, gated } = deps([9, 1], [9, 1])
  const p = await promote(sampler, d)
  assert.equal(p.status, 'used')
  assert.deepEqual(gated, ['together/inkling', `custom-abc/${sampler}`])
  assert.deepEqual(switched, [`custom-abc/${sampler}`])
  assert.equal(recorded[0].status, 'checking')
  assert.deepEqual(p.candidate, { passed: 9, trials: 10 })
  assert.deepEqual(p.runs, ['at://run/1', 'at://run/2'])
})

test('a checkpoint that does worse is kept out, and the agent’s model stays', async () => {
  const { d, switched } = deps([5, 5], [9, 1])
  assert.equal((await promote(sampler, d)).status, 'kept')
  assert.deepEqual(switched, [])
})

test('no Tinker server, or an unfinished gate, fails without switching', async () => {
  const none = deps([10, 0], [0, 10], { provider: async () => Promise.reject(new Error('Connect Tinker as your own server first')) })
  const p = await promote(sampler, none.d)
  assert.equal(p.status, 'failed')
  assert.match(p.error ?? '', /Connect Tinker/)
  assert.deepEqual(none.switched, [])
  const cut = deps([10, 0], [0, 10], { gate: async () => ({ uri: 'x', status: 'error', results: [] }) })
  assert.equal((await promote(sampler, cut.d)).status, 'failed')
  assert.deepEqual(cut.switched, [])
})

test('the rule, the Tinker address, and the line the page shows', () => {
  assert.ok(promotes({ passed: 9, trials: 10 }, { passed: 18, trials: 20 }))
  assert.ok(!promotes({ passed: 8, trials: 10 }, { passed: 9, trials: 10 }))
  assert.ok(!promotes({ passed: 0, trials: 0 }, { passed: 0, trials: 0 }), 'no trials, no switch')
  assert.ok(isTinkerServer('https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api'))
  assert.ok(!isTinkerServer('https://evil.example/tinker.thinkingmachines.dev'))
  const at = '2026-12-09T00:00:00.000Z'
  assert.equal(promotionLine(undefined, 'void'), undefined)
  assert.equal(promotionLine({ status: 'used', candidate: { passed: 9, trials: 10 }, current: { passed: 7, trials: 10 }, at }, 'void'), 'void uses it. It passed 9 of 10. The old model passed 7 of 10')
  assert.match(promotionLine({ status: 'kept', candidate: { passed: 5, trials: 10 }, current: { passed: 9, trials: 10 }, at }, 'void') ?? '', /^Not used/)
})
