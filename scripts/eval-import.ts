// Import an external eval pack as Languid eval cases (src/eval-import.ts, docs/evals.md "Imported packs"):
//
//   just eval-import                                  # list the recipes
//   just eval-import gsm8k --limit 200                # 200 rows of its test split, all held out, into .dev/packs/gsm8k
//   just eval-import gsm8k --split train --limit 500 --out .dev/packs/gsm8k-train   # its train split, to train on
//   just eval-import mmlu-pro --limit 100 --offset 500 --holdout hash --out /tmp/mmlu # one in five held out
//
// --holdout auto (the default) holds out every case of a provider's test split, none of its train split, and one in
// five of anything else by name; hash, all or none choose for you.
//
// Then add the cases to an agent (`languid eval add <agent> <out>/train/cases`, `languid eval holdout add <agent>
// <out>/holdout/cases`), or run them on the dev stack (`just eval <model> <out>/train/cases`). Every case is validated
// against its reference and a wrong answer before it's written. Fetches public rows only; no model, no cost.

import path from 'node:path'
import { parseArgs } from 'node:util'
import { validateCase } from '../src/eval-examples.ts'
import { importPack, RECIPES, writePack } from '../src/eval-import.ts'
import { readCaseFiles } from '../src/evals.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { limit: { type: 'string', default: '100' }, offset: { type: 'string', default: '0' }, split: { type: 'string' }, out: { type: 'string' }, holdout: { type: 'string', default: 'auto' } },
})
const name = positionals[0]
if (!name) {
  console.log('Recipes:')
  for (const r of Object.values(RECIPES)) console.log(`  ${r.name.padEnd(14)} ${r.title}: ${r.dataset} (${r.config}/${r.split}, ${r.license})`)
  process.exit(0)
}
const recipe = RECIPES[name]
if (!recipe) {
  console.error(`No recipe ${name}. Run without arguments to list them.`)
  process.exit(2)
}
const limit = Number(values.limit)
const offset = Number(values.offset)
const holdout = values.holdout
if (!Number.isInteger(limit) || limit < 1 || limit > 20000 || !Number.isInteger(offset) || offset < 0) {
  console.error('--limit is 1 to 20,000 and --offset 0 or more')
  process.exit(2)
}
if (holdout !== 'auto' && holdout !== 'hash' && holdout !== 'all' && holdout !== 'none') {
  console.error('--holdout is auto, hash, all or none')
  process.exit(2)
}

const root = path.resolve(import.meta.dirname, '..')
const out = path.resolve(values.out ?? path.join(root, '.dev/packs', recipe.name))
const pack = await importPack(recipe, { split: values.split, offset, limit, holdout })
for (const w of pack.warnings) console.warn(`warning: ${w}`)
const counts = writePack(pack, out)

// Every case must pass its reference and fail the wrong answer, through the same grader a trial uses.
let problems = 0
for (const split of ['train', 'holdout'] as const) {
  for (const f of readCaseFiles([path.join(out, split, 'cases')])) {
    const r = await validateCase(f.rkey, f.value, path.join(out, split, 'examples'))
    const bad = [...r.problems, ...r.verdicts.filter((v) => !v.ok).map((v) => `${v.label}: ${v.problem}`)]
    if (bad.length) {
      problems++
      console.log(`FAIL  ${f.rkey}: ${bad.join('; ')}`)
    }
  }
}
console.log(`${recipe.dataset} ${pack.source.config}/${pack.source.split}${pack.source.revision ? ` @ ${pack.source.revision.slice(0, 12)}` : ''} (${pack.source.license})`)
console.log(`${counts.train + counts.holdout} case(s): ${counts.train} train, ${counts.holdout} held out; ${pack.skipped} row(s) skipped; ${problems} failed validation`)
console.log(`Written to ${path.relative(process.cwd(), out) || '.'}`)
if (problems) process.exit(1)
