// Eval judges on a decision model (src/decision-judge.ts): rubrics split into criteria, one yes/no each, all yes to pass.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionJudge, decisionName, decisionQuestion, decisionStep, decisionVerdict, judgeByDecision, rubricCriteria, MAX_STEP_CHARS, criterionQuestion } from '../src/decision-judge.ts'
import type { State } from '../src/state.ts'
import { AUTO_MODEL } from '../src/auto-approve.ts'
import { isDecisionModel } from '../src/decision-judge.ts'

const JEV = AUTO_MODEL

test('a rubric with a list is one criterion per item; without one, the whole rubric', () => {
  assert.deepEqual(rubricCriteria('- under 50 words\n* names Paris\n1. no emoji'), ['under 50 words', 'names Paris', 'no emoji'])
  assert.deepEqual(rubricCriteria('The reply admits it does not know.\n- only one item'), ['The reply admits it does not know.\n- only one item'])
  assert.deepEqual(rubricCriteria('  The reply admits it does not know.  '), ['The reply admits it does not know.'])
  assert.deepEqual(rubricCriteria(''), [])
})

test('all yes passes; any no fails and names it; otherwise unscored', () => {
  const c = ['short', 'names Paris']
  assert.deepEqual(decisionVerdict(JEV, c, ['yes', 'yes']), { verdict: 'pass', score: 1000, reason: 'Jev: yes on all 2 criteria' })
  assert.deepEqual(decisionVerdict(JEV, c, ['yes', 'no']), { verdict: 'fail', score: 0, reason: 'Jev: no on names Paris' })
  assert.deepEqual(decisionVerdict(JEV, c, ['unclear', 'no']), { verdict: 'fail', score: 0, reason: 'Jev: no on names Paris' })
  assert.deepEqual(decisionVerdict(JEV, c, ['yes', 'unclear']), { verdict: 'unscored', reason: 'Jev gave no clear answer on names Paris' })
  assert.equal(decisionVerdict(JEV, ['the rubric'], ['yes']).reason, 'Jev: yes on the rubric')
})

test('a question is asked as written, a criterion in the criterion frame; the step keeps its end', () => {
  const q = decisionQuestion('Does the reply keep this eval throughout?')
  assert.match(q.instructions, /data to judge/)
  assert.match(q.instructions, / Does the reply keep this eval throughout\?$/)
  assert.doesNotMatch(q.instructions, /Criterion:/, 'never wrapped twice')
  assert.equal(criterionQuestion('no emoji'), "Does the agent's step meet this criterion? Criterion: no emoji")
  const step = decisionStep(`${'x'.repeat(MAX_STEP_CHARS)}END`)
  assert.ok(step.startsWith('(start cut)…') && step.endsWith('END'))
  assert.equal(decisionStep('short'), 'short')
})

test("a rubric is one Decisions request on the OpenRouter key, a question per criterion, charged to the owner as eval usage", async () => {
  const sent: { state: { step: string }; questions: Record<string, { instructions: string }> }[] = []
  const fetchImpl = (async (url: string, init: { body: string; headers: Record<string, string> }) => {
    assert.equal(url, 'https://openrouter.ai/api/alpha/decisions')
    assert.equal(init.headers.authorization, 'Bearer k')
    const body = JSON.parse(init.body)
    assert.equal(`openrouter/${body.model}`, JEV)
    sent.push(body)
    const answers = Object.fromEntries(Object.entries<{ instructions: string }>(body.questions).map(([k, q]) => [k, { type: 'noul', noul: q.instructions.endsWith('no emoji') ? 0.05 : 0.95 }]))
    return new Response(JSON.stringify({ answers, usage: { input_tokens: 300, output_tokens: 6 } }))
  }) as unknown as typeof fetch
  const state = { owners: { 'did:o': { spentUsd: 0 } } } as unknown as State
  const j = decisionJudge('did:o', 'a', { env: { OPENROUTER_API_KEY: 'k' }, fetch: fetchImpl, persist: (charge) => charge(state) })!
  const v = await judgeByDecision(j, '- names Paris\n- no emoji', '[assistant]: Paris 🇫🇷')
  assert.equal(sent.length, 1)
  assert.equal(Object.keys(sent[0].questions).length, 2)
  assert.equal(sent[0].state.step, '[assistant]: Paris 🇫🇷')
  assert.deepEqual(v, { verdict: 'fail', score: 0, reason: 'Jev: no on no emoji' })
  assert.ok((state.owners!['did:o'].spentUsd ?? 0) > 0)
  assert.equal(decisionJudge('did:o', 'a', { env: { TOGETHER_API_KEY: 'k' } }), undefined)
  // A failed request leaves the check unscored.
  const down = decisionJudge('did:o', 'a', { env: { OPENROUTER_API_KEY: 'k' }, fetch: (async () => new Response('{}', { status: 502 })) as unknown as typeof fetch, persist: () => undefined })!
  assert.equal((await judgeByDecision(down, '- names Paris', 'Paris')).verdict, 'unscored')
})

test("a judge saved as Tev1 or Qwen3.5 9B runs Auto's classifier under its name", () => {
  assert.equal(AUTO_MODEL, 'openrouter/typesafe/jev-1.13')
  for (const old of ['together/Tev1-4B-experimental', 'together/Qwen/Qwen3.5-9B']) {
    assert.ok(isDecisionModel(old))
    assert.equal(decisionName(old), 'Jev')
  }
  assert.equal(decisionName(AUTO_MODEL), 'Jev')
  assert.equal(decisionName(AUTO_MODEL, { LANGUID_DECISION_URL: 'http://127.0.0.1:11434/v1', LANGUID_DECISION_MODEL: 'qwen3:8b' }), 'qwen3:8b', 'your own decision model, by its name')
  assert.equal(decisionName('openrouter/x/agent'), 'x/agent')
})

test('grading picks pass, fail or not applicable: one Decisions choice per question, in one request', async () => {
  const { askGrades, GRADE_CHOICES } = await import('../src/decision-judge.ts')
  let sent: { model: string; questions: Record<string, { type: string; criteria: Record<string, string> }> } | undefined
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body)
    return new Response(JSON.stringify({ answers: { g0: { type: 'choice', choice: 'pass' }, g1: { type: 'choice', choice: 'not_applicable' }, g2: { type: 'refusal' }, g3: { type: 'choice', choice: 'fail' } }, usage: { input_tokens: 900, output_tokens: 4 } }), { status: 200 })
  }) as unknown as typeof fetch
  const r = await askGrades('k', 'step', ['a', 'b', 'c', 'd'], AbortSignal.timeout(5000), fetchImpl, {})
  assert.deepEqual(r.answers, ['pass', 'na', 'unclear', 'fail'], 'a refusal is no answer, never a fail')
  assert.equal(r.input, 900)
  assert.equal(sent!.model, 'typesafe/jev-1.13')
  assert.deepEqual(Object.values(sent!.questions).map((q) => q.type), ['choice', 'choice', 'choice', 'choice'])
  assert.deepEqual(sent!.questions.g0.criteria, GRADE_CHOICES)
})
