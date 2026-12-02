import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseFromThread, checkCase } from '../src/evals.ts'
import { checkCode, discriminate, examine, isPracticeFor, measure, parseCriteria, passesCode, practiceCases, practiceKey, sourceOf, toCheck, type Criterion } from '../src/examiner.ts'
import { NSID } from '../src/records.ts'

const OWNER = 'did:plc:owner'
const dashes: Criterion = { id: 'em_dashes', description: 'At most one em dash', kind: 'max', measure: 'em_dashes', max: 1 }
const questions: Criterion = { id: 'questions', description: 'At most one question', kind: 'max', measure: 'questions', max: 1 }

test('measures count what they say', () => {
  assert.equal(measure('em_dashes', 'a — b — c'), 2)
  assert.equal(measure('em_dashes', 'a - b -- c'), 0)
  // Question marks end sentences; a URL's query string isn't a question.
  assert.equal(measure('questions', 'What? Really?? See https://x.com/?q=1 and "why?"'), 3)
  assert.equal(measure('words', '  one two\nthree '), 3)
  assert.equal(measure('paragraphs', 'a\n\nb\n\n\nc'), 3)
  assert.equal(measure('bullets', '- a\n* b\n1. c\nnot - this'), 3)
  assert.equal(measure('emoji', 'ok 🎵 fine 👍'), 2)
})

test('code checks pass and fail on the reply, as the eval sandbox runs them', () => {
  assert.equal(passesCode(dashes, 'One — two.'), true)
  assert.equal(passesCode(dashes, 'One — two — three.'), false)
  const avoid: Criterion = { id: 'no_hype', description: 'No hype', kind: 'avoid', phrases: ['Game changer'] }
  assert.equal(passesCode(avoid, 'This is a GAME CHANGER.'), false)
  assert.equal(passesCode(avoid, 'This is useful.'), true)
  assert.equal(checkCode({ id: 'j', description: 'j', kind: 'judge', rubric: 'r' }), undefined)
  // The check is an ordinary scriptCheck over run.reply.
  const k = toCheck(dashes)
  assert.equal(k.grader.$type, 'ai.languid.eval.defs#scriptCheck')
  assert.equal(new Function('run', k.grader.code)({ reply: 'a — b — c' }), false)
  assert.equal(new Function('run', k.grader.code)({}), true)
})

test('criteria from the model: malformed ones dropped, ids unique, at most three', () => {
  const got = parseCriteria({
    criteria: [
      { id: 'Em dashes!', description: 'At most one em dash', kind: 'max', measure: 'em_dashes', max: 1 },
      { id: 'x', description: 'unknown measure', kind: 'max', measure: 'semicolons', max: 1 },
      { id: 'y', description: 'negative', kind: 'max', measure: 'words', max: -1 },
      { id: 'em_dashes', description: 'duplicate id', kind: 'avoid', phrases: ['delve', 'x'] },
      { description: 'no kind' },
      { id: 'tone', description: 'Warm', kind: 'judge', rubric: 'Pass if warm.' },
      { id: 'fourth', description: 'one too many', kind: 'max', measure: 'questions', max: 1 },
    ],
  })
  assert.deepEqual(got.map((c) => c.id), ['em_dashes', 'em_dashes_2', 'tone'])
  assert.deepEqual(parseCriteria({}), [])
  assert.deepEqual(parseCriteria('nope'), [])
})

test('only criteria that fail the bad reply and pass the good one are kept', async () => {
  const bad = 'Nice — what kind of music? Who inspires you? Do you perform?'
  const good = 'Nice. What kind of music do you make?'
  const words: Criterion = { id: 'short', description: 'At most 5 words', kind: 'max', measure: 'words', max: 5 }
  const loose: Criterion = { id: 'loose', description: 'At most 10 em dashes', kind: 'max', measure: 'em_dashes', max: 10 }
  const tested = await discriminate([questions, loose, words], 'I make music', bad, good)
  assert.deepEqual(tested.map((t) => [t.criterion.id, t.kept]), [['questions', true], ['loose', false], ['short', false]])
  assert.match(tested[1].why, /marked reply already passes/)
  assert.match(tested[2].why, /rewrite fails too/)
  // Judge criteria ask the judge; with none, they're dropped rather than kept untested.
  const judged: Criterion = { id: 'warm', description: 'Warm', kind: 'judge', rubric: 'Pass if warm.' }
  assert.equal((await discriminate([judged], 'p', bad, good))[0].kept, false)
  const seen: string[] = []
  const kept = await discriminate([judged], 'p', bad, good, async (_r, _p, reply) => (seen.push(reply), reply === good))
  assert.equal(kept[0].kept, true)
  assert.deepEqual(seen, [bad, good])
  // A judge that can't decide keeps nothing.
  assert.equal((await discriminate([judged], 'p', bad, good, async () => undefined))[0].kept, false)
})

