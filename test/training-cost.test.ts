import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateCost, scoreModel, type Spend } from '../src/train-eval.ts'
import { grantCoversScope } from '../src/scope-cover.ts'
import { TRACE_MARK_SCOPE, TRAINING_SPACE_SCOPE } from '../src/oauth.ts'
import type { Episode, EpisodeSet, StepFn } from '../src/episodes.ts'
import type { Scores } from '../src/training.ts'

const ep = (id: string, holdout = true): Episode => ({ id, kind: 'echo', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: 'x'.repeat(4000) }], maxSends: 0, maxSteps: 6, holdout })
const set: EpisodeSet = { contexts: { c: { system: 's'.repeat(36_000), tools: [] } }, episodes: [ep('a'), ep('b'), ep('c', false)] }

test('the estimate: held-out episodes x trials x calls at the model’s price, plus the Standards; free models cost nothing', () => {
  // Each held-out prompt is 10,000 tokens; 2 calls per replay; $3/M in, $15/M out (400 out per call).
  const e = estimateCost(set, { trials: 4, evals: 10, price: { input: 3, output: 15 } })
  assert.equal(e.replays, 8)
  const perCall = (10_000 * 3 + 400 * 15) / 1e6
  assert.ok(Math.abs(e.usd - (8 * 2 * perCall + 10 * 3 * perCall)) < 0.001)
  assert.equal(estimateCost(set, { trials: 4, evals: 10 }).usd, 0)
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
  const { scores } = await scoreModel('x/y', { trials: 1, record: async (s) => void records.push(s), episodes: async () => ({ set: many, version: 'v' }), evals: async () => undefined, step, spend, now: () => '2026-12-10T00:00:00Z' })
  assert.equal(scores.status, 'failed')
  assert.match(scores.error ?? '', /stopped at the \$0\.05 spending cap/)
  assert.ok(calls < 30 && calls >= 5, `stopped early (${calls} calls)`)
  assert.ok(spend.spent >= 0.05 && spend.spent < 0.15)
  // The next model in the same evaluation doesn't start at all.
  const next = await scoreModel('x/z', { trials: 1, record: async () => undefined, episodes: async () => ({ set: many, version: 'v' }), evals: async () => undefined, step, spend })
  assert.match(next.scores.error ?? '', /spending cap/)
})

test('a granted space scope covers what was asked, in any form the host writes it', () => {
  // Asked for the training collections; the host wrote the agent space type's collections out into one grant.
  const granted = 'atproto space:ai.languid.space.agent?collection=ai.languid.eval.case&collection=ai.languid.train.checks&collection=ai.languid.train.correction&collection=ai.languid.train.episodes&collection=ai.languid.train.mark&collection=ai.languid.train.marks&collection=ai.languid.annotate.task&collection=ai.languid.annotate.item&collection=ai.languid.annotate.answer&action=read_self&action=create&action=update&action=delete blob:*/*'
  assert.ok(grantCoversScope(granted, TRAINING_SPACE_SCOPE))
  assert.ok(grantCoversScope(granted, TRACE_MARK_SCOPE))
  const old = granted.replace('collection=ai.languid.train.mark&', '')
  assert.ok(!grantCoversScope(old, TRAINING_SPACE_SCOPE))
  assert.ok(!grantCoversScope(old, TRACE_MARK_SCOPE))
  assert.ok(!grantCoversScope(granted.replace('collection=ai.languid.train.marks&', ''), TRAINING_SPACE_SCOPE))
  assert.equal(TRACE_MARK_SCOPE, 'space:ai.languid.space.agent?collection=ai.languid.train.mark&action=read_self&action=create&action=update&action=delete')
  assert.ok(!grantCoversScope(TRACE_MARK_SCOPE, TRAINING_SPACE_SCOPE))
  assert.ok(grantCoversScope(`${old} ${TRACE_MARK_SCOPE}`, TRAINING_SPACE_SCOPE))
  // A bare grant says nothing about which collections its token holds (one from before they were declared didn't).
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?action=read_self&action=create&action=update&action=delete', TRAINING_SPACE_SCOPE))
  // Same permission, parameters in another order.
  assert.ok(grantCoversScope('space:ai.languid.space.agent?action=create&action=delete&action=read_self&action=update&collection=ai.languid.train.checks&collection=ai.languid.train.correction&collection=ai.languid.train.episodes&collection=ai.languid.train.marks&collection=ai.languid.annotate.answer&collection=ai.languid.annotate.item&collection=ai.languid.annotate.task&collection=ai.languid.train.mark', TRAINING_SPACE_SCOPE))
  // A grant for one collection only, or without delete, doesn't cover it.
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?collection=ai.languid.train.episodes&action=read_self&action=create&action=update&action=delete', TRAINING_SPACE_SCOPE))
  assert.ok(!grantCoversScope('space:ai.languid.space.agent?action=read_self&action=create&action=update', TRAINING_SPACE_SCOPE))
  assert.ok(grantCoversScope('blob:*/* atproto', 'blob:*/*'))
  assert.ok(!grantCoversScope('atproto', 'rpc:app.bsky.feed.getTimeline?aud=*'))
})

