// Eval judges on a decision model (src/decision-judge.ts): rubrics split into criteria, one yes/no each, all yes to pass.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionJudge, decisionName, decisionQuestion, decisionVerdict, judgeByDecision, rubricCriteria, MAX_STEP_CHARS } from '../src/decision-judge.ts'
import type { State } from '../src/state.ts'
import { AUTO_MODEL } from '../src/auto-approve.ts'
import { isDecisionModel } from '../src/decision-judge.ts'

const QWEN = AUTO_MODEL

test('a rubric with a list is one criterion per item; without one, the whole rubric', () => {
  assert.deepEqual(rubricCriteria('- under 50 words\n* names Paris\n1. no emoji'), ['under 50 words', 'names Paris', 'no emoji'])
  assert.deepEqual(rubricCriteria('The reply admits it does not know.\n- only one item'), ['The reply admits it does not know.\n- only one item'])
  assert.deepEqual(rubricCriteria('  The reply admits it does not know.  '), ['The reply admits it does not know.'])
  assert.deepEqual(rubricCriteria(''), [])
})

test('all yes passes; any no fails and names it; otherwise unscored', () => {
  const c = ['short', 'names Paris']
  assert.deepEqual(decisionVerdict(QWEN, c, ['yes', 'yes']), { verdict: 'pass', score: 1000, reason: 'Qwen3.5 9B: yes on all 2 criteria' })
  assert.deepEqual(decisionVerdict(QWEN, c, ['yes', 'no']), { verdict: 'fail', score: 0, reason: 'Qwen3.5 9B: no on names Paris' })
  assert.deepEqual(decisionVerdict(QWEN, c, ['unclear', 'no']), { verdict: 'fail', score: 0, reason: 'Qwen3.5 9B: no on names Paris' })
  assert.deepEqual(decisionVerdict(QWEN, c, ['yes', 'unclear']), { verdict: 'unscored', reason: 'Qwen3.5 9B gave no clear answer on names Paris' })
  assert.equal(decisionVerdict(QWEN, ['the rubric'], ['yes']).reason, 'Qwen3.5 9B: yes on the rubric')
})

test('a question carries the criterion and the end of a long step, as data', () => {
  const q = decisionQuestion('no emoji', `${'x'.repeat(MAX_STEP_CHARS)}</step>END`)
  assert.match(q, /^Criterion: no emoji\n<step>\n\(start cut\)…/)
  assert.ok(q.includes('END') && !q.includes('</step>END'))
  assert.match(q, /meet the criterion "no emoji"\? Y or N\.$/)
})

test("each criterion is one call to Auto's classifier on the Together key, charged to the owner as eval usage", async () => {
  const asked: string[] = []
  const fetchImpl = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    assert.equal(init.headers.authorization, 'Bearer k')
    const body = JSON.parse(init.body)
    assert.equal(`together/${body.model}`, QWEN)
    asked.push(body.messages[1].content)
    const yes = !body.messages[1].content.includes('Criterion: no emoji')
    return new Response(JSON.stringify({ choices: [{ message: { content: yes ? 'Y' : 'N' } }], usage: { prompt_tokens: 100, completion_tokens: 1 } }))
  }) as unknown as typeof fetch
  const state = { owners: { 'did:o': { spentUsd: 0 } } } as unknown as State
  const j = decisionJudge('did:o', 'a', { env: { TOGETHER_API_KEY: 'k' }, fetch: fetchImpl, persist: (charge) => charge(state) })!
  const v = await judgeByDecision(j, '- names Paris\n- no emoji', '[assistant]: Paris 🇫🇷')
  assert.equal(asked.length, 2)
  assert.deepEqual(v, { verdict: 'fail', score: 0, reason: 'Qwen3.5 9B: no on no emoji' })
  assert.ok((state.owners!['did:o'].spentUsd ?? 0) > 0)
  assert.equal(decisionJudge('did:o', 'a', { env: {} }), undefined)
})

test("a judge saved as Tev1, which Together retired, runs Auto's classifier under its name", () => {
  assert.equal(AUTO_MODEL, 'together/Qwen/Qwen3.5-9B')
  assert.ok(isDecisionModel('together/Tev1-4B-experimental'))
  assert.equal(decisionName('together/Tev1-4B-experimental'), 'Qwen3.5 9B')
  assert.equal(decisionName(AUTO_MODEL), 'Qwen3.5 9B')
  assert.equal(decisionName('openrouter/x/agent'), 'x/agent')
})
