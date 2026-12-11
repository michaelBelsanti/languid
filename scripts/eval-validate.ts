// Check that every eval case's checks tell its labelled examples apart (evals/README.md), with no model:
//
//   just eval-validate                       # every case in evals/cases against evals/examples
//   just eval-validate evals/cases/x.json    # some cases
//   just eval-validate --judge               # also ask the decision model each judgeCheck (needs its key; costs a little)
//
// Fails when a case with code checks has no examples, a good example fails a check, a bad example
// passes every gate, or an examples file has no case. Prints the split counts.

import path from 'node:path'
import { parseArgs } from 'node:util'
import { decisionJudge } from '../src/decision-judge.ts'
import { orphanExamples, validateCase } from '../src/eval-examples.ts'
import { splitOf } from '../src/eval-split.ts'
import { readCaseFiles } from '../src/evals.ts'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { judge: { type: 'boolean', default: false }, examples: { type: 'string' }, quiet: { type: 'boolean', default: false } } })
const root = path.resolve(import.meta.dirname, '..')
const examples = values.examples ?? path.join(root, 'evals/examples')
const files = readCaseFiles(positionals.length ? positionals : [path.join(root, 'evals/cases')])
const judge = values.judge ? decisionJudge('local', 'eval-validate', { persist: () => undefined }) : undefined
if (values.judge && !judge) {
  console.error('--judge needs the decision model key (run through `just secrets run --`)')
  process.exit(2)
}

let failed = 0
let examplesSeen = 0
let judged = 0
let agreed = 0
for (const f of files) {
  const r = await validateCase(f.rkey, f.value, examples, judge)
  examplesSeen += r.verdicts.length
  for (const v of r.verdicts) {
    for (const k of v.checks.filter((x) => x.kind === 'judgeCheck' && x.verdict !== 'skipped')) {
      judged++
      if ((v.label === 'good') === (k.verdict === 'pass')) agreed++
    }
  }
  const bad = [...r.problems, ...r.verdicts.filter((v) => !v.ok).map((v) => `${v.label}[${v.index}] (${v.why}): ${v.problem}`)]
  if (bad.length) {
    failed++
    console.log(`FAIL  ${f.rkey}\n${bad.map((b) => `      ${b}`).join('\n')}`)
  } else if (!values.quiet && r.verdicts.length) console.log(`ok    ${f.rkey}  ${r.verdicts.length} example(s)`)
}
const orphans = positionals.length ? [] : orphanExamples(files.map((f) => f.rkey), examples)
for (const o of orphans) console.log(`FAIL  evals/examples/${o}: no case of that name`)

const split = { train: 0, holdout: 0 }
for (const f of files) split[splitOf(f.rkey)]++
console.log(`\n${files.length} case(s), ${examplesSeen} example(s): ${split.train} train, ${split.holdout} held out`)
if (judge) console.log(`judge agreement: ${judged ? `${agreed}/${judged} (${Math.round((agreed / judged) * 100)}%)` : 'no judge checks graded'}`)
if (failed || orphans.length) {
  console.log(`${failed + orphans.length} problem(s)`)
  process.exit(1)
}
