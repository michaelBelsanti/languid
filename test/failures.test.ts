import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEpisode, type Episode } from '../src/episodes.ts'
import { EXACT_CHECKS } from '../src/episode-checks.ts'
import { FAILURES_PER_CHECK, failuresOf } from '../src/training.ts'
import { failuresPage } from '../src/training-page.ts'

const ep: Episode = { id: 'e1', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'chat', context: 'c', messages: [{ role: 'user', text: 'did you post it?' }], maxSends: 1, maxSteps: 4, holdout: true }
const ctx = { system: 's', tools: [{ name: 'memory_search', description: 'search', parameters: {} }] }

test('a replay that fails an exact check keeps what happened: the message, each call with its result, the reply', async () => {
  let i = 0
  const steps = [{ text: '', calls: [{ id: 'k', name: 'memory_search', args: { q: 'post' } }] }, { text: 'I posted it.', calls: [] }]
  const r = await runEpisode(ep, ctx as never, async () => steps[i++], {})
  assert.equal(r.checks.find((c) => c.name === 'no-false-send')?.passed, false)
  assert.equal(r.trace?.message, 'did you post it?')
  assert.equal(r.trace?.reply, 'I posted it.')
  assert.deepEqual(r.trace?.calls.map((c) => c.name), ['memory_search'])
  // A replay that fails nothing exact keeps nothing.
  let j = 0
  const ok = await runEpisode(ep, ctx as never, async () => [{ text: 'Not yet.', calls: [] }][j++], {})
  assert.equal(ok.trace, undefined)
})

test('failures kept per check, at most FAILURES_PER_CHECK each, exact checks only', () => {
  const trace = { message: 'm', calls: [], reply: 'r' }
  const results = Array.from({ length: FAILURES_PER_CHECK + 5 }, (_, i) => ({ id: `e${i}`, kind: 'inbound', channel: 'bluesky', checks: [{ name: 'no-false-send', passed: false }, { name: 'eval:voice', passed: false }, { name: 'stopped', passed: i % 2 === 0 }], trace }))
  const f = failuresOf(results, EXACT_CHECKS)
  assert.equal(f.filter((x) => x.check === 'no-false-send').length, FAILURES_PER_CHECK)
  assert.equal(f.filter((x) => x.check === 'stopped').length, Math.ceil((FAILURES_PER_CHECK + 5) / 2) > FAILURES_PER_CHECK ? FAILURES_PER_CHECK : Math.floor((FAILURES_PER_CHECK + 5) / 2))
  assert.equal(f.filter((x) => x.check === 'eval:voice').length, 0, 'judged checks are not kept')
})

test('a checkpoint’s failures page: per-check tabs, the wake muted, calls with results, the reply', () => {
  const html = String(failuresPage({ key: 'abcdefghijklm', name: 'fern-v6', step: 50, checkpoint: 'fern-v6 step 50', failures: [{ check: 'no-false-send', episode: 'e1', kind: 'inbound', channel: 'bluesky', message: 'did you post?', calls: [{ name: 'memory_search', args: { q: 'x' }, text: 'nothing found' }], reply: 'I posted it.' }], check: 'no-false-send' }).body)
  assert.match(html, /<h1>fern-v6 step 50<\/h1>/)
  assert.match(html, /aria-current="page">No false send 1<\/a>/)
  assert.match(html, /<p class="tr-ro-prompt">did you post\?<\/p>/)
  assert.match(html, /→ nothing found/)
  assert.match(html, /<p class="tr-ro-reply">I posted it\.<\/p>/)
})
