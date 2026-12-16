// Review eval case files before adding them (src/eval-review.ts), with no model and no account:
//
//   just eval-review                        # every case in evals/cases, with its examples in evals/examples
//   just eval-review my-case.json dir/      # some cases
//   just eval-review --problems             # only cases with a problem
//
// Exits 1 when any case has a problem (a finding that will make it grade wrongly). For a saved case or grader, and a
// model pass after the rules: languid eval review <handle> <case | grader | file.json>.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { readExamples } from '../src/eval-examples.ts'
import { reviewCase, reviewText } from '../src/eval-review.ts'
import { readCaseFiles } from '../src/evals.ts'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { examples: { type: 'string' }, problems: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } } })
const root = path.resolve(import.meta.dirname, '..')
const examples = values.examples ?? path.join(root, 'evals/examples')
const files = readCaseFiles(positionals.length ? positionals : [path.join(root, 'evals/cases')])
let problems = 0
const out: Record<string, unknown> = {}
for (const f of files) {
  const file = path.join(examples, `${f.rkey}.json`)
  const ex = fs.existsSync(file) ? readExamples(file) : { good: [], bad: [] }
  const r = await reviewCase(f.value, { examples: { good: ex.good.length, bad: ex.bad.length }, good: ex.good })
  const bad = r.findings.some((x) => x.level === 'problem')
  if (bad) problems++
  if (values.json) out[f.rkey] = r
  else if (r.findings.length && (!values.problems || bad)) console.log(`\n${f.rkey}\n${reviewText(r).replace(/^/gm, '  ')}`)
}
if (values.json) console.log(JSON.stringify(out, null, 2))
else console.log(`\n${files.length} case${files.length === 1 ? '' : 's'} reviewed, ${problems} with a problem`)
process.exitCode = problems ? 1 : 0
