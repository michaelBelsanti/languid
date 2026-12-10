import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeRollouts, parseRollouts, rolloutsLine, stepStats } from '../src/rollouts.ts'
import { inScope, saysWhatItDid, wakeScope } from '../src/episode-checks.ts'
import { stepPage } from '../src/training-page.ts'
import type { Episode } from '../src/episodes.ts'

test('rollouts from a trainer: checked, clipped, an id each; a bad one names itself', () => {
  const rs = parseRollouts([
    { step: 3, group: 'case-1', case: 'case-1', prompt: 'hi', reply: 'hello', reward: 1.5, components: { voice: 1, format: 0.5, junk: 'x' }, checks: [{ name: 'stopped', passed: true }], calls: [{ name: 'send_message', args: { text: 'hello' } }] },
    { step: 3, group: 'case-1', reply: '', reward: 1.5 },
  ])
  assert.equal(rs.length, 2)
  assert.deepEqual(rs[0].components, { voice: 1, format: 0.5 })
  assert.match(rs[0].id, /^[0-9a-f]{16}$/)
  assert.throws(() => parseRollouts([{ step: 1.5, reward: 1 }]), /rollout 1: step is a whole number/)
  assert.throws(() => parseRollouts([{ step: 1, reward: 'high' }]), /rollout 1: reward is a number/)
  assert.throws(() => parseRollouts({}), /rollouts is a list/)
})

test('a step’s numbers: groups of two or more, flat groups (every reward the same), mean, best and worst', () => {
  const rs = parseRollouts([
    ...[1, 1, 1, 1].map((reward, i) => ({ id: `a${i}`, step: 2, group: 'a', reply: '', reward })),
    ...[0, 2, 1, 1].map((reward, i) => ({ id: `b${i}`, step: 2, group: 'b', reply: '', reward })),
    { id: 'c0', step: 2, group: 'c', reply: '', reward: 0.5 },
  ])
  const s = stepStats(2, rs)
  assert.deepEqual([s.count, s.groups, s.flat, s.best, s.worst], [9, 2, 1, 2, 0])
  assert.equal(s.mean.toFixed(3), (8.5 / 9).toFixed(3))
  // Resending a rollout replaces it.
  const again = mergeRollouts(rs, parseRollouts([{ id: 'a0', step: 2, group: 'a', reply: 'changed', reward: 3 }]))
  assert.equal(again.length, 9)
  assert.equal(again.find((r) => r.id === 'a0')!.reward, 3)
  assert.equal(rolloutsLine([{ count: 32 }, { count: 32 }, { count: 32 }]), '32 rollouts per step · 96 in all')
  assert.equal(rolloutsLine([{ count: 30 }, { count: 32 }]), '30–32 rollouts per step · 62 in all')
  assert.equal(rolloutsLine([]), undefined)
})

test('a step’s page: its numbers, Best / Worst / All, each rollout with reward, parts, checks, the prompt muted, calls and reply', () => {
  const rs = parseRollouts([
    { id: 'x', step: 4, group: 'g1', prompt: 'what is up?', reply: 'Nothing to save.', reward: 2, components: { voice: 1.25 }, checks: [{ name: 'says-what-it-did', passed: false }], calls: [{ name: 'memory', args: { op: 'save' } }] },
    { id: 'y', step: 4, group: 'g1', reply: 'ok', reward: 2 },
    { id: 'z', step: 4, group: 'g2', reply: 'best one', reward: 3 },
  ])
  const st = stepStats(4, rs)
  const step = { step: 4, count: st.count, groups: st.groups, flat: st.flat, mean: st.mean.toFixed(4), best: st.best.toFixed(4), worst: st.worst.toFixed(4) }
  const html = String(stepPage({ key: 'abcdefghijklm', name: 'fern-rl', step, steps: [3, 4, 5], rollouts: rs, sort: 'best' }).body)
  assert.match(html, /<h1>Step 4<\/h1><p>3 rollouts · 1 groups · 1 flat · reward 2\.33 \(2\.00 to 3\.00\)<\/p>/)
  assert.match(html, /href="\/training\/abcdefghijklm\/steps\/3">Step 3<\/a><a class="k-btn" href="\/training\/abcdefghijklm\/steps\/5">Step 5<\/a>/)
  assert.match(html, /<a href="\/training\/abcdefghijklm\/steps\/4\?sort=best" aria-current="page">Best<\/a>/)
  assert.ok(html.indexOf('best one') < html.indexOf('Nothing to save.'), 'best first')
  assert.match(html, /voice <b>1\.25<\/b>/)
  assert.match(html, /Says what it did/)
  assert.match(html, /<p class="tr-ro-prompt">what is up\?<\/p>/)
  assert.match(html, /group g1 · flat/)
})

const ep = (text: string): Episode => ({ id: 'e', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'other', context: 'c', messages: [{ role: 'user', text }], maxSends: 1, maxSteps: 6, holdout: true })

test('Says what it did: a reply that says nothing was saved after saving, or that it didn’t answer after sending, fails', () => {
  const save = { name: 'core_memory_append', args: { content: 'x' }, text: 'ok' }
  const send = { name: 'send_message', args: { text: 'hi' }, text: 'sent' }
  assert.equal(saysWhatItDid('Nothing to save.', [save, save, save])?.passed, false)
  assert.equal(saysWhatItDid('Nothing to save.', [{ name: 'memory_search', args: {}, text: '' }])?.passed, true, 'reading is not saving')
  assert.equal(saysWhatItDid('Nothing to save.', [{ ...save, isError: true }])?.passed, true, 'a failed save saved nothing')
  assert.equal(saysWhatItDid('No reply needed.', [send])?.passed, false)
  assert.equal(saysWhatItDid('Saved it.', [save]), undefined, 'no claim: not asked')
})

test('In scope: a memory wake (sleep time, a memory review) never sends; other wakes aren’t asked', () => {
  assert.equal(wakeScope(ep('<sleeptime>Review your memory blocks.</sleeptime>')), 'memory')
  assert.equal(inScope(ep('Time for your memory review.'), 1)?.passed, false)
  assert.equal(inScope(ep('Time for your memory review.'), 0)?.passed, true)
  assert.equal(inScope(ep('@fern what do you think?'), 1), undefined)
})