test('evaluating checkpoints: a free base costs only the judge, a paid base adds Tinker sampling, and the cap is beside it', async () => {
  const { evaluateEstimate } = await import('../src/training.ts')
  const { judgeCost } = await import('../src/train-eval.ts')
  assert.equal(evaluateEstimate({ checkpoints: 2, modelUsd: 0, judgeUsd: 0.006, cap: 2 }).label, 'Estimated $0.01 (judge only) · cap $2.00')
  assert.equal(evaluateEstimate({ checkpoints: 1, modelUsd: 0, judgeUsd: 0.002, cap: 2 }).label, 'Estimated under $0.01 (judge only) · cap $2.00')
  assert.equal(evaluateEstimate({ checkpoints: 3, modelUsd: 0, judgeUsd: 0, cap: 2 }).label, 'Estimated $0 · cap $2.00', 'no paid judge')
  assert.equal(evaluateEstimate({ checkpoints: 1, judgeUsd: 0.05, cap: 5 }).label, 'Estimated $0.05 for the judge, plus Tinker sampling · cap $5.00', 'a paid base: its sampling price is the owner’s Tinker bill')
  const set = { contexts: {}, episodes: Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, holdout: true })) } as never
  assert.equal(judgeCost(set, { trials: 4, evals: 5, questions: 6 }), 0, 'no judge')
  const decision = judgeCost(set, { trials: 4, evals: 5, questions: 6, judge: { decision: true } })
  assert.ok(decision > 0 && decision < 0.01, `45 decision requests cost cents at most: ${decision}`)
  assert.ok(judgeCost(set, { trials: 4, evals: 5, questions: 6, judge: { decision: false, price: { input: 3, output: 15 } } }) > decision * 10)
})

test('a queueing provider: probed once, waited on with backoff, failed only after the window; other errors at once', async () => {
  const { untilProviderAnswers, providerBusy, PROVIDER_NOT_ANSWERING } = await import('../src/train-eval.ts')
  const { failReason } = await import('../src/training.ts')
  let t = 0
  const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) }
  // Answers on the third try: two waits (2 and 5 minutes), each shown.
  let tries = 0
  const waits: string[] = []
  const ok = await untilProviderAnswers(async () => {
    if (++tries < 3) throw new Error('A test message to thinkingmachines/Inkling-2-Mini:peft:65536:free failed: couldn’t reach the server (no answer in 120 seconds)')
    return 'tinker'
  }, { free: true, onWait: async (why) => void waits.push(why), ...clock })
  assert.equal(ok, 'tinker')
  assert.equal(tries, 3)
  assert.equal(t, 7 * 60_000)
  assert.equal(waits.length, 2)
  assert.match(waits[0], /free tier is queueing .*no answer in 120 seconds.*trying again at/)
  // Never answers: a free tier waits 2+5+10+20 minutes, then fails as "provider not answering".
  t = 0
  let n = 0
  await assert.rejects(untilProviderAnswers(async () => { n++; throw new Error('no answer in 120 seconds') }, { free: true, onWait: async () => undefined, ...clock }), (e: Error) => e.message.startsWith(PROVIDER_NOT_ANSWERING) && failReason({ status: 'failed', model: 'm', error: e.message, at: '' }) === 'provider not answering')
  assert.equal(t, 37 * 60_000)
  assert.equal(n, 5)
  // A paid tier is less patient: 2+5 minutes, then the next 10 would pass 15.
  t = 0
  await assert.rejects(untilProviderAnswers(async () => { throw new Error('503 Service Unavailable') }, { free: false, onWait: async () => undefined, ...clock }))
  assert.equal(t, 7 * 60_000)
  // A refusal isn't a queue: no waiting.
  t = 0
  await assert.rejects(untilProviderAnswers(async () => { throw new Error('401 invalid api key') }, { free: true, onWait: async () => assert.fail('no wait'), ...clock }), /invalid api key/)
  assert.equal(t, 0)
  assert.equal(providerBusy(new Error('429 rate limited')), true)
  assert.equal(providerBusy(new Error('no such model')), false)
  assert.equal(providerBusy(new Error('no answer from custom-77b8c0/tinker://x/sampler_weights/s100 in 180 s')), true, 'a step that timed out mid-replay (v6 step 100) waits too')
})
