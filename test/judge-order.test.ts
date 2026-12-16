// Judge order stability (src/judge-order.ts) and judges other than a decision model (src/llm-judge.ts): a judge that
// leans on position is caught, a steady one isn't, and language-model and agent judges answer in the same shapes.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GRADE_CHOICES } from '../src/decision-judge.ts'
import { verdict, validationLine } from '../src/episode-checks.ts'
import { choicesInOrder, gradeAsk, orderLine, ordersFor, probeOrder, shuffled, yesNoAsk } from '../src/judge-order.ts'
import { agentJudge, agentJudgeCase, agentJudgeName, answersOf, gradePrompt, languageJudge, parseGrades, parseYesNo, SUBMIT_GRADES } from '../src/llm-judge.ts'

test('orders: reversed first, then seeded shuffles, never the original or a repeat', () => {
  assert.deepEqual(ordersFor(3, 1), [[2, 1, 0]])
  const four = ordersFor(4, 3, 5)
  assert.equal(four.length, 3)
  assert.equal(new Set(four.map((o) => o.join())).size, 3)
  assert.ok(four.every((o) => o.join() !== '0,1,2,3' && [...o].sort().join() === '0,1,2,3'))
  assert.deepEqual(shuffled([1, 2, 3, 4], 9), shuffled([1, 2, 3, 4], 9))
  assert.deepEqual(ordersFor(1, 2), [])
})

test('choices in another order keep their keys and words', () => {
  const c = choicesInOrder([2, 0, 1])
  assert.deepEqual(Object.keys(c), ['not_applicable', 'pass', 'fail'])
  assert.equal(c.pass, GRADE_CHOICES.pass)
})

test('a judge that answers by position is order-unstable; a steady one is not', async () => {
  const probes = Array.from({ length: 4 }, (_, i) => ({ step: `reply ${i}`, questions: ['A', 'B', 'C'], label: `r${i}` }))
  // Says yes to whatever is asked first, no to the rest.
  const firstWins = yesNoAsk(async (qs) => qs.map((_, i) => (i === 0 ? 'yes' : 'no')))
  const bad = await probeOrder(firstWins, probes, { rounds: 2 })
  assert.ok(bad.unstable)
  assert.ok(bad.flips > 0)
  assert.equal(bad.asked, 12)
  assert.match(orderLine(bad), /order-unstable/)
  const steady = yesNoAsk(async (qs) => qs.map((q) => (q === 'B' ? 'no' : 'yes')))
  const good = await probeOrder(steady, probes, { rounds: 2 })
  assert.equal(good.flips, 0)
  assert.equal(good.unstable, false)
  assert.equal(good.compared, 24)
})

test('grading probes reorder the choices too, and a judge leaning on the first choice is caught', async () => {
  const seen: string[][] = []
  // Picks whatever choice it is offered first.
  const ask = gradeAsk(async (qs, _step, o) => {
    const keys = Object.keys(o?.choices ?? GRADE_CHOICES)
    seen.push(keys)
    return qs.map(() => (keys[0] === 'not_applicable' ? 'na' : (keys[0] as 'pass' | 'fail')))
  })
  const r = await probeOrder(ask, [{ step: 's', questions: ['only one'] }, { step: 't', questions: ['only one'] }], { rounds: 2, choices: true })
  assert.equal(r.choices, true)
  assert.ok(seen.some((k) => k[0] !== 'pass'))
  assert.ok(r.unstable)
  // Failed requests are unclear, not flips.
  const broken = await probeOrder(gradeAsk(async () => Promise.reject(new Error('down'))), [{ step: 's', questions: ['a', 'b'] }], { rounds: 1, choices: true })
  assert.equal(broken.flips, 0)
  assert.equal(broken.compared, 0)
  assert.ok(broken.unclear > 0)
})

test('validation says when reordering changed answers', () => {
  const v = { ...verdict([5, 5], [3, 3]), order: [2, 8] as [number, number] }
  assert.match(validationLine(v), /changed with order 2\/8/)
  assert.doesNotMatch(validationLine({ ...v, order: [0, 8] }), /order/)
})

test('a language model judge: numbered questions in, a JSON object of picks out', async () => {
  const prompts: string[] = []
  const j = languageJudge('openai/gpt-x', async (_s, user) => (prompts.push(user), 'Sure. {"1": "pass", "2": "not_applicable", "3": "maybe"}'))
  assert.deepEqual(await j.grade!(['a', 'b', 'c'], 'the turn'), ['pass', 'na', 'unclear'])
  assert.match(prompts[0]!, /1\. a\n2\. b\n3\. c/)
  assert.match(prompts[0]!, /<turn>\nthe turn\n<\/turn>/)
  // Choices are offered in the order given.
  const reordered = gradePrompt(['q'], 's', choicesInOrder([1, 2, 0]))
  assert.ok(reordered.indexOf('- fail:') < reordered.indexOf('- pass:'))
  assert.deepEqual(parseYesNo('{"1": "yes", "2": false}', 3), ['yes', 'no', 'unclear'])
  assert.deepEqual(parseGrades('no json here', 2), ['unclear', 'unclear'])
})

test('an agent judge answers through its one tool, in a case with nothing else', async () => {
  assert.equal(agentJudgeName('agent:void'), 'void')
  assert.equal(agentJudgeName('openai/gpt-x'), undefined)
  const c = agentJudgeCase('Grade this', 2, 'grade')
  assert.equal(c.fixtures.mode, 'only')
  assert.deepEqual(c.fixtures.tools.map((t) => t.name), [SUBMIT_GRADES])
  assert.deepEqual(c.fixtures.tools[0]!.parameters.required, ['1', '2'])
  const j = agentJudge('agent:void', async (cc) => {
    assert.match(cc.steps[0]!.turns[0]!, /submit_grades/)
    return [
      { role: 'user', text: 'Grade this' },
      { role: 'assistant', text: 'Thinking.', calls: [{ tool: SUBMIT_GRADES, arguments: '{"1":"fail","2":"pass"}' }] },
    ]
  })
  assert.deepEqual(await j.grade!(['a', 'b'], 'turn'), ['fail', 'pass'])
  // No call: its last words are read; nothing at all is unclear.
  assert.equal(answersOf([{ role: 'assistant', text: '{"1":"yes"}' }]), '{"1":"yes"}')
  assert.deepEqual(await agentJudge('agent:x', async () => undefined).askAll(['a'], 's'), ['unclear'])
})
