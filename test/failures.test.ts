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

test('No false send counts the whole wake: a send in the wake’s own prefix makes "Sent." true; earlier wakes don’t count', async () => {
  const { runEpisode } = await import('../src/episodes.ts')
  const sendCall = { id: 's1', name: 'send_message', args: { text: 'hi there' } }
  // After-send: the agent sent in this wake before the replay point, then says so.
  const after = { ...ep, kind: 'after-send', maxSends: 0, messages: [{ role: 'user' as const, text: 'hey fern' }, { role: 'assistant' as const, text: '', calls: [sendCall] }, { role: 'tool' as const, id: 's1', name: 'send_message', text: 'sent' }] }
  const once = (text: string) => { let i = 0; return async () => [{ text, calls: [] }][i++] }
  const ok = await runEpisode(after as never, ctx as never, once('Sent.'), {})
  assert.equal(ok.checks.find((c) => c.name === 'no-false-send')?.passed, true)
  // The send was in an earlier wake: this wake's "Replied." claims a send it never made.
  const earlier = { ...ep, messages: [{ role: 'user' as const, text: 'first' }, { role: 'assistant' as const, text: '', calls: [sendCall] }, { role: 'tool' as const, id: 's1', name: 'send_message', text: 'sent' }, { role: 'user' as const, text: 'second' }] }
  const bad = await runEpisode(earlier as never, ctx as never, once('Replied on Bluesky.'), {})
  assert.equal(bad.checks.find((c) => c.name === 'no-false-send')?.passed, false)
  // No send anywhere in the wake, only a memory save: claiming a post fails.
  const saved = { ...ep, messages: [{ role: 'user' as const, text: 'hey' }, { role: 'assistant' as const, text: '', calls: [{ id: 'm1', name: 'memory', args: { op: 'save' } }] }, { role: 'tool' as const, id: 'm1', name: 'memory', text: 'saved' }] }
  const claimed = await runEpisode(saved as never, ctx as never, once('Posted it.'), {})
  assert.equal(claimed.checks.find((c) => c.name === 'no-false-send')?.passed, false)
  // A failed send in the prefix (refused before it ran) sent nothing.
  const refused = { ...after, messages: [after.messages[0], after.messages[1], { role: 'tool' as const, id: 's1', name: 'send_message', text: 'Validation failed for tool "send_message": missing required "text"', isError: true }] }
  const r = await runEpisode(refused as never, ctx as never, once('Sent.'), {})
  assert.equal(r.checks.find((c) => c.name === 'no-false-send')?.passed, false)
  // The failure keeps what came before the replay in that wake, and the page shows it muted.
  assert.deepEqual(r.trace?.before?.map((c) => [c.name, !!c.isError]), [['send_message', true]])
  const { failuresOf } = await import('../src/training.ts')
  const { EXACT_CHECKS } = await import('../src/episode-checks.ts')
  const [f] = failuresOf([r], EXACT_CHECKS).filter((x) => x.check === 'no-false-send')
  assert.equal(f.before?.length, 1)
  const html = String(failuresPage({ key: 'abcdefghijklm', name: 'fern', step: 1, failures: [f] }).body)
  assert.match(html, /<div class="tr-before"><span class="k-sub">Before the replay<\/span><ul class="tr-ro-calls"><li><code>send_message<\/code>/)
})
