// The Evals page (src/eval-page.ts), score first: one figure on top, the tests as rows, past checks and the
// developer details folded away. Owners see the agent's name, never its internal one, and no emoji.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evalsPage, type EvalsView } from '../src/eval-page.ts'

const base: EvalsView = {
  agent: 'void-comind-network',
  displayName: 'void.comind.network',
  handle: 'void.comind.network',
  cases: [],
  graders: [],
  tab: 'cases',
  runs: [],
  dailyTrials: 20,
  usedToday: 0,
  models: [{ value: 'anthropic/claude-x', name: 'Claude X (anthropic)' }],
}
const summary = (cases: number, passed: number) => ({ cases, passAll: Math.round((1000 * passed) / cases), passAny: 1000, mean: 1000, passed: passed === cases })
/** What an owner reads: the page's text, less the folded Developer details. */
const visible = (html: string) =>
  (/<main>([^]*)<\/main>/.exec(html)?.[1] ?? html).replace(/<details class="cp-dev">[^]*?<\/details>/, '').replace(/<style>[^]*?<\/style>/g, '').replace(/<[^>]*>/g, ' ')

test('no feedback yet: the empty state, and no Check now', () => {
  const html = evalsPage(base).body
  assert.match(html, /<h2>No cases yet<\/h2><p>Rate any reply thumbs up or thumbs down to make one<\/p>/)
  assert.doesNotMatch(html, /Check now/)
  assert.doesNotMatch(html, /Past checks/)
})

test('tests not checked yet: the count, Check now, and each test as a row with its mark', () => {
  const html = evalsPage({
    ...base,
    cases: [
      { rkey: 'a', name: '👍 Void Transfer to Languid', author: 'holdout', saved: 'good', gated: true, createdAt: '2026-12-02T10:00:00Z' },
      { rkey: 'b', name: '👎 Too long', author: 'owner', saved: 'bad', gated: true, createdAt: '2026-12-01T10:00:00Z' },
      { rkey: 'c', name: 'Checks its links', author: 'agent', gated: true },
    ],
  }).body
  assert.match(html, /<p class="cc-head">Not checked yet<\/p><p class="sp-sub">Two tests from your feedback<\/p>/)
  assert.match(html, /<form method="post" action="\/agents\/void-comind-network\/evals" class="sp-acts" id="sp-check"><input type="hidden" name="action" value="gate"><button class="k-primary">Check now<\/button><span class="cp-cost">Uses model credit<\/span><\/form>/)
  assert.match(html, /<h2>Cases<\/h2><span>3<\/span>/)
  // Newest first, the private one with the rest; its tag says Private.
  assert.match(html, /<span class="k-title">Void Transfer to Languid<\/span><span class="k-sub">Dec 2, 2026<\/span><\/span><span class="sp-right"><span class="k-tag sp-priv"[^>]*><svg[^]*?<\/svg>Private<\/span><\/span>[^]*?Too long[^]*?Checks its links<\/span><span class="k-sub">By void\.comind\.network<\/span>/)
  assert.match(html, /href="\/agents\/void-comind-network\/evals\/cases\/a\?by=holdout"/)
  // The trials field feeds Check now from Developer details, beside the CLI line.
  assert.match(html, /<details class="cp-dev"><summary>Developer details<\/summary>[^]*<input type="number" id="trials" name="trials" form="sp-check"[^]*<code>languid eval add void\.comind\.network case\.json<\/code>/)
  const seen = visible(html)
  assert.doesNotMatch(seen, /👍|👎|✎/)
  assert.doesNotMatch(seen, /void-comind-network|gate|held-out|[Tt]rials|not run|No standards/)
})

