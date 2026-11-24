// Biome lint ratchet. Runs `biome lint` and compares warning counts per rule with
// lint-baseline.json. Fails when any rule's total goes up; when a total goes down, asks
// you to tighten the baseline. Per-file counts are kept for information only, so moving
// code between files (splitting a module) never fails on its own.
//
//   node scripts/lint-ratchet.ts            # check (just lint)
//   node scripts/lint-ratchet.ts --update   # rewrite the baseline (just lint-baseline)

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

type Counts = Record<string, number>
type Baseline = { rules: Counts; files: Record<string, Counts> }
type Diagnostic = { severity: string; category?: string; location?: { path?: string } }

const root = path.resolve(import.meta.dirname, '..')
const baselinePath = path.join(root, 'lint-baseline.json')
const biome = path.join(root, 'node_modules', '.bin', 'biome')

function run(): Baseline {
  const res = spawnSync(biome, ['lint', '--reporter=json', '--max-diagnostics=none'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (res.error) throw res.error
  let report: { summary: { errors: number }; diagnostics: Diagnostic[] }
  try {
    report = JSON.parse(res.stdout)
  } catch {
    process.stderr.write(res.stdout + res.stderr)
    throw new Error('biome did not print a JSON report')
  }
  const errors = report.diagnostics.filter((d) => d.severity === 'error')
  if (errors.length) {
    for (const d of errors) console.error(`${d.location?.path ?? '?'}: ${d.category ?? 'error'}`)
    throw new Error(`biome reported ${errors.length} error(s)`)
  }
  const rules: Counts = {}
  const files: Record<string, Counts> = {}
  for (const d of report.diagnostics) {
    if (d.severity !== 'warning' || !d.category?.startsWith('lint/')) continue
    const rule = d.category.slice('lint/'.length)
    const file = d.location?.path ?? '?'
    rules[rule] = (rules[rule] ?? 0) + 1
    files[file] ??= {}
    files[file][rule] = (files[file][rule] ?? 0) + 1
  }
  return { rules: sortKeys(rules), files: sortKeys(Object.fromEntries(Object.entries(files).map(([f, c]) => [f, sortKeys(c)]))) }
}

function sortKeys<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
}

const current = run()

if (process.argv.includes('--update')) {
  fs.writeFileSync(baselinePath, JSON.stringify(current, null, 2) + '\n')
  const total = Object.values(current.rules).reduce((a, b) => a + b, 0)
  console.log(`lint-baseline.json: ${total} warnings`)
  for (const [rule, n] of Object.entries(current.rules)) console.log(`  ${rule}: ${n}`)
  process.exit(0)
}

const baseline: Baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
const rules = new Set([...Object.keys(baseline.rules), ...Object.keys(current.rules)])
let worse = false
let better = false
for (const rule of [...rules].sort()) {
  const was = baseline.rules[rule] ?? 0
  const now = current.rules[rule] ?? 0
  if (now > was) {
    worse = true
    console.error(`✗ ${rule}: ${was} → ${now} (+${now - was})`)
    for (const [file, counts] of Object.entries(current.files)) {
      const fileWas = baseline.files[file]?.[rule] ?? 0
      const fileNow = counts[rule] ?? 0
      if (fileNow > fileWas) console.error(`    ${file}: ${fileWas} → ${fileNow}`)
    }
  } else if (now < was) {
    better = true
    console.log(`✓ ${rule}: ${was} → ${now} (-${was - now})`)
  }
}

if (worse) {
  console.error('\nLint warnings went up. Fix the new ones (npx biome lint <file> shows them).')
  process.exit(1)
}
if (better) console.log('\nLint warnings went down. Tighten the baseline: just lint-baseline')
else console.log('lint: no new warnings')
