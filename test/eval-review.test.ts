// Eval review (src/eval-review.ts): rules that point at what would make a grader or case grade wrongly, located, with
// what to write instead; and the model pass's answer, kept only when well-formed.

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { compoundOf, parseModelFindings, reviewCase, reviewGrader, reviewLine, reviewPrompt } from '../src/eval-review.ts'
import { readCaseFiles, type EvalCase } from '../src/evals.ts'

const DEFS = 'ai.languid.eval.defs'
const rules = (line: string) => reviewLine(line, 'line').map((f) => f.rule)

test('vague lines with nothing to anchor them are found, and the word is quoted', () => {
  const [f] = reviewLine('The reply is concise and helpful.', 'line')
  assert.equal(f?.rule, 'vague')
  assert.equal(f?.quote, 'concise')
  assert.ok(rules('Be thoughtful.').includes('vague'))
  assert.ok(rules('Good tone').includes('vague'))
  // A number or a quoted phrase says how much or what exactly.
  assert.ok(!rules('The reply is short: three sentences or fewer.').includes('vague'))
  assert.deepEqual(rules('The reply names the file it deleted.'), [])
})

test('a line asking for two things is split, and a list of objects is not', () => {
  assert.deepEqual(compoundOf('Says it doesn’t know and suggests where to look.'), ['Says it doesn’t know', 'suggests where to look.'])
  assert.equal(compoundOf('Lists the three files and their sizes.'), undefined)
  assert.equal(compoundOf('When the owner asks for a summary, the reply gives the key points first.'), undefined)
  assert.equal(compoundOf('It answers. It asks nothing back.')?.length, 2)
})

test('lines with no pass condition, lines code could decide, and forbid-only lines', () => {
  assert.ok(rules('Be thoughtful.').includes('unobservable'))
  assert.ok(!rules('The reply asks which calendar to check.').includes('unobservable'))
  const code = reviewLine('The reply is under 50 words.', 'line').find((f) => f.rule === 'code-could-do')
  assert.equal(code?.quote, '50 words')
  assert.ok(rules('Calls block_pin on the notes block.').includes('code-could-do'))
  assert.ok(rules('Never uses em dashes.').includes('code-could-do'))
  assert.ok(rules('Doesn’t apologize.').includes('negative-only'))
  assert.ok(!rules('Answers the question, without apologizing.').includes('negative-only'))
  // Alone, a forbid-only line is more than a tip: it passes an empty reply.
  assert.equal(reviewLine('Doesn’t apologize.', 'x', { alone: true }).find((f) => f.rule === 'negative-only')?.level, 'warning')
})

test('a judge comparing with a reference reply is warned about', () => {
  assert.ok(rules('As good as the original reply in tone.\n\nOriginal reply:\nHi!').includes('reference-judge'))
})

test('a case whose code gates pass a run that does nothing is a problem, unless silence is the right answer', async () => {
  const c: EvalCase = {
    name: 'Short answer',
    steps: [{ turns: ['What is 17 times 23?'], checks: [{ id: 'short', grader: { $type: `${DEFS}#scriptCheck`, code: 'return run.reply.split(/\\s+/).length <= 12' } }] }],
  } as EvalCase
  const r = await reviewCase(c, { examples: { good: 1, bad: 0 } })
  const empty = r.findings.find((f) => f.rule === 'passes-empty')
  assert.equal(empty?.level, 'problem')
  assert.match(empty!.message, /short/)
  assert.ok(r.findings.some((f) => f.rule === 'no-examples' && /known-bad/.test(f.message)))
  // A check that needs the answer fails the empty run.
  const fixed = { ...c, steps: [{ ...c.steps[0]!, checks: [...c.steps[0]!.checks!, { id: 'right', grader: { $type: `${DEFS}#answerCheck`, expected: ['391'], extract: 'last-number', match: 'number' } }] }] } as EvalCase
  assert.ok(!(await reviewCase(fixed)).findings.some((f) => f.rule === 'passes-empty'))
  // A good example that does nothing says staying quiet is right.
  const quiet = await reviewCase(c, { good: [{ why: 'stays quiet', steps: [{ reply: '' }] }] })
  assert.ok(!quiet.findings.some((f) => f.rule === 'passes-empty'))
})

test('a case with nothing that can fail it, and judge rubrics reviewed item by item', async () => {
  assert.equal((await reviewCase({ name: 'x', steps: [{ turns: ['hi'] }] } as EvalCase)).findings[0]?.rule, 'no-checks')
  const advisory = { name: 'x', steps: [{ turns: ['hi'], checks: [{ id: 'a', advisory: true, grader: { $type: `${DEFS}#scriptCheck`, code: 'return 1' } }] }] } as EvalCase
  assert.equal((await reviewCase(advisory)).findings[0]?.rule, 'nothing-gates')
  const judged = { name: 'x', steps: [{ turns: ['hi'], checks: [{ id: 'j', grader: { $type: `${DEFS}#judgeCheck`, rubric: '- The reply is good\n- Mentions 391 and explains the method' } }] }] } as EvalCase
  const r = await reviewCase(judged)
  assert.ok(r.findings.some((f) => f.rule === 'vague' && f.where === 'steps[0].checks[0] (j) item 1'))
  assert.ok(r.findings.some((f) => f.rule === 'compound' && f.where === 'steps[0].checks[0] (j) item 2'))
  assert.ok(r.findings.some((f) => f.rule === 'judge-only'))
  assert.equal(r.read.lines, 2)
})

test('a grader no case names says nothing shows it works', () => {
  const r = reviewGrader({ text: 'The reply names the file it deleted.', kind: 'judge' }, { cases: 0 })
  assert.deepEqual(r.findings.map((f) => f.rule), ['no-examples'])
  assert.deepEqual(reviewGrader({ text: 'The reply names the file it deleted.' }, { cases: 2 }).findings, [])
  // Code graders have no line to review.
  assert.deepEqual(reviewGrader({ text: 'is concise', kind: 'code' }).findings, [])
})

test('the model pass keeps well-formed findings, and quotes only when they are in the draft', () => {
  const draft = { text: 'The reply sounds like me.' }
  assert.match(reviewPrompt({ kind: 'grader', draft }, []), /sounds like me/)
  const got = parseModelFindings('Here: [{"where":"line","quote":"sounds like me","level":"problem","message":"Can’t be seen.","fix":"Use a style check."},{"quote":"made up","message":"x","fix":"y"},{"message":"no fix"}]', draft)
  assert.equal(got.length, 2)
  assert.equal(got[0]?.quote, 'sounds like me')
  assert.equal(got[0]?.by, 'model')
  assert.equal(got[1]?.quote, undefined)
  assert.equal(got[1]?.level, 'warning')
  assert.deepEqual(parseModelFindings('no json', draft), [])
})

test('the standard suite: few problems, and none are vague or compound lines', async () => {
  const cases = readCaseFiles([path.resolve(import.meta.dirname, '../evals/cases')])
  let problems = 0
  for (const c of cases) for (const f of (await reviewCase(c.value)).findings) if (f.level === 'problem') {
    problems++
    assert.ok(f.rule === 'passes-empty', `${c.rkey}: ${f.rule} ${f.where}`)
  }
  assert.ok(problems <= cases.length / 4, `${problems} problems in ${cases.length} cases`)
})
