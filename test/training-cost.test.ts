import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateCost, scoreModel, type Spend } from '../src/train-eval.ts'
import { grantCoversScope } from '../src/scope-cover.ts'
import { TRAINING_SPACE_SCOPE } from '../src/oauth.ts'
import type { Episode, EpisodeSet, StepFn } from '../src/episodes.ts'
import type { Scores } from '../src/training.ts'

const ep = (id: string, holdout = true): Episode => ({ id, kind: 'echo', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: 'x'.repeat(4000) }], maxSends: 0, maxSteps: 6, holdout })
const set: EpisodeSet = { contexts: { c: { system: 's'.repeat(36_000), tools: [] } }, episodes: [ep('a'), ep('b'), ep('c', false)] }

test('the estimate: held-out episodes x trials x calls at the model’s price, plus the Standards; free models cost nothing', () => {
  // Each held-out prompt is 10,000 tokens; 2 calls per replay; $3/M in, $15/M out (400 out per call).
  const e = estimateCost(set, { trials: 4, standards: 10, price: { input: 3, output: 15 } })
  assert.equal(e.replays, 8)
  const perCall = (10_000 * 3 + 400 * 15) / 1e6
  assert.ok(Math.abs(e.usd - (8 * 2 * perCall + 10 * 3 * perCall)) < 0.001)
  assert.equal(estimateCost(set, { trials: 4, standards: 10 }).usd, 0)
})

test('the spending cap: no new replay starts once it is reached, and a stopped evaluation is not a score', async () => {
  const records: Scores[] = []
  const many: EpisodeSet = { contexts: set.contexts, episodes: Array.from({ length: 30 }, (_, i) => ep(`e${i}`)) }
  const spend: Spend = { max: 0.05, spent: 0 }
  let calls = 0
  // Each call reports $0.01 through the tally the way metered calls do; here the step adds it by hand.
  const { RunTally: _t } = await import('../src/runs.ts')
  const step = (): StepFn => async () => {
    calls++
    const { currentRun } = await import('../src/runs.ts')
    currentRun()?.addCall({ model: 'x/y', input: 1, output: 1, cached: 0, cost: 0.01, charged: 0.01 })
    return { text: 'ok', calls: [] }
  }
  const { scores } = await scoreModel('x/y', { trials: 1, record: async (s) => void records.push(s), episodes: async () => ({ set: many, version: 'v' }), standards: async () => undefined, step, spend, now: () => '2026-12-10T00:00:00Z' })
  assert.equal(scores.status, 'failed')
  assert.match(scores.error ?? '', /stopped at the \$0\.05 spending cap/)
  assert.ok(calls < 30 && calls >= 5, `stopped early (${calls} calls)`)
  assert.ok(spend.spent >= 0.05 && spend.spent < 0.15)
  // The next model in the same evaluation doesn't start at all.
  const next = await scoreModel('x/z', { trials: 1, record: async () => undefined, episodes: async () => ({ set: many, version: 'v' }), standards: async () => undefined, step, spend })
  assert.match(next.scores.error ?? '', /spending cap/)
})

test('a granted space scope covers what was asked, in any form the host writes it', () => {
  // Asked for the training collections; the host wrote the agent space type's collections out into one grant.
  const granted = 'atproto space:ai.languid.space.agent?collection=ai.languid.eval.case&collection=ai.languid.train.checks&collection=ai.languid.train.episodes&collection=ai.languid.train.marks&action=read_self&action=create&action=update&action=delete blob:*/*'
  assert.ok(grantCoversScope(granted, TRAINING_SPACE_SCOPE))
  // A bare grant says nothing about which collections its token holds (one from before they were declared didn't).
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?action=read_self&action=create&action=update&action=delete', TRAINING_SPACE_SCOPE))
  // Same permission, parameters in another order.
  assert.ok(grantCoversScope('space:ai.languid.space.agent?action=create&action=delete&action=read_self&action=update&collection=ai.languid.train.checks&collection=ai.languid.train.episodes&collection=ai.languid.train.marks', TRAINING_SPACE_SCOPE))
  // A grant for one collection only, or without delete, doesn't cover it.
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?collection=ai.languid.train.episodes&action=read_self&action=create&action=update&action=delete', TRAINING_SPACE_SCOPE))
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?action=read_self&action=create&action=update', TRAINING_SPACE_SCOPE))
  assert.ok(grantCoversScope('blob:*/* atproto', 'blob:*/*'))
  assert.ok(!grantCoversScope('atproto', 'rpc:app.bsky.feed.getTimeline?aud=*'))
})