test('checked: the latest full check is the headline, with the one before it and a meter', () => {
  const html = evalsPage({
    ...base,
    cases: [
      { rkey: 'a', name: '👍 One', author: 'holdout', gated: true, last: { passed: 2, trials: 3, when: '2026-12-02T10:00:00Z' } },
      { rkey: 'b', name: '👎 Two', author: 'owner', gated: true, last: { passed: 3, trials: 3, when: '2026-12-02T10:00:00Z' } },
    ],
    runs: [
      { rkey: 'r2', by: 'owner', createdAt: '2026-12-02T10:00:00Z', model: 'anthropic/claude-x', trials: 3, status: 'completed', gate: true, summary: summary(1, 1), holdout: summary(1, 0) },
      { rkey: 'r1', by: 'owner', createdAt: '2026-12-01T10:00:00Z', model: 'anthropic/claude-x', trials: 3, status: 'completed', gate: true, summary: summary(1, 0), holdout: summary(1, 0) },
    ],
  }).body
  assert.match(html, /<p class="cc-head">void\.comind\.network passes 1 of 2 tests<\/p><p class="sp-sub">Checked Dec 2 on Claude X<\/p>/)
  assert.match(html, /<strong>1 of 2<\/strong> tests pass<span class="cc-was-n">was 0<\/span>/)
  assert.match(html, /<span class="cc-bar cc-was" style="width:0%"><\/span><span class="cc-bar cc-now" style="width:50%"><\/span>/)
  assert.match(html, /<span class="sp-marks" title="2 of 3 passed">✓✓<span class="no">✗<\/span><\/span>/)
  assert.match(html, /<details class="cc-more sp-past"><summary>Past checks<\/summary>[^]*?Dec 2[^]*?<span class="k-meta">1 of 2<\/span>/)
})

test('one check, test by test, in plain words', () => {
  const html = evalsPage({
    ...base,
    cases: [{ rkey: 'b', name: '👎 Two', author: 'owner', gated: true }],
    runs: [{ rkey: 'r1', by: 'owner', createdAt: '2026-12-02T10:00:00Z', model: 'anthropic/claude-x', trials: 2, status: 'completed', gate: true, summary: summary(1, 0) }],
    run: {
      rkey: 'r1', by: 'owner', createdAt: '2026-12-02T10:00:00Z', model: 'anthropic/claude-x', trials: 2, status: 'completed', gate: true, summary: summary(1, 0),
      results: [1, 2].map((trial) => ({ case: 'b', caseName: '👎 Two', author: 'owner' as const, heldOut: false, trial, status: 'completed', passed: trial === 1, durationMs: 1000, checks: [] })),
    },
  }).body
  assert.match(html, /<section class="sp-run" id="run"><p class="cc-head">Check of Dec 2<\/p><p class="sp-verdict bad">One test failed<\/p><p class="sp-sub">Claude X, each test run 2 times<\/p>/)
  assert.match(html, /<details class="cc-more sp-past" open>/)
  assert.doesNotMatch(visible(html), /👍|👎|gate/)
})

test('learn from your corrections: the nightly switch, Run now, and what the last look kept, replays marked', () => {
  const off = evalsPage({ ...base, tab: 'graders', learn: { nightly: false } }).body
  assert.match(off, /<h2>Learn from your corrections<\/h2>/)
  assert.match(off, /name="action" value="learn-nightly"><input type="hidden" name="value" value="on"><button type="submit" class="k-sw" role="switch" aria-checked="false"/)
  assert.match(off, /Not looked yet/)
  assert.match(off, /value="learn-run"><button type="submit">Run now<\/button>/)
  const html = evalsPage({
    ...base,
    tab: 'graders',
    learn: {
      nightly: true,
      last: {
        createdAt: '2026-12-09T10:00:00Z',
        turns: 14,
        findings: 3,
        costUsd: 0.31,
        added: 13,
        lessons: [
          { description: 'At most one question per reply', kept: true, why: 'fails the marked reply, passes the rewrite' },
          { description: 'Look up the thread before replying', kept: true, why: 'passes a replay', via: 'replay' },
          { description: 'Be nicer', kept: false, why: 'the marked reply already passes' },
        ],
      },
    },
  }).body
  assert.match(html, /aria-checked="true"/)
  assert.match(visible(html), /Last looked Dec 9: 14 replies, 2 lessons kept/)
  assert.match(html, /Kept: a replay with this lesson passes/)
  assert.match(html, /Dropped: the marked reply already passes/)
  assert.match(html, /13 tests added, \$0\.31 of credit/)
  const running = evalsPage({ ...base, tab: 'graders', learn: { nightly: true, running: true } }).body
  assert.match(running, /Looking now/)
  assert.match(running, /<button type="submit" disabled>Run now/)
  assert.doesNotMatch(evalsPage(base).body, /Learn from your corrections/)
})