function savedCase() {
  const thread = { uri: 'at://x/thread/t1', cid: 'c', rkey: 't1', value: { title: 'Making music sometimes', createdAt: '2026-12-01T00:00:00Z' } }
  const msg = (rkey: string, role: 'user' | 'assistant', text: string) => ({ uri: `at://x/message/${rkey}`, cid: 'c', rkey, value: { thread: 't1', role, author: role === 'user' ? OWNER : 'did:plc:agent', parts: [{ type: 'text', text }], createdAt: '2026-12-01T00:00:00Z' } })
  const messages = [msg('m1', 'user', 'Did you know I make music sometimes'), msg('m2', 'assistant', 'Oh nice — what kind? Who inspires you? Do you release it?')]
  return caseFromThread(thread as never, messages as never, new Map(), { verdict: 'bad', note: 'too many questions', by: OWNER })
}

test('the source of a saved case: note, message and marked reply', () => {
  const saved = savedCase()
  const s = sourceOf(saved.rkey, saved.value as never)
  assert.equal(s.note, 'too many questions')
  assert.equal(s.prompt, 'Did you know I make music sometimes')
  assert.equal(s.reply, 'Oh nice — what kind? Who inspires you? Do you release it?')
  assert.throws(() => sourceOf('hand', { name: 'by hand', steps: [{ turns: ['hi'], checks: [] }] }), /wasn't saved from a conversation/)
})

test('examine: criteria, a rewrite, one retry when the rewrite misses, and practice cases that pass the lexicon', async () => {
  const saved = savedCase()
  const asked: string[] = []
  let rewrites = 0
  const ask = async (system: string, user: string) => {
    asked.push(system.split('\n')[0])
    if (system.includes('checkable criteria'))
      return JSON.stringify({ criteria: [{ id: 'questions', description: 'At most one question', kind: 'max', measure: 'questions', max: 1 }, { id: 'dashes', description: 'No em dashes', kind: 'max', measure: 'em_dashes', max: 0 }] })
    if (system.includes('rewrite')) {
      rewrites++
      // The first rewrite still asks two questions; told what to meet, the second doesn't.
      return rewrites === 1 ? 'Oh nice, what kind? Do you release it?' : (assert.match(user, /must meet: At most one question/), 'Oh nice, what kind of music?')
    }
    assert.match(user, /Did you know I make music/)
    assert.match(user, /- I have a gig friday/)
    return JSON.stringify({ messages: ['I started learning piano', 'I started learning piano', 'Went hiking today', ''] })
  }
  const done = await examine(saved.rkey, saved.value as never, { ask, practice: 20, samples: ['I have a gig friday'], now: () => '2026-12-02T00:00:00Z' })
  assert.equal(rewrites, 2)
  assert.equal(done.fixed, 'Oh nice, what kind of music?')
  assert.deepEqual(done.tested.map((t) => [t.criterion.id, t.kept]), [['questions', true], ['dashes', true]])
  // Duplicates and blanks dropped.
  assert.deepEqual(done.practice.map((p) => p.value.steps[0].turns), [['I started learning piano'], ['Went hiking today']])
  assert.deepEqual(done.practice.map((p) => p.rkey), [practiceKey(saved.rkey, 0), practiceKey(saved.rkey, 1)])
  for (const p of done.practice) {
    checkCase(p.value, p.rkey)
    assert.equal(p.value.$type, NSID.evalCase)
    assert.ok(isPracticeFor(saved.rkey, p.value as { tags?: string[] }))
    assert.ok(!isPracticeFor('saved-other', p.value as { tags?: string[] }))
    assert.deepEqual(p.value.steps[0].checks?.map((k) => k.id), ['questions', 'dashes'])
  }
})

test('examine writes no practice cases when no criterion discriminates', async () => {
  const saved = savedCase()
  const ask = async (system: string) => {
    if (system.includes('checkable criteria')) return JSON.stringify({ criteria: [{ id: 'words', description: 'Under 500 words', kind: 'max', measure: 'words', max: 500 }] })
    if (system.includes('rewrite')) return 'Nice.'
    throw new Error('no practice messages should be asked for')
  }
  const done = await examine(saved.rkey, saved.value as never, { ask })
  assert.deepEqual(done.kept, [])
  assert.deepEqual(done.practice, [])
  await assert.rejects(examine(saved.rkey, saved.value as never, { ask: async () => '{"criteria": []}' }), /no usable criteria/)
})

test('a test split: held-out keys and tags, the practice set’s checks, told not to repeat its messages', async () => {
  const saved = savedCase()
  const source = sourceOf(saved.rkey, saved.value as never)
  const checks = [toCheck(questions)]
  let asked = ''
  const tests = await practiceCases(source, checks, {
    split: 'test',
    avoid: ['I started learning piano'],
    ask: async (_s, user) => ((asked = user), JSON.stringify({ messages: ['Booked a studio for saturday', 'Any tips for mixing vocals?'] })),
  })
  assert.match(asked, /must not repeat or paraphrase[\s\S]*- I started learning piano/)
  assert.deepEqual(tests.map((t) => t.rkey), [practiceKey(saved.rkey, 0, 'test'), practiceKey(saved.rkey, 1, 'test')])
  assert.ok(tests[0].rkey.startsWith('test-saved-'))
  for (const t of tests) {
    checkCase(t.value, t.rkey)
    assert.deepEqual(t.value.tags, ['heldout', 'examiner', `source:${saved.rkey}`])
    assert.deepEqual(t.value.steps[0].checks, checks)
    assert.match(String(t.value.description), /never train on it/)
  }
  assert.deepEqual(await practiceCases(source, [], { ask: async () => assert.fail('no checks, no call') }), [])
})
