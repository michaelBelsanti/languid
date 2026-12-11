// A 👎 becomes a training case (src/feedback-cases.ts): the moment held out, checks that fail the 👎'd reply and pass a
// fixed one (exact for a loop, code from the note), practice to train on, and the checks read in replays and validation.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCase, caseCriteria, maxRepeats, setKey, withoutRepeats } from '../src/feedback-cases.ts'
import { codePasses, validateChecks } from '../src/episode-checks.ts'
import { runEpisode, type Episode, type StepFn } from '../src/episodes.ts'
import { CRITERIA_SYSTEM } from '../src/examiner.ts'
import type { AtifTrajectory } from '../src/atif.ts'

const call = (id: string) => ({ tool_call_id: id, function_name: 'web_search', arguments: { q: 'paris weather' } })
const traj = (): AtifTrajectory =>
  ({
    agent: { name: 'fern', tool_definitions: [{ type: 'function', function: { name: 'web_search', description: '', parameters: {} } }] },
    steps: [
      { source: 'system', message: 'You are fern. Speak plainly.' },
      { source: 'user', message: 'hi', timestamp: '2026-12-10T10:00:00Z' },
      { source: 'agent', message: 'Hello.', extra: { record: 'at://did:x/ai.languid.message/m0' } },
      { source: 'user', message: 'weather in Paris?', timestamp: '2026-12-10T10:01:00Z' },
      {
        source: 'agent',
        message: 'Done!!! It is sunny!!!',
        tool_calls: [call('a'), call('b'), call('c'), call('d')],
        observation: { results: ['a', 'b', 'c', 'd'].map((x) => ({ source_call_id: x, content: 'sunny' })) },
        extra: { record: 'at://did:x/ai.languid.message/m1' },
      },
    ],
  }) as never

const fakeAsk = async (system: string) => {
  if (system === CRITERIA_SYSTEM) return '{"criteria":[{"id":"no_exclaim","kind":"max","measure":"exclamations","max":0,"description":"No exclamation marks"}]}'
  if (system.startsWith('You rewrite')) return 'It is sunny in Paris.'
  if (system.startsWith('You write practice')) return '{"messages":["what about Rome?","and London tomorrow?"]}'
  if (system.startsWith("You write an AI agent's reply")) return 'Rome is warm today.'
  if (system.startsWith('You edit text')) return 'Rome is warm today!!!'
  throw new Error(`unexpected ask: ${system.slice(0, 40)}`)
}

const src = { case: 'saved-m1', uri: 'at://did:o/ai.languid.eval.case/saved-m1', thread: 't1', message: 'm1', note: 'looped and shouted', markedAt: '2026-12-10T10:02:00Z' }

test('repeats: the same call with the same arguments, keys in any order', () => {
  assert.equal(maxRepeats([{ name: 'a', args: { x: 1, y: 2 } }, { name: 'a', args: { y: 2, x: 1 } }, { name: 'a', args: { x: 2 } }]), 2)
  assert.equal(withoutRepeats([{ name: 'a', args: { x: 1 } }, { name: 'a', args: { x: 1 } }]).length, 1)
  assert.equal(codePasses({ kind: 'repeats', max: 2 }, '', [1, 2, 3].map(() => ({ name: 'a', args: {} }))), false)
  assert.equal(codePasses({ kind: 'repeats', max: 2 }, '', []), true)
  assert.equal(codePasses({ kind: 'max', measure: 'exclamations', max: 0 }, '', []), undefined, 'nothing said: nothing to count')
  assert.equal(codePasses({ kind: 'avoid', phrases: ['As an AI'] }, 'as an ai, no', []), false)
})

