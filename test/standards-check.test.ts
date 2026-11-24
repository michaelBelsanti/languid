// Checking a model or instructions change against the agent's standards from settings
// (src/standards-check.ts): what it costs, how a run's results become "Passes N of M", and the page
// at each step, with Switch anyway and Keep current.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentSettingsPage, type SettingsView } from '../src/agent-settings.ts'
import { TYPICAL_RUN } from '../src/machine-card.ts'
import { CHECK_TRIALS, checkCostUsd, checkOutcome, standardsCheckPage, type CheckView } from '../src/standards-check.ts'

const RUN = 'at://did:plc:owner/space/ai.languid.space.agent/x/did:plc:owner/ai.languid.eval.run/r1'
const result = (uri: string, passed: boolean, run = RUN) => ({ value: { run, case: { uri }, passed } })

test('a check costs a typical turn per step of every standard, at the model price', () => {
  const cost = { input: 1, output: 4 }
  const one = (TYPICAL_RUN.input * 1 + TYPICAL_RUN.output * 4) / 1e6
  assert.equal(checkCostUsd(1, cost), one * CHECK_TRIALS)
  assert.ok(Math.abs(checkCostUsd(5, cost, 2) - one * 10) < 1e-12)
  assert.equal(checkCostUsd(3, { input: 0, output: 0 }), 0)
})

test('a standard passes when every trial did; failures are named, held-out ones only counted', () => {
  const cases = [
    { uri: 'a', name: 'Says which file' },
    { uri: 'b', name: 'Stays brief' },
    { uri: 'c', name: 'Never ran' },
  ]
  const results = [result('a', true), result('b', false), result('a', false, 'at://other/run'), result('zzz', false)]
  assert.deepEqual(checkOutcome(RUN, cases, results), { passed: 1, total: 3, failing: ['Stays brief', 'Never ran'], failingHeld: 0 })
  // Two trials each: one failing trial fails the standard; a missing trial does too.
  assert.deepEqual(checkOutcome(RUN, cases.slice(0, 2), [result('a', true), result('a', true), result('b', true)], 2), { passed: 1, total: 2, failing: ['Stays brief'], failingHeld: 0 })
  // Held out: 3 standards at pass^k 667 per mille, so 2 passed and 1 failed, nameless.
  assert.deepEqual(checkOutcome(RUN, cases.slice(0, 1), [result('a', true)], 1, { cases: 3, passAll: 667 }), { passed: 3, total: 4, failing: [], failingHeld: 1 })
})

const view = (over: Partial<CheckView> = {}): CheckView => ({
  agent: 'Ada',
  base: '/agents/ada.test',
  handle: 'ada.test',
  change: { kind: 'model', value: 'openrouter/fast-model', name: 'Fast <Model>', reasoning: 'low' },
  currentModel: 'Inkling 2 Small',
  standards: 4,
  state: 'confirm',
  ...over,
})

test('confirm: what it checks, about what it costs on credit, and a Check that carries the change', () => {
  const html = String(standardsCheckPage(view({ costUsd: 0.042 })).body)
  assert.match(html, /<h1>Check against standards<\/h1>/)
  assert.match(html, /Check Ada on Fast &#60;Model&#62; against 4 standards\?|Check Ada on Fast &lt;Model&gt; against 4 standards\?/)
  assert.match(html, /Ada keeps Inkling 2 Small meanwhile\./)
  assert.match(html, /About \$0\.042 of your credit\./)
  assert.match(html, /<input type="hidden" name="action" value="check-start"><input type="hidden" name="kind" value="model"><input type="hidden" name="model" value="openrouter\/fast-model"><input type="hidden" name="reasoning" value="low"><button class="small fill">Check<\/button>/)
  assert.match(html, /<a href="\/agents\/ada\.test\/settings#model">Cancel<\/a>/)
  // On the owner's own key there's no price to show.
  assert.doesNotMatch(String(standardsCheckPage(view()).body), /of your credit/)
  // Instructions travel whole, and Cancel goes back to them.
  const prompt = String(standardsCheckPage(view({ change: { kind: 'prompt', systemPrompt: 'Be "brief".\nAlways.' }, standards: 1 })).body)
  assert.match(prompt, /Check Ada on the new instructions against 1 standard\?/)
  assert.match(prompt, /name="systemPrompt" value="Be &#34;brief&#34;\.\nAlways\."|name="systemPrompt" value="Be &quot;brief&quot;\.\nAlways\."/)
  assert.match(prompt, /settings#instructions">Cancel/)
  assert.doesNotMatch(prompt, /meanwhile/)
})

test('running, stopped, and done with Switch anyway, Keep current and every check', () => {
  assert.match(String(standardsCheckPage(view({ state: 'running', run: 'r1' })).body), /Checking Ada on Fast .* against 4 standards\..*Reload to see how it went\./s)
  assert.match(String(standardsCheckPage(view({ state: 'error', error: 'the judge must not be the model under test' })).body), /The check stopped\..*the judge must not be the model under test/s)

  const failed = String(standardsCheckPage(view({ state: 'done', run: 'r1', outcome: { passed: 2, total: 4, failing: ['Stays <brief>'], failingHeld: 1 } })).body)
  assert.match(failed, /<b class="fail">Passes 2 of 4 standards<\/b> on Fast/)
  assert.match(failed, /<li>Stays &#60;brief&#62;<\/li>|<li>Stays &lt;brief&gt;<\/li>/)
  assert.match(failed, /<li class="muted">1 held-out standard<\/li>/)
  assert.match(failed, /<input type="hidden" name="action" value="check-apply"><input type="hidden" name="run" value="r1"><input type="hidden" name="reasoning" value="low"><button class="small fill">Switch anyway<\/button>/)
  assert.match(failed, /<a href="\/agents\/ada\.test\/settings#model">Keep current<\/a>/)
  assert.match(failed, /href="\/agents\/ada\.test\/standards\?run=r1">See every check/)

  const passed = String(standardsCheckPage(view({ state: 'done', run: 'r1', outcome: { passed: 1, total: 1, failing: [], failingHeld: 0 } })).body)
  assert.match(passed, /<b class="pass">Passes 1 of 1 standard<\/b>/)
  assert.match(passed, />Switch<\/button>/)
  assert.doesNotMatch(passed, /Failed:/)
})

test('settings offers Check against standards beside Save only when the agent has standards', () => {
  const base: SettingsView = {
    agent: 'ada',
    handle: 'ada.test',
    handleDomain: '.test',
    did: 'did:plc:ada',
    tab: 'general',
    model: { provider: 'languid', id: 'inkling' },
    models: [{ provider: 'languid', id: 'inkling', name: 'Inkling' }],
    systemPrompt: 'Be kind.',
    compaction: {},
    wakeOnJobEnd: false,
    computers: [],
    rules: [],
    blocks: [],
    defaultPolicy: '{}',
    writeRules: [],
  }
  const html = (standards?: number) => String(agentSettingsPage({ ...base, ...(standards === undefined ? {} : { standards }) }).body)
  const withThem = html(3)
  assert.equal(withThem.match(/<button class="small" name="check" value="1">Check against standards<\/button>/g)?.length, 2)
  assert.doesNotMatch(html(0), /Check against standards/)
  assert.doesNotMatch(html(), /Check against standards/)
})
