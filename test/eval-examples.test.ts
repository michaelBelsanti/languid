// The eval suite's labelled examples (src/eval-examples.ts, evals/README.md): every case's checks tell its
// good examples from its bad ones, with no model, and the held-out split is fixed by file name.

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { exampleView, gradeExample, judgeExample, orphanExamples, validateCase } from '../src/eval-examples.ts'
import { inSplit, splitOf } from '../src/eval-split.ts'
import { readCaseFiles, type EvalCase } from '../src/evals.ts'

const root = path.resolve(import.meta.dirname, '..')
const examples = path.join(root, 'evals/examples')
const cases = readCaseFiles([path.join(root, 'evals/cases')])

test('every case in evals/cases tells its examples apart', async () => {
  const problems: string[] = []
  for (const c of cases) {
    const r = await validateCase(c.rkey, c.value, examples)
    problems.push(...r.problems.map((p) => `${c.rkey}: ${p}`), ...r.verdicts.filter((v) => !v.ok).map((v) => `${c.rkey} ${v.label}[${v.index}]: ${v.problem}`))
  }
  assert.deepEqual(orphanExamples(cases.map((c) => c.rkey), examples), [], 'examples with no case')
  assert.deepEqual(problems, [], 'run `just eval-validate` for details')
})

test('a check that cannot tell a bad example apart is caught', async () => {
  const c: EvalCase = { name: 'x', steps: [{ turns: ['Hi'], checks: [{ id: 'short', grader: { $type: 'ai.languid.eval.defs#scriptCheck', code: 'return run.reply.length < 100' } }] }] }
  const bad = { why: 'sends instead of replying', steps: [{ reply: 'Replied.', toolCalls: [{ name: 'send_message', args: { text: 'Hi' } }] }] }
  assert.equal(judgeExample('bad', c, bad, await gradeExample(c, bad)).ok, false)
  assert.equal(exampleView(bad.steps[0]!).sends, 1, 'sends come from the calls, as in a trial')
  // A call refused before it ran sent nothing.
  assert.equal(exampleView({ toolCalls: [{ name: 'send_message', args: { text: 'Hi' }, result: 'Validation failed for tool "send_message"', isError: true }] }).sends, 0)
})

test('the held-out split depends only on the file name, about one in five', () => {
  assert.equal(splitOf('greeting-plain-reply'), splitOf('greeting-plain-reply.json'))
  const held = inSplit(cases, 'holdout').length
  assert.ok(held > cases.length * 0.1 && held < cases.length * 0.35, `${held} of ${cases.length} held out`)
  assert.equal(inSplit(cases, 'train').length + held, cases.length)
})