test('a 👎 becomes a case: the moment held out, an exact check for the loop, a code check from the note, practice to train on', async () => {
  const { case: c, set } = await buildCase(traj(), src, { ask: fakeAsk })
  assert.equal(setKey('m1'), 'feedback-m1')
  const held = set.episodes.find((e) => e.id === c.heldOut)!
  assert.deepEqual([held.holdout, held.source.kind, held.source.ref, held.source.note], [true, 'thumbs-down', src.uri, 'looped and shouted'])
  assert.deepEqual(c.checks.map((k) => [k.kind, k.kept]), [['exact', true], ['code', true]])
  assert.deepEqual(c.criteria.map((k) => k.code?.kind), ['repeats', 'max'])
  // Practice: new messages in the same conversation, trained on, never held out, never read as the agent's own.
  const practice = set.episodes.filter((e) => e.source.kind === 'feedback-practice')
  assert.equal(practice.length, 2)
  assert.ok(practice.every((e) => !e.holdout && !e.recorded && !e.recordedReply && e.messages.at(-1)?.text !== 'weather in Paris?'))
  assert.equal(practice[0].messages.at(-1)?.text, 'what about Rome?')
  // A turn that searched: no written replies (one written without the tools would make things up); its episodes replay with them.
  assert.equal(set.train, undefined)
  assert.equal(set.pairs, undefined)
  assert.deepEqual(caseCriteria([c]).map((k) => k.refs), [[src.uri], [src.uri]])
})

test('a 👎 on a turn that made no calls: practice examples and preference pairs, never the 👎’d turn', async () => {
  const t = traj()
  const turn = t.steps[4] as { tool_calls?: unknown; observation?: unknown }
  delete turn.tool_calls
  delete turn.observation
  const { case: c, set } = await buildCase(t, src, { ask: fakeAsk })
  assert.deepEqual(c.checks.map((k) => k.kind), ['code'], 'no loop, no Repeats')
  // Examples: the conversation before the 👎'd turn, the practice message, the reply that passed.
  assert.equal(set.train?.length, 2)
  const ex = set.train![0]
  assert.deepEqual(ex.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant'])
  assert.equal(ex.messages.at(-1)?.content, 'Rome is warm today.')
  assert.ok(!JSON.stringify(set.train).includes('Paris'), 'the held-out moment is never in training data')
  assert.equal(set.pairs?.[0]?.rejected, 'Rome is warm today!!!')
  assert.equal(c.practice.filter((p) => p.reply).length, 2)
})

test('a 👎 without a note: the examiner says what was wrong, and the case says it inferred it', async () => {
  const ask = async (system: string) => (system.startsWith('An AI agent') ? 'shouted with exclamation marks' : fakeAsk(system))
  const { case: c } = await buildCase(traj(), { ...src, note: undefined }, { ask })
  assert.deepEqual([c.note, c.inferred], ['shouted with exclamation marks', true])
})

test('the case’s checks score replays with or without a judge, and validate on the agent’s own moments', async () => {
  const { case: c, set } = await buildCase(traj(), src, { ask: fakeAsk })
  const criteria = caseCriteria([c])
  const ctx = set.contexts[set.episodes[0].context]
  const held = set.episodes.find((e) => e.id === c.heldOut)!
  // A model that loops again fails Repeats; one that answers plainly passes both.
  let n = 0
  const loops: StepFn = async () => (n++ < 3 ? { text: '', calls: [{ id: `x${n}`, name: 'web_search', args: { q: 'paris weather' } }] } : { text: 'Sunny.', calls: [] })
  const r1 = await runEpisode(held, ctx, loops, { criteria })
  assert.equal(r1.checks.find((k) => k.name.endsWith(':repeats'))?.passed, false)
  const plain: StepFn = async () => ({ text: 'It is sunny in Paris.', calls: [] })
  const r2 = await runEpisode(held, ctx, plain, { criteria })
  assert.deepEqual(r2.checks.filter((k) => k.name.startsWith('case:')).map((k) => k.passed), [true, true])
  // Validation: plain replies the agent really sent are its known-good moments; the 👎 its known-bad one.
  const good = (i: number): Episode => ({ ...held, id: `g${i}`, source: { kind: 'generated-wake' }, holdout: false, recorded: [], recordedReply: `Fine reply ${i}.` })
  const v = await validateChecks({ ...set, episodes: [held, good(1), good(2), good(3)] }, criteria)
  const max = criteria.find((k) => k.code?.kind === 'max')!.name
  assert.deepEqual([v[max].good, v[max].bad, v[max].flagged], [[3, 3], [1, 1], false])
})

test('a moment the nightly pass found: held out as the owner’s correction, its pass kept for undo and the page', async () => {
  const { case: c, set } = await buildCase(traj(), { ...src, case: 'sleep-p1-no_exclaim', pass: 'p1' }, { ask: fakeAsk })
  const held = set.episodes.find((e) => e.id === c.heldOut)!
  assert.deepEqual([held.holdout, held.source.kind, c.pass], [true, 'owner-correction', 'p1'])
})
